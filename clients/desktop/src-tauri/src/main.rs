#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    if std::env::args().any(|arg| arg == "--veritas-pipe-check") {
        std::process::exit(veritasvpn_desktop_lib::pipe_check());
    }
    #[cfg(windows)]
    if std::env::args().any(|arg| arg == "--veritas-service-health") {
        std::process::exit(veritasvpn_desktop_lib::service_health_marker());
    }
    veritasvpn_desktop_lib::run()
}
