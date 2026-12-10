// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Suppress WebView2 white/black flash on transparent frameless windows before initialization
    std::env::set_var("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "0");
    locus_lib::run()
}
