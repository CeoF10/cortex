use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub const VIDEO_EXTS: &[&str] = &["mp4", "mov", "webm", "mkv", "avi"];
pub const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];
pub const AUDIO_EXTS: &[&str] = &["mp3", "wav", "aac", "m4a", "ogg", "flac"];

/// Helper para ocultar la ventana de consola en Windows al invocar procesos hijo (ffmpeg/ffprobe/python).
pub fn hidden_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub fn is_allowed_media_ext(path: &Path) -> bool {
    let ext = match path.extension().and_then(|e| e.to_str()) {
        Some(e) => e.to_ascii_lowercase(),
        None => return false,
    };
    VIDEO_EXTS.contains(&ext.as_str())
        || IMAGE_EXTS.contains(&ext.as_str())
        || AUDIO_EXTS.contains(&ext.as_str())
}

pub fn media_type_from_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if IMAGE_EXTS.contains(&ext.as_str()) {
        "image"
    } else if AUDIO_EXTS.contains(&ext.as_str()) {
        "audio"
    } else {
        "video"
    }
}

pub fn mime_type_from_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        _ => "application/octet-stream",
    }
}

/// Verifica que una ruta sea un archivo multimedia real, absoluto y fuera de directorios sensibles del SO.
pub fn resolve_allowed_media_file(raw_path: &str) -> Option<PathBuf> {
    if raw_path.is_empty() || raw_path.contains('\0') {
        return None;
    }
    // Bloquear rutas de dispositivo en Windows (\\.\, \\?\)
    if raw_path.starts_with("\\\\.\\") || raw_path.starts_with("\\\\?\\") {
        return None;
    }

    let path = Path::new(raw_path);
    if !path.is_absolute() || !is_allowed_media_ext(path) {
        return None;
    }

    let canonical = fs::canonicalize(path).ok()?;
    if !is_allowed_media_ext(&canonical) {
        return None;
    }

    let normalized = canonical.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    #[cfg(not(target_os = "windows"))]
    {
        for prefix in ["/etc/", "/proc/", "/sys/", "/dev/", "/boot/"] {
            if normalized.starts_with(prefix) {
                return None;
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        let stripped = normalized.trim_start_matches("//?/");
        if stripped.len() > 3
            && stripped.as_bytes()[1] == b':'
            && (stripped[2..].starts_with("/windows/system32/")
                || stripped[2..].starts_with("/windows/syswow64/"))
        {
            return None;
        }
    }

    let meta = fs::metadata(&canonical).ok()?;
    if meta.is_file() {
        Some(canonical)
    } else {
        None
    }
}

/// Convierte "30000/1001" en 29.97 de forma segura (sin eval).
pub fn parse_frame_rate(rate: &str) -> f64 {
    let trimmed = rate.trim();
    if trimmed.is_empty() {
        return 30.0;
    }
    let fps = if let Some((num_s, den_s)) = trimmed.split_once('/') {
        let num = num_s.trim().parse::<f64>().unwrap_or(0.0);
        let den = den_s.trim().parse::<f64>().unwrap_or(0.0);
        if den > 0.0 {
            num / den
        } else {
            0.0
        }
    } else {
        trimmed.parse::<f64>().unwrap_or(0.0)
    };

    if fps.is_finite() && fps > 0.0 {
        (fps * 100.0).round() / 100.0
    } else {
        30.0
    }
}

/// Convierte una ruta local absoluta al esquema seguro media://local/?path=...
pub fn to_media_url(file_path: &Path) -> String {
    let raw = file_path.to_string_lossy();
    let encoded: String = url::form_urlencoded::byte_serialize(raw.as_bytes()).collect();
    format!("media://local/?path={encoded}")
}

/// Limpia el nombre de la tipografía para libass evitando inyección de saltos de línea o comas.
pub fn clean_font_name(font_family: Option<&str>) -> String {
    let Some(raw) = font_family else {
        return "Montserrat".to_string();
    };
    let first = raw.split([',', '\r', '\n']).next().unwrap_or("");
    let cleaned: String = first
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == ' ' || *c == '_' || *c == '-')
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "Montserrat".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

/// Convierte color HEX (#RRGGBB o #RGB) o RGBA a formato ASS (&HAABBGGRR&).
pub fn color_to_ass(color: Option<&str>, default_alpha: u8) -> String {
    let Some(raw) = color else {
        return "&H00FFFFFF&".to_string();
    };
    let s = raw.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("transparent") {
        return "&H00FFFFFF&".to_string();
    }

    if s.starts_with("rgb(") || s.starts_with("rgba(") {
        if let (Some(open), Some(close)) = (s.find('('), s.rfind(')')) {
            let parts: Vec<&str> = s[open + 1..close].split(',').map(|p| p.trim()).collect();
            if parts.len() == 3 || parts.len() == 4 {
                if let (Ok(r), Ok(g), Ok(b)) = (
                    parts[0].parse::<f64>(),
                    parts[1].parse::<f64>(),
                    parts[2].parse::<f64>(),
                ) {
                    let rb = r.round().clamp(0.0, 255.0) as u8;
                    let gb = g.round().clamp(0.0, 255.0) as u8;
                    let bb = b.round().clamp(0.0, 255.0) as u8;
                    let opacity = if parts.len() == 4 {
                        parts[3].parse::<f64>().unwrap_or(1.0).clamp(0.0, 1.0)
                    } else {
                        1.0
                    };
                    let ab = ((1.0 - opacity) * 255.0).round().clamp(0.0, 255.0) as u8;
                    return format!("&H{ab:02X}{bb:02X}{gb:02X}{rb:02X}&");
                }
            }
        }
    }

    let clean = s.trim_start_matches('#').trim();
    let hex6: Option<String> = if clean.len() == 3 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(clean.chars().flat_map(|c| [c, c]).collect())
    } else if clean.len() == 6 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(clean.to_string())
    } else {
        None
    };

    if let Some(h) = hex6 {
        let r = &h[0..2];
        let g = &h[2..4];
        let b = &h[4..6];
        return format!("&H{default_alpha:02X}{b}{g}{r}&").to_ascii_uppercase();
    }

    "&H00FFFFFF&".to_string()
}

