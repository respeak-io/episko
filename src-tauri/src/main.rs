// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = episko_lib::proxy_connect() {
        std::process::exit(code);
    }
    episko_lib::run()
}
