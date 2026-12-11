use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

use crate::media::{describe_files, MediaFileDescriptor};
use crate::security::is_allowed_media_ext;

const MAX_SCAN_FILES: usize = 200;
const MAX_JSON_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CortexSettings {
    pub default_import_dir: Option<String>,
    pub last_import_dir: Option<String>,
    pub last_export_dir: Option<String>,
    pub kit_folder_dir: Option<String>,
}

/// Directorio de configuración y datos locales de Cortex (~/.config/cortex o %APPDATA%\cortex).
pub fn cortex_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));

    #[cfg(not(target_os = "windows"))]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .unwrap_or_else(|| PathBuf::from("."));

    let dir = base.join("cortex");
    let _ = ensure_private_dir(&dir);
    dir
}

pub fn cortex_projects_dir() -> PathBuf {
    let dir = cortex_data_dir().join("projects");
    let _ = ensure_private_dir(&dir);
    dir
}

pub fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Valida estrictamente un identificador (sin path traversal ni caracteres especiales).
pub fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Valida que una ruta sea un directorio real, absoluto y fuera de rutas sensibles del sistema.
pub fn resolve_allowed_dir(raw_path: &str) -> Option<PathBuf> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    if trimmed.starts_with("\\\\.\\") || trimmed.starts_with("\\\\?\\") {
        return None;
    }
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return None;
    }
    let canonical = fs::canonicalize(path).ok()?;
    let normalized = canonical
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();

    #[cfg(not(target_os = "windows"))]
    {
        for prefix in ["/etc", "/proc", "/sys", "/dev", "/boot"] {
            if normalized == prefix || normalized.starts_with(&format!("{prefix}/")) {
                return None;
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        let stripped = normalized.trim_start_matches("//?/");
        if stripped.len() > 3
            && stripped.as_bytes()[1] == b':'
            && (stripped[2..].starts_with("/windows/system32")
                || stripped[2..].starts_with("/windows/syswow64"))
        {
            return None;
        }
    }

    if fs::metadata(&canonical).ok()?.is_dir() {
        Some(canonical)
    } else {
        None
    }
}

/// Escritura atómica con permisos 0600 en Unix para evitar corrupción al leer desde Cortex o MCP.
pub fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_JSON_BYTES {
        return Err("El archivo excede el tamaño máximo permitido.".to_string());
    }
    let parent = target
        .parent()
        .ok_or_else(|| "Directorio padre no válido.".to_string())?;
    ensure_private_dir(parent).map_err(|e| format!("No se pudo crear el directorio: {e}"))?;

    let tmp_name = format!(
        ".{}.tmp.{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("cortex"),
        Uuid::new_v4().simple()
    );
    let tmp_path = parent.join(tmp_name);

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let mut file = opts
        .open(&tmp_path)
        .map_err(|e| format!("No se pudo crear archivo temporal: {e}"))?;
    if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("No se pudo escribir el archivo: {e}"));
    }
    drop(file);

    fs::rename(&tmp_path, target).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("No se pudo guardar el archivo de forma atómica: {e}")
    })
}

fn sanitize_optional_dir(opt: Option<String>) -> Option<String> {
    opt.and_then(|raw| resolve_allowed_dir(&raw))
        .map(|p| p.to_string_lossy().to_string())
}

pub fn load_settings() -> CortexSettings {
    let path = cortex_data_dir().join("settings.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return CortexSettings::default();
    };
    let Ok(mut cfg) = serde_json::from_str::<CortexSettings>(&raw) else {
        return CortexSettings::default();
    };
    cfg.default_import_dir = sanitize_optional_dir(cfg.default_import_dir);
    cfg.last_import_dir = sanitize_optional_dir(cfg.last_import_dir);
    cfg.last_export_dir = sanitize_optional_dir(cfg.last_export_dir);
    cfg.kit_folder_dir = sanitize_optional_dir(cfg.kit_folder_dir);
    cfg
}

pub fn save_settings(mut cfg: CortexSettings) -> Result<CortexSettings, String> {
    cfg.default_import_dir = sanitize_optional_dir(cfg.default_import_dir);
    cfg.last_import_dir = sanitize_optional_dir(cfg.last_import_dir);
    cfg.last_export_dir = sanitize_optional_dir(cfg.last_export_dir);
    cfg.kit_folder_dir = sanitize_optional_dir(cfg.kit_folder_dir);

    let bytes = serde_json::to_vec_pretty(&cfg).map_err(|e| format!("Error serializando ajustes: {e}"))?;
    write_bytes_atomic(&cortex_data_dir().join("settings.json"), &bytes)?;
    Ok(cfg)
}