/// Sanitiza texto para evitar inyecciones de etiquetas ASS ({, }, \, saltos de línea).
pub fn sanitize_ass_text(input: &str, allow_newlines: bool) -> String {
    let replaced = input.replace('\\', "/").replace('{', "(").replace('}', ")");
    if allow_newlines {
        replaced.replace("\r\n", "\\N").replace('\n', "\\N").replace('\r', "\\N")
    } else {
        let mut out = String::with_capacity(replaced.len());
        let mut prev_nl = false;
        for ch in replaced.chars() {
            if ch == '\r' || ch == '\n' {
                if !prev_nl {
                    out.push(' ');
                    prev_nl = true;
                }
            } else {
                out.push(ch);
                prev_nl = false;
            }
        }
        out
    }
}

/// Escapa una ruta de archivo para su uso seguro dentro del filtro `ass=` de FFmpeg (Windows y Linux).
pub fn escape_ffmpeg_filter_path(file_path: &str) -> String {
    let mut out = String::with_capacity(file_path.len() + 16);
    for ch in file_path.chars() {
        match ch {
            '\\' => out.push('/'),
            ':' => out.push_str("\\:"),
            '\'' => out.push_str("\\\\'"),
            '[' => out.push_str("\\["),
            ']' => out.push_str("\\]"),
            ',' => out.push_str("\\,"),
            ';' => out.push_str("\\;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Parsea una cabecera HTTP Range (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`).
pub enum RangeResult {
    Satisfiable(u64, u64),
    Unsatisfiable,
}

pub fn parse_http_range(range_header: &str, file_size: u64) -> RangeResult {
    if file_size == 0 {
        return RangeResult::Unsatisfiable;
    }
    let trimmed = range_header.trim();
    let Some(spec) = trimmed.strip_prefix("bytes=") else {
        return RangeResult::Unsatisfiable;
    };
    let Some((start_s, end_s)) = spec.split_once('-') else {
        return RangeResult::Unsatisfiable;
    };
    if end_s.contains('-') {
        return RangeResult::Unsatisfiable;
    }

    if start_s.is_empty() {
        let Ok(suffix) = end_s.parse::<u64>() else {
            return RangeResult::Unsatisfiable;
        };
        if suffix == 0 {
            return RangeResult::Unsatisfiable;
        }
        let start = file_size.saturating_sub(suffix);
        return RangeResult::Satisfiable(start, file_size - 1);
    }

    let Ok(start) = start_s.parse::<u64>() else {
        return RangeResult::Unsatisfiable;
    };
    let end = if end_s.is_empty() {
        file_size - 1
    } else {
        match end_s.parse::<u64>() {
            Ok(v) => v.min(file_size - 1),
            Err(_) => return RangeResult::Unsatisfiable,
        }
    };

    if start >= file_size || start > end {
        RangeResult::Unsatisfiable
    } else {
        RangeResult::Satisfiable(start, end)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ass_sanitization_matches_security_requirements() {
        assert_eq!(clean_font_name(Some("Montserrat\nStyle: Evil,0")), "Montserrat");
        assert_eq!(clean_font_name(Some("'Bebas Neue', Impact, sans-serif")), "Bebas Neue");
        assert_eq!(color_to_ass(Some("#ZZZZZZ"), 0), "&H00FFFFFF&");
        assert_eq!(color_to_ass(Some("#00E5FF"), 0), "&H00FFE500&");
        assert_eq!(color_to_ass(Some("rgba(0, 0, 0, 0.7)"), 0), "&H4D000000&");
        assert_eq!(sanitize_ass_text("Hola {\\b1}mundo\nnext", false), "Hola (/b1)mundo next");
        assert_eq!(sanitize_ass_text("Linea 1\nLinea 2", true), "Linea 1\\NLinea 2");
        let win_esc = escape_ffmpeg_filter_path("C:\\Users\\O'Brien\\AppData\\temp.ass");
        assert!(!win_esc.contains("\\U"));
        assert!(win_esc.contains("C\\:/Users/"));
        assert!(win_esc.contains("\\\\'"));
    }

    #[test]
    fn frame_rate_parser_handles_fractions_safely() {
        assert_eq!(parse_frame_rate("30000/1001"), 29.97);
        assert_eq!(parse_frame_rate("60/1"), 60.0);
        assert_eq!(parse_frame_rate("invalid/0"), 30.0);
    }

    #[test]
    fn http_range_parser_handles_all_cases() {
        assert!(matches!(parse_http_range("bytes=0-99", 1000), RangeResult::Satisfiable(0, 99)));
        assert!(matches!(parse_http_range("bytes=500-", 1000), RangeResult::Satisfiable(500, 999)));
        assert!(matches!(parse_http_range("bytes=-100", 1000), RangeResult::Satisfiable(900, 999)));
        assert!(matches!(parse_http_range("bytes=1000-1200", 1000), RangeResult::Unsatisfiable));
        assert!(matches!(parse_http_range("items=0-10", 1000), RangeResult::Unsatisfiable));
    }

    #[test]
    fn path_validation_blocks_sensitive_and_device_paths() {
        assert!(resolve_allowed_media_file("/etc/passwd").is_none());
        assert!(resolve_allowed_media_file("relative/video.mp4").is_none());
        assert!(resolve_allowed_media_file("\\\\.\\PhysicalDrive0.mp4").is_none());
        assert!(resolve_allowed_media_file("/tmp/evil\0.mp4").is_none());
    }
}
