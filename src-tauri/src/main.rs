// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by a pane's Stop hook: it waits for Episko, prints and exits, and opens no window.
    if let Some(code) = episko_lib::wait_if_asked() {
        std::process::exit(code);
    }
    if let Some(code) = episko_lib::proxy_connect() {
        std::process::exit(code);
    }
    episko_lib::run()
}
