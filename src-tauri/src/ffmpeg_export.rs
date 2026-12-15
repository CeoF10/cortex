use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Instant;
use uuid::Uuid;

use crate::effects::{
    build_ffmpeg_filter_chain, build_ffmpeg_filter_chain_timed, clamp_transition_duration,
    compute_filter_params, filter_chain_needs_rgb, is_adjacent, transition_xfade_name,
    ClipTransition,
};
use crate::media::{has_audio_stream, probe_metadata, MediaMetadata};
use crate::security::{
    clean_font_name, color_to_ass, escape_ffmpeg_filter_path, hidden_command,
    resolve_allowed_media_file, sanitize_ass_text,
};

const MAX_TRACKS: usize = 50;
const MAX_CLIPS_PER_TRACK: usize = 2000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuEncoderInfo {
    pub encoder: String,
    pub is_gpu: bool,
    pub name: String,
    pub args: Vec<String>,
    pub hw_decode: Option<String>,
    pub max_parallel_workers: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressPayload {
    pub percent: u32,
    pub fps: f64,
    pub speed: f64,
    pub eta_seconds: Option<u64>,
    pub stage: String,
    pub workers: u32,
    pub hw_decode: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum WordEntry {
    Obj {
        word: String,
        start: Option<f64>,
        #[allow(dead_code)]
        end: Option<f64>,
    },
    Str(String),
}

impl WordEntry {
    fn text(&self) -> &str {
        match self {
            WordEntry::Obj { word, .. } => word,
            WordEntry::Str(s) => s,
        }
    }

    fn start(&self) -> Option<f64> {
        match self {
            WordEntry::Obj { start, .. } => *start,
            WordEntry::Str(_) => None,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportClip {
    pub id: String,
    pub r#type: String,
    pub path: Option<String>,
    pub text: Option<String>,
    pub words: Option<Vec<WordEntry>>,
    pub start: Option<f64>,
    pub duration: Option<f64>,
    pub offset: Option<f64>,
    pub scale: Option<f64>,
    pub pos_x: Option<f64>,
    pub pos_y: Option<f64>,
    pub opacity: Option<f64>,
    pub volume: Option<f64>,
    pub muted: Option<bool>,
    pub speed: Option<f64>,
    pub fade_in: Option<f64>,
    pub fade_out: Option<f64>,
    pub anim_in: Option<String>,
    pub anim_out: Option<String>,
    pub anim_loop: Option<String>,
    pub anim_in_duration: Option<f64>,
    pub anim_out_duration: Option<f64>,
    pub position_x: Option<f64>,
    pub position_y: Option<f64>,
    pub font_size: Option<f64>,
    pub font_family: Option<String>,
    pub color: Option<String>,
    pub highlight_color: Option<String>,
    pub bg_color: Option<String>,
    pub stroke_color: Option<String>,
    pub stroke_width: Option<f64>,
    pub uppercase: Option<bool>,
    pub karaoke: Option<bool>,
    pub is_subtitle: Option<bool>,
    pub filter_id: Option<String>,
    pub filter_intensity: Option<f64>,
    pub brightness: Option<f64>,
    pub contrast: Option<f64>,
    pub saturate: Option<f64>,
    pub hue: Option<f64>,
    pub blur: Option<f64>,
    pub vignette: Option<f64>,
    pub transition: Option<ClipTransition>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTrack {
    pub muted: Option<bool>,
    pub hidden: Option<bool>,
    pub clips: Option<Vec<ExportClip>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub output_path: String,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub fps: Option<f64>,
    pub total_duration: Option<f64>,
    pub quality_preset: Option<String>,
    pub tracks: Option<Vec<ExportTrack>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeClip {
    pub r#type: Option<String>,
    pub path: Option<String>,
    pub start: Option<f64>,
    pub duration: Option<f64>,
    pub offset: Option<f64>,
    pub volume: Option<f64>,
    pub muted: Option<bool>,
    pub speed: Option<f64>,
}

const MAX_TRANSCRIBE_CLIPS: usize = 200;

struct CleanTranscribeClip {
    path: PathBuf,
    start: f64,
    duration: f64,
    offset: f64,
    volume: f64,
    speed: f64,
}

fn build_transcribe_mix_args(clips: &[CleanTranscribeClip], out_wav: &Path) -> Vec<String> {
    let mut inputs: Vec<String> = Vec::new();
    let mut filter_parts: Vec<String> = Vec::new();
    let mut audio_tags: Vec<String> = Vec::new();
    let mut max_end: f64 = 0.0;

    for (idx, clip) in clips.iter().enumerate() {
        let pre_seek = clip.offset > 0.05;
        if pre_seek {
            inputs.push("-ss".to_string());
            inputs.push(format!("{:.3}", clip.offset));
        }
        inputs.push("-i".to_string());
        inputs.push(clip.path.to_string_lossy().to_string());

        let atrim_start = if pre_seek { 0.0 } else { clip.offset };
        let source_dur = (clip.duration * clip.speed).max(0.05);
        let mut af = vec![
            format!("atrim=start={atrim_start:.4}:duration={source_dur:.4}"),
            "asetpts=PTS-STARTPTS".to_string(),
        ];
        let atempo_filters = build_atempo_filters(clip.speed);
        let has_speed = !atempo_filters.is_empty();
        af.extend(atempo_filters);
        if has_speed {
            af.push(format!("atrim=duration={:.4}", clip.duration));
            af.push("asetpts=PTS-STARTPTS".to_string());
        }
        if (clip.volume - 1.0).abs() > 0.001 {
            af.push(format!("volume={:.2}", clip.volume));
        }
        af.push("aformat=sample_rates=16000:channel_layouts=mono".to_string());
        let delay_ms = (clip.start * 1000.0).round() as i64;
        if delay_ms > 0 {
            af.push(format!("adelay={delay_ms}"));
        }

        let tag = format!("ta_{idx}");
        filter_parts.push(format!("[{idx}:a]{}[{tag}]", af.join(",")));
        audio_tags.push(format!("[{tag}]"));
        max_end = max_end.max(clip.start + clip.duration);
    }

    let out_tag = if audio_tags.len() > 1 {
        let tag = "ta_mix".to_string();
        filter_parts.push(format!(
            "{}amix=inputs={}:duration=longest:dropout_transition=0,volume={}[{tag}]",
            audio_tags.join(""),
            audio_tags.len(),
            audio_tags.len()
        ));
        tag
    } else {
        "ta_0".to_string()
    };

    let mut args = vec!["-y".to_string(), "-v".to_string(), "error".to_string()];
    args.extend(inputs);
    args.extend([
        "-filter_complex".to_string(),
        filter_parts.join(";"),
        "-map".to_string(),
        format!("[{out_tag}]"),
        "-vn".to_string(),
        "-sn".to_string(),
        "-dn".to_string(),
        "-acodec".to_string(),
        "pcm_s16le".to_string(),
        "-ar".to_string(),
        "16000".to_string(),
        "-ac".to_string(),
        "1".to_string(),
        "-t".to_string(),
        format!("{:.4}", max_end.max(0.1)),
        out_wav.to_string_lossy().to_string(),
    ]);
    args
}

pub fn render_clips_audio_wav(raw_clips: &[TranscribeClip], out_wav: &Path) -> Result<usize, String> {
    let mut clean: Vec<CleanTranscribeClip> = Vec::new();
    for raw in raw_clips.iter().take(MAX_TRANSCRIBE_CLIPS) {
        if raw.muted.unwrap_or(false) {
            continue;
        }
        let volume = finite(raw.volume).unwrap_or(1.0).clamp(0.0, 5.0);
        if volume <= 0.005 {
            continue;
        }
        let Some(ref p_str) = raw.path else {
            continue;
        };
        let Some(canonical) = resolve_allowed_media_file(p_str) else {
            continue;
        };
        let clip_type = raw.r#type.as_deref().unwrap_or("audio");
        if clip_type == "video" && !has_audio_stream(&canonical) {
            continue;
        }
        if clip_type != "audio" && clip_type != "video" {
            continue;
        }
        clean.push(CleanTranscribeClip {
            path: canonical,
            start: finite(raw.start).unwrap_or(0.0).max(0.0),
            duration: finite(raw.duration).unwrap_or(0.05).max(0.05),
            offset: finite(raw.offset).unwrap_or(0.0).max(0.0),
            volume,
            speed: finite(raw.speed).unwrap_or(1.0).clamp(0.25, 8.0),
        });
    }

    if clean.is_empty() {
        return Err("La pista seleccionada no contiene clips con audio activo.".to_string());
    }

    let args = build_transcribe_mix_args(&clean, out_wav);
    let output = hidden_command("ffmpeg")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "FFmpeg no está instalado o no se encuentra en el PATH del sistema.".to_string()
            } else {
                format!("No se pudo ejecutar FFmpeg para mezclar el audio de la pista: {e}")
            }
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.lines().last().unwrap_or("").trim();
        return Err(if detail.is_empty() {
            "No se pudo combinar el audio de la pista seleccionada.".to_string()
        } else {
            format!("No se pudo combinar el audio de la pista: {detail}")
        });
    }

    Ok(clean.len())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub status: String,
    pub output_path: String,
}

pub struct ActiveExportState {
    pub children: Mutex<Vec<Child>>,
    pub cancelled: AtomicBool,
}

impl ActiveExportState {
    pub fn new() -> Self {
        Self {
            children: Mutex::new(Vec::new()),
            cancelled: AtomicBool::new(false),
        }
    }

    fn register_child(&self, child: Child) -> usize {
        let mut guard = self.children.lock().unwrap_or_else(|e| e.into_inner());
        let id = child.id() as usize;
        guard.push(child);
        id
    }

    fn take_child_by_pid(&self, pid: u32) -> Option<Child> {
        let mut guard = self.children.lock().unwrap_or_else(|e| e.into_inner());
        let pos = guard.iter().position(|c| c.id() == pid)?;
        Some(guard.swap_remove(pos))
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.children.lock() {
            for mut c in guard.drain(..) {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
}

static GPU_INFO_CACHE: OnceLock<GpuEncoderInfo> = OnceLock::new();

fn probe_encoder_works(encoder: &str) -> bool {
    hidden_command("ffmpeg")
        .args([
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:d=0.04",
            "-c:v",
            encoder,
            "-f",
            "null",
            "-",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn probe_cuda_hwdecode_works() -> bool {
    let hwaccels = hidden_command("ffmpeg")
        .args(["-hide_banner", "-hwaccels"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    if !hwaccels.lines().any(|l| l.trim() == "cuda") {
        return false;
    }

    let tmp = std::env::temp_dir().join(format!("cortex_nvdec_probe_{}.mp4", Uuid::new_v4().simple()));
    let encoded = hidden_command("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:r=30:d=0.07",
            "-c:v",
            "h264_nvenc",
            "-pix_fmt",
            "yuv420p",
        ])
        .arg(&tmp)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !encoded {
        let _ = fs::remove_file(&tmp);
        return false;
    }
    let decoded = hidden_command("ffmpeg")
        .args(["-y", "-v", "error", "-hwaccel", "cuda", "-i"])
        .arg(&tmp)
        .args(["-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    let _ = fs::remove_file(&tmp);
    decoded
}

fn probe_parallel_nvenc_workers() -> u32 {
    let mut children = Vec::new();
    for _ in 0..3 {
        let spawn = hidden_command("ffmpeg")
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:r=30:d=0.25",
                "-c:v",
                "h264_nvenc",
                "-preset",
                "p2",
                "-f",
                "null",
                "-",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        if let Ok(c) = spawn {
            children.push(c);
        }
    }
    let ok_count = children
        .into_iter()
        .filter(|_| true)
        .filter_map(|mut c| c.wait().ok())
        .filter(|s| s.success())
        .count();
    (ok_count as u32).clamp(1, 3)
}

pub fn build_encoder_args(encoder: &str, quality_preset: Option<&str>) -> Vec<String> {
    let mode = quality_preset.unwrap_or("balanced");
    let raw: &[&str] = match (encoder, mode) {
        ("h264_nvenc", "fast") => &[
            "-c:v", "h264_nvenc", "-preset", "p1", "-rc", "vbr", "-cq", "21",
            "-profile:v", "high", "-b:v", "0",
        ],
        ("h264_nvenc", "high") => &[
            "-c:v", "h264_nvenc", "-preset", "p6", "-rc", "vbr", "-cq", "17",
            "-spatial-aq", "1", "-temporal-aq", "1", "-rc-lookahead", "16",
            "-profile:v", "high", "-b:v", "0",
        ],
        ("h264_nvenc", _) => &[
            "-c:v", "h264_nvenc", "-preset", "p3", "-rc", "vbr", "-cq", "19",
            "-profile:v", "high", "-b:v", "0",
        ],
        ("h264_videotoolbox", "fast") => &["-c:v", "h264_videotoolbox", "-q:v", "58", "-profile:v", "high"],
        ("h264_videotoolbox", "high") => &["-c:v", "h264_videotoolbox", "-q:v", "75", "-profile:v", "high"],
        ("h264_videotoolbox", _) => &["-c:v", "h264_videotoolbox", "-q:v", "65", "-profile:v", "high"],
        ("h264_qsv", "fast") => &["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "22"],
        ("h264_qsv", "high") => &["-c:v", "h264_qsv", "-preset", "medium", "-global_quality", "18"],
        ("h264_qsv", _) => &["-c:v", "h264_qsv", "-preset", "faster", "-global_quality", "20"],
        ("h264_amf", "fast") => &[
            "-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "21", "-qp_p", "21",
        ],
        ("h264_amf", "high") => &[
            "-c:v", "h264_amf", "-quality", "quality", "-rc", "cqp", "-qp_i", "17", "-qp_p", "17",
        ],
        ("h264_amf", _) => &[
            "-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp", "-qp_i", "19", "-qp_p", "19",
        ],
        (_, "fast") => &["-c:v", "libx264", "-preset", "ultrafast", "-crf", "21", "-threads", "0"],
        (_, "high") => &["-c:v", "libx264", "-preset", "medium", "-crf", "17", "-threads", "0"],
        _ => &["-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-threads", "0"],
    };
    raw.iter().map(|s| s.to_string()).collect()
}

pub fn detect_gpu_encoder() -> GpuEncoderInfo {
    GPU_INFO_CACHE
        .get_or_init(|| {
            let encoders_out = hidden_command("ffmpeg")
                .args(["-hide_banner", "-encoders"])
                .stdin(Stdio::null())
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
                .unwrap_or_default();

            if encoders_out.contains("h264_nvenc") && probe_encoder_works("h264_nvenc") {
                let hw_decode = if probe_cuda_hwdecode_works() {
                    Some("cuda".to_string())
                } else {
                    None
                };
                let workers = probe_parallel_nvenc_workers();
                let label = if hw_decode.is_some() {
                    format!("NVIDIA NVENC + NVDEC ({workers}× GPU)")
                } else {
                    format!("NVIDIA NVENC ({workers}× GPU)")
                };
                return GpuEncoderInfo {
                    encoder: "h264_nvenc".to_string(),
                    is_gpu: true,
                    name: label,
                    args: build_encoder_args("h264_nvenc", Some("balanced")),
                    hw_decode,
                    max_parallel_workers: workers,
                };
            }

            if encoders_out.contains("h264_videotoolbox") && probe_encoder_works("h264_videotoolbox") {
                return GpuEncoderInfo {
                    encoder: "h264_videotoolbox".to_string(),
                    is_gpu: true,
                    name: "Apple VideoToolbox (GPU Hardware)".to_string(),
                    args: build_encoder_args("h264_videotoolbox", Some("balanced")),
                    hw_decode: None,
                    max_parallel_workers: 2,
                };
            }

            if encoders_out.contains("h264_qsv") && probe_encoder_works("h264_qsv") {
                return GpuEncoderInfo {
                    encoder: "h264_qsv".to_string(),
                    is_gpu: true,
                    name: "Intel QuickSync (GPU Hardware)".to_string(),
                    args: build_encoder_args("h264_qsv", Some("balanced")),
                    hw_decode: None,
                    max_parallel_workers: 2,
                };
            }

            if encoders_out.contains("h264_amf") && probe_encoder_works("h264_amf") {
                return GpuEncoderInfo {
                    encoder: "h264_amf".to_string(),
                    is_gpu: true,
                    name: "AMD AMF (GPU Hardware)".to_string(),
                    args: build_encoder_args("h264_amf", Some("balanced")),
                    hw_decode: None,
                    max_parallel_workers: 2,
                };
            }

            GpuEncoderInfo {
                encoder: "libx264".to_string(),
                is_gpu: false,
                name: "CPU Multithread (libx264)".to_string(),
                args: build_encoder_args("libx264", Some("balanced")),
                hw_decode: None,
                max_parallel_workers: 1,
            }
        })
        .clone()
}

fn finite(v: Option<f64>) -> Option<f64> {
    v.filter(|n| n.is_finite())
}

fn safe_anim(s: Option<&str>) -> String {
    match s.unwrap_or("none") {
        "fade" | "rise_fade" | "zoom_in" | "zoom_out" | "zoom_blur" | "bounce" | "elastic_pop"
        | "drop_bounce" | "slide_right" | "slide_left" | "slide_up" | "slide_down"
        | "whip_right" | "whip_left" | "diagonal_tl" | "diagonal_br" | "spin" | "flip_in"
        | "swing_in" | "shake" | "flash" => s.unwrap().to_string(),
        _ => "none".to_string(),
    }
}

fn safe_anim_loop(s: Option<&str>) -> String {
    match s.unwrap_or("none") {
        "ken_burns_in" | "ken_burns_out" | "pan_left" | "pan_right" | "float_gentle"
        | "pulse_beat" | "rock_swing" | "handheld" => s.unwrap().to_string(),
        _ => "none".to_string(),
    }
}

fn format_ass_time(seconds: f64) -> String {
    let safe_sec = if seconds.is_finite() {
        seconds.max(0.0)
    } else {
        0.0
    };
    let total_cs = (safe_sec * 100.0).floor() as u64;
    let cs = total_cs % 100;
    let total_s = total_cs / 100;
    let s = total_s % 60;
    let m = (total_s / 60) % 60;
    let h = total_s / 3600;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

#[derive(Clone)]
struct CleanClip {
    id: String,
    clip_type: String,
    path: Option<PathBuf>,
    text: String,
    words: Vec<WordEntry>,
    start: f64,
    duration: f64,
    offset: f64,
    scale: f64,
    pos_x: f64,
    pos_y: f64,
    opacity: f64,
    volume: f64,
    muted: bool,
    speed: f64,
    fade_in: f64,
    fade_out: f64,
    anim_in: String,
    anim_out: String,
    anim_loop: String,
    anim_in_duration: f64,
    anim_out_duration: f64,
    position_x: f64,
    position_y: f64,
    font_size: f64,
    font_family: Option<String>,
    color: Option<String>,
    highlight_color: Option<String>,
    bg_color: Option<String>,
    stroke_color: Option<String>,
    stroke_width: f64,
    uppercase: bool,
    karaoke: Option<bool>,
    is_subtitle: bool,
    filter_id: Option<String>,
    filter_intensity: Option<f64>,
    brightness: Option<f64>,
    contrast: Option<f64>,
    saturate: Option<f64>,
    hue: Option<f64>,
    blur: Option<f64>,
    vignette: Option<f64>,
    transition: Option<ClipTransition>,
    track_index: usize,
    is_video_audio: bool,
}

fn sanitize_clip(c: ExportClip, track_index: usize) -> CleanClip {
    let safe_path = c.path.as_deref().and_then(resolve_allowed_media_file);
    CleanClip {
        id: c.id,
        clip_type: c.r#type,
        path: safe_path,
        text: c.text.unwrap_or_default(),
        words: c.words.unwrap_or_default(),
        start: finite(c.start).unwrap_or(0.0).max(0.0),
        duration: finite(c.duration).unwrap_or(0.05).max(0.05),
        offset: finite(c.offset).unwrap_or(0.0).max(0.0),
        scale: finite(c.scale).unwrap_or(1.0).clamp(0.01, 20.0),
        pos_x: finite(c.pos_x).unwrap_or(0.0),
        pos_y: finite(c.pos_y).unwrap_or(0.0),
        opacity: finite(c.opacity).unwrap_or(1.0).clamp(0.0, 1.0),
        volume: finite(c.volume).unwrap_or(1.0).clamp(0.0, 5.0),
        muted: c.muted.unwrap_or(false),
        speed: finite(c.speed).unwrap_or(1.0).clamp(0.25, 8.0),
        fade_in: finite(c.fade_in).unwrap_or(0.0).max(0.0),
        fade_out: finite(c.fade_out).unwrap_or(0.0).max(0.0),
        anim_in: safe_anim(c.anim_in.as_deref()),
        anim_out: safe_anim(c.anim_out.as_deref()),
        anim_loop: safe_anim_loop(c.anim_loop.as_deref()),
        anim_in_duration: finite(c.anim_in_duration).unwrap_or(0.6).max(0.05),
        anim_out_duration: finite(c.anim_out_duration).unwrap_or(0.6).max(0.05),
        position_x: finite(c.position_x).unwrap_or(50.0).clamp(5.0, 95.0),
        position_y: finite(c.position_y).unwrap_or(87.0).clamp(5.0, 95.0),
        font_size: finite(c.font_size).unwrap_or(42.0),
        font_family: c.font_family,
        color: c.color,
        highlight_color: c.highlight_color,
        bg_color: c.bg_color,
        stroke_color: c.stroke_color,
        stroke_width: finite(c.stroke_width).unwrap_or(4.0),
        uppercase: c.uppercase.unwrap_or(false),
        karaoke: c.karaoke,
        is_subtitle: c.is_subtitle.unwrap_or(false),
        filter_id: c.filter_id,
        filter_intensity: finite(c.filter_intensity),
        brightness: finite(c.brightness),
        contrast: finite(c.contrast),
        saturate: finite(c.saturate),
        hue: finite(c.hue),
        blur: finite(c.blur),
        vignette: finite(c.vignette),
        transition: c.transition,
        track_index,
        is_video_audio: false,
    }
}

struct OverlayConfig {
    static_filters: Vec<String>,
    temporal_filters: Vec<String>,
    needs_alpha: bool,
    x_expr: String,
    y_expr: String,
    start: f64,
    end: f64,
}

fn build_atempo_filters(speed: f64) -> Vec<String> {
    let mut rem = speed.clamp(0.25, 8.0);
    let mut filters = Vec::new();
    if (rem - 1.0).abs() <= 0.001 {
        return filters;
    }
    while rem > 2.0 + 1e-6 {
        filters.push("atempo=2.0".to_string());
        rem /= 2.0;
    }
    while rem < 0.5 - 1e-6 {
        filters.push("atempo=0.5".to_string());
        rem /= 0.5;
    }
    if (rem - 1.0).abs() > 0.001 {
        filters.push(format!("atempo={rem:.6}"));
    }
    filters
}

fn build_video_time_filters(
    clip_type: &str,
    trim_start: f64,
    duration: f64,
    speed: f64,
    fps: u32,
) -> Vec<String> {
    let safe_speed = speed.clamp(0.25, 8.0);
    let has_speed = (safe_speed - 1.0).abs() > 0.001;
    let mut f = Vec::new();
    if clip_type == "video" {
        let source_dur = (duration * safe_speed).max(0.05);
        f.push(format!("trim=start={trim_start:.4}:duration={source_dur:.4}"));
        if has_speed {
            f.push(format!("setpts=(PTS-STARTPTS)/{safe_speed:.6}"));
            f.push(format!("fps={fps}"));
            f.push(format!("trim=duration={duration:.4}"));
            f.push("setpts=PTS-STARTPTS".to_string());
        } else {
            f.push("setpts=PTS-STARTPTS".to_string());
            f.push(format!("fps={fps}"));
        }
    } else {
        f.push(format!("trim=duration={duration:.4}"));
        f.push("setpts=PTS-STARTPTS".to_string());
        f.push(format!("fps={fps}"));
    }
    f
}

fn build_scale_filters(clip: &CleanClip, eff_scale: f64, width: u32, height: u32) -> Vec<String> {
    let can_precrop = eff_scale > 1.05
        && clip.pos_x.abs() < 0.001
        && clip.pos_y.abs() < 0.001
        && clip.anim_in == "none"
        && clip.anim_out == "none"
        && clip.anim_loop == "none"
        && clip.vignette.unwrap_or(0.0) <= 0.001;

    if can_precrop {
        // Recortar la ventana visible antes de escalar evita buffers gigantes en zooms altos (300%–1000%)
        return vec![
            format!(
                "crop=w='max(2,trunc(min(iw,{width}/({eff_scale:.6}*min({width}/iw,{height}/ih)))/2)*2)':h='max(2,trunc(min(ih,{height}/({eff_scale:.6}*min({width}/iw,{height}/ih)))/2)*2)':x='(iw-ow)/2':y='(ih-oh)/2'"
            ),
            format!("scale={width}:{height}:force_original_aspect_ratio=decrease"),
        ];
    }

    if (eff_scale - 1.0).abs() < 0.0001 {
        vec![format!("scale={width}:{height}:force_original_aspect_ratio=decrease")]
    } else {
        let target_w = ((width as f64 * eff_scale) / 2.0).round().max(1.0) as u32 * 2;
        let target_h = ((height as f64 * eff_scale) / 2.0).round().max(1.0) as u32 * 2;
        vec![format!(
            "scale={target_w}:{target_h}:force_original_aspect_ratio=decrease"
        )]
    }
}

fn build_visual_overlay_config(clip: &CleanClip, width: u32, height: u32, relative: bool) -> OverlayConfig {
    let start = if relative { 0.0 } else { clip.start };
    let dur = clip.duration;
    let end = start + dur;
    let in_dur = clip.anim_in_duration.min(dur / 2.0).max(0.05);
    let out_dur = clip.anim_out_duration.min(dur / 2.0).max(0.05);

    let in_alpha = matches!(
        clip.anim_in.as_str(),
        "fade" | "rise_fade" | "zoom_in" | "zoom_out" | "zoom_blur" | "bounce" | "elastic_pop"
            | "drop_bounce" | "spin" | "flip_in" | "swing_in" | "flash"
    );
    let out_alpha = matches!(
        clip.anim_out.as_str(),
        "fade" | "rise_fade" | "zoom_in" | "zoom_out" | "zoom_blur" | "bounce" | "elastic_pop"
            | "drop_bounce" | "spin" | "flip_in" | "swing_in" | "flash"
    );

    let mut static_filters = Vec::new();
    let mut temporal_filters = Vec::new();
    let needs_alpha = clip.opacity < 0.999 || in_alpha || out_alpha;
    if clip.opacity < 0.999 {
        static_filters.push(format!("colorchannelmixer=aa={:.2}", clip.opacity));
    }
    if in_alpha {
        temporal_filters.push(format!("fade=t=in:st=0:d={in_dur:.3}:alpha=1"));
    }
    if out_alpha {
        let fade_out_start = (dur - out_dur).max(0.0);
        temporal_filters.push(format!(
            "fade=t=out:st={fade_out_start:.3}:d={out_dur:.3}:alpha=1"
        ));
    }

    let mut x_expr = format!("(W-w)/2+({}*{}/100)", clip.pos_x, width);
    let mut y_expr = format!("(H-h)/2+({}*{}/100)", clip.pos_y, height);

    let in_prog = format!("min(1,max(0,(t-{start:.3})/{in_dur:.3}))");
    let in_factor = format!("(1-{in_prog})*(1-{in_prog})*(1-{in_prog})");

    let out_prog = format!("min(1,max(0,({end:.3}-t)/{out_dur:.3}))");
    let out_factor = format!("(1-{out_prog})*(1-{out_prog})*(1-{out_prog})");

    match clip.anim_in.as_str() {
        "slide_up" => y_expr.push_str(&format!("+({in_factor}*H)")),
        "rise_fade" => y_expr.push_str(&format!("+({in_factor}*H*0.12)")),
        "slide_down" | "drop_bounce" => y_expr.push_str(&format!("-({in_factor}*H*0.9)")),
        "slide_left" | "whip_left" => x_expr.push_str(&format!("+({in_factor}*W)")),
        "slide_right" | "whip_right" => x_expr.push_str(&format!("-({in_factor}*W)")),
        "diagonal_tl" => {
            x_expr.push_str(&format!("-({in_factor}*W*0.65)"));
            y_expr.push_str(&format!("-({in_factor}*H*0.65)"));
        }
        "diagonal_br" => {
            x_expr.push_str(&format!("+({in_factor}*W*0.65)"));
            y_expr.push_str(&format!("+({in_factor}*H*0.65)"));
        }
        "shake" => {
            x_expr.push_str(&format!("+sin({in_prog}*44)*(1-{in_prog})*28"));
            y_expr.push_str(&format!("+cos({in_prog}*57)*(1-{in_prog})*15"));
        }
        _ => {}
    }
    match clip.anim_out.as_str() {
        "slide_up" => y_expr.push_str(&format!("-({out_factor}*H)")),
        "rise_fade" => y_expr.push_str(&format!("-({out_factor}*H*0.12)")),
        "slide_down" | "drop_bounce" => y_expr.push_str(&format!("+({out_factor}*H*0.9)")),
        "slide_left" | "whip_left" => x_expr.push_str(&format!("-({out_factor}*W)")),
        "slide_right" | "whip_right" => x_expr.push_str(&format!("+({out_factor}*W)")),
        "diagonal_tl" => {
            x_expr.push_str(&format!("-({out_factor}*W*0.65)"));
            y_expr.push_str(&format!("-({out_factor}*H*0.65)"));
        }
        "diagonal_br" => {
            x_expr.push_str(&format!("+({out_factor}*W*0.65)"));
            y_expr.push_str(&format!("+({out_factor}*H*0.65)"));
        }
        "shake" => {
            x_expr.push_str(&format!("+sin({out_prog}*44)*(1-{out_prog})*28"));
            y_expr.push_str(&format!("+cos({out_prog}*57)*(1-{out_prog})*15"));
        }
        _ => {}
    }

    // Movimiento continuo (paneo, flotación, cámara en mano)
    let rel_t = format!("max(0,t-{start:.3})");
    let loop_prog = format!("min(1,max(0,{rel_t}/{dur:.3}))");
    match clip.anim_loop.as_str() {
        "pan_left" => x_expr.push_str(&format!("+W*(0.06-0.12*{loop_prog})")),
        "pan_right" => x_expr.push_str(&format!("+W*(-0.06+0.12*{loop_prog})")),
        "float_gentle" => {
            x_expr.push_str(&format!("+cos({rel_t}*1.4)*W*0.008"));
            y_expr.push_str(&format!("+sin({rel_t}*2.4)*H*0.018"));
        }
        "handheld" => {
            x_expr.push_str(&format!("+(sin({rel_t}*1.9)*0.6+sin({rel_t}*4.3)*0.4)*W*0.012"));
            y_expr.push_str(&format!("+(cos({rel_t}*1.5)*0.6+sin({rel_t}*3.7)*0.4)*H*0.012"));
        }
        _ => {}
    }

    OverlayConfig {
        static_filters,
        temporal_filters,
        needs_alpha,
        x_expr,
        y_expr,
        start,
        end,
    }
}

fn build_ass_content(text_clips: &[CleanClip], width: u32, height: u32) -> String {
    let scale_factor = height as f64 / 1080.0;
    let mut styles_section = String::new();
    let mut style_map: HashMap<String, String> = HashMap::new();
    let mut events_section = String::new();

    for t in text_clips {
        let font_name = clean_font_name(t.font_family.as_deref());
        let font_size = (t.font_size * scale_factor).round().clamp(8.0, 300.0) as i32;
        let base_color = color_to_ass(t.color.as_deref().or(Some("#FFFFFF")), 0);
        let stroke_color = color_to_ass(t.stroke_color.as_deref().or(Some("#000000")), 0);
        let stroke_w = (t.stroke_width * scale_factor).clamp(0.0, 40.0);
        let has_box = matches!(t.bg_color.as_deref(), Some(b) if !b.is_empty() && b != "transparent");
        let back_color = if has_box {
            color_to_ass(t.bg_color.as_deref(), 64)
        } else {
            "&H80000000".to_string()
        };
        let border_style = if has_box { 3 } else { 1 };
        let outline_val = if has_box {
            (12.0 * scale_factor).round()
        } else {
            stroke_w
        };
        let shadow_val = if has_box {
            0.0
        } else {
            (1.5 * scale_factor).round()
        };

        let style_spec = format!(
            "{font_name},{font_size},{base_color},&H000000FF,{stroke_color},{back_color},-1,0,0,0,100,100,0,0,{border_style},{outline_val},{shadow_val},5,0,0,0,1"
        );
        let style_name = if let Some(existing) = style_map.get(&style_spec) {
            existing.clone()
        } else {
            let name = format!("SubStyle_{}", style_map.len());
            styles_section.push_str(&format!("Style: {name},{style_spec}\n"));
            style_map.insert(style_spec, name.clone());
            name
        };

        let pos_x = (width as f64 * (t.position_x / 100.0)).round() as i32;
        let pos_y = (height as f64 * (t.position_y / 100.0)).round() as i32;

        let raw_words: Vec<String> = if !t.words.is_empty() {
            t.words
                .iter()
                .map(|w| sanitize_ass_text(w.text(), false))
                .collect()
        } else {
            sanitize_ass_text(&t.text, false)
                .split_whitespace()
                .map(|s| s.to_string())
                .collect()
        };

        let words: Vec<String> = if t.uppercase {
            raw_words.into_iter().map(|w| w.to_uppercase()).collect()
        } else {
            raw_words
        };

        let use_karaoke = t.karaoke.unwrap_or(t.is_subtitle) && !words.is_empty();
        let in_dur = (t.duration / 2.0).min(t.anim_in_duration);
        let out_dur = (t.duration / 2.0).min(t.anim_out_duration);

        if use_karaoke {
            let active_color = color_to_ass(t.highlight_color.as_deref().or(Some("#00E5FF")), 0);
            let clip_start = t.start;
            let clip_end = t.start + t.duration;

            for i in 0..words.len() {
                let (w_start, w_end) = if t.words.len() == words.len() {
                    let ws = if i == 0 {
                        clip_start
                    } else {
                        t.words[i].start().unwrap_or(clip_start).max(clip_start)
                    };
                    let we = if i == words.len() - 1 {
                        clip_end
                    } else {
                        t.words[i + 1]
                            .start()
                            .unwrap_or(clip_end)
                            .min(clip_end)
                            .max(ws + 0.05)
                    };
                    (ws, we)
                } else {
                    let step = t.duration / words.len() as f64;
                    (clip_start + i as f64 * step, clip_start + (i + 1) as f64 * step)
                };

                let word_dur = (w_end - w_start).max(0.05);
                let mut pos_tag = format!("{{\\an5\\pos({pos_x},{pos_y})}}");

                if i == 0 && t.anim_in != "none" {
                    let in_ms = (word_dur.min(in_dur) * 1000.0).round() as i64;
                    let half_ms = ((in_ms as f64) * 0.6).round() as i64;
                    pos_tag = match t.anim_in.as_str() {
                        "fade" => format!("{{\\an5\\pos({pos_x},{pos_y})\\fad({in_ms},0)}}"),
                        "bounce" | "elastic_pop" | "zoom_in" => format!(
                            "{{\\an5\\pos({pos_x},{pos_y})\\t(0,{in_ms},\\fscx100\\fscy100)\\fscx35\\fscy35\\fad({half_ms},0)}}"
                        ),
                        "zoom_out" | "zoom_blur" => format!(
                            "{{\\an5\\pos({pos_x},{pos_y})\\t(0,{in_ms},\\fscx100\\fscy100)\\fscx175\\fscy175\\fad({half_ms},0)}}"
                        ),
                        "slide_up" | "rise_fade" => format!(
                            "{{\\an5\\move({pos_x},{},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                            pos_y + 100
                        ),
                        "slide_down" | "drop_bounce" => format!(
                            "{{\\an5\\move({pos_x},{},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                            pos_y - 110
                        ),
                        "slide_left" | "whip_left" => format!(
                            "{{\\an5\\move({},{pos_y},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                            pos_x + 160
                        ),
                        "slide_right" | "whip_right" => format!(
                            "{{\\an5\\move({},{pos_y},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                            pos_x - 160
                        ),
                        "diagonal_tl" => format!(
                            "{{\\an5\\move({},{},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                            pos_x - 140,
                            pos_y - 100
                        ),
                        "diagonal_br" => format!(
                            "{{\\an5\\move({},{},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                            pos_x + 140,
                            pos_y + 100
                        ),
                        "spin" | "flip_in" | "swing_in" => format!(
                            "{{\\an5\\pos({pos_x},{pos_y})\\t(0,{in_ms},\\frz0\\fscx100\\fscy100)\\frz-180\\fscx35\\fscy35\\fad({in_ms},0)}}"
                        ),
                        "flash" => format!(
                            "{{\\an5\\pos({pos_x},{pos_y})\\fad({},0)}}",
                            ((in_ms as f64) * 0.5).round() as i64
                        ),
                        _ => pos_tag,
                    };
                } else if i == words.len() - 1 && t.anim_out != "none" {
                    let out_ms = (word_dur.min(out_dur) * 1000.0).round() as i64;
                    let end_ms = (word_dur * 1000.0).round() as i64;
                    let start_out_ms = ((word_dur - word_dur.min(out_dur)).max(0.0) * 1000.0).round() as i64;
                    pos_tag = match t.anim_out.as_str() {
                        "fade" | "flash" => format!("{{\\an5\\pos({pos_x},{pos_y})\\fad(0,{out_ms})}}"),
                        "zoom_in" | "zoom_blur" => format!(
                            "{{\\an5\\pos({pos_x},{pos_y})\\t({start_out_ms},{end_ms},\\fscx160\\fscy160)\\fad(0,{out_ms})}}"
                        ),
                        "zoom_out" | "bounce" | "elastic_pop" => format!(
                            "{{\\an5\\pos({pos_x},{pos_y})\\t({start_out_ms},{end_ms},\\fscx30\\fscy30)\\fad(0,{out_ms})}}"
                        ),
                        "slide_up" | "rise_fade" => format!(
                            "{{\\an5\\move({pos_x},{pos_y},{pos_x},{},{start_out_ms},{end_ms})\\fad(0,{out_ms})}}",
                            pos_y - 100
                        ),
                        "slide_down" | "drop_bounce" => format!(
                            "{{\\an5\\move({pos_x},{pos_y},{pos_x},{},{start_out_ms},{end_ms})\\fad(0,{out_ms})}}",
                            pos_y + 100
                        ),
                        "slide_left" | "whip_left" => format!(
                            "{{\\an5\\move({pos_x},{pos_y},{},{pos_y},{start_out_ms},{end_ms})\\fad(0,{out_ms})}}",
                            pos_x - 160
                        ),
                        "slide_right" | "whip_right" => format!(
                            "{{\\an5\\move({pos_x},{pos_y},{},{pos_y},{start_out_ms},{end_ms})\\fad(0,{out_ms})}}",
                            pos_x + 160
                        ),
                        _ => pos_tag,
                    };
                }

                let line: Vec<String> = words
                    .iter()
                    .enumerate()
                    .map(|(w_idx, w)| {
                        if w_idx == i {
                            format!("{{\\c{active_color}\\blur4}}{w}{{\\c{base_color}\\blur0}}")
                        } else {
                            w.clone()
                        }
                    })
                    .collect();

                events_section.push_str(&format!(
                    "Dialogue: 0,{},{},{style_name},,0,0,0,,{}{}\n",
                    format_ass_time(w_start),
                    format_ass_time(w_end),
                    pos_tag,
                    line.join(" ")
                ));
            }
        } else {
            let in_ms = (in_dur * 1000.0).round() as i64;
            let out_ms = (out_dur * 1000.0).round() as i64;
            let half_ms = ((in_ms as f64) * 0.6).round() as i64;
            let tag = match (t.anim_in.as_str(), t.anim_out.as_str()) {
                ("fade", "fade") => format!("{{\\an5\\pos({pos_x},{pos_y})\\fad({in_ms},{out_ms})}}"),
                ("fade" | "flash", _) => format!("{{\\an5\\pos({pos_x},{pos_y})\\fad({in_ms},0)}}"),
                (_, "fade" | "flash") => format!("{{\\an5\\pos({pos_x},{pos_y})\\fad(0,{out_ms})}}"),
                ("slide_up" | "rise_fade", _) => format!(
                    "{{\\an5\\move({pos_x},{},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                    pos_y + 100
                ),
                ("slide_down" | "drop_bounce", _) => format!(
                    "{{\\an5\\move({pos_x},{},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                    pos_y - 110
                ),
                ("slide_left" | "whip_left", _) => format!(
                    "{{\\an5\\move({},{pos_y},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                    pos_x + 160
                ),
                ("slide_right" | "whip_right", _) => format!(
                    "{{\\an5\\move({},{pos_y},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                    pos_x - 160
                ),
                ("diagonal_tl", _) => format!(
                    "{{\\an5\\move({},{},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                    pos_x - 140,
                    pos_y - 100
                ),
                ("diagonal_br", _) => format!(
                    "{{\\an5\\move({},{},{pos_x},{pos_y},0,{in_ms})\\fad({in_ms},0)}}",
                    pos_x + 140,
                    pos_y + 100
                ),
                ("bounce" | "elastic_pop" | "zoom_in", _) => format!(
                    "{{\\an5\\pos({pos_x},{pos_y})\\t(0,{in_ms},\\fscx100\\fscy100)\\fscx35\\fscy35\\fad({half_ms},0)}}"
                ),
                ("zoom_out" | "zoom_blur", _) => format!(
                    "{{\\an5\\pos({pos_x},{pos_y})\\t(0,{in_ms},\\fscx100\\fscy100)\\fscx175\\fscy175\\fad({half_ms},0)}}"
                ),
                ("spin" | "flip_in" | "swing_in", _) => format!(
                    "{{\\an5\\pos({pos_x},{pos_y})\\t(0,{in_ms},\\frz0\\fscx100\\fscy100)\\frz-180\\fscx35\\fscy35\\fad({in_ms},0)}}"
                ),
                _ => format!("{{\\an5\\pos({pos_x},{pos_y})}}"),
            };

            let display = if t.uppercase {
                t.text.to_uppercase()
            } else {
                t.text.clone()
            };
            let clean_text = sanitize_ass_text(&display, true);
            events_section.push_str(&format!(
                "Dialogue: 0,{},{},{style_name},,0,0,0,,{tag}{clean_text}\n",
                format_ass_time(t.start),
                format_ass_time(t.start + t.duration)
            ));
        }
    }

    format!(
        "[Script Info]\nTitle: Cortex Export\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n{styles_section}\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n{events_section}"
    )
}

fn write_temp_ass(content: &str) -> Result<PathBuf, String> {
    let temp_path = std::env::temp_dir().join(format!("cortex_subs_{}.ass", Uuid::new_v4().simple()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts
        .open(&temp_path)
        .map_err(|e| format!("No se pudo crear el archivo temporal de subtítulos: {e}"))?;
    f.write_all(content.as_bytes())
        .map_err(|e| format!("No se pudo escribir los subtítulos temporales: {e}"))?;
    Ok(temp_path)
}

fn parse_ffmpeg_time(line: &str) -> Option<f64> {
    let idx = line.find("time=")?;
    let rest = &line[idx + 5..];
    let token = rest.split_whitespace().next()?;
    let parts: Vec<&str> = token.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let h = parts[0].parse::<f64>().ok()?;
    let m = parts[1].parse::<f64>().ok()?;
    let s = parts[2].parse::<f64>().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

fn parse_ffmpeg_metric(line: &str, key: &str) -> Option<f64> {
    let idx = line.find(key)?;
    let rest = line[idx + key.len()..].trim_start();
    let token = rest.split_whitespace().next()?;
    token
        .trim_end_matches('x')
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v >= 0.0)
}

fn can_use_cuda_decode(meta: &MediaMetadata) -> bool {
    matches!(meta.video_codec.as_str(), "h264" | "hevc" | "vp9" | "av1")
        && matches!(meta.pix_fmt.as_str(), "yuv420p" | "nv12" | "yuvj420p")
}

fn host_cpu_threads() -> usize {
    thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
}

#[derive(Clone)]
struct TransitionEntry {
    to_id: String,
    duration: f64,
    xfade: &'static str,
}

struct VisualUnit {
    clips: Vec<CleanClip>,
    track_index: usize,
}

enum VisualItem {
    Clip(CleanClip),
    TransitionSlice {
        left: CleanClip,
        right: CleanClip,
        cut_time: f64,
        duration: f64,
        xfade: &'static str,
        track_index: usize,
    },
    FullChain(VisualUnit),
}

impl VisualItem {
    fn track_index(&self) -> usize {
        match self {
            VisualItem::Clip(c) => c.track_index,
            VisualItem::TransitionSlice { track_index, .. } => *track_index,
            VisualItem::FullChain(u) => u.track_index,
        }
    }

    fn time_span(&self) -> (f64, f64) {
        match self {
            VisualItem::Clip(c) => (c.start, c.start + c.duration),
            VisualItem::TransitionSlice {
                cut_time, duration, ..
            } => {
                let start = (cut_time - duration / 2.0).max(0.0);
                (start, start + duration)
            }
            VisualItem::FullChain(u) => {
                let start = u.clips.first().map(|c| c.start).unwrap_or(0.0);
                let end = u
                    .clips
                    .last()
                    .map(|c| c.start + c.duration)
                    .unwrap_or(start);
                (start, end)
            }
        }
    }
}

fn is_base_concat_clip(c: &CleanClip) -> bool {
    c.clip_type == "video"
        && c.path.is_some()
        && c.opacity >= 0.999
        && c.anim_in == "none"
        && c.anim_out == "none"
        && c.anim_loop == "none"
        && c.pos_x.abs() < 0.001
        && c.pos_y.abs() < 0.001
        && (c.scale <= 1.0001 || (c.scale > 1.05 && c.vignette.unwrap_or(0.0) <= 0.001))
}

struct InputRegistry {
    inputs: Vec<String>,
    next_index: usize,
    full_video_inputs: HashMap<String, (usize, bool)>,
    hw_decode_cuda: bool,
    sw_decode_threads: usize,
    meta_map: HashMap<PathBuf, MediaMetadata>,
}

impl InputRegistry {
    fn new(
        hw_decode_cuda: bool,
        sw_decode_threads: usize,
        meta_map: HashMap<PathBuf, MediaMetadata>,
    ) -> Self {
        Self {
            inputs: Vec::new(),
            next_index: 0,
            full_video_inputs: HashMap::new(),
            hw_decode_cuda,
            sw_decode_threads: sw_decode_threads.clamp(1, 6),
            meta_map,
        }
    }

    fn meta_for(&self, path: &Path) -> Option<&MediaMetadata> {
        self.meta_map.get(path)
    }

    fn add_black_canvas(&mut self, width: u32, height: u32, fps: u32, duration: f64) -> usize {
        let idx = self.next_index;
        self.inputs.extend([
            "-f".to_string(),
            "lavfi".to_string(),
            "-i".to_string(),
            format!("color=c=black:s={width}x{height}:r={fps}:d={duration:.4}"),
        ]);
        self.next_index += 1;
        idx
    }

    fn add_video(
        &mut self,
        path: &Path,
        offset: f64,
        duration: f64,
        speed: f64,
        full_clip_id: Option<&str>,
    ) -> (usize, bool) {
        let idx = self.next_index;
        let use_cuda = self.hw_decode_cuda
            && self
                .meta_map
                .get(path)
                .map(can_use_cuda_decode)
                .unwrap_or(false);
        if use_cuda {
            self.inputs.push("-hwaccel".to_string());
            self.inputs.push("cuda".to_string());
            self.inputs.push("-threads".to_string());
            self.inputs.push("1".to_string());
        } else {
            let dec_threads = if duration >= 30.0 {
                self.sw_decode_threads
            } else {
                2
            };
            self.inputs.push("-threads".to_string());
            self.inputs.push(dec_threads.to_string());
        }
        let pre_seek = offset > 0.05;
        if pre_seek {
            self.inputs.push("-ss".to_string());
            self.inputs.push(format!("{offset:.3}"));
        }
        let read_dur = (duration * speed + 0.5).max(0.5);
        self.inputs.push("-t".to_string());
        self.inputs.push(format!("{read_dur:.3}"));
        self.inputs.push("-i".to_string());
        self.inputs.push(path.to_string_lossy().to_string());
        self.next_index += 1;
        if let Some(id) = full_clip_id {
            self.full_video_inputs.insert(id.to_string(), (idx, pre_seek));
        }
        (idx, pre_seek)
    }

    fn add_image(&mut self, path: &Path) -> usize {
        let idx = self.next_index;
        self.inputs.push("-threads".to_string());
        self.inputs.push("1".to_string());
        self.inputs.push("-i".to_string());
        self.inputs.push(path.to_string_lossy().to_string());
        self.next_index += 1;
        idx
    }

    fn add_audio_or_reuse(
        &mut self,
        clip: &CleanClip,
        split_video_ids: &HashSet<String>,
    ) -> Option<(usize, bool)> {
        if clip.is_video_audio && !split_video_ids.contains(&clip.id) {
            if let Some(&entry) = self.full_video_inputs.get(&clip.id) {
                return Some(entry);
            }
        }
        let path = clip.path.as_ref()?;
        let idx = self.next_index;
        self.inputs.push("-threads".to_string());
        self.inputs.push("2".to_string());
        let pre_seek = clip.offset > 0.05;
        if pre_seek {
            self.inputs.push("-ss".to_string());
            self.inputs.push(format!("{:.3}", clip.offset));
        }
        let read_dur = (clip.duration * clip.speed + 0.5).max(0.5);
        self.inputs.push("-t".to_string());
        self.inputs.push(format!("{read_dur:.3}"));
        self.inputs.push("-i".to_string());
        self.inputs.push(path.to_string_lossy().to_string());
        self.next_index += 1;
        Some((idx, pre_seek))
    }

    fn add_anullsrc(&mut self) -> usize {
        let idx = self.next_index;
        self.inputs.extend([
            "-f".to_string(),
            "lavfi".to_string(),
            "-i".to_string(),
            "anullsrc=r=48000:cl=stereo".to_string(),
        ]);
        self.next_index += 1;
        idx
    }
}

struct ExportGraph {
    inputs: Vec<String>,
    filter_parts: Vec<String>,
    video_out: String,
    audio_out: String,
}

#[derive(Clone)]
struct GraphBuildConfig {
    hw_decode_cuda: bool,
    sw_decode_threads: usize,
    video_only: bool,
    meta_map: HashMap<PathBuf, MediaMetadata>,
}

impl Default for GraphBuildConfig {
    fn default() -> Self {
        Self {
            hw_decode_cuda: false,
            sw_decode_threads: 4,
            video_only: false,
            meta_map: HashMap::new(),
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn build_export_graph(
    width: u32,
    height: u32,
    fps: u32,
    safe_total_duration: f64,
    sanitized_tracks: &[(bool, Vec<CleanClip>)],
    visual_video_clips: &[CleanClip],
    visual_image_clips: &[CleanClip],
    eligible_audio_clips: &[CleanClip],
    filter_layer_clips: &[CleanClip],
    temp_ass_path: Option<&Path>,
    cfg_opts: GraphBuildConfig,
) -> ExportGraph {
    let blur_scale = (width.min(height) as f64) / 1080.0;
    let mut visual_clips = visual_video_clips.to_vec();
    visual_clips.extend(visual_image_clips.iter().cloned());
    let visual_by_id: HashMap<String, CleanClip> = visual_clips
        .iter()
        .map(|c| (c.id.clone(), c.clone()))
        .collect();

    let mut transition_in: HashMap<String, TransitionEntry> = HashMap::new();
    let mut transition_out: HashMap<String, TransitionEntry> = HashMap::new();

    for (is_hidden, clips) in sanitized_tracks {
        if *is_hidden {
            continue;
        }
        let mut eligible: Vec<&CleanClip> = clips
            .iter()
            .filter(|c| visual_by_id.contains_key(&c.id))
            .collect();
        eligible.sort_by(|a, b| a.start.total_cmp(&b.start));

        for i in 1..eligible.len() {
            let prev = eligible[i - 1];
            let curr = eligible[i];
            let Some(ref tr) = curr.transition else {
                continue;
            };
            let Some(xfade) = transition_xfade_name(&tr.r#type) else {
                continue;
            };
            if !is_adjacent(prev.start + prev.duration, curr.start) {
                continue;
            }
            let dur = clamp_transition_duration(tr.duration, prev.duration, curr.duration);
            let entry = TransitionEntry {
                to_id: curr.id.clone(),
                duration: dur,
                xfade,
            };
            transition_in.insert(curr.id.clone(), entry.clone());
            transition_out.insert(prev.id.clone(), entry);
        }
    }

    let mut units: Vec<VisualUnit> = Vec::new();
    let mut chained: HashSet<String> = HashSet::new();

    for clip in &visual_clips {
        if chained.contains(&clip.id) || transition_in.contains_key(&clip.id) {
            continue;
        }
        if !transition_out.contains_key(&clip.id) {
            units.push(VisualUnit {
                clips: vec![clip.clone()],
                track_index: clip.track_index,
            });
            continue;
        }
        let mut chain = vec![clip.clone()];
        let mut cur_id = clip.id.clone();
        while let Some(tr) = transition_out.get(&cur_id) {
            let Some(next_clip) = visual_by_id.get(&tr.to_id) else {
                break;
            };
            if chained.contains(&next_clip.id) {
                break;
            }
            cur_id = next_clip.id.clone();
            chain.push(next_clip.clone());
        }
        for c in &chain {
            chained.insert(c.id.clone());
        }
        units.push(VisualUnit {
            clips: chain,
            track_index: clip.track_index,
        });
    }

    // Aislar las transiciones xfade únicamente a su ventana de duración (~0.8s) para evitar
    // procesar cadenas largas de video/imágenes completas en RGBA + xfade.
    let mut visual_items: Vec<VisualItem> = Vec::new();
    let mut split_video_ids: HashSet<String> = HashSet::new();

    for unit in units {
        if unit.clips.len() == 1 {
            visual_items.push(VisualItem::Clip(unit.clips.into_iter().next().unwrap()));
            continue;
        }
        let total_chain_dur: f64 = unit.clips.iter().map(|c| c.duration).sum();
        let has_image = unit.clips.iter().any(|c| c.clip_type == "image");
        let can_isolate = (total_chain_dur > 6.0 || has_image)
            && unit.clips.iter().all(|c| {
                let pre = transition_in
                    .get(&c.id)
                    .map(|t| t.duration / 2.0)
                    .unwrap_or(0.0);
                let post = transition_out
                    .get(&c.id)
                    .map(|t| t.duration / 2.0)
                    .unwrap_or(0.0);
                c.anim_in == "none"
                    && c.anim_out == "none"
                    && c.anim_loop == "none"
                    && c.duration >= pre + post - 0.001
            });

        if !can_isolate {
            visual_items.push(VisualItem::FullChain(unit));
            continue;
        }

        let mut prev_slice_end: Option<f64> = None;
        for i in 0..unit.clips.len() {
            let clip = &unit.clips[i];
            let pre = transition_in
                .get(&clip.id)
                .map(|t| t.duration / 2.0)
                .unwrap_or(0.0);
            let post = transition_out
                .get(&clip.id)
                .map(|t| t.duration / 2.0)
                .unwrap_or(0.0);
            split_video_ids.insert(clip.id.clone());

            let body_start = prev_slice_end.unwrap_or(clip.start + pre);
            let body_end = (clip.start + clip.duration - post).max(body_start);
            let body_dur = body_end - body_start;

            if body_dur > 0.02 {
                let mut body = clip.clone();
                body.start = body_start;
                body.duration = body_dur;
                if body.clip_type == "video" {
                    let trim_shift = (body_start - clip.start).max(0.0);
                    body.offset = clip.offset + trim_shift * clip.speed;
                }
                visual_items.push(VisualItem::Clip(body));
            }

            if i + 1 < unit.clips.len() {
                if let Some(tr) = transition_out.get(&clip.id) {
                    let cut_time = clip.start + clip.duration;
                    let slice_start = (cut_time - tr.duration / 2.0).max(0.0);
                    prev_slice_end = Some(slice_start + tr.duration);
                    visual_items.push(VisualItem::TransitionSlice {
                        left: clip.clone(),
                        right: unit.clips[i + 1].clone(),
                        cut_time,
                        duration: tr.duration,
                        xfade: tr.xfade,
                        track_index: unit.track_index,
                    });
                } else {
                    prev_slice_end = None;
                }
            }
        }
    }

    // Componer todas las capas visuales y de filtro en orden estricto de pistas de ABAJO hacia ARRIBA
    // (track_index mayor = detrás, track_index 0 = delante), igual que CapCut y la vista previa:
    // una pista de filtro solo afecta a las pistas visuales que estén DEBAJO de ella (track_index mayor).
    enum CompositeStep {
        Visual(VisualItem),
        Filter(CleanClip),
    }

    impl CompositeStep {
        fn track_index(&self) -> usize {
            match self {
                CompositeStep::Visual(item) => item.track_index(),
                CompositeStep::Filter(f) => f.track_index,
            }
        }
        fn start_time(&self) -> f64 {
            match self {
                CompositeStep::Visual(item) => item.time_span().0,
                CompositeStep::Filter(f) => f.start,
            }
        }
    }

    let mut composite_steps: Vec<CompositeStep> =
        visual_items.into_iter().map(CompositeStep::Visual).collect();
    composite_steps.extend(filter_layer_clips.iter().cloned().map(CompositeStep::Filter));
    composite_steps.sort_by(|a, b| {
        b.track_index()
            .cmp(&a.track_index())
            .then_with(|| a.start_time().total_cmp(&b.start_time()))
    });

    // Determinar si la pista visual más profunda puede construirse directamente mediante concatenación
    // secuencial en yuv420p (eliminando el lienzo negro completo y los overlays de pantalla completa).
    let first_visual_idx = composite_steps
        .iter()
        .position(|s| matches!(s, CompositeStep::Visual(_)));

    let base_end_idx = if let Some(start_idx) = first_visual_idx {
        let base_track = composite_steps[start_idx].track_index();
        let mut end = start_idx;
        while end < composite_steps.len() {
            match &composite_steps[end] {
                CompositeStep::Visual(item) if item.track_index() == base_track => end += 1,
                _ => break,
            }
        }
        end
    } else {
        0
    };

    let use_concat_base = if let Some(start_idx) = first_visual_idx {
        let slice = &composite_steps[start_idx..base_end_idx];
        let mut ok = !slice.is_empty();
        let mut prev_end: f64 = 0.0;
        for step in slice {
            let CompositeStep::Visual(item) = step else {
                ok = false;
                break;
            };
            let eligible = match item {
                VisualItem::Clip(c) => is_base_concat_clip(c),
                VisualItem::TransitionSlice { left, right, .. } => {
                    is_base_concat_clip(left) && is_base_concat_clip(right)
                }
                VisualItem::FullChain(_) => false,
            };
            if !eligible {
                ok = false;
                break;
            }
            let (st, en) = item.time_span();
            if st < prev_end - 0.02 {
                ok = false;
                break;
            }
            prev_end = prev_end.max(en);
        }
        ok
    } else {
        false
    };

    let mut reg = InputRegistry::new(
        cfg_opts.hw_decode_cuda,
        cfg_opts.sw_decode_threads,
        cfg_opts.meta_map,
    );
    let mut filter_parts: Vec<String> = Vec::new();
    let mut current_video_out: String;
    let mut has_visual_below = false;
    let mut start_step_idx: usize = 0;

    let build_opaque_base_filters = |clip: &CleanClip,
                                     trim_start: f64,
                                     dur: f64,
                                     pad_to_exact: bool,
                                     meta: Option<&MediaMetadata>|
     -> Vec<String> {
        let mut f = build_video_time_filters("video", trim_start, dur, clip.speed, fps);
        let source_covers = meta
            .filter(|m| !m.video_codec.is_empty())
            .map(|m| clip.offset + dur * clip.speed + 0.25 <= m.duration)
            .unwrap_or(false);
        if pad_to_exact && !source_covers {
            f.push("tpad=stop_duration=0.5:stop_mode=clone".to_string());
            f.push(format!("trim=duration={dur:.4}"));
            f.push("setpts=PTS-STARTPTS".to_string());
        }
        let exact_dim_match = meta
            .filter(|m| !m.video_codec.is_empty())
            .map(|m| m.width == width && m.height == height && (clip.scale - 1.0).abs() < 0.0001)
            .unwrap_or(false);
        if !exact_dim_match {
            f.extend(build_scale_filters(clip, clip.scale, width, height));
            f.push(format!("pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black"));
        }
        let fp = compute_filter_params(
            clip.filter_id.as_deref(),
            clip.filter_intensity,
            clip.brightness,
            clip.contrast,
            clip.saturate,
            clip.hue,
            clip.blur,
            clip.vignette,
        );
        let fp_chain = build_ffmpeg_filter_chain(fp, blur_scale);
        if !fp_chain.is_empty() {
            if filter_chain_needs_rgb(&fp_chain) {
                f.push("format=gbrp".to_string());
                f.extend(fp_chain);
                f.push("format=yuv420p".to_string());
            } else {
                f.extend(fp_chain);
            }
        }
        f.push("setsar=1".to_string());
        f.push("format=yuv420p".to_string());
        f
    };

    if use_concat_base {
        let first_idx = first_visual_idx.unwrap();
        // Capturar capas de filtro que estén inmediatamente encima de la pista base (antes de cualquier overlay)
        // para aplicarlas ÚNICAMENTE en los sub-segmentos donde están activas (evitando `format=gbrp` en el resto del video).
        let mut filter_end_idx = base_end_idx;
        let mut base_filters: Vec<CleanClip> = Vec::new();
        while filter_end_idx < composite_steps.len() {
            if let CompositeStep::Filter(fc) = &composite_steps[filter_end_idx] {
                base_filters.push(fc.clone());
                filter_end_idx += 1;
            } else {
                break;
            }
        }

        // Dividir clips base largos en los límites [fc.start, fc.end] de los filtros base
        let mut expanded_base_items: Vec<VisualItem> = Vec::new();
        for step in &composite_steps[first_idx..base_end_idx] {
            let CompositeStep::Visual(item) = step else {
                continue;
            };
            match item {
                VisualItem::Clip(clip) => {
                    let c_start = clip.start;
                    let c_end = clip.start + clip.duration;
                    let mut cuts: Vec<f64> = Vec::new();
                    for fc in &base_filters {
                        let fs = fc.start;
                        let fe = fc.start + fc.duration;
                        if fs > c_start + 0.05 && fs < c_end - 0.05 {
                            cuts.push(fs);
                        }
                        if fe > c_start + 0.05 && fe < c_end - 0.05 {
                            cuts.push(fe);
                        }
                    }
                    cuts.sort_by(|a, b| a.total_cmp(b));
                    cuts.dedup_by(|a, b| (*a - *b).abs() < 0.02);

                    if cuts.is_empty() {
                        expanded_base_items.push(VisualItem::Clip(clip.clone()));
                    } else {
                        split_video_ids.insert(clip.id.clone());
                        let mut prev_t = c_start;
                        for cut_t in cuts.into_iter().chain(std::iter::once(c_end)) {
                            let seg_dur = cut_t - prev_t;
                            if seg_dur > 0.02 {
                                let mut sub = clip.clone();
                                sub.start = prev_t;
                                sub.duration = seg_dur;
                                sub.offset = clip.offset + (prev_t - c_start) * clip.speed;
                                expanded_base_items.push(VisualItem::Clip(sub));
                            }
                            prev_t = cut_t;
                        }
                    }
                }
                VisualItem::TransitionSlice {
                    left,
                    right,
                    cut_time,
                    duration,
                    xfade,
                    track_index,
                } => {
                    expanded_base_items.push(VisualItem::TransitionSlice {
                        left: left.clone(),
                        right: right.clone(),
                        cut_time: *cut_time,
                        duration: *duration,
                        xfade,
                        track_index: *track_index,
                    });
                }
                VisualItem::FullChain(_) => {}
            }
        }

        let is_single_full = expanded_base_items.len() == 1
            && matches!(&expanded_base_items[0], VisualItem::Clip(c)
                if c.start <= 0.01 && c.duration >= safe_total_duration - 0.05);

        let apply_base_filters_to_seg =
            |seg_tag: String, seg_start: f64, seg_end: f64, parts: &mut Vec<String>| -> String {
                let mut cur = seg_tag;
                let seg_dur = (seg_end - seg_start).max(0.01);
                for (fi, fc) in base_filters.iter().enumerate() {
                    let f_start = fc.start;
                    let f_end = fc.start + fc.duration;
                    if f_end <= seg_start + 0.01 || f_start >= seg_end - 0.01 {
                        continue;
                    }
                    let fp = compute_filter_params(
                        fc.filter_id.as_deref(),
                        fc.filter_intensity,
                        fc.brightness,
                        fc.contrast,
                        fc.saturate,
                        fc.hue,
                        fc.blur,
                        fc.vignette,
                    );
                    let loc_start = (f_start - seg_start).max(0.0);
                    let loc_end = (f_end - seg_start).min(seg_dur);
                    let covers_seg = loc_start <= 0.01 && loc_end >= seg_dur - 0.01;
                    let enable_expr = if covers_seg {
                        None
                    } else {
                        Some(format!("between(t,{loc_start:.3},{loc_end:.3})"))
                    };
                    let chain =
                        build_ffmpeg_filter_chain_timed(fp, blur_scale, enable_expr.as_deref());
                    if chain.is_empty() {
                        continue;
                    }
                    let next_tag = format!("{cur}_bf{fi}");
                    if filter_chain_needs_rgb(&chain) {
                        parts.push(format!(
                            "[{cur}]format=gbrp,{},format=yuv420p[{next_tag}]",
                            chain.join(",")
                        ));
                    } else {
                        parts.push(format!("[{cur}]{}[{next_tag}]", chain.join(",")));
                    }
                    cur = next_tag;
                }
                cur
            };

        let mut seg_tags: Vec<String> = Vec::new();
        let mut cursor: f64 = 0.0;

        for (seg_i, item) in expanded_base_items.iter().enumerate() {
            let (st, en) = item.time_span();
            if st > cursor + 0.02 {
                let gap_dur = st - cursor;
                let gap_tag = format!("base_gap_{seg_i}");
                filter_parts.push(format!(
                    "color=c=black:s={width}x{height}:r={fps}:d={gap_dur:.4},setsar=1,format=yuv420p[{gap_tag}]"
                ));
                let filtered_gap =
                    apply_base_filters_to_seg(gap_tag, cursor, st, &mut filter_parts);
                seg_tags.push(filtered_gap);
                cursor = st;
            }

            let seg_tag = format!("base_seg_{seg_i}");
            match item {
                VisualItem::Clip(clip) => {
                    let Some(ref path) = clip.path else {
                        continue;
                    };
                    let full_id = if split_video_ids.contains(&clip.id) {
                        None
                    } else {
                        Some(clip.id.as_str())
                    };
                    let (idx, pre_seek) =
                        reg.add_video(path, clip.offset, clip.duration, clip.speed, full_id);
                    let trim_start = if pre_seek { 0.0 } else { clip.offset };
                    let meta = reg.meta_for(path);
                    let f = build_opaque_base_filters(
                        clip,
                        trim_start,
                        clip.duration,
                        !is_single_full,
                        meta,
                    );
                    filter_parts.push(format!("[{idx}:v]{}[{seg_tag}]", f.join(",")));
                    let final_seg =
                        apply_base_filters_to_seg(seg_tag, st, en, &mut filter_parts);
                    seg_tags.push(final_seg);
                }
                VisualItem::TransitionSlice {
                    left,
                    right,
                    duration,
                    xfade,
                    ..
                } => {
                    let (Some(ref lp), Some(ref rp)) = (left.path.as_ref(), right.path.as_ref())
                    else {
                        continue;
                    };
                    let half = duration / 2.0;
                    let left_tail_offset =
                        left.offset + (left.duration - half).max(0.0) * left.speed;
                    let (l_idx, l_pre) =
                        reg.add_video(lp, left_tail_offset, half, left.speed, None);
                    let l_trim = if l_pre { 0.0 } else { left_tail_offset };
                    let l_meta = reg.meta_for(lp);
                    let mut lf = build_opaque_base_filters(left, l_trim, half, false, l_meta);
                    lf.push(format!("tpad=stop_duration={duration:.3}:stop_mode=clone"));
                    lf.push(format!("trim=duration={duration:.4}"));
                    lf.push("setpts=PTS-STARTPTS".to_string());
                    lf.push("settb=AVTB".to_string());
                    let l_tag = format!("base_xa_{seg_i}");
                    filter_parts.push(format!("[{l_idx}:v]{}[{l_tag}]", lf.join(",")));

                    let (r_idx, r_pre) = reg.add_video(rp, right.offset, half, right.speed, None);
                    let r_trim = if r_pre { 0.0 } else { right.offset };
                    let r_meta = reg.meta_for(rp);
                    let mut rf = build_opaque_base_filters(right, r_trim, half, false, r_meta);
                    rf.push(format!(
                        "tpad=start_duration={half:.3}:start_mode=clone:stop_duration={half:.3}:stop_mode=clone"
                    ));
                    rf.push(format!("trim=duration={duration:.4}"));
                    rf.push("setpts=PTS-STARTPTS".to_string());
                    rf.push("settb=AVTB".to_string());
                    let r_tag = format!("base_xb_{seg_i}");
                    filter_parts.push(format!("[{r_idx}:v]{}[{r_tag}]", rf.join(",")));

                    filter_parts.push(format!(
                        "[{l_tag}][{r_tag}]xfade=transition={xfade}:duration={duration:.3}:offset=0,fps={fps},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[{seg_tag}]"
                    ));
                    let final_seg =
                        apply_base_filters_to_seg(seg_tag, st, en, &mut filter_parts);
                    seg_tags.push(final_seg);
                }
                VisualItem::FullChain(_) => {}
            }
            cursor = cursor.max(en);
        }

        if safe_total_duration > cursor + 0.02 {
            let tail_gap = safe_total_duration - cursor;
            let gap_tag = "base_gap_tail".to_string();
            filter_parts.push(format!(
                "color=c=black:s={width}x{height}:r={fps}:d={tail_gap:.4},setsar=1,format=yuv420p[{gap_tag}]"
            ));
            let filtered_tail = apply_base_filters_to_seg(
                gap_tag,
                cursor,
                safe_total_duration,
                &mut filter_parts,
            );
            seg_tags.push(filtered_tail);
        }

        if seg_tags.len() == 1 {
            current_video_out = seg_tags.into_iter().next().unwrap();
        } else {
            let concat_inputs: String = seg_tags.iter().map(|t| format!("[{t}]")).collect();
            filter_parts.push(format!(
                "{concat_inputs}concat=n={}:v=1:a=0,setpts=PTS-STARTPTS[vis_base]",
                seg_tags.len()
            ));
            current_video_out = "vis_base".to_string();
        }
        has_visual_below = true;
        start_step_idx = filter_end_idx;
    } else {
        reg.add_black_canvas(width, height, fps, safe_total_duration);
        current_video_out = "0:v".to_string();
    }

    // Construye un stream de imagen o video para overlay/cadena.
    // Para imágenes estáticas (sin fade alpha ni ken_burns) devuelve `is_static_frame = true`
    // procesando únicamente 1 frame en lugar de escalar y filtrar cada frame del video.
    let build_clip_stream = |clip: &CleanClip,
                             tag: &str,
                             relative: bool,
                             force_rgba: bool,
                             require_timed_stream: bool,
                             reg: &mut InputRegistry,
                             parts: &mut Vec<String>|
     -> Option<(OverlayConfig, bool)> {
        let path = clip.path.as_ref()?;
        let cfg = build_visual_overlay_config(clip, width, height, relative);
        let is_ken_burns = matches!(clip.anim_loop.as_str(), "ken_burns_in" | "ken_burns_out");
        let loop_scale_mult = match clip.anim_loop.as_str() {
            "pan_left" | "pan_right" => 1.14,
            "handheld" | "rock_swing" => 1.06,
            _ => 1.0,
        };
        let eff_scale = clip.scale * loop_scale_mult;

        let fp = compute_filter_params(
            clip.filter_id.as_deref(),
            clip.filter_intensity,
            clip.brightness,
            clip.contrast,
            clip.saturate,
            clip.hue,
            clip.blur,
            clip.vignette,
        );
        let fp_chain = build_ffmpeg_filter_chain(fp, blur_scale);

        if clip.clip_type == "image" {
            let idx = reg.add_image(path);
            let mut f = build_scale_filters(clip, eff_scale, width, height);
            f.push("format=rgba".to_string());
            f.extend(fp_chain);
            f.extend(cfg.static_filters.iter().cloned());

            let can_use_single_frame =
                !require_timed_stream && !is_ken_burns && cfg.temporal_filters.is_empty();
            if can_use_single_frame {
                parts.push(format!("[{idx}:v]{}[{tag}]", f.join(",")));
                return Some((cfg, true));
            }

            if is_ken_burns {
                let total_frames = (clip.duration * fps as f64).round().max(1.0) as u32;
                let z_expr = if clip.anim_loop == "ken_burns_in" {
                    format!("1+0.18*on/{total_frames}")
                } else {
                    format!("1.18-0.18*on/{total_frames}")
                };
                f.push(format!(
                    "zoompan=z='{z_expr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={total_frames}:s={width}x{height}:fps={fps}"
                ));
                f.push("format=rgba".to_string());
                f.push(format!("trim=duration={:.4}", clip.duration));
                f.push("setpts=PTS-STARTPTS".to_string());
            } else {
                f.push("loop=loop=-1:size=1:start=0".to_string());
                f.push(format!("fps={fps}"));
                f.push(format!("trim=duration={:.4}", clip.duration));
                f.push("setpts=PTS-STARTPTS".to_string());
            }
            f.extend(cfg.temporal_filters.iter().cloned());
            parts.push(format!("[{idx}:v]{}[{tag}]", f.join(",")));
            return Some((cfg, false));
        }

        let full_id = if split_video_ids.contains(&clip.id) {
            None
        } else {
            Some(clip.id.as_str())
        };
        let (idx, pre_seek) = reg.add_video(path, clip.offset, clip.duration, clip.speed, full_id);
        let trim_start = if pre_seek { 0.0 } else { clip.offset };
        let mut f = build_video_time_filters("video", trim_start, clip.duration, clip.speed, fps);
        f.extend(build_scale_filters(clip, eff_scale, width, height));
        if is_ken_burns {
            let total_frames = (clip.duration * fps as f64).round().max(1.0) as u32;
            let z_expr = if clip.anim_loop == "ken_burns_in" {
                format!("1+0.18*on/{total_frames}")
            } else {
                format!("1.18-0.18*on/{total_frames}")
            };
            f.push(format!(
                "zoompan=z='{z_expr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={width}x{height}:fps={fps}"
            ));
        }
        let needs_rgba = force_rgba || cfg.needs_alpha;
        if needs_rgba {
            f.push("format=rgba".to_string());
            f.extend(fp_chain);
            f.extend(cfg.static_filters.iter().cloned());
            f.extend(cfg.temporal_filters.iter().cloned());
        } else if !fp_chain.is_empty() {
            if filter_chain_needs_rgb(&fp_chain) {
                f.push("format=gbrp".to_string());
                f.extend(fp_chain);
                f.push("format=yuv420p".to_string());
            } else {
                f.extend(fp_chain);
            }
        }
        parts.push(format!("[{idx}:v]{}[{tag}]", f.join(",")));
        Some((cfg, false))
    };

    for (step_idx, step) in composite_steps.iter().enumerate().skip(start_step_idx) {
        match step {
            CompositeStep::Visual(item) => {
                let u = step_idx;
                let out_tag = format!("vis_stage_{u}");
                has_visual_below = true;
                match item {
                    VisualItem::Clip(clip) => {
                        let clip_tag = format!("vis_clip_{u}");
                        let Some((cfg, is_static_frame)) = build_clip_stream(
                            clip,
                            &clip_tag,
                            false,
                            false,
                            false,
                            &mut reg,
                            &mut filter_parts,
                        ) else {
                            continue;
                        };
                        if is_static_frame {
                            filter_parts.push(format!(
                                "[{current_video_out}][{clip_tag}]overlay=x='{}':y='{}':eof_action=repeat:enable='between(t,{:.3},{:.3})'[{out_tag}]",
                                cfg.x_expr, cfg.y_expr, cfg.start, cfg.end
                            ));
                        } else {
                            let shifted_tag = format!("vis_shift_{u}");
                            filter_parts.push(format!(
                                "[{clip_tag}]setpts=PTS+{:.3}/TB[{shifted_tag}]",
                                cfg.start
                            ));
                            filter_parts.push(format!(
                                "[{current_video_out}][{shifted_tag}]overlay=x='{}':y='{}':eof_action=pass:enable='between(t,{:.3},{:.3})'[{out_tag}]",
                                cfg.x_expr, cfg.y_expr, cfg.start, cfg.end
                            ));
                        }
                        current_video_out = out_tag;
                    }
                    VisualItem::TransitionSlice {
                        left,
                        right,
                        cut_time,
                        duration,
                        xfade,
                        ..
                    } => {
                        let half = duration / 2.0;
                        let slice_start = (cut_time - half).max(0.0);
                        let slice_end = slice_start + duration;

                        let build_overlay_tr_side =
                            |clip: &CleanClip,
                             is_left: bool,
                             side_tag: &str,
                             reg: &mut InputRegistry,
                             parts: &mut Vec<String>|
                             -> bool {
                                let Some(ref path) = clip.path else {
                                    return false;
                                };
                                let cfg = build_visual_overlay_config(clip, width, height, true);
                                let fp = compute_filter_params(
                                    clip.filter_id.as_deref(),
                                    clip.filter_intensity,
                                    clip.brightness,
                                    clip.contrast,
                                    clip.saturate,
                                    clip.hue,
                                    clip.blur,
                                    clip.vignette,
                                );
                                let fp_chain = build_ffmpeg_filter_chain(fp, blur_scale);
                                let raw_tag = format!("{side_tag}_raw");
                                let bg_tag = format!("{side_tag}_bg");

                                parts.push(format!(
                                    "color=c=black@0.0:s={width}x{height}:r={fps}:d={duration:.4},format=rgba[{bg_tag}]"
                                ));

                                if clip.clip_type == "image" {
                                    let idx = reg.add_image(path);
                                    let mut f = build_scale_filters(clip, clip.scale, width, height);
                                    f.push("format=rgba".to_string());
                                    f.extend(fp_chain);
                                    f.extend(cfg.static_filters.iter().cloned());
                                    parts.push(format!("[{idx}:v]{}[{raw_tag}]", f.join(",")));
                                    parts.push(format!(
                                        "[{bg_tag}][{raw_tag}]overlay=x='{}':y='{}':eof_action=repeat:format=rgb,format=rgba,settb=AVTB[{side_tag}]",
                                        cfg.x_expr, cfg.y_expr
                                    ));
                                } else {
                                    let seek_offset = if is_left {
                                        clip.offset + (clip.duration - half).max(0.0) * clip.speed
                                    } else {
                                        clip.offset
                                    };
                                    let (idx, pre_seek) =
                                        reg.add_video(path, seek_offset, half, clip.speed, None);
                                    let trim_start = if pre_seek { 0.0 } else { seek_offset };
                                    let mut f = build_video_time_filters(
                                        "video",
                                        trim_start,
                                        half,
                                        clip.speed,
                                        fps,
                                    );
                                    f.extend(build_scale_filters(clip, clip.scale, width, height));
                                    f.push("format=rgba".to_string());
                                    f.extend(fp_chain);
                                    f.extend(cfg.static_filters.iter().cloned());
                                    if is_left {
                                        f.push(format!(
                                            "tpad=stop_duration={duration:.3}:stop_mode=clone"
                                        ));
                                    } else {
                                        f.push(format!(
                                            "tpad=start_duration={half:.3}:start_mode=clone:stop_duration={half:.3}:stop_mode=clone"
                                        ));
                                    }
                                    f.push(format!("trim=duration={duration:.4}"));
                                    f.push("setpts=PTS-STARTPTS".to_string());
                                    parts.push(format!("[{idx}:v]{}[{raw_tag}]", f.join(",")));
                                    parts.push(format!(
                                        "[{bg_tag}][{raw_tag}]overlay=x='{}':y='{}':eof_action=pass:format=rgb,format=rgba,settb=AVTB[{side_tag}]",
                                        cfg.x_expr, cfg.y_expr
                                    ));
                                }
                                true
                            };

                        let l_tag = format!("vis_tr_l_{u}");
                        let r_tag = format!("vis_tr_r_{u}");
                        if !build_overlay_tr_side(left, true, &l_tag, &mut reg, &mut filter_parts)
                            || !build_overlay_tr_side(right, false, &r_tag, &mut reg, &mut filter_parts)
                        {
                            continue;
                        }
                        let xf_tag = format!("vis_tr_xf_{u}");
                        filter_parts.push(format!(
                            "[{l_tag}][{r_tag}]xfade=transition={xfade}:duration={duration:.3}:offset=0,setpts=PTS-STARTPTS+{slice_start:.3}/TB[{xf_tag}]"
                        ));
                        filter_parts.push(format!(
                            "[{current_video_out}][{xf_tag}]overlay=x=0:y=0:eof_action=pass:enable='between(t,{slice_start:.3},{slice_end:.3})'[{out_tag}]"
                        ));
                        current_video_out = out_tag;
                    }
                    VisualItem::FullChain(unit) => {
                        let mut full_tags = Vec::new();
                        let mut lengths = Vec::new();
                        for (i, clip) in unit.clips.iter().enumerate() {
                            let clip_tag = format!("vis_c{u}_{i}");
                            let base_tag = format!("vis_base{u}_{i}");
                            let full_tag = format!("vis_full{u}_{i}");
                            let Some((cfg, _)) = build_clip_stream(
                                clip,
                                &clip_tag,
                                true,
                                true,
                                true,
                                &mut reg,
                                &mut filter_parts,
                            ) else {
                                continue;
                            };
                            let pre = transition_in
                                .get(&clip.id)
                                .map(|t| t.duration / 2.0)
                                .unwrap_or(0.0);
                            let post = transition_out
                                .get(&clip.id)
                                .map(|t| t.duration / 2.0)
                                .unwrap_or(0.0);

                            filter_parts.push(format!(
                                "color=c=black@0.0:s={width}x{height}:r={fps}:d={:.3},format=rgba[{base_tag}]",
                                clip.duration
                            ));
                            let pad = if pre > 0.0 || post > 0.0 {
                                format!(",tpad=start_duration={pre:.3}:start_mode=clone:stop_duration={post:.3}:stop_mode=clone")
                            } else {
                                String::new()
                            };
                            filter_parts.push(format!(
                                "[{base_tag}][{clip_tag}]overlay=x='{}':y='{}':eof_action=pass:format=rgb,format=rgba{pad},settb=AVTB[{full_tag}]",
                                cfg.x_expr, cfg.y_expr
                            ));
                            full_tags.push(full_tag);
                            lengths.push(pre + clip.duration + post);
                        }

                        if full_tags.is_empty() {
                            continue;
                        }
                        let mut acc_tag = full_tags[0].clone();
                        let mut acc_len = lengths[0];
                        for i in 1..full_tags.len() {
                            if let Some(tr) = transition_in.get(&unit.clips[i].id) {
                                let xf_tag = format!("vis_xf{u}_{i}");
                                let offset = (acc_len - tr.duration).max(0.0);
                                filter_parts.push(format!(
                                    "[{acc_tag}][{}]xfade=transition={}:duration={:.3}:offset={offset:.3}[{xf_tag}]",
                                    full_tags[i], tr.xfade, tr.duration
                                ));
                                acc_tag = xf_tag;
                                acc_len = acc_len + lengths[i] - tr.duration;
                            }
                        }

                        let chain_start = unit.clips[0].start;
                        let last = unit.clips.last().unwrap();
                        let chain_end = last.start + last.duration;
                        let shifted_tag = format!("vis_chain{u}");
                        filter_parts.push(format!(
                            "[{acc_tag}]setpts=PTS-STARTPTS+{chain_start:.3}/TB[{shifted_tag}]"
                        ));
                        filter_parts.push(format!(
                            "[{current_video_out}][{shifted_tag}]overlay=x=0:y=0:eof_action=pass:enable='between(t,{chain_start:.3},{chain_end:.3})'[{out_tag}]"
                        ));
                        current_video_out = out_tag;
                    }
                }
            }
            CompositeStep::Filter(fc) => {
                // Si no hay ninguna capa visual debajo de este filtro, no hay nada que filtrar
                if !has_visual_below {
                    continue;
                }
                let fp = compute_filter_params(
                    fc.filter_id.as_deref(),
                    fc.filter_intensity,
                    fc.brightness,
                    fc.contrast,
                    fc.saturate,
                    fc.hue,
                    fc.blur,
                    fc.vignette,
                );
                let start = fc.start;
                let end = fc.start + fc.duration;
                let is_full_duration = start <= 0.01 && end >= safe_total_duration - 0.05;
                let enable_expr = if is_full_duration {
                    None
                } else {
                    Some(format!("between(t,{start:.3},{end:.3})"))
                };
                let chain =
                    build_ffmpeg_filter_chain_timed(fp, blur_scale, enable_expr.as_deref());
                if chain.is_empty() {
                    continue;
                }
                let out_tag = format!("fl_out_{step_idx}");
                // Aplicar los filtros en línea con timeline `enable='between(t,...)'` (sin split/overlay):
                // fuera del rango [start, end] FFmpeg salta por completo el cálculo en CPU (lutrgb, vignette, gblur).
                if filter_chain_needs_rgb(&chain) {
                    filter_parts.push(format!(
                        "[{current_video_out}]format=gbrp,{},format=yuv420p[{out_tag}]",
                        chain.join(",")
                    ));
                } else {
                    filter_parts.push(format!(
                        "[{current_video_out}]{}[{out_tag}]",
                        chain.join(",")
                    ));
                }
                current_video_out = out_tag;
            }
        }
    }

    if let Some(ass_path) = temp_ass_path {
        let sub_tag = "v_with_subs".to_string();
        let escaped = escape_ffmpeg_filter_path(&ass_path.to_string_lossy());
        filter_parts.push(format!("[{current_video_out}]ass='{escaped}'[{sub_tag}]"));
        current_video_out = sub_tag;
    }

    // Audio mix (omitido en workers video-only del render paralelo por tramos)
    let current_audio_out = if cfg_opts.video_only {
        String::new()
    } else {
        let mut audio_tags = Vec::new();
        for (idx, clip) in eligible_audio_clips.iter().enumerate() {
            let Some((input_idx, pre_seeked)) = reg.add_audio_or_reuse(clip, &split_video_ids)
            else {
                continue;
            };
            let a_tag = format!("a_track_{idx}");
            let delay_ms = (clip.start * 1000.0).round() as i64;
            let atrim_start = if pre_seeked { 0.0 } else { clip.offset };
            let source_dur = (clip.duration * clip.speed).max(0.05);
            let mut af = vec![
                format!("atrim=start={atrim_start:.4}:duration={source_dur:.4}"),
                "asetpts=PTS-STARTPTS".to_string(),
            ];
            let atempo_filters = build_atempo_filters(clip.speed);
            let has_speed = !atempo_filters.is_empty();
            af.extend(atempo_filters);
            if has_speed {
                af.push(format!("atrim=duration={:.4}", clip.duration));
                af.push("asetpts=PTS-STARTPTS".to_string());
            }
            if (clip.volume - 1.0).abs() > 0.001 {
                af.push(format!("volume={:.2}", clip.volume));
            }
            if clip.fade_in > 0.0 {
                af.push(format!("afade=t=in:ss=0:d={}", clip.fade_in));
            }
            if clip.fade_out > 0.0 {
                let st = (clip.duration - clip.fade_out).max(0.0);
                af.push(format!("afade=t=out:st={st:.2}:d={}", clip.fade_out));
            }
            if delay_ms > 0 {
                af.push(format!("adelay={delay_ms}|{delay_ms}"));
            }
            filter_parts.push(format!("[{input_idx}:a]{}[{a_tag}]", af.join(",")));
            audio_tags.push(format!("[{a_tag}]"));
        }

        if audio_tags.len() > 1 {
            let tag = "a_mixed".to_string();
            filter_parts.push(format!(
                "{}amix=inputs={}:duration=longest:dropout_transition=0,volume={}[{tag}]",
                audio_tags.join(""),
                audio_tags.len(),
                audio_tags.len()
            ));
            tag
        } else if audio_tags.len() == 1 {
            audio_tags[0].trim_matches(['[', ']']).to_string()
        } else {
            let idx = reg.add_anullsrc();
            format!("{idx}:a")
        }
    };

    ExportGraph {
        inputs: reg.inputs,
        filter_parts,
        video_out: current_video_out,
        audio_out: current_audio_out,
    }
}

struct TempFilesGuard {
    files: Mutex<Vec<PathBuf>>,
}

impl TempFilesGuard {
    fn new() -> Self {
        Self {
            files: Mutex::new(Vec::new()),
        }
    }

    fn track(&self, path: PathBuf) {
        if let Ok(mut g) = self.files.lock() {
            g.push(path);
        }
    }
}

impl Drop for TempFilesGuard {
    fn drop(&mut self) {
        if let Ok(mut g) = self.files.lock() {
            for p in g.drain(..) {
                let _ = fs::remove_file(p);
            }
        }
    }
}

fn plan_chunk_windows(
    safe_total_duration: f64,
    fps: u32,
    max_workers: u32,
    sanitized_tracks: &[(bool, Vec<CleanClip>)],
) -> Vec<(f64, f64)> {
    if max_workers < 2 || safe_total_duration < 120.0 {
        return vec![(0.0, safe_total_duration)];
    }
    let desired = if safe_total_duration >= 300.0 {
        max_workers.min(3)
    } else {
        max_workers.min(2)
    };
    if desired < 2 {
        return vec![(0.0, safe_total_duration)];
    }

    // Recopilar zonas donde NO conviene cortar (transiciones o clips con animaciones temporales)
    let mut forbidden: Vec<(f64, f64)> = Vec::new();
    for (is_hidden, clips) in sanitized_tracks {
        if *is_hidden {
            continue;
        }
        let mut visuals: Vec<&CleanClip> = clips
            .iter()
            .filter(|c| c.clip_type == "video" || c.clip_type == "image")
            .collect();
        visuals.sort_by(|a, b| a.start.total_cmp(&b.start));
        for i in 1..visuals.len() {
            let prev = visuals[i - 1];
            let curr = visuals[i];
            if curr.transition.is_some() && is_adjacent(prev.start + prev.duration, curr.start) {
                let cut = prev.start + prev.duration;
                forbidden.push(((cut - 1.5).max(0.0), cut + 1.5));
            }
        }
        for c in clips {
            if c.clip_type == "video" || c.clip_type == "image" || c.clip_type == "text" {
                let has_anim =
                    c.anim_in != "none" || c.anim_out != "none" || c.anim_loop != "none";
                if has_anim {
                    forbidden.push((c.start, c.start + c.duration));
                }
            }
        }
    }

    let is_safe_split = |t: f64| -> bool {
        !forbidden
            .iter()
            .any(|&(s, e)| t > s + 0.05 && t < e - 0.05)
    };

    let mut splits: Vec<f64> = Vec::new();
    let step = safe_total_duration / desired as f64;
    let offsets = [0.0, 2.0, -2.0, 5.0, -5.0, 10.0, -10.0, 15.0, -15.0];
    let mut last_split = 0.0;

    for k in 1..desired {
        let target = step * k as f64;
        let mut chosen: Option<f64> = None;
        for &delta in &offsets {
            let cand = target + delta;
            if cand <= last_split + 30.0 || cand >= safe_total_duration - 30.0 {
                continue;
            }
            let snapped = (cand * fps as f64).round() / fps as f64;
            if snapped > last_split + 30.0
                && snapped < safe_total_duration - 30.0
                && is_safe_split(snapped)
            {
                chosen = Some(snapped);
                break;
            }
        }
        if let Some(s) = chosen {
            splits.push(s);
            last_split = s;
        }
    }

    if splits.is_empty() {
        return vec![(0.0, safe_total_duration)];
    }

    let mut windows = Vec::with_capacity(splits.len() + 1);
    let mut prev = 0.0;
    for s in splits {
        windows.push((prev, s));
        prev = s;
    }
    windows.push((prev, safe_total_duration));
    windows
}

struct WindowedClips {
    sanitized_tracks: Vec<(bool, Vec<CleanClip>)>,
    visual_video_clips: Vec<CleanClip>,
    visual_image_clips: Vec<CleanClip>,
    text_clips: Vec<CleanClip>,
    filter_layer_clips: Vec<CleanClip>,
}

fn slice_clips_for_window(
    sanitized_tracks: &[(bool, Vec<CleanClip>)],
    window_start: f64,
    window_end: f64,
) -> WindowedClips {
    let mut out_tracks = Vec::with_capacity(sanitized_tracks.len());
    let mut visual_video = Vec::new();
    let mut visual_image = Vec::new();
    let mut text_clips = Vec::new();
    let mut filter_clips = Vec::new();

    for (is_hidden, clips) in sanitized_tracks {
        let mut track_out = Vec::new();
        for c in clips {
            let c_start = c.start;
            let c_end = c.start + c.duration;
            if c_end <= window_start + 0.001 || c_start >= window_end - 0.001 {
                continue;
            }
            let vis_start = c_start.max(window_start);
            let vis_end = c_end.min(window_end);
            let local_dur = vis_end - vis_start;
            if local_dur <= 0.005 {
                continue;
            }
            let trimmed_front = (vis_start - c_start).max(0.0);
            let mut local = c.clone();
            local.start = (vis_start - window_start).max(0.0);
            local.duration = local_dur;
            if local.clip_type == "video" {
                local.offset = c.offset + trimmed_front * c.speed;
            }
            if trimmed_front > 0.01 {
                local.transition = None;
            }
            if local.clip_type == "text" && !local.words.is_empty() {
                local.words = local
                    .words
                    .into_iter()
                    .map(|w| match w {
                        WordEntry::Obj { word, start, end } => WordEntry::Obj {
                            word,
                            start: start.map(|s| (s - window_start).max(0.0)),
                            end: end.map(|e| (e - window_start).max(0.0)),
                        },
                        WordEntry::Str(s) => WordEntry::Str(s),
                    })
                    .collect();
            }

            if !*is_hidden {
                match local.clip_type.as_str() {
                    "video" if local.path.is_some() => visual_video.push(local.clone()),
                    "image" if local.path.is_some() => visual_image.push(local.clone()),
                    "text" if !local.text.trim().is_empty() => text_clips.push(local.clone()),
                    "filter" => filter_clips.push(local.clone()),
                    _ => {}
                }
            }
            track_out.push(local);
        }
        out_tracks.push((*is_hidden, track_out));
    }

    WindowedClips {
        sanitized_tracks: out_tracks,
        visual_video_clips: visual_video,
        visual_image_clips: visual_image,
        text_clips,
        filter_layer_clips: filter_clips,
    }
}

fn build_audio_only_args(
    eligible_audio_clips: &[CleanClip],
    safe_total_duration: f64,
    out_m4a: &Path,
) -> Vec<String> {
    let mut reg = InputRegistry::new(false, 2, HashMap::new());
    let empty_splits = HashSet::new();
    let mut filter_parts = Vec::new();
    let mut audio_tags = Vec::new();

    for (idx, clip) in eligible_audio_clips.iter().enumerate() {
        let Some((input_idx, pre_seeked)) = reg.add_audio_or_reuse(clip, &empty_splits) else {
            continue;
        };
        let a_tag = format!("a_track_{idx}");
        let delay_ms = (clip.start * 1000.0).round() as i64;
        let atrim_start = if pre_seeked { 0.0 } else { clip.offset };
        let source_dur = (clip.duration * clip.speed).max(0.05);
        let mut af = vec![
            format!("atrim=start={atrim_start:.4}:duration={source_dur:.4}"),
            "asetpts=PTS-STARTPTS".to_string(),
        ];
        let atempo_filters = build_atempo_filters(clip.speed);
        let has_speed = !atempo_filters.is_empty();
        af.extend(atempo_filters);
        if has_speed {
            af.push(format!("atrim=duration={:.4}", clip.duration));
            af.push("asetpts=PTS-STARTPTS".to_string());
        }
        if (clip.volume - 1.0).abs() > 0.001 {
            af.push(format!("volume={:.2}", clip.volume));
        }
        if clip.fade_in > 0.0 {
            af.push(format!("afade=t=in:ss=0:d={}", clip.fade_in));
        }
        if clip.fade_out > 0.0 {
            let st = (clip.duration - clip.fade_out).max(0.0);
            af.push(format!("afade=t=out:st={st:.2}:d={}", clip.fade_out));
        }
        if delay_ms > 0 {
            af.push(format!("adelay={delay_ms}|{delay_ms}"));
        }
        filter_parts.push(format!("[{input_idx}:a]{}[{a_tag}]", af.join(",")));
        audio_tags.push(format!("[{a_tag}]"));
    }

    let audio_out = if audio_tags.len() > 1 {
        let tag = "a_mixed".to_string();
        filter_parts.push(format!(
            "{}amix=inputs={}:duration=longest:dropout_transition=0,volume={}[{tag}]",
            audio_tags.join(""),
            audio_tags.len(),
            audio_tags.len()
        ));
        tag
    } else if audio_tags.len() == 1 {
        audio_tags[0].trim_matches(['[', ']']).to_string()
    } else {
        let idx = reg.add_anullsrc();
        format!("{idx}:a")
    };

    let mut args = vec!["-y".to_string()];
    args.extend(reg.inputs);
    if !filter_parts.is_empty() {
        args.push("-filter_complex_threads".to_string());
        args.push("2".to_string());
        args.push("-filter_complex".to_string());
        args.push(filter_parts.join(";"));
        args.push("-map".to_string());
        if audio_out.contains(':') {
            args.push(audio_out);
        } else {
            args.push(format!("[{audio_out}]"));
        }
    } else {
        args.push("-map".to_string());
        args.push(audio_out);
    }
    args.extend([
        "-vn".to_string(),
        "-c:a".to_string(),
        "aac".to_string(),
        "-b:a".to_string(),
        "256k".to_string(),
        "-ar".to_string(),
        "48000".to_string(),
        "-t".to_string(),
        format!("{safe_total_duration:.4}"),
        out_m4a.to_string_lossy().to_string(),
    ]);
    args
}

fn run_ffmpeg_monitored<F>(
    args: &[String],
    state: &Arc<ActiveExportState>,
    on_line: F,
) -> Result<(), String>
where
    F: Fn(&str),
{
    if state.cancelled.load(Ordering::SeqCst) {
        return Err("Exportación cancelada por el usuario.".to_string());
    }

    let mut child = hidden_command("ffmpeg")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "FFmpeg no está instalado o no se encuentra en el PATH del sistema.".to_string()
            } else {
                format!("No se pudo iniciar FFmpeg: {e}")
            }
        })?;

    let pid = child.id();
    let stderr = child.stderr.take();
    state.register_child(child);

    let mut stderr_tail = String::new();
    if let Some(err_stream) = stderr {
        let mut reader = BufReader::new(err_stream);
        let mut buf = Vec::new();
        while let Ok(n) = reader.read_until(b'\r', &mut buf) {
            if n == 0 {
                break;
            }
            let chunk = String::from_utf8_lossy(&buf);
            for line in chunk.lines() {
                on_line(line);
                if !line.trim().is_empty() {
                    stderr_tail.push_str(line);
                    stderr_tail.push('\n');
                    if stderr_tail.len() > 1600 {
                        let mut cut = stderr_tail.len() - 1200;
                        while cut < stderr_tail.len() && !stderr_tail.is_char_boundary(cut) {
                            cut += 1;
                        }
                        stderr_tail = stderr_tail[cut..].to_string();
                    }
                }
            }
            buf.clear();
        }
    }

    let exit_status = if let Some(mut c) = state.take_child_by_pid(pid) {
        c.wait()
            .map_err(|e| format!("Error esperando a FFmpeg: {e}"))?
    } else if state.cancelled.load(Ordering::SeqCst) {
        return Err("Exportación cancelada por el usuario.".to_string());
    } else {
        return Err("El proceso de exportación finalizó inesperadamente.".to_string());
    };

    if state.cancelled.load(Ordering::SeqCst) {
        return Err("Exportación cancelada por el usuario.".to_string());
    }

    if exit_status.success() {
        Ok(())
    } else {
        let mut diag_lines: Vec<&str> = stderr_tail
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with("frame=") && !l.starts_with("size="))
            .rev()
            .take(3)
            .collect();
        diag_lines.reverse();
        let detail = if diag_lines.is_empty() {
            String::new()
        } else {
            let joined = diag_lines.join(" | ");
            let truncated: String = joined.chars().take(360).collect();
            format!(": {truncated}")
        };
        Err(format!(
            "FFmpeg terminó con código {:?}{detail}",
            exit_status.code()
        ))
    }
}

pub fn export_project_natively<F>(
    options: ExportOptions,
    state: Arc<ActiveExportState>,
    on_progress: F,
) -> Result<ExportResult, String>
where
    F: Fn(ExportProgressPayload) + Send + Sync + 'static,
{
    let output_path = options.output_path.trim().to_string();
    if output_path.is_empty()
        || output_path.contains('\0')
        || !Path::new(&output_path).is_absolute()
        || !output_path.to_ascii_lowercase().ends_with(".mp4")
    {
        return Err("Ruta de exportación no válida (debe ser un archivo .mp4 absoluto).".to_string());
    }
    let parent = Path::new(&output_path)
        .parent()
        .ok_or_else(|| "La carpeta de destino no existe.".to_string())?;
    if !parent.is_dir() {
        return Err("La carpeta de destino no existe.".to_string());
    }

    let even = |v: Option<f64>, d: f64| -> u32 {
        let raw = finite(v).unwrap_or(d);
        let rounded = (raw / 2.0).round() * 2.0;
        rounded.clamp(16.0, 8192.0) as u32
    };
    let width = even(options.width, 1920.0);
    let height = even(options.height, 1080.0);
    let fps = finite(options.fps).unwrap_or(30.0).round().clamp(1.0, 120.0) as u32;
    let safe_total_duration = finite(options.total_duration)
        .unwrap_or(10.0)
        .clamp(0.1, 43200.0);
    let quality_preset = options.quality_preset.clone();

    let raw_tracks = options.tracks.unwrap_or_default();
    let mut visual_video_clips: Vec<CleanClip> = Vec::new();
    let mut visual_image_clips: Vec<CleanClip> = Vec::new();
    let mut eligible_audio_clips: Vec<CleanClip> = Vec::new();
    let mut text_clips: Vec<CleanClip> = Vec::new();
    let mut filter_layer_clips: Vec<CleanClip> = Vec::new();
    let mut sanitized_tracks: Vec<(bool, Vec<CleanClip>)> = Vec::new();
    let mut meta_map: HashMap<PathBuf, MediaMetadata> = HashMap::new();

    for (t_idx, track) in raw_tracks.into_iter().take(MAX_TRACKS).enumerate() {
        let is_muted = track.muted.unwrap_or(false);
        let is_hidden = track.hidden.unwrap_or(false);
        let mut track_clips = Vec::new();

        for raw_clip in track.clips.unwrap_or_default().into_iter().take(MAX_CLIPS_PER_TRACK) {
            let clip = sanitize_clip(raw_clip, t_idx);
            match clip.clip_type.as_str() {
                "video" => {
                    if let Some(ref p) = clip.path {
                        if !meta_map.contains_key(p) {
                            meta_map.insert(p.clone(), probe_metadata(p));
                        }
                        if !is_hidden {
                            visual_video_clips.push(clip.clone());
                        }
                        if !is_muted && !clip.muted && clip.volume > 0.005 && has_audio_stream(p) {
                            let mut ac = clip.clone();
                            ac.is_video_audio = true;
                            eligible_audio_clips.push(ac);
                        }
                    }
                }
                "image" => {
                    if clip.path.is_some() && !is_hidden {
                        visual_image_clips.push(clip.clone());
                    }
                }
                "audio" => {
                    if clip.path.is_some() && !is_muted && !clip.muted && clip.volume > 0.005 {
                        eligible_audio_clips.push(clip.clone());
                    }
                }
                "text" => {
                    if !is_hidden && !clip.text.trim().is_empty() {
                        text_clips.push(clip.clone());
                    }
                }
                "filter" => {
                    if !is_hidden {
                        filter_layer_clips.push(clip.clone());
                    }
                }
                _ => {}
            }
            track_clips.push(clip);
        }
        sanitized_tracks.push((is_hidden, track_clips));
    }

    let gpu = detect_gpu_encoder();
    let encoder_args = build_encoder_args(&gpu.encoder, quality_preset.as_deref());
    let hw_decode_cuda = gpu.hw_decode.as_deref() == Some("cuda");
    let cpu_cores = host_cpu_threads();

    // Cancelar cualquier exportación previa antes de arrancar
    state.cancel();
    state.cancelled.store(false, Ordering::SeqCst);

    let temp_guard = Arc::new(TempFilesGuard::new());
    let windows = if gpu.is_gpu {
        plan_chunk_windows(
            safe_total_duration,
            fps,
            gpu.max_parallel_workers,
            &sanitized_tracks,
        )
    } else {
        vec![(0.0, safe_total_duration)]
    };

    let started_at = Instant::now();
    let on_progress = Arc::new(on_progress);

    // RUTA PARALELA POR TRAMOS (GPU multi-sesión para videos >= 2 min):
    // Cada tramo codifica video en paralelo con NVDEC+NVENC y una sola pista de audio continua,
    // uniéndose al final con `-c copy` en ~2s sin recodificar ni cortes de audio.
    if windows.len() >= 2 {
        let num_workers = windows.len();
        let filter_threads = (cpu_cores / num_workers).clamp(2, 6);
        let sw_decode_threads = (cpu_cores / (num_workers * 2)).clamp(2, 4);
        let timescale = fps.saturating_mul(1000).max(30000);
        let run_id = Uuid::new_v4().simple().to_string();

        let chunk_done_cs: Vec<Arc<AtomicU64>> = (0..num_workers)
            .map(|_| Arc::new(AtomicU64::new(0)))
            .collect();
        let chunk_fps_x10: Vec<Arc<AtomicU64>> = (0..num_workers)
            .map(|_| Arc::new(AtomicU64::new(0)))
            .collect();
        let chunk_speed_x100: Vec<Arc<AtomicU64>> = (0..num_workers)
            .map(|_| Arc::new(AtomicU64::new(0)))
            .collect();

        let mut chunk_paths = Vec::with_capacity(num_workers);
        for i in 0..num_workers {
            let p = std::env::temp_dir().join(format!("cortex_chunk_{run_id}_{i}.mp4"));
            temp_guard.track(p.clone());
            chunk_paths.push(p);
        }
        let audio_path = std::env::temp_dir().join(format!("cortex_audio_{run_id}.m4a"));
        temp_guard.track(audio_path.clone());

        let emit_aggregate = {
            let done_ref = chunk_done_cs.clone();
            let fps_ref = chunk_fps_x10.clone();
            let speed_ref = chunk_speed_x100.clone();
            let on_prog = Arc::clone(&on_progress);
            Arc::new(move || {
                let total_done_sec: f64 = done_ref
                    .iter()
                    .map(|a| a.load(Ordering::Relaxed) as f64 / 100.0)
                    .sum();
                let total_fps: f64 = fps_ref
                    .iter()
                    .map(|a| a.load(Ordering::Relaxed) as f64 / 10.0)
                    .sum();
                let total_speed: f64 = speed_ref
                    .iter()
                    .map(|a| a.load(Ordering::Relaxed) as f64 / 100.0)
                    .sum();
                let pct = ((total_done_sec / safe_total_duration) * 98.0)
                    .round()
                    .clamp(1.0, 98.0) as u32;
                let remaining = (safe_total_duration - total_done_sec).max(0.0);
                let elapsed = started_at.elapsed().as_secs_f64();
                let effective_speed = if total_speed > 0.05 {
                    total_speed
                } else if elapsed > 1.0 && total_done_sec > 0.5 {
                    total_done_sec / elapsed
                } else {
                    0.0
                };
                let eta_seconds = if effective_speed > 0.05 {
                    Some((remaining / effective_speed).round() as u64)
                } else {
                    None
                };
                on_prog(ExportProgressPayload {
                    percent: pct,
                    fps: (total_fps * 10.0).round() / 10.0,
                    speed: (effective_speed * 100.0).round() / 100.0,
                    eta_seconds,
                    stage: "encoding".to_string(),
                    workers: num_workers as u32,
                    hw_decode: hw_decode_cuda,
                });
            })
        };

        let mut chunk_jobs: Vec<(usize, Vec<String>)> = Vec::with_capacity(num_workers);
        for (i, &(w_start, w_end)) in windows.iter().enumerate() {
            let w_dur = (w_end - w_start).max(0.05);
            let mut sliced = slice_clips_for_window(&sanitized_tracks, w_start, w_end);
            let mut chunk_ass: Option<PathBuf> = None;
            if !sliced.text_clips.is_empty() {
                sliced.text_clips.sort_by(|a, b| a.start.total_cmp(&b.start));
                let ass_content = build_ass_content(&sliced.text_clips, width, height);
                let ass_file = write_temp_ass(&ass_content)?;
                temp_guard.track(ass_file.clone());
                chunk_ass = Some(ass_file);
            }

            let graph = build_export_graph(
                width,
                height,
                fps,
                w_dur,
                &sliced.sanitized_tracks,
                &sliced.visual_video_clips,
                &sliced.visual_image_clips,
                &[],
                &sliced.filter_layer_clips,
                chunk_ass.as_deref(),
                GraphBuildConfig {
                    hw_decode_cuda,
                    sw_decode_threads,
                    video_only: true,
                    meta_map: meta_map.clone(),
                },
            );

            let mut args = vec!["-y".to_string()];
            args.extend(graph.inputs);
            if !graph.filter_parts.is_empty() {
                args.push("-filter_complex_threads".to_string());
                args.push(filter_threads.to_string());
                args.push("-filter_complex".to_string());
                args.push(graph.filter_parts.join(";"));
                args.push("-map".to_string());
                if graph.video_out.contains(':') {
                    args.push(graph.video_out);
                } else {
                    args.push(format!("[{}]", graph.video_out));
                }
            } else {
                args.push("-map".to_string());
                args.push(graph.video_out);
            }
            args.extend(encoder_args.iter().cloned());
            args.extend([
                "-an".to_string(),
                "-r".to_string(),
                fps.to_string(),
                "-video_track_timescale".to_string(),
                timescale.to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-t".to_string(),
                format!("{w_dur:.6}"),
                chunk_paths[i].to_string_lossy().to_string(),
            ]);
            chunk_jobs.push((i, args));
        }

        let audio_args =
            build_audio_only_args(&eligible_audio_clips, safe_total_duration, &audio_path);

        let first_err: Mutex<Option<String>> = Mutex::new(None);
        thread::scope(|s| {
            // Worker de audio continuo
            let audio_state = Arc::clone(&state);
            let audio_err = &first_err;
            s.spawn(move || {
                if let Err(e) = run_ffmpeg_monitored(&audio_args, &audio_state, |_| {}) {
                    if let Ok(mut g) = audio_err.lock() {
                        if g.is_none() {
                            *g = Some(e);
                        }
                    }
                    audio_state.cancel();
                }
            });

            // Workers de video en paralelo
            for (idx, args) in chunk_jobs {
                let st = Arc::clone(&state);
                let done_a = Arc::clone(&chunk_done_cs[idx]);
                let fps_a = Arc::clone(&chunk_fps_x10[idx]);
                let spd_a = Arc::clone(&chunk_speed_x100[idx]);
                let emit = Arc::clone(&emit_aggregate);
                let err_ref = &first_err;
                let w_dur = (windows[idx].1 - windows[idx].0).max(0.05);
                s.spawn(move || {
                    let res = run_ffmpeg_monitored(&args, &st, |line| {
                        if let Some(cur_sec) = parse_ffmpeg_time(line) {
                            let clamped = cur_sec.min(w_dur);
                            done_a.store((clamped * 100.0).round() as u64, Ordering::Relaxed);
                            if let Some(f) = parse_ffmpeg_metric(line, "fps=") {
                                fps_a.store((f * 10.0).round() as u64, Ordering::Relaxed);
                            }
                            if let Some(sp) = parse_ffmpeg_metric(line, "speed=") {
                                spd_a.store((sp * 100.0).round() as u64, Ordering::Relaxed);
                            }
                            emit();
                        }
                    });
                    if let Err(e) = res {
                        if let Ok(mut g) = err_ref.lock() {
                            if g.is_none() {
                                *g = Some(e);
                            }
                        }
                        st.cancel();
                    } else {
                        done_a.store((w_dur * 100.0).round() as u64, Ordering::Relaxed);
                        fps_a.store(0, Ordering::Relaxed);
                        spd_a.store(0, Ordering::Relaxed);
                        emit();
                    }
                });
            }
        });

        if state.cancelled.load(Ordering::SeqCst) {
            if let Ok(g) = first_err.lock() {
                if let Some(ref e) = *g {
                    return Err(e.clone());
                }
            }
            return Err("Exportación cancelada por el usuario.".to_string());
        }
        if let Ok(g) = first_err.lock() {
            if let Some(ref e) = *g {
                return Err(e.clone());
            }
        }

        // Unión sin recodificar (-c copy) en ~1–2s
        on_progress(ExportProgressPayload {
            percent: 99,
            fps: 0.0,
            speed: 0.0,
            eta_seconds: Some(2),
            stage: "merging".to_string(),
            workers: num_workers as u32,
            hw_decode: hw_decode_cuda,
        });

        let list_path = std::env::temp_dir().join(format!("cortex_concat_{run_id}.txt"));
        temp_guard.track(list_path.clone());
        let mut list_content = String::new();
        for p in &chunk_paths {
            let escaped = p.to_string_lossy().replace('\'', "'\\''");
            list_content.push_str(&format!("file '{escaped}'\n"));
        }
        fs::write(&list_path, list_content)
            .map_err(|e| format!("No se pudo escribir la lista de unión: {e}"))?;

        let merge_args = vec![
            "-y".to_string(),
            "-v".to_string(),
            "error".to_string(),
            "-f".to_string(),
            "concat".to_string(),
            "-safe".to_string(),
            "0".to_string(),
            "-i".to_string(),
            list_path.to_string_lossy().to_string(),
            "-i".to_string(),
            audio_path.to_string_lossy().to_string(),
            "-map".to_string(),
            "0:v:0".to_string(),
            "-map".to_string(),
            "1:a:0".to_string(),
            "-c".to_string(),
            "copy".to_string(),
            "-movflags".to_string(),
            "+faststart".to_string(),
            "-t".to_string(),
            format!("{safe_total_duration:.4}"),
            output_path.clone(),
        ];

        run_ffmpeg_monitored(&merge_args, &state, |_| {})?;

        on_progress(ExportProgressPayload {
            percent: 100,
            fps: 0.0,
            speed: 0.0,
            eta_seconds: Some(0),
            stage: "done".to_string(),
            workers: num_workers as u32,
            hw_decode: hw_decode_cuda,
        });
        return Ok(ExportResult {
            status: "completed".to_string(),
            output_path,
        });
    }

    // RUTA DE 1 SOLO PROCESO (videos cortos o CPU)
    let mut temp_ass_path: Option<PathBuf> = None;
    if !text_clips.is_empty() {
        text_clips.sort_by(|a, b| a.start.total_cmp(&b.start));
        let ass_content = build_ass_content(&text_clips, width, height);
        let ass_file = write_temp_ass(&ass_content)?;
        temp_guard.track(ass_file.clone());
        temp_ass_path = Some(ass_file);
    }

    let filter_threads = cpu_cores.clamp(2, 8);
    let sw_decode_threads = (cpu_cores / 2).clamp(2, 6);

    let graph = build_export_graph(
        width,
        height,
        fps,
        safe_total_duration,
        &sanitized_tracks,
        &visual_video_clips,
        &visual_image_clips,
        &eligible_audio_clips,
        &filter_layer_clips,
        temp_ass_path.as_deref(),
        GraphBuildConfig {
            hw_decode_cuda,
            sw_decode_threads,
            video_only: false,
            meta_map,
        },
    );

    let mut args = vec!["-y".to_string()];
    args.extend(graph.inputs);
    if !graph.filter_parts.is_empty() {
        args.push("-filter_complex_threads".to_string());
        args.push(filter_threads.to_string());
        args.push("-filter_complex".to_string());
        args.push(graph.filter_parts.join(";"));
        args.push("-map".to_string());
        if graph.video_out.contains(':') {
            args.push(graph.video_out);
        } else {
            args.push(format!("[{}]", graph.video_out));
        }
        args.push("-map".to_string());
        if graph.audio_out.contains(':') {
            args.push(graph.audio_out);
        } else {
            args.push(format!("[{}]", graph.audio_out));
        }
    } else {
        args.push("-map".to_string());
        args.push(graph.video_out);
        args.push("-map".to_string());
        args.push(graph.audio_out);
    }

    args.extend(encoder_args);
    args.extend([
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-c:a".to_string(),
        "aac".to_string(),
        "-b:a".to_string(),
        "256k".to_string(),
        "-ar".to_string(),
        "48000".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-t".to_string(),
        format!("{safe_total_duration:.4}"),
        output_path.clone(),
    ]);

    let on_prog = Arc::clone(&on_progress);
    run_ffmpeg_monitored(&args, &state, |line| {
        if let Some(cur_sec) = parse_ffmpeg_time(line) {
            let pct = ((cur_sec / safe_total_duration) * 100.0)
                .round()
                .clamp(1.0, 99.0) as u32;
            let cur_fps = parse_ffmpeg_metric(line, "fps=").unwrap_or(0.0);
            let cur_speed = parse_ffmpeg_metric(line, "speed=").unwrap_or(0.0);
            let remaining = (safe_total_duration - cur_sec).max(0.0);
            let elapsed = started_at.elapsed().as_secs_f64();
            let eff_speed = if cur_speed > 0.05 {
                cur_speed
            } else if elapsed > 1.0 && cur_sec > 0.5 {
                cur_sec / elapsed
            } else {
                0.0
            };
            let eta_seconds = if eff_speed > 0.05 {
                Some((remaining / eff_speed).round() as u64)
            } else {
                None
            };
            on_prog(ExportProgressPayload {
                percent: pct,
                fps: (cur_fps * 10.0).round() / 10.0,
                speed: (eff_speed * 100.0).round() / 100.0,
                eta_seconds,
                stage: "encoding".to_string(),
                workers: 1,
                hw_decode: hw_decode_cuda,
            });
        }
    })?;

    on_progress(ExportProgressPayload {
        percent: 100,
        fps: 0.0,
        speed: 0.0,
        eta_seconds: Some(0),
        stage: "done".to_string(),
        workers: 1,
        hw_decode: hw_decode_cuda,
    });
    Ok(ExportResult {
        status: "completed".to_string(),
        output_path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atempo_chain_stays_within_ffmpeg_bounds() {
        assert!(build_atempo_filters(1.0).is_empty());

        for speed in [0.25, 0.3, 0.5, 0.75, 1.5, 2.0, 2.4, 4.0, 8.0] {
            let filters = build_atempo_filters(speed);
            assert!(!filters.is_empty(), "expected atempo filters for speed {speed}");
            let mut product = 1.0;
            for f in &filters {
                let val: f64 = f
                    .strip_prefix("atempo=")
                    .expect("atempo prefix")
                    .parse()
                    .expect("numeric atempo");
                assert!(
                    (0.5 - 1e-6..=2.0 + 1e-6).contains(&val),
                    "atempo stage out of bounds: {val}"
                );
                product *= val;
            }
            assert!(
                (product - speed).abs() < 1e-3,
                "atempo product {product} != expected {speed}"
            );
        }
    }

    #[test]
    fn video_time_filters_scale_pts_and_source_duration() {
        let normal = build_video_time_filters("video", 1.5, 5.0, 1.0, 30);
        assert_eq!(normal[0], "trim=start=1.5000:duration=5.0000");
        assert_eq!(normal[1], "setpts=PTS-STARTPTS");
        assert_eq!(normal[2], "fps=30");

        let fast = build_video_time_filters("video", 0.0, 5.0, 2.4, 30);
        assert_eq!(fast[0], "trim=start=0.0000:duration=12.0000");
        assert_eq!(fast[1], "setpts=(PTS-STARTPTS)/2.400000");
        assert_eq!(fast[2], "fps=30");
        assert_eq!(fast[3], "trim=duration=5.0000");
        assert_eq!(fast[4], "setpts=PTS-STARTPTS");

        let image = build_video_time_filters("image", 0.0, 3.0, 2.0, 30);
        assert_eq!(image[0], "trim=duration=3.0000");
        assert_eq!(image[1], "setpts=PTS-STARTPTS");
    }

    #[test]
    fn scale_filters_support_high_zoom_and_precrop_when_centered() {
        let mut clip = sanitize_clip(
            ExportClip {
                id: "c1".to_string(),
                r#type: "video".to_string(),
                path: None,
                text: None,
                words: None,
                start: Some(0.0),
                duration: Some(5.0),
                offset: Some(0.0),
                scale: Some(5.0),
                pos_x: Some(0.0),
                pos_y: Some(0.0),
                opacity: Some(1.0),
                volume: Some(1.0),
                muted: Some(false),
                speed: Some(1.0),
                fade_in: Some(0.0),
                fade_out: Some(0.0),
                anim_in: None,
                anim_out: None,
                anim_loop: None,
                anim_in_duration: None,
                anim_out_duration: None,
                position_x: None,
                position_y: None,
                font_size: None,
                font_family: None,
                color: None,
                highlight_color: None,
                bg_color: None,
                stroke_color: None,
                stroke_width: None,
                uppercase: None,
                karaoke: None,
                is_subtitle: None,
                filter_id: None,
                filter_intensity: None,
                brightness: None,
                contrast: None,
                saturate: None,
                hue: None,
                blur: None,
                vignette: None,
                transition: None,
            },
            0,
        );
        let centered = build_scale_filters(&clip, 5.0, 1920, 1080);
        assert_eq!(centered.len(), 2);
        assert!(centered[0].starts_with("crop="));
        assert_eq!(centered[1], "scale=1920:1080:force_original_aspect_ratio=decrease");

        clip.pos_x = 15.0;
        let panned = build_scale_filters(&clip, 5.0, 1920, 1080);
        assert_eq!(panned, vec!["scale=9600:5400:force_original_aspect_ratio=decrease"]);
    }

    #[test]
    fn transcribe_mix_args_combines_multiple_clips_with_delay_and_speed() {
        let clips = vec![
            CleanTranscribeClip {
                path: PathBuf::from("/tmp/part1.mp3"),
                start: 0.0,
                duration: 10.0,
                offset: 0.0,
                volume: 1.0,
                speed: 1.0,
            },
            CleanTranscribeClip {
                path: PathBuf::from("/tmp/part2.mp3"),
                start: 10.0,
                duration: 5.0,
                offset: 2.0,
                volume: 1.0,
                speed: 2.0,
            },
        ];
        let args = build_transcribe_mix_args(&clips, Path::new("/tmp/out.wav"));
        let fc_idx = args.iter().position(|a| a == "-filter_complex").expect("filter_complex");
        let fc = &args[fc_idx + 1];
        assert!(fc.contains("[0:a]atrim=start=0.0000:duration=10.0000"));
        assert!(fc.contains("[1:a]atrim=start=0.0000:duration=10.0000"));
        assert!(fc.contains("atempo=2.000000"));
        assert!(fc.contains("adelay=10000"));
        assert!(fc.contains("amix=inputs=2:duration=longest:dropout_transition=0,volume=2[ta_mix]"));
        assert!(args.contains(&"-ss".to_string()));
        assert!(args.contains(&"15.0000".to_string()));
    }

    fn make_clean_clip(id: &str, clip_type: &str, track_index: usize, start: f64, duration: f64) -> CleanClip {
        CleanClip {
            id: id.to_string(),
            clip_type: clip_type.to_string(),
            path: Some(PathBuf::from(format!("/tmp/{id}.dat"))),
            text: String::new(),
            words: Vec::new(),
            start,
            duration,
            offset: 0.0,
            scale: 1.0,
            pos_x: 0.0,
            pos_y: 0.0,
            opacity: 1.0,
            volume: 1.0,
            muted: false,
            speed: 1.0,
            fade_in: 0.0,
            fade_out: 0.0,
            anim_in: "none".to_string(),
            anim_out: "none".to_string(),
            anim_loop: "none".to_string(),
            anim_in_duration: 0.6,
            anim_out_duration: 0.6,
            position_x: 50.0,
            position_y: 87.0,
            font_size: 50.0,
            font_family: Some("Bebas Neue".to_string()),
            color: Some("#FFFFFF".to_string()),
            highlight_color: Some("#00F2FE".to_string()),
            bg_color: Some("transparent".to_string()),
            stroke_color: Some("#000000".to_string()),
            stroke_width: 6.0,
            uppercase: true,
            karaoke: Some(true),
            is_subtitle: true,
            filter_id: None,
            filter_intensity: None,
            brightness: None,
            contrast: None,
            saturate: None,
            hue: None,
            blur: None,
            vignette: None,
            transition: None,
            track_index,
            is_video_audio: false,
        }
    }

    #[test]
    fn export_graph_isolates_transitions_uses_concat_base_inline_filter_and_static_png() {
        // Track 3 (base): 15m screenrecording + 5.53s outro with zoomin transition
        let bg_main = make_clean_clip("bg1", "video", 3, 0.0, 929.28);
        let mut bg_outro = make_clean_clip("bg2", "video", 3, 929.28, 5.53);
        bg_outro.transition = Some(ClipTransition {
            r#type: "zoomin".to_string(),
            duration: Some(0.8),
        });

        // Track 2 (filter): 7.72s Noir filter
        let mut noir = make_clean_clip("fl1", "filter", 2, 921.56, 7.72);
        noir.path = None;
        noir.filter_id = Some("noir".to_string());
        noir.filter_intensity = Some(1.0);

        // Track 1 (overlay): 5s intro video + 916.56s static PNG + 6.9s PNG with hblur transition
        let mut intro = make_clean_clip("intro", "video", 1, 0.0, 5.0);
        intro.scale = 0.9;
        intro.speed = 2.0;

        let mut logo = make_clean_clip("logo", "image", 1, 5.0, 916.56);
        logo.scale = 0.45;
        logo.pos_y = 20.0;

        let mut img2 = make_clean_clip("img2", "image", 1, 921.56, 6.9);
        img2.scale = 0.8;
        img2.pos_y = 10.0;
        img2.transition = Some(ClipTransition {
            r#type: "hblur".to_string(),
            duration: Some(0.8),
        });

        // Audio from split base video + standalone narration
        let mut bg_audio = bg_main.clone();
        bg_audio.is_video_audio = true;
        let narr = make_clean_clip("narr", "audio", 4, 0.0, 921.41);

        let sanitized_tracks = vec![
            (false, vec![intro.clone(), logo.clone(), img2.clone()]),
            (false, vec![noir.clone()]),
            (false, vec![bg_main.clone(), bg_outro.clone()]),
            (false, vec![narr.clone()]),
        ];

        let mut meta_map = HashMap::new();
        meta_map.insert(
            PathBuf::from("/tmp/bg1.dat"),
            MediaMetadata {
                duration: 1102.0,
                width: 1920,
                height: 1080,
                fps: 60.0,
                video_codec: "h264".to_string(),
                pix_fmt: "yuv420p".to_string(),
            },
        );

        let graph = build_export_graph(
            1920,
            1080,
            60,
            934.81,
            &sanitized_tracks,
            &[intro, bg_main, bg_outro],
            &[logo, img2],
            &[bg_audio, narr],
            &[noir],
            None,
            GraphBuildConfig {
                hw_decode_cuda: true,
                sw_decode_threads: 4,
                video_only: false,
                meta_map,
            },
        );

        let fc = graph.filter_parts.join(";");
        // Sin -loop 1 para imágenes estáticas ni -thread_queue_size en entradas (inválido en FFmpeg 9+)
        assert!(!graph.inputs.iter().any(|a| a == "-loop"), "unexpected -loop in inputs");
        assert!(
            !graph.inputs.iter().any(|a| a == "-thread_queue_size"),
            "unexpected -thread_queue_size in inputs"
        );
        // NVDEC activo para H.264 yuv420p
        assert!(graph.inputs.iter().any(|a| a == "-hwaccel"));
        assert!(graph.inputs.iter().any(|a| a == "cuda"));
        // Base track parte bg1 en [0..921.56] (puro yuv420p) + [921.56..928.88] (Noir) + [zoomin] + [bg2] => concat=n=4
        assert!(fc.contains("concat=n=4:v=1:a=0"), "expected 4-segment base concat: {fc}");
        assert!(!graph.inputs.iter().any(|a| a.starts_with("color=c=black:s=1920x1080")));
        // El tramo principal de 15 minutos (base_seg_0) NO tiene scale, pad, tpad ni format=gbrp
        let seg0 = graph
            .filter_parts
            .iter()
            .find(|p| p.ends_with("[base_seg_0]"))
            .expect("base_seg_0");
        assert!(!seg0.contains("scale="), "base_seg_0 should skip redundant scale: {seg0}");
        assert!(!seg0.contains("pad="), "base_seg_0 should skip redundant pad: {seg0}");
        assert!(!seg0.contains("tpad="), "base_seg_0 should skip redundant tpad: {seg0}");
        assert!(!seg0.contains("gbrp"), "base_seg_0 should not convert to gbrp: {seg0}");
        // Noir solo corre en los sub-segmentos afectados (base_seg_1 y base_seg_2), nunca sobre vis_base entero
        assert!(!fc.contains("[vis_base]format=gbrp"));
        assert!(fc.contains("[base_seg_1]format=gbrp"));
        assert!(fc.contains("vignette=angle="));
        // Transiciones aisladas a offset=0 (0.8s solamente)
        assert!(fc.contains("xfade=transition=zoomin:duration=0.800:offset=0"));
        assert!(fc.contains("xfade=transition=hblur:duration=0.800:offset=0"));
        // Sin split global
        assert!(!fc.contains("split["), "filter layer must not split full timeline: {fc}");
        // Imágenes estáticas usan eof_action=repeat (1 solo frame escalado)
        assert!(fc.contains("eof_action=repeat:enable='between(t,5.000,921.160)'"));
        assert!(fc.contains("eof_action=repeat:enable='between(t,921.960,928.460)'"));
        // El audio del video base dividido tiene su propia entrada de duración completa (no truncada)
        assert!(graph.inputs.iter().any(|a| a == "929.780"));
    }

    #[test]
    fn chunk_planner_splits_long_timeline_and_shifts_karaoke_words() {
        let bg = make_clean_clip("bg1", "video", 1, 0.0, 900.0);
        let mut sub = make_clean_clip("sub1", "text", 0, 310.0, 2.0);
        sub.text = "hola mundo".to_string();
        sub.words = vec![
            WordEntry::Obj {
                word: "hola".to_string(),
                start: Some(310.0),
                end: Some(311.0),
            },
            WordEntry::Obj {
                word: "mundo".to_string(),
                start: Some(311.0),
                end: Some(312.0),
            },
        ];
        let tracks = vec![(false, vec![sub]), (false, vec![bg])];

        let windows = plan_chunk_windows(900.0, 60, 3, &tracks);
        assert_eq!(windows.len(), 3);
        assert!((windows[0].0 - 0.0).abs() < 1e-6);
        assert!((windows[2].1 - 900.0).abs() < 1e-6);

        let w1 = slice_clips_for_window(&tracks, windows[1].0, windows[1].1);
        assert_eq!(w1.visual_video_clips.len(), 1);
        assert!((w1.visual_video_clips[0].offset - windows[1].0).abs() < 1e-3);
        assert_eq!(w1.text_clips.len(), 1);
        assert!((w1.text_clips[0].start - (310.0 - windows[1].0)).abs() < 1e-3);
        assert!(
            (w1.text_clips[0].words[1].start().unwrap() - (311.0 - windows[1].0)).abs() < 1e-3
        );
    }

    #[test]
    fn encoder_presets_and_metric_parser_work() {
        let fast = build_encoder_args("h264_nvenc", Some("fast"));
        assert!(fast.contains(&"p1".to_string()));
        let bal = build_encoder_args("h264_nvenc", Some("balanced"));
        assert!(bal.contains(&"p3".to_string()));
        let high = build_encoder_args("h264_nvenc", Some("high"));
        assert!(high.contains(&"p6".to_string()));
        assert!(high.contains(&"-spatial-aq".to_string()));

        let line = "frame= 2400 fps=285.4 q=19.0 size= 24576kB time=00:00:40.00 bitrate=5033.2kbits/s speed=4.76x";
        assert_eq!(parse_ffmpeg_metric(line, "fps="), Some(285.4));
        assert_eq!(parse_ffmpeg_metric(line, "speed="), Some(4.76));
    }

    #[test]
    fn ass_deduplicates_identical_subtitle_styles() {
        let mut clips = Vec::new();
        for i in 0..50 {
            let mut sub = make_clean_clip(&format!("sub_{i}"), "text", 5, i as f64, 0.9);
            sub.text = format!("PALABRA {i}");
            clips.push(sub);
        }
        let mut title = make_clean_clip("title", "text", 0, 10.0, 5.0);
        title.font_size = 100.0;
        title.color = Some("#00e5ff".to_string());
        title.is_subtitle = false;
        title.karaoke = Some(false);
        title.text = "¿PREGUNTA?".to_string();
        clips.push(title);

        let ass = build_ass_content(&clips, 1920, 1080);
        let style_count = ass.lines().filter(|l| l.starts_with("Style: ")).count();
        assert_eq!(style_count, 2, "expected 2 deduplicated ASS styles, got {style_count}");
    }
}
