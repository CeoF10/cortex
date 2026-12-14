use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use http::{Response, StatusCode};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

use crate::security::{
    hidden_command, media_type_from_path, mime_type_from_path, parse_frame_rate, parse_http_range,
    resolve_allowed_media_file, to_media_url, RangeResult,
};

const MAX_CACHE_ENTRIES: usize = 200;
const MAX_WAVEFORM_BYTES: usize = 8 * 1024 * 1024;
const MAX_STREAM_CHUNK: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaMetadata {
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_codec: String,
    pub pix_fmt: String,
}

impl Default for MediaMetadata {
    fn default() -> Self {
        Self {
            duration: 30.0,
            width: 1920,
            height: 1080,
            fps: 30.0,
            video_codec: String::new(),
            pix_fmt: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaFileDescriptor {
    pub id: String,
    pub name: String,
    pub path: String,
    pub url: String,
    pub r#type: String,
    pub size: u64,
    pub duration: f64,
}

struct BoundedCache<V> {
    map: HashMap<String, V>,
    order: VecDeque<String>,
}

impl<V: Clone> BoundedCache<V> {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn get(&self, key: &str) -> Option<V> {
        self.map.get(key).cloned()
    }

    fn insert(&mut self, key: String, val: V) {
        if self.map.contains_key(&key) {
            self.order.retain(|k| k != &key);
        }
        self.order.push_back(key.clone());
        self.map.insert(key, val);
        while self.order.len() > MAX_CACHE_ENTRIES {
            if let Some(oldest) = self.order.pop_front() {
                self.map.remove(&oldest);
            }
        }
    }
}

static PROBE_CACHE: OnceLock<Mutex<BoundedCache<MediaMetadata>>> = OnceLock::new();
static WAVEFORM_CACHE: OnceLock<Mutex<BoundedCache<Vec<f64>>>> = OnceLock::new();
static THUMB_CACHE: OnceLock<Mutex<BoundedCache<Option<String>>>> = OnceLock::new();
static AUDIO_STREAM_CACHE: OnceLock<Mutex<BoundedCache<bool>>> = OnceLock::new();

pub fn probe_metadata(file_path: &Path) -> MediaMetadata {
    let key = file_path.to_string_lossy().to_string();
    let cache = PROBE_CACHE.get_or_init(|| Mutex::new(BoundedCache::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(&key) {
            return hit;
        }
    }

    let meta = probe_metadata_uncached(file_path);
    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, meta.clone());
    }
    meta
}

fn probe_metadata_uncached(file_path: &Path) -> MediaMetadata {
    let output = hidden_command("ffprobe")
        .args(["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(file_path)
        .stdin(Stdio::null())
        .output();

    let Ok(out) = output else {
        return MediaMetadata::default();
    };
    if !out.status.success() || out.stdout.is_empty() {
        return MediaMetadata::default();
    }

    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return MediaMetadata::default();
    };

    let format_dur = json
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0);

    let streams = json.get("streams").and_then(|s| s.as_array());
    let stream_dur = streams.and_then(|arr| {
        arr.iter().find_map(|s| {
            s.get("duration")
                .and_then(|d| d.as_str())
                .and_then(|st| st.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v > 0.0)
        })
    });

    let duration = format_dur.or(stream_dur).unwrap_or(30.0);
    let video_stream = streams.and_then(|arr| {
        arr.iter()
            .find(|s| s.get("codec_type").and_then(|c| c.as_str()) == Some("video"))
    });

    let width = video_stream
        .and_then(|v| v.get("width"))
        .and_then(|w| w.as_u64())
        .map(|w| w as u32)
        .unwrap_or(1920);
    let height = video_stream
        .and_then(|v| v.get("height"))
        .and_then(|h| h.as_u64())
        .map(|h| h as u32)
        .unwrap_or(1080);
    let fps = video_stream
        .and_then(|v| v.get("r_frame_rate"))
        .and_then(|r| r.as_str())
        .map(parse_frame_rate)
        .unwrap_or(30.0);
    let video_codec = video_stream
        .and_then(|v| v.get("codec_name"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let pix_fmt = video_stream
        .and_then(|v| v.get("pix_fmt"))
        .and_then(|p| p.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    MediaMetadata {
        duration: (duration * 100.0).round() / 100.0,
        width,
        height,
        fps,
        video_codec,
        pix_fmt,
    }
}

pub fn has_audio_stream(file_path: &Path) -> bool {
    let key = file_path.to_string_lossy().to_string();
    let cache = AUDIO_STREAM_CACHE.get_or_init(|| Mutex::new(BoundedCache::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(&key) {
            return hit;
        }
    }

    let has_audio = hidden_command("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "default=nw=1:nk=1",
        ])
        .arg(file_path)
        .stdin(Stdio::null())
        .output()
        .map(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == "audio")
        .unwrap_or(false);

    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, has_audio);
    }
    has_audio
}

pub fn extract_waveform(file_path: &Path) -> Vec<f64> {
    let key = file_path.to_string_lossy().to_string();
    let cache = WAVEFORM_CACHE.get_or_init(|| Mutex::new(BoundedCache::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(&key) {
            return hit;
        }
    }

    let Ok(mut child) = hidden_command("ffmpeg")
        .args(["-v", "quiet", "-i"])
        .arg(file_path)
        .args(["-vn", "-sn", "-dn", "-ac", "1", "-ar", "20", "-f", "f32le", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return Vec::new();
    };

    let mut raw_bytes = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        let mut reader = stdout.take(MAX_WAVEFORM_BYTES as u64);
        let _ = reader.read_to_end(&mut raw_bytes);
    }
    let status = child.wait();
    if !matches!(status, Ok(s) if s.success()) || raw_bytes.len() < 4 {
        return Vec::new();
    }

    let num_samples = raw_bytes.len() / 4;
    let mut vals = Vec::with_capacity(num_samples);
    let mut max_val: f32 = 0.0001;

    for chunk in raw_bytes.chunks_exact(4) {
        let sample = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]).abs();
        if sample.is_finite() {
            if sample > max_val {
                max_val = sample;
            }
            vals.push(sample);
        } else {
            vals.push(0.0);
        }
    }

    let normalized: Vec<f64> = vals
        .into_iter()
        .map(|v| {
            let ratio = (v / max_val) as f64;
            (ratio.powf(0.7) * 100.0).round() / 100.0
        })
        .collect();

    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, normalized.clone());
    }
    normalized
}

