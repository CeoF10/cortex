pub mod effects;
pub mod ffmpeg_export;
pub mod media;
pub mod media_server;
pub mod security;
pub mod storage;

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State, Window};
use uuid::Uuid;

use crate::ffmpeg_export::{
    detect_gpu_encoder, export_project_natively, render_clips_audio_wav, ActiveExportState,
    ExportOptions, ExportResult, GpuEncoderInfo, TranscribeClip,
};
use crate::media::{
    describe_files as describe_files_impl, extract_thumbnail as extract_thumbnail_impl,
    extract_waveform as extract_waveform_impl, handle_media_protocol,
    probe_metadata as probe_metadata_impl, MediaFileDescriptor, MediaMetadata,
};
use crate::media_server::{start_media_server_with_notifier, MediaServerConfig};
use crate::security::{hidden_command, resolve_allowed_media_file};
use crate::storage::{
    delete_disk_project as delete_disk_project_impl, list_disk_projects as list_disk_projects_impl,
    load_library as load_library_impl, load_settings as load_settings_impl, remove_bridge_info,
    save_disk_project as save_disk_project_impl, save_library as save_library_impl,
    save_settings as save_settings_impl, scan_media_folder as scan_media_folder_impl,
    write_bridge_info, CortexSettings,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyStatus {
    pub platform: String,
    pub ffmpeg: bool,
    pub ffprobe: bool,
    pub python: bool,
    pub python_venv: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeRequest {
    pub file_path: Option<String>,
    pub clips: Option<Vec<TranscribeClip>>,
    pub model: Option<String>,
    pub language: Option<String>,
}

fn resolve_python_runtime(app: &AppHandle) -> (String, PathBuf, bool) {
    let mut base_candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        base_candidates.push(res_dir);
    }
    if let Ok(cwd) = std::env::current_dir() {
        base_candidates.push(cwd.clone());
        if let Some(parent) = cwd.parent() {
            base_candidates.push(parent.to_path_buf());
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            base_candidates.push(exe_dir.to_path_buf());
            if let Some(p1) = exe_dir.parent() {
                base_candidates.push(p1.to_path_buf());
                if let Some(p2) = p1.parent() {
                    base_candidates.push(p2.to_path_buf());
                    if let Some(p3) = p2.parent() {
                        base_candidates.push(p3.to_path_buf());
                    }
                }
            }
        }
    }

    let base_dir = base_candidates
        .into_iter()
        .find(|d| d.join("python").join("transcribe.py").exists())
        .unwrap_or_else(|| PathBuf::from("."));

    let script_path = base_dir.join("python").join("transcribe.py");

    #[cfg(target_os = "windows")]
    let venv_candidates = [
        base_dir.join("python").join("venv").join("Scripts").join("python.exe"),
        base_dir.join("python").join(".venv").join("Scripts").join("python.exe"),
    ];
    #[cfg(not(target_os = "windows"))]
    let venv_candidates = [
        base_dir.join("python").join("venv").join("bin").join("python"),
        base_dir.join("python").join("venv").join("bin").join("python3"),
        base_dir.join("python").join(".venv").join("bin").join("python"),
    ];

    for candidate in venv_candidates {
        if candidate.exists() {
            return (candidate.to_string_lossy().to_string(), script_path, true);
        }
    }

    #[cfg(target_os = "windows")]
    let fallback = "python".to_string();
    #[cfg(not(target_os = "windows"))]
    let fallback = "python3".to_string();

    (fallback, script_path, false)
}

fn check_binary(cmd: &str, arg: &str) -> bool {
    hidden_command(cmd)
        .arg(arg)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[tauri::command]
async fn describe_files(file_paths: Vec<String>) -> Vec<MediaFileDescriptor> {
    tauri::async_runtime::spawn_blocking(move || describe_files_impl(file_paths))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn get_media_metadata(file_path: String) -> MediaMetadata {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(canonical) = resolve_allowed_media_file(&file_path) else {
            return MediaMetadata::default();
        };
        probe_metadata_impl(&canonical)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn get_waveform(file_path: String) -> Vec<f64> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(canonical) = resolve_allowed_media_file(&file_path) else {
            return Vec::new();
        };
        extract_waveform_impl(&canonical)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn extract_thumbnail(file_path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = resolve_allowed_media_file(&file_path)?;
        extract_thumbnail_impl(&canonical)
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn transcribe_media(
    app: AppHandle,
    options: TranscribeRequest,
) -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(move || {
        struct TempWavGuard(Option<PathBuf>);
        impl Drop for TempWavGuard {
            fn drop(&mut self) {
                if let Some(ref p) = self.0 {
                    let _ = fs::remove_file(p);
                }
            }
        }

        let mut _temp_wav_guard = TempWavGuard(None);
        let valid_path: PathBuf = if let Some(ref clips) = options.clips {
            if clips.is_empty() {
                return serde_json::json!({
                    "status": "error",
                    "message": "La pista seleccionada no contiene clips para transcribir."
                });
            }
            let temp_wav = std::env::temp_dir()
                .join(format!("cortex_track_sub_{}.wav", Uuid::new_v4().simple()));
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            if let Err(e) = opts.open(&temp_wav) {
                return serde_json::json!({
                    "status": "error",
                    "message": format!("No se pudo crear el archivo temporal de audio: {e}")
                });
            }
            _temp_wav_guard = TempWavGuard(Some(temp_wav.clone()));
            if let Err(msg) = render_clips_audio_wav(clips, &temp_wav) {
                return serde_json::json!({
                    "status": "error",
                    "message": msg
                });
            }
            temp_wav
        } else {
            let raw_path = options.file_path.as_deref().unwrap_or("");
            let Some(canonical) = resolve_allowed_media_file(raw_path) else {
                return serde_json::json!({
                    "status": "error",
                    "message": "El archivo multimedia a transcribir no existe o no es compatible."
                });
            };
            canonical
        };

        let (python_exe, script_path, _) = resolve_python_runtime(&app);
        if !script_path.exists() {
            return serde_json::json!({
                "status": "error",
                "message": "No se encontró el módulo python/transcribe.py."
            });
        }

        let raw_model = options.model.unwrap_or_else(|| "base".to_string());
        let safe_model = match raw_model.as_str() {
            "tiny" | "base" | "small" | "medium" | "large-v3" | "large-v3-turbo"
            | "distil-large-v3" => raw_model,
            _ => "base".to_string(),
        };

        let raw_lang = options.language.unwrap_or_else(|| "es".to_string());
        let lang_lower = raw_lang.to_ascii_lowercase();
        let safe_lang = if lang_lower == "auto"
            || ((2..=3).contains(&lang_lower.len())
                && lang_lower.chars().all(|c| c.is_ascii_lowercase()))
        {
            lang_lower
        } else {
            "es".to_string()
        };

        let output = hidden_command(&python_exe)
            .arg(&script_path)
            .arg(format!("--input={}", valid_path.to_string_lossy()))
            .arg(format!("--model={safe_model}"))
            .arg(format!("--language={safe_lang}"))
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .stdin(Stdio::null())
            .output();

        match output {
            Ok(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
                    return val;
                }
                let stderr = String::from_utf8_lossy(&out.stderr);
                serde_json::json!({
                    "status": "error",
                    "message": if stderr.trim().is_empty() {
                        "Error al transcribir el audio con Whisper.".to_string()
                    } else {
                        stderr.trim().to_string()
                    }
                })
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => serde_json::json!({
                "status": "error",
                "code": "PYTHON_MISSING",
                "message": "Python no está disponible. Ejecuta el instalador con soporte de subtítulos IA (--with-ai / -WithAI)."
            }),
            Err(err) => serde_json::json!({
                "status": "error",
                "message": format!("Error al ejecutar Python: {err}")
            }),
        }
    })
    .await
    .unwrap_or_else(|_| {
        serde_json::json!({
            "status": "error",
            "message": "Error interno en la tarea de transcripción."
        })
    })
}

#[tauri::command]
async fn start_export(
    app: AppHandle,
    state: State<'_, Arc<ActiveExportState>>,
    options: ExportOptions,
) -> Result<ExportResult, String> {
    let export_state = Arc::clone(&state);
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        export_project_natively(options, export_state, move |progress| {
            let _ = app_handle.emit("export:progress", progress);
        })
    })
    .await
    .map_err(|e| format!("Error interno al exportar: {e}"))?
}

#[tauri::command]
fn cancel_export(state: State<'_, Arc<ActiveExportState>>) -> bool {
    state.cancel();
    true
}

#[tauri::command]
async fn get_gpu_info() -> GpuEncoderInfo {
    tauri::async_runtime::spawn_blocking(detect_gpu_encoder)
        .await
        .unwrap_or_else(|_| GpuEncoderInfo {
            encoder: "libx264".to_string(),
            is_gpu: false,
            name: "CPU Multithread (libx264)".to_string(),
            args: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "19"]
                .iter()
                .map(|s| s.to_string())
                .collect(),
            hw_decode: None,
            max_parallel_workers: 1,
        })
}

#[tauri::command]
async fn check_dependencies(app: AppHandle) -> DependencyStatus {
    tauri::async_runtime::spawn_blocking(move || {
        let (python_exe, _, is_venv) = resolve_python_runtime(&app);
        DependencyStatus {
            platform: std::env::consts::OS.to_string(),
            ffmpeg: check_binary("ffmpeg", "-version"),
            ffprobe: check_binary("ffprobe", "-version"),
            python: check_binary(&python_exe, "--version"),
            python_venv: is_venv,
        }
    })
    .await
    .unwrap_or(DependencyStatus {
        platform: std::env::consts::OS.to_string(),
        ffmpeg: false,
        ffprobe: false,
        python: false,
        python_venv: false,
    })
}

#[tauri::command]
fn open_in_folder(file_path: String) -> bool {
    let Some(canonical) = resolve_allowed_media_file(&file_path) else {
        return false;
    };

    #[cfg(target_os = "windows")]
    {
        let _ = hidden_command("explorer")
            .arg(format!("/select,{}", canonical.to_string_lossy()))
            .spawn();
        true
    }
    #[cfg(target_os = "macos")]
    {
        let _ = hidden_command("open").arg("-R").arg(&canonical).spawn();
        true
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let target = canonical.parent().unwrap_or(&canonical);
        let _ = hidden_command("xdg-open").arg(target).spawn();
        true
    }
}

#[tauri::command]
fn get_media_server_config(state: State<'_, MediaServerConfig>) -> MediaServerConfig {
    state.inner().clone()
}

#[tauri::command]
fn set_window_fullscreen(window: Window, fullscreen: bool) -> Result<(), String> {
    window
        .set_fullscreen(fullscreen)
        .map_err(|e| format!("No se pudo cambiar pantalla completa: {e}"))
}

#[tauri::command]
fn is_window_fullscreen(window: Window) -> bool {
    window.is_fullscreen().unwrap_or(false)
}

#[tauri::command]
fn get_settings() -> CortexSettings {
    load_settings_impl()
}

#[tauri::command]
fn save_settings(settings: CortexSettings) -> Result<CortexSettings, String> {
    save_settings_impl(settings)
}

#[tauri::command]
fn get_library() -> Vec<serde_json::Value> {
    load_library_impl()
}

#[tauri::command]
fn save_library(items: Vec<serde_json::Value>) -> Result<Vec<serde_json::Value>, String> {
    save_library_impl(items)
}

#[tauri::command]
async fn scan_media_folder(dir_path: String) -> Vec<MediaFileDescriptor> {
    tauri::async_runtime::spawn_blocking(move || scan_media_folder_impl(&dir_path))
        .await
        .unwrap_or_default()
}

#[tauri::command]
fn list_disk_projects() -> Vec<serde_json::Value> {
    list_disk_projects_impl()
}

#[tauri::command]
fn save_disk_project(project: serde_json::Value) -> Result<(), String> {
    save_disk_project_impl(&project)
}

#[tauri::command]
fn delete_disk_project(project_id: String) -> Result<bool, String> {
    delete_disk_project_impl(&project_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let export_state = Arc::new(ActiveExportState::new());
    let export_state_for_exit = Arc::clone(&export_state);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(export_state)
        .setup(|app| {
            let app_handle = app.handle().clone();
            let notifier = Arc::new(move |payload: serde_json::Value| {
                let _ = app_handle.emit("cortex:external-update", payload);
            });
            let media_server_cfg = start_media_server_with_notifier(Some(notifier));
            write_bridge_info(&media_server_cfg.base_url, &media_server_cfg.token);
            app.manage(media_server_cfg);
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("media", |_ctx, request, responder| {
            std::thread::spawn(move || {
                responder.respond(handle_media_protocol(request));
            });
        })
        .invoke_handler(tauri::generate_handler![
            describe_files,
            get_media_metadata,
            get_waveform,
            extract_thumbnail,
            transcribe_media,
            start_export,
            cancel_export,
            get_gpu_info,
            check_dependencies,
            open_in_folder,
            get_media_server_config,
            set_window_fullscreen,
            is_window_fullscreen,
            get_settings,
            save_settings,
            get_library,
            save_library,
            scan_media_folder,
            list_disk_projects,
            save_disk_project,
            delete_disk_project
        ])
        .build(tauri::generate_context!())
        .expect("Error al construir la aplicación Cortex");

    app.run(move |_handle, event| {
        if let tauri::RunEvent::Exit = event {
            export_state_for_exit.cancel();
            remove_bridge_info();
        }
    });
}
