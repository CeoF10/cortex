// Oculta la consola adicional en Windows en builds de producción
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    cortex_lib::run()
}
