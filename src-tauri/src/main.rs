// Oculta la consola adicional en Windows en builds de producción
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Evita pantallas negras de WebKitGTK con GPUs híbridas/NVIDIA en Wayland (Arch/Omarchy)
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
            && std::env::var_os("WAYLAND_DISPLAY").is_some()
        {
            unsafe {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
        }
    }
    cortex_lib::run()
}
