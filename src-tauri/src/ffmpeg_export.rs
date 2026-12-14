use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use uuid::Uuid;

use crate::effects::{
    build_ffmpeg_filter_chain, clamp_transition_duration, compute_filter_params, is_adjacent,
    transition_xfade_name, ClipTransition,
};
use crate::media::has_audio_stream;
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
    pub child: Mutex<Option<Child>>,
    pub cancelled: AtomicBool,
}

impl ActiveExportState {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            cancelled: AtomicBool::new(false),
        }
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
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
                return GpuEncoderInfo {
                    encoder: "h264_nvenc".to_string(),
                    is_gpu: true,
                    name: "NVIDIA NVENC (GPU Hardware)".to_string(),
                    args: [
                        "-c:v",
                        "h264_nvenc",
                        "-preset",
                        "p4",
                        "-rc",
                        "vbr",
                        "-cq",
                        "19",
                        "-spatial-aq",
                        "1",
                        "-temporal-aq",
                        "1",
                        "-rc-lookahead",
                        "8",
                        "-profile:v",
                        "high",
                        "-b:v",
                        "0",
                    ]
                    .iter()
                    .map(|s| s.to_string())
                    .collect(),
                };
            }

            if encoders_out.contains("h264_videotoolbox") && probe_encoder_works("h264_videotoolbox") {
                return GpuEncoderInfo {
                    encoder: "h264_videotoolbox".to_string(),
                    is_gpu: true,
                    name: "Apple VideoToolbox (GPU Hardware)".to_string(),
                    args: ["-c:v", "h264_videotoolbox", "-q:v", "65", "-profile:v", "high"]
                        .iter()
                        .map(|s| s.to_string())
                        .collect(),
                };
            }

            if encoders_out.contains("h264_qsv") && probe_encoder_works("h264_qsv") {
                return GpuEncoderInfo {
                    encoder: "h264_qsv".to_string(),
                    is_gpu: true,
                    name: "Intel QuickSync (GPU Hardware)".to_string(),
                    args: ["-c:v", "h264_qsv", "-preset", "faster", "-global_quality", "20"]
                        .iter()
                        .map(|s| s.to_string())
                        .collect(),
                };
            }

            if encoders_out.contains("h264_amf") && probe_encoder_works("h264_amf") {
                return GpuEncoderInfo {
                    encoder: "h264_amf".to_string(),
                    is_gpu: true,
                    name: "AMD AMF (GPU Hardware)".to_string(),
                    args: [
                        "-c:v",
                        "h264_amf",
                        "-quality",
                        "balanced",
                        "-rc",
                        "cqp",
                        "-qp_i",
                        "19",
                        "-qp_p",
                        "19",
                    ]
                    .iter()
                    .map(|s| s.to_string())
                    .collect(),
                };
            }

            GpuEncoderInfo {
                encoder: "libx264".to_string(),
                is_gpu: false,
                name: "CPU Multithread (libx264)".to_string(),
                args: [
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "19",
                    "-threads",
                    "0",
                ]
                .iter()
                .map(|s| s.to_string())
                .collect(),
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
        position_y: finite(c.position_y).unwrap_or(87.0),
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
    filters: Vec<String>,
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

    let mut filters = Vec::new();
    if clip.opacity < 0.999 || in_alpha || out_alpha {
        filters.push("format=rgba".to_string());
        if clip.opacity < 0.999 {
            filters.push(format!("colorchannelmixer=aa={:.2}", clip.opacity));
        }
        if in_alpha {
            filters.push(format!("fade=t=in:st=0:d={in_dur:.3}:alpha=1"));
        }
        if out_alpha {
            let fade_out_start = (dur - out_dur).max(0.0);
            filters.push(format!(
                "fade=t=out:st={fade_out_start:.3}:d={out_dur:.3}:alpha=1"
            ));
        }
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
        filters,
        x_expr,
        y_expr,
        start,
        end,
    }
}

