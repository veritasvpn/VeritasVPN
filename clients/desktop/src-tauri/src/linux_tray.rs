//! Linux system tray (AppIndicator / StatusNotifierItem) menu.
//!
//! Provides Status (read-only), Connect/Disconnect, Show VeritasVPN, and Quit.
//! Never includes a Direct/Stealth switch and never alters window-close
//! behaviour. If the desktop environment has no tray support (for example
//! GNOME without an AppIndicator extension), tray setup degrades gracefully
//! and the main window continues working normally.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinuxTrayLabels {
    pub status: &'static str,
    pub toggle: &'static str,
    pub show: &'static str,
    pub quit: &'static str,
    pub tooltip: &'static str,
}

pub fn build_tray_labels(
    connected: bool,
    mode: &str,
    service_hold: bool,
    lang: &str,
) -> LinuxTrayLabels {
    let es = lang.eq_ignore_ascii_case("es");
    let is_stealth = mode.eq_ignore_ascii_case("stealth");
    let toggle_en = crate::service_health::tray_toggle_label(connected, service_hold);
    let toggle = if es {
        if toggle_en == "Disconnect" {
            "Desconectar"
        } else {
            "Conectar"
        }
    } else {
        toggle_en
    };

    let (status, tooltip) = match (connected, is_stealth, es) {
        (true, true, false) => ("Connected · Stealth", "VeritasVPN — Connected (Stealth)"),
        (true, false, false) => ("Connected · Direct", "VeritasVPN — Connected (Direct)"),
        (false, _, false) => ("Disconnected", "VeritasVPN — Disconnected"),
        (true, true, true) => ("Conectado · Stealth", "VeritasVPN — Conectado (Stealth)"),
        (true, false, true) => ("Conectado · Directo", "VeritasVPN — Conectado (Directo)"),
        (false, _, true) => ("Desconectado", "VeritasVPN — Desconectado"),
    };

    LinuxTrayLabels {
        status,
        toggle,
        show: if es { "Mostrar VeritasVPN" } else { "Show VeritasVPN" },
        quit: if es { "Salir" } else { "Quit" },
        tooltip,
    }
}

#[cfg(target_os = "linux")]
mod runtime {
    use super::build_tray_labels;
    use std::sync::{Mutex, OnceLock};
    use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder};
    use tauri::tray::TrayIconBuilder;
    use tauri::{AppHandle, Emitter, Manager, Wry};

    const TRAY_ID: &str = "veritas-tray";
    const ITEM_STATUS: &str = "tray-status";
    const ITEM_TOGGLE: &str = "tray-toggle";
    const ITEM_SHOW: &str = "tray-show";
    const ITEM_QUIT: &str = "tray-quit";

    struct TrayHandles {
        app: AppHandle<Wry>,
        status: MenuItem<Wry>,
        toggle: MenuItem<Wry>,
        show: MenuItem<Wry>,
        quit: MenuItem<Wry>,
    }

    static TRAY: OnceLock<Mutex<TrayHandles>> = OnceLock::new();

    fn show_main_window(app: &AppHandle<Wry>) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }

    pub fn install_tray(app: AppHandle<Wry>) {
        let labels = build_tray_labels(false, "direct", false, "en");
        let Ok(status_item) = MenuItemBuilder::with_id(ITEM_STATUS, labels.status)
            .enabled(false)
            .build(&app)
        else {
            return;
        };
        let Ok(toggle_item) = MenuItemBuilder::with_id(ITEM_TOGGLE, labels.toggle).build(&app) else {
            return;
        };
        let Ok(show_item) = MenuItemBuilder::with_id(ITEM_SHOW, labels.show).build(&app) else {
            return;
        };
        let Ok(quit_item) = MenuItemBuilder::with_id(ITEM_QUIT, labels.quit).build(&app) else {
            return;
        };

        let Ok(menu) = MenuBuilder::new(&app)
            .item(&status_item)
            .separator()
            .item(&toggle_item)
            .item(&show_item)
            .separator()
            .item(&quit_item)
            .build()
        else {
            return;
        };

        let mut builder = TrayIconBuilder::with_id(TRAY_ID)
            .menu(&menu)
            .tooltip(labels.tooltip)
            .on_menu_event(|app, event| match event.id().as_ref() {
                ITEM_SHOW => show_main_window(app),
                ITEM_TOGGLE => {
                    show_main_window(app);
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.emit("tray-toggle", ());
                    }
                }
                ITEM_QUIT => {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.emit("tray-quit", ());
                    } else {
                        app.exit(0);
                    }
                }
                _ => {}
            });

        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }

        match builder.build(&app) {
            Ok(_tray) => {
                let _ = TRAY.set(Mutex::new(TrayHandles {
                    app,
                    status: status_item,
                    toggle: toggle_item,
                    show: show_item,
                    quit: quit_item,
                }));
            }
            Err(_) => {
                // Desktop environment has no tray / AppIndicator host.
                // Continue running the window normally without a tray icon.
            }
        }
    }

    pub fn update_tray(connected: bool, mode: &str, lang: &str) -> bool {
        let Some(lock) = TRAY.get() else {
            return false;
        };
        let Ok(handles) = lock.lock() else {
            return false;
        };
        let labels = build_tray_labels(connected, mode, false, lang);
        let _ = handles.status.set_text(labels.status);
        let _ = handles.toggle.set_text(labels.toggle);
        let _ = handles.show.set_text(labels.show);
        let _ = handles.quit.set_text(labels.quit);
        if let Some(tray) = handles.app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(labels.tooltip));
        }
        true
    }
}

#[cfg(target_os = "linux")]
pub use runtime::{install_tray, update_tray};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_labels_en_states() {
        let disc = build_tray_labels(false, "direct", false, "en");
        assert_eq!(disc.status, "Disconnected");
        assert_eq!(disc.toggle, "Connect");
        assert_eq!(disc.show, "Show VeritasVPN");
        assert_eq!(disc.quit, "Quit");

        let direct = build_tray_labels(true, "udp", false, "en");
        assert_eq!(direct.status, "Connected · Direct");
        assert_eq!(direct.toggle, "Disconnect");

        let stealth = build_tray_labels(true, "stealth", false, "en");
        assert_eq!(stealth.status, "Connected · Stealth");
        assert_eq!(stealth.toggle, "Disconnect");

        let held = build_tray_labels(true, "udp", true, "en");
        assert_eq!(held.toggle, "Connect");
    }

    #[test]
    fn tray_labels_es_states() {
        let disc = build_tray_labels(false, "direct", false, "es");
        assert_eq!(disc.status, "Desconectado");
        assert_eq!(disc.toggle, "Conectar");
        assert_eq!(disc.show, "Mostrar VeritasVPN");
        assert_eq!(disc.quit, "Salir");

        let direct = build_tray_labels(true, "direct", false, "es");
        assert_eq!(direct.status, "Conectado · Directo");
        assert_eq!(direct.toggle, "Desconectar");

        let stealth = build_tray_labels(true, "stealth", false, "es");
        assert_eq!(stealth.status, "Conectado · Stealth");
        assert_eq!(stealth.toggle, "Desconectar");
    }
}
