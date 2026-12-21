// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // WebKitGTK's DMA-BUF renderer misbehaves on some NVIDIA/Wayland setups;
    // allow users to opt out without code changes.
    if std::env::var_os("FILESS_DISABLE_DMABUF").is_some() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    filess_lib::run()
}