pub fn extract_thumbnail(file_path: &Path) -> Option<String> {
    let key = file_path.to_string_lossy().to_string();
    let cache = THUMB_CACHE.get_or_init(|| Mutex::new(BoundedCache::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(&key) {
            return hit;
        }
    }

    let result = hidden_command("ffmpeg")
        .args(["-v", "quiet", "-ss", "1", "-i"])
        .arg(file_path)
        .args([
            "-an",
            "-sn",
            "-dn",
            "-frames:v",
            "1",
            "-q:v",
            "3",
            "-vf",
            "scale=320:-1",
            "-f",
            "image2pipe",
            "-c:v",
            "mjpeg",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success() && !o.stdout.is_empty())
        .map(|o| format!("data:image/jpeg;base64,{}", BASE64.encode(&o.stdout)));

    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, result.clone());
    }
    result
}

pub fn describe_files(file_paths: Vec<String>) -> Vec<MediaFileDescriptor> {
    file_paths
        .into_iter()
        .take(200)
        .filter_map(|p| resolve_allowed_media_file(&p))
        .filter_map(|canonical| {
            let media_type = media_type_from_path(&canonical);
            let size = fs::metadata(&canonical).ok()?.len();
            let duration = if media_type == "video" || media_type == "audio" {
                probe_metadata(&canonical).duration
            } else {
                3.0
            };
            let name = canonical
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "media".to_string());
            let short_id = Uuid::new_v4().simple().to_string();

            Some(MediaFileDescriptor {
                id: format!("media_{}", &short_id[..12]),
                name,
                path: canonical.to_string_lossy().to_string(),
                url: to_media_url(&canonical),
                r#type: media_type.to_string(),
                size,
                duration: if duration > 0.0 {
                    duration
                } else if media_type == "image" {
                    3.0
                } else {
                    30.0
                },
            })
        })
        .collect()
}

