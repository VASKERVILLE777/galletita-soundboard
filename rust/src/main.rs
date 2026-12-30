// GALLETITA en Rust: soundboard con imágenes y lector del chat del stream para Windows.
//
// La ventana (carpeta ui/) se dibuja con WebView2, que ya viene en Windows; todo lo demás es Rust:
// biblioteca, atajos globales, grabación del sonido del equipo, chat, PhoneBox y actualizaciones.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod app;
mod chat;
mod download;
mod hotkeys;
mod library;
mod phonebox;
mod recording;
mod remote;
mod updater;

#[cfg(windows)]
mod loader;
#[cfg(windows)]
mod win;

// En Linux solo existe un servidor de desarrollo para probar la interfaz en un navegador.
#[cfg(not(windows))]
mod dev;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() {
    #[cfg(windows)]
    win::run();
    #[cfg(not(windows))]
    dev::run();
}