fn build_ass_content(text_clips: &[CleanClip], width: u32, height: u32) -> String {
    let scale_factor = height as f64 / 1080.0;
    let mut styles_section = String::new();
    let mut events_section = String::new();

    for (idx, t) in text_clips.iter().enumerate() {
        let style_name = format!("SubStyle_{idx}");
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

        styles_section.push_str(&format!(
            "Style: {style_name},{font_name},{font_size},{base_color},&H000000FF,{stroke_color},{back_color},-1,0,0,0,100,100,0,0,{border_style},{outline_val},{shadow_val},5,0,0,0,1\n"
        ));

        let pos_x = (width as f64 / 2.0).round() as i32;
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

pub fn export_project_natively<F>(
    options: ExportOptions,
    state: Arc<ActiveExportState>,
    on_progress: F,
) -> Result<ExportResult, String>
where
    F: Fn(u32) + Send + Sync + 'static,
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

    let raw_tracks = options.tracks.unwrap_or_default();
    let mut visual_video_clips: Vec<CleanClip> = Vec::new();
    let mut visual_image_clips: Vec<CleanClip> = Vec::new();
    let mut eligible_audio_clips: Vec<CleanClip> = Vec::new();
    let mut text_clips: Vec<CleanClip> = Vec::new();
    let mut filter_layer_clips: Vec<CleanClip> = Vec::new();
    let mut sanitized_tracks: Vec<(bool, Vec<CleanClip>)> = Vec::new();

    for (t_idx, track) in raw_tracks.into_iter().take(MAX_TRACKS).enumerate() {
        let is_muted = track.muted.unwrap_or(false);
        let is_hidden = track.hidden.unwrap_or(false);
        let mut track_clips = Vec::new();

        for raw_clip in track.clips.unwrap_or_default().into_iter().take(MAX_CLIPS_PER_TRACK) {
            let clip = sanitize_clip(raw_clip, t_idx);
            match clip.clip_type.as_str() {
                "video" => {
                    if let Some(ref p) = clip.path {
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

    // Subtítulos ASS temporales
    let mut temp_ass_path: Option<PathBuf> = None;
    if !text_clips.is_empty() {
        text_clips.sort_by(|a, b| a.start.total_cmp(&b.start));
        let ass_content = build_ass_content(&text_clips, width, height);
        temp_ass_path = Some(write_temp_ass(&ass_content)?);
    }

    // Asegurar limpieza del archivo ASS al terminar (éxito, error o cancelación)
    struct AssGuard(Option<PathBuf>);
    impl Drop for AssGuard {
        fn drop(&mut self) {
            if let Some(ref p) = self.0 {
                let _ = fs::remove_file(p);
            }
        }
    }
    let _ass_guard = AssGuard(temp_ass_path.clone());

    // Transiciones entre clips visuales adyacentes y unidades visuales (ordenados antes de construir entradas)
    let blur_scale = (width.min(height) as f64) / 1080.0;
    let mut visual_clips = visual_video_clips.clone();
    visual_clips.extend(visual_image_clips.clone());
    let visual_by_id: HashMap<String, CleanClip> = visual_clips
        .iter()
        .map(|c| (c.id.clone(), c.clone()))
        .collect();

    let mut transition_in: HashMap<String, TransitionEntry> = HashMap::new();
    let mut transition_out: HashMap<String, TransitionEntry> = HashMap::new();

    for (is_hidden, clips) in &sanitized_tracks {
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

    // Componer todas las capas visuales y de filtro en orden estricto de pistas de ABAJO hacia ARRIBA
    // (track_index mayor = detrás, track_index 0 = delante), igual que CapCut y la vista previa:
    // una pista de filtro solo afecta a las pistas visuales que estén DEBAJO de ella (track_index mayor).
    enum CompositeStep {
        Visual(VisualUnit),
        Filter(CleanClip),
    }

    impl CompositeStep {
        fn track_index(&self) -> usize {
            match self {
                CompositeStep::Visual(u) => u.track_index,
                CompositeStep::Filter(f) => f.track_index,
            }
        }
        fn start_time(&self) -> f64 {
            match self {
                CompositeStep::Visual(u) => u.clips.first().map(|c| c.start).unwrap_or(0.0),
                CompositeStep::Filter(f) => f.start,
            }
        }
    }

    let mut composite_steps: Vec<CompositeStep> = units.into_iter().map(CompositeStep::Visual).collect();
    composite_steps.extend(filter_layer_clips.into_iter().map(CompositeStep::Filter));
    composite_steps.sort_by(|a, b| {
        b.track_index()
            .cmp(&a.track_index())
            .then_with(|| a.start_time().total_cmp(&b.start_time()))
    });

    // Ruta rápida de video base directo: si la capa más profunda (primera en componerse) es un video
    // a pantalla completa desde t=0 sin animaciones ni opacidad parcial, evitamos el lienzo negro y el overlay RGBA.
    let use_direct_base = matches!(
        composite_steps.first(),
        Some(CompositeStep::Visual(u)) if u.clips.len() == 1 && {
            let c = &u.clips[0];
            c.clip_type == "video"
                && c.start <= 0.01
                && c.duration >= safe_total_duration - 0.05
                && (c.scale - 1.0).abs() < 0.0001
                && c.pos_x.abs() < 0.001
                && c.pos_y.abs() < 0.001
                && c.opacity >= 0.999
                && c.anim_in == "none"
                && c.anim_out == "none"
                && c.anim_loop == "none"
        }
    );

    let mut inputs: Vec<String> = Vec::new();
    let mut filter_parts: Vec<String> = Vec::new();
    let mut current_video_out = String::new();
    let mut input_index: usize = 0;

    if !use_direct_base {
        inputs.extend([
            "-f".to_string(),
            "lavfi".to_string(),
            "-i".to_string(),
            format!("color=c=black:s={width}x{height}:r={fps}:d={safe_total_duration}"),
        ]);
        current_video_out = "0:v".to_string();
        input_index = 1;
    }

    let mut clip_input_map: HashMap<String, usize> = HashMap::new();
    let mut pre_seeked_ids: HashSet<String> = HashSet::new();
    let mut audio_entries: Vec<(usize, CleanClip)> = Vec::new();

    for v in &visual_video_clips {
        if let Some(ref p) = v.path {
            // Fast input-side seeking (-ss antes de -i): salta instantáneamente al keyframe en clips recortados
            if v.offset > 0.05 {
                inputs.push("-ss".to_string());
                inputs.push(format!("{:.3}", v.offset));
                pre_seeked_ids.insert(v.id.clone());
            }
            inputs.push("-i".to_string());
            inputs.push(p.to_string_lossy().to_string());
            clip_input_map.insert(v.id.clone(), input_index);
            input_index += 1;
        }
    }
    for img in &visual_image_clips {
        if let Some(ref p) = img.path {
            inputs.push("-loop".to_string());
            inputs.push("1".to_string());
            inputs.push("-i".to_string());
            inputs.push(p.to_string_lossy().to_string());
            clip_input_map.insert(img.id.clone(), input_index);
            input_index += 1;
        }
    }
    for a in &eligible_audio_clips {
        if a.is_video_audio {
            if let Some(&existing) = clip_input_map.get(&a.id) {
                audio_entries.push((existing, a.clone()));
                continue;
            }
        }
        if let Some(ref p) = a.path {
            if a.offset > 0.05 {
                inputs.push("-ss".to_string());
                inputs.push(format!("{:.3}", a.offset));
                pre_seeked_ids.insert(a.id.clone());
            }
            inputs.push("-i".to_string());
            inputs.push(p.to_string_lossy().to_string());
            audio_entries.push((input_index, a.clone()));
            clip_input_map.insert(a.id.clone(), input_index);
            input_index += 1;
        }
    }

    let build_clip_stream = |clip: &CleanClip,
                             tag: &str,
                             relative: bool,
                             force_rgba: bool,
                             parts: &mut Vec<String>|
     -> OverlayConfig {
        let idx = *clip_input_map.get(&clip.id).unwrap_or(&0);
        let cfg = build_visual_overlay_config(clip, width, height, relative);
        let trim_start = if pre_seeked_ids.contains(&clip.id) {
            0.0
        } else {
            clip.offset
        };
        let mut f = build_video_time_filters(&clip.clip_type, trim_start, clip.duration, clip.speed, fps);

        let loop_scale_mult = match clip.anim_loop.as_str() {
            "pan_left" | "pan_right" => 1.14,
            "handheld" | "rock_swing" => 1.06,
            _ => 1.0,
        };
        let eff_scale = clip.scale * loop_scale_mult;
        f.extend(build_scale_filters(clip, eff_scale, width, height));
        if matches!(clip.anim_loop.as_str(), "ken_burns_in" | "ken_burns_out") {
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
        let needs_rgba = force_rgba
            || clip.clip_type == "image"
            || !fp_chain.is_empty()
            || !cfg.filters.is_empty();
        if needs_rgba {
            f.push("format=rgba".to_string());
        }
        f.extend(fp_chain);
        f.extend(cfg.filters.iter().cloned());

        parts.push(format!("[{idx}:v]{}[{tag}]", f.join(",")));
        cfg
    };

    let mut has_visual_below = false;
    for (step_idx, step) in composite_steps.iter().enumerate() {
        match step {
            CompositeStep::Visual(unit) => {
                let u = step_idx;
                let out_tag = format!("vis_stage_{u}");
                has_visual_below = true;
                if step_idx == 0 && use_direct_base {
                    let clip = &unit.clips[0];
                    let idx = *clip_input_map.get(&clip.id).unwrap_or(&0);
                    let trim_start = if pre_seeked_ids.contains(&clip.id) {
                        0.0
                    } else {
                        clip.offset
                    };
                    let mut f = build_video_time_filters(
                        &clip.clip_type,
                        trim_start,
                        clip.duration,
                        clip.speed,
                        fps,
                    );
                    f.push(format!("scale={width}:{height}:force_original_aspect_ratio=decrease"));
                    f.push(format!("pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black"));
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
                        f.push("format=rgba".to_string());
                        f.extend(fp_chain);
                    }
                    filter_parts.push(format!("[{idx}:v]{}[{out_tag}]", f.join(",")));
                    current_video_out = out_tag;
                    continue;
                }
                if unit.clips.len() == 1 {
                    let clip = &unit.clips[0];
                    let clip_tag = format!("vis_clip_{u}");
                    let shifted_tag = format!("vis_shift_{u}");
                    let cfg = build_clip_stream(clip, &clip_tag, false, false, &mut filter_parts);
                    filter_parts.push(format!("[{clip_tag}]setpts=PTS+{:.3}/TB[{shifted_tag}]", cfg.start));
                    filter_parts.push(format!(
                        "[{current_video_out}][{shifted_tag}]overlay=x='{}':y='{}':eof_action=pass:enable='between(t,{},{})'[{out_tag}]",
                        cfg.x_expr, cfg.y_expr, cfg.start, cfg.end
                    ));
                    current_video_out = out_tag;
                    continue;
                }

                let mut full_tags = Vec::new();
                let mut lengths = Vec::new();
                for (i, clip) in unit.clips.iter().enumerate() {
                    let clip_tag = format!("vis_c{u}_{i}");
                    let base_tag = format!("vis_base{u}_{i}");
                    let full_tag = format!("vis_full{u}_{i}");
                    let cfg = build_clip_stream(clip, &clip_tag, true, true, &mut filter_parts);
                    let pre = transition_in.get(&clip.id).map(|t| t.duration / 2.0).unwrap_or(0.0);
                    let post = transition_out.get(&clip.id).map(|t| t.duration / 2.0).unwrap_or(0.0);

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
                filter_parts.push(format!("[{acc_tag}]setpts=PTS-STARTPTS+{chain_start:.3}/TB[{shifted_tag}]"));
                filter_parts.push(format!(
                    "[{current_video_out}][{shifted_tag}]overlay=x=0:y=0:eof_action=pass:enable='between(t,{chain_start},{chain_end})'[{out_tag}]"
                ));
                current_video_out = out_tag;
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
                let chain = build_ffmpeg_filter_chain(fp, blur_scale);
                if chain.is_empty() {
                    continue;
                }
                let start = fc.start;
                let end = fc.start + fc.duration;
                let out_tag = format!("fl_out_{step_idx}");
                if start <= 0.01 && end >= safe_total_duration - 0.05 {
                    filter_parts.push(format!(
                        "[{current_video_out}]format=rgba,{}[{out_tag}]",
                        chain.join(",")
                    ));
                } else {
                    let base_tag = format!("fl_base_{step_idx}");
                    let src_tag = format!("fl_src_{step_idx}");
                    let fx_tag = format!("fl_fx_{step_idx}");
                    filter_parts.push(format!("[{current_video_out}]split[{base_tag}][{src_tag}]"));
                    filter_parts.push(format!("[{src_tag}]format=rgba,{}[{fx_tag}]", chain.join(",")));
                    filter_parts.push(format!(
                        "[{base_tag}][{fx_tag}]overlay=x=0:y=0:eof_action=pass:enable='between(t,{start:.3},{end:.3})'[{out_tag}]"
                    ));
                }
                current_video_out = out_tag;
            }
        }
    }

    if let Some(ref ass_path) = temp_ass_path {
        let sub_tag = "v_with_subs".to_string();
        let escaped = escape_ffmpeg_filter_path(&ass_path.to_string_lossy());
        filter_parts.push(format!("[{current_video_out}]ass='{escaped}'[{sub_tag}]"));
        current_video_out = sub_tag;
    }

    // Audio mix
    let mut audio_tags = Vec::new();
    for (idx, (input_idx, clip)) in audio_entries.iter().enumerate() {
        let a_tag = format!("a_track_{idx}");
        let delay_ms = (clip.start * 1000.0).round() as i64;
        let atrim_start = if pre_seeked_ids.contains(&clip.id) {
            0.0
        } else {
            clip.offset
        };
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

    let current_audio_out = if audio_tags.len() > 1 {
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
        inputs.push("-f".to_string());
        inputs.push("lavfi".to_string());
        inputs.push("-i".to_string());
        inputs.push("anullsrc=r=48000:cl=stereo".to_string());
        format!("{input_index}:a")
    };

    let mut args = vec!["-y".to_string(), "-threads".to_string(), "0".to_string()];
    args.extend(inputs);
    if !filter_parts.is_empty() {
        args.push("-filter_complex_threads".to_string());
        args.push("0".to_string());
        args.push("-filter_complex".to_string());
        args.push(filter_parts.join(";"));
        args.push("-map".to_string());
        args.push(format!("[{current_video_out}]"));
        args.push("-map".to_string());
        if current_audio_out.contains(':') {
            args.push(current_audio_out);
        } else {
            args.push(format!("[{current_audio_out}]"));
        }
    } else {
        args.push("-map".to_string());
        args.push(current_video_out);
        args.push("-map".to_string());
        args.push(current_audio_out);
    }

    let gpu = detect_gpu_encoder();
    args.extend(gpu.args);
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
        safe_total_duration.to_string(),
        output_path.clone(),
    ]);

    // Cancelar cualquier exportación previa antes de arrancar
    state.cancel();
    state.cancelled.store(false, Ordering::SeqCst);

    let mut child = hidden_command("ffmpeg")
        .args(&args)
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

    let stderr = child.stderr.take();
    if let Ok(mut guard) = state.child.lock() {
        *guard = Some(child);
    }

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
                if let Some(cur_sec) = parse_ffmpeg_time(line) {
                    let pct = ((cur_sec / safe_total_duration) * 100.0).round().clamp(1.0, 99.0) as u32;
                    on_progress(pct);
                }
                if !line.trim().is_empty() {
                    stderr_tail.push_str(line);
                    stderr_tail.push('\n');
                    if stderr_tail.len() > 1600 {
                        let cut = stderr_tail.len() - 1200;
                        stderr_tail = stderr_tail[cut..].to_string();
                    }
                }
            }
            buf.clear();
        }
    }

    let exit_status = {
        let mut guard = state.child.lock().map_err(|_| "Error interno de exportación.".to_string())?;
        if let Some(mut c) = guard.take() {
            c.wait().map_err(|e| format!("Error esperando a FFmpeg: {e}"))?
        } else if state.cancelled.load(Ordering::SeqCst) {
            return Err("Exportación cancelada por el usuario.".to_string());
        } else {
            return Err("El proceso de exportación finalizó inesperadamente.".to_string());
        }
    };

    if state.cancelled.load(Ordering::SeqCst) {
        return Err("Exportación cancelada por el usuario.".to_string());
    }

    if exit_status.success() {
        on_progress(100);
        Ok(ExportResult {
            status: "completed".to_string(),
            output_path,
        })
    } else {
        let last_line = stderr_tail
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("");
        let detail = if last_line.is_empty() {
            String::new()
        } else {
            format!(": {last_line}")
        };
        Err(format!(
            "FFmpeg terminó con código {:?}{detail}",
            exit_status.code()
        ))
    }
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
}