pub fn load_library() -> Vec<serde_json::Value> {
    let path = cortex_data_dir().join("library.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<serde_json::Value>>(&raw).unwrap_or_default()
}

pub fn save_library(items: Vec<serde_json::Value>) -> Result<Vec<serde_json::Value>, String> {
    let bounded: Vec<serde_json::Value> = items.into_iter().take(500).collect();
    let bytes =
        serde_json::to_vec_pretty(&bounded).map_err(|e| format!("Error serializando biblioteca: {e}"))?;
    write_bytes_atomic(&cortex_data_dir().join("library.json"), &bytes)?;
    Ok(bounded)
}

/// Escanea de forma segura los archivos multimedia válidos dentro de una carpeta elegida por el usuario.
pub fn scan_media_folder(dir_path: &str) -> Vec<MediaFileDescriptor> {
    let Some(dir) = resolve_allowed_dir(dir_path) else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };

    let mut paths: Vec<String> = Vec::new();
    for entry in entries.flatten() {
        if paths.len() >= MAX_SCAN_FILES {
            break;
        }
        let p = entry.path();
        if p.is_file() && is_allowed_media_ext(&p) {
            paths.push(p.to_string_lossy().to_string());
        }
    }
    paths.sort();
    describe_files(paths)
}

pub fn list_disk_projects() -> Vec<serde_json::Value> {
    let dir = cortex_projects_dir();
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() || p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&p) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if val.get("id").and_then(|i| i.as_str()).is_some_and(is_safe_id) {
                    out.push(val);
                }
            }
        }
    }
    out.sort_by(|a, b| {
        let ta = a.get("updatedAt").and_then(|v| v.as_str()).unwrap_or("");
        let tb = b.get("updatedAt").and_then(|v| v.as_str()).unwrap_or("");
        tb.cmp(ta)
    });
    out
}

pub fn save_disk_project(project: &serde_json::Value) -> Result<(), String> {
    let id = project
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "El proyecto no tiene un ID válido.".to_string())?;
    if !is_safe_id(id) {
        return Err("ID de proyecto no permitido.".to_string());
    }
    let path = cortex_projects_dir().join(format!("{id}.json"));
    let bytes = serde_json::to_vec_pretty(project)
        .map_err(|e| format!("No se pudo serializar el proyecto: {e}"))?;
    write_bytes_atomic(&path, &bytes)
}

pub fn delete_disk_project(project_id: &str) -> Result<bool, String> {
    if !is_safe_id(project_id) {
        return Err("ID de proyecto no permitido.".to_string());
    }
    let path = cortex_projects_dir().join(format!("{project_id}.json"));
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("No se pudo borrar el proyecto: {e}"))?;
        Ok(true)
    } else {
        Ok(false)
    }
}

pub fn write_bridge_info(base_url: &str, token: &str) {
    let info = serde_json::json!({
        "url": base_url.trim_end_matches("/media"),
        "token": token,
        "pid": std::process::id(),
    });
    if let Ok(bytes) = serde_json::to_vec_pretty(&info) {
        let _ = write_bytes_atomic(&cortex_data_dir().join("bridge.json"), &bytes);
    }
}

pub fn remove_bridge_info() {
    let _ = fs::remove_file(cortex_data_dir().join("bridge.json"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_id_blocks_path_traversal() {
        assert!(is_safe_id("proj_demo_1"));
        assert!(is_safe_id("proj-2026_abc"));
        assert!(!is_safe_id(""));
        assert!(!is_safe_id("../etc/passwd"));
        assert!(!is_safe_id("proj/evil"));
        assert!(!is_safe_id("proj\\evil"));
        assert!(!is_safe_id("proj.json"));
    }

    #[test]
    fn allowed_dir_blocks_sensitive_paths() {
        #[cfg(not(target_os = "windows"))]
        {
            assert!(resolve_allowed_dir("/etc").is_none());
            assert!(resolve_allowed_dir("/proc").is_none());
            assert!(resolve_allowed_dir("relative/path").is_none());
            assert!(resolve_allowed_dir("/tmp").is_some());
        }
    }

    #[test]
    fn atomic_write_creates_valid_file() {
        let tmp = std::env::temp_dir().join(format!("cortex_atomic_{}.json", Uuid::new_v4().simple()));
        write_bytes_atomic(&tmp, br#"{"ok":true}"#).unwrap();
        assert_eq!(fs::read_to_string(&tmp).unwrap(), r#"{"ok":true}"#);
        let _ = fs::remove_file(&tmp);
    }
}