fn extract_requested_path(uri: &http::Uri) -> Option<String> {
    let raw = uri.to_string();
    if let Ok(parsed) = url::Url::parse(&raw) {
        for (k, v) in parsed.query_pairs() {
            if k == "path" {
                return Some(v.into_owned());
            }
        }
        let mut p = parsed.path().to_string();
        if let Ok(decoded) = url::form_urlencoded::parse(format!("p={p}").as_bytes())
            .find(|(k, _)| k == "p")
            .map(|(_, v)| v.into_owned())
            .ok_or(())
        {
            p = decoded;
        }
        #[cfg(target_os = "windows")]
        {
            let bytes = p.as_bytes();
            if bytes.len() >= 4 && bytes[0] == b'/' && bytes[2] == b':' && bytes[3] == b'/' {
                p = p[1..].to_string();
            }
        }
        if !p.is_empty() && p != "/" {
            return Some(p);
        }
    }
    None
}

/// Maneja el esquema seguro `media://local/?path=...` con soporte completo para HTTP Range (206) y CORS.
pub fn handle_media_protocol(request: http::Request<Vec<u8>>) -> Response<Vec<u8>> {
    let base_builder = || {
        Response::builder()
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges")
            .header("Cross-Origin-Resource-Policy", "cross-origin")
            .header("Timing-Allow-Origin", "*")
    };

    if request.method() == http::Method::OPTIONS {
        return base_builder()
            .status(StatusCode::NO_CONTENT)
            .body(Vec::new())
            .unwrap();
    }

    let Some(requested) = extract_requested_path(request.uri()) else {
        return base_builder()
            .status(StatusCode::BAD_REQUEST)
            .body(b"Missing media path".to_vec())
            .unwrap();
    };

    let Some(canonical) = resolve_allowed_media_file(&requested) else {
        return base_builder()
            .status(StatusCode::NOT_FOUND)
            .body(b"Forbidden or Not Found".to_vec())
            .unwrap();
    };

    let Ok(mut file) = File::open(&canonical) else {
        return base_builder()
            .status(StatusCode::NOT_FOUND)
            .body(b"Unable to open file".to_vec())
            .unwrap();
    };

    let Ok(meta) = file.metadata() else {
        return base_builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Vec::new())
            .unwrap();
    };
    let file_size = meta.len();
    let mime = mime_type_from_path(&canonical);

    if let Some(range_val) = request.headers().get("range").and_then(|v| v.to_str().ok()) {
        match parse_http_range(range_val, file_size) {
            RangeResult::Unsatisfiable => {
                return base_builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header("Content-Range", format!("bytes */{file_size}"))
                    .body(b"Range Not Satisfiable".to_vec())
                    .unwrap();
            }
            RangeResult::Satisfiable(start, raw_end) => {
                // Limitar cada chunk de streaming para respuesta inmediata y bajo uso de RAM
                let end = raw_end.min(start.saturating_add(MAX_STREAM_CHUNK - 1)).min(file_size - 1);
                let chunk_len = (end - start) + 1;
                if file.seek(SeekFrom::Start(start)).is_err() {
                    return base_builder()
                        .status(StatusCode::INTERNAL_SERVER_ERROR)
                        .body(Vec::new())
                        .unwrap();
                }
                let mut buf = vec![0u8; chunk_len as usize];
                if file.read_exact(&mut buf).is_err() {
                    return base_builder()
                        .status(StatusCode::INTERNAL_SERVER_ERROR)
                        .body(Vec::new())
                        .unwrap();
                }

                return base_builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header("Content-Range", format!("bytes {start}-{end}/{file_size}"))
                    .header("Accept-Ranges", "bytes")
                    .header("Content-Length", chunk_len.to_string())
                    .header("Content-Type", mime)
                    .body(buf)
                    .unwrap();
            }
        }
    }

    // Sin Range: devolver el archivo completo (imágenes, archivos pequeños o audio)
    let mut buf = Vec::with_capacity(file_size.min(16 * 1024 * 1024) as usize);
    if file.read_to_end(&mut buf).is_err() {
        return base_builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Vec::new())
            .unwrap();
    }

    base_builder()
        .status(StatusCode::OK)
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", buf.len().to_string())
        .header("Content-Type", mime)
        .body(buf)
        .unwrap()
}
