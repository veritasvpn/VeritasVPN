#[cfg(any(target_os = "macos", test))]
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

pub use veritas_core::{b64_key_to_hex, ensure_host_cidr, normalize_path_prefix, WgTunnelConfig};

const KEYRING_SERVICE: &str = "cloud.veritasvpn.desktop";

/// Fixed connect failure codes. The UI maps them to friendly text, so raw
/// validation strings never reach the screen.
pub(crate) const CONNECT_STEALTH_UNAVAILABLE: &str = "connect.stealth_unavailable";
pub(crate) const CONNECT_INVALID_CONFIG: &str = "connect.invalid_config";

/// Turn a rejected tunnel config into a fixed code without exposing why.
fn connect_config_error_code(config: &WgTunnelConfig) -> &'static str {
    if !config.stealth_endpoint.trim().is_empty()
        && normalize_path_prefix(&config.stealth_path_prefix).is_none()
    {
        CONNECT_STEALTH_UNAVAILABLE
    } else {
        CONNECT_INVALID_CONFIG
    }
}

#[cfg(target_os = "linux")]
#[path = "network_switch.rs"]
mod network_switch;
#[cfg(not(target_os = "linux"))]
#[path = "network_switch_stub.rs"]
mod network_switch;

mod api_http;
mod connection_history;
mod data_usage;
#[cfg(target_os = "linux")]
mod linux_control;
mod linux_tray;
mod trusted_wifi;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod service_session;
mod tunnel;
mod service_health;
#[cfg(target_os = "windows")]
mod win_pipe;
#[cfg(target_os = "windows")]
mod windows_shell;

#[cfg(target_os = "linux")]
static LINUX_CONTROL_SNAPSHOT: std::sync::OnceLock<linux_control::SnapshotHandle> = std::sync::OnceLock::new();
#[cfg(target_os = "linux")]
static LINUX_CONTROL_PENDING: std::sync::OnceLock<linux_control::PendingAction> = std::sync::OnceLock::new();

fn keyring_entry(name: &str) -> Result<keyring::Entry, String> {
    if name != "access_token" && name != "refresh_token" {
        return Err("unsupported credential name".into());
    }
    keyring::Entry::new(KEYRING_SERVICE, name)
        .map_err(|e| format!("open secure credential store: {e}"))
}

#[tauri::command]
fn secure_credential_set(name: String, value: String) -> Result<(), String> {
    if value.is_empty() {
        return Err("credential value cannot be empty".into());
    }
    keyring_entry(&name)?
        .set_password(&value)
        .map_err(|e| format!("store credential securely: {e}"))
}

#[tauri::command]
fn secure_credential_get(name: String) -> Result<Option<String>, String> {
    match keyring_entry(&name)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("read secure credential: {e}")),
    }
}

#[tauri::command]
fn secure_credential_delete(name: String) -> Result<(), String> {
    match keyring_entry(&name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("delete secure credential: {e}")),
    }
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[derive(Debug, Serialize)]
pub struct ConnectResult {
    pub success: bool,
    pub message: String,
    pub mode: String,
    pub peer_id: String,
}

#[derive(Debug, Serialize)]
pub struct KeyPair {
    pub private_key: String,
    pub public_key: String,
}

pub(crate) fn state_dir() -> Result<PathBuf, String> {
    let home = dirs_next::home_dir().ok_or("Could not resolve home directory")?;
    #[cfg(target_os = "macos")]
    let dir = home
        .join("Library")
        .join("Application Support")
        .join("cloud.veritasvpn.desktop");
    #[cfg(not(target_os = "macos"))]
    let dir = home.join(".veritasvpn");
    fs::create_dir_all(&dir).map_err(|e| format!("create config dir: {e}"))?;
    // The directory holds WireGuard private keys. Tighten on every call so
    // directories left behind by earlier versions get repaired too.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("secure config dir: {e}"))?;
    }
    Ok(dir)
}

/// Write a file holding key material so only the owner can read it.
///
/// `wg.conf`, `uapi.txt` and `last-config.json` all embed the WireGuard private
/// key; the default umask leaves them group- and world-readable on most Linux
/// distributions.
pub(crate) fn write_secret_file(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        // .mode() only applies when creating, so set it again to fix files a
        // previous version already wrote with looser permissions.
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(contents)
    }
    #[cfg(not(unix))]
    {
        fs::write(path, contents)
    }
}

fn conf_path() -> Result<PathBuf, String> {
    Ok(state_dir()?.join("veritas.conf"))
}

fn peer_id_path() -> Result<PathBuf, String> {
    Ok(state_dir()?.join("peer_id"))
}

pub(crate) fn privileged_state_dir() -> Result<PathBuf, String> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let output = Command::new("/usr/bin/id")
            .arg("-u")
            .output()
            .map_err(|e| format!("resolve runtime uid: {e}"))?;
        if !output.status.success() {
            return Err("resolve runtime uid failed".into());
        }
        let uid = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if uid.is_empty() || !uid.bytes().all(|b| b.is_ascii_digit()) {
            return Err("invalid runtime uid".into());
        }
        #[cfg(target_os = "linux")]
        return Ok(PathBuf::from("/var/lib/veritasvpn/state").join(uid));
        #[cfg(target_os = "macos")]
        return Ok(PathBuf::from("/Library/Application Support/VeritasVPN/state").join(uid));
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    state_dir()
}

fn iface_path() -> Result<PathBuf, String> {
    Ok(privileged_state_dir()?.join("iface"))
}

fn pid_path() -> Result<PathBuf, String> {
    Ok(privileged_state_dir()?.join("wireguard-go.pid"))
}

fn stealth_pid_path() -> Result<PathBuf, String> {
    Ok(privileged_state_dir()?.join("wstunnel.pid"))
}

fn resolve_wireguard_go(app: &AppHandle) -> Result<PathBuf, String> {
    let candidates = ["bin/wireguard-go", "resources/bin/wireguard-go"];
    for rel in candidates {
        if let Ok(p) = app
            .path()
            .resolve(rel, tauri::path::BaseDirectory::Resource)
        {
            if p.exists() {
                return Ok(p);
            }
        }
    }
    if let Ok(dir) = app.path().resource_dir() {
        for rel in [
            dir.join("bin/wireguard-go"),
            dir.join("resources/bin/wireguard-go"),
        ] {
            if rel.exists() {
                return Ok(rel);
            }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/bin/wireguard-go");
    if dev.exists() {
        return Ok(dev);
    }
    Err("Bundled WireGuard engine missing from the app".into())
}

fn resolve_wstunnel(app: &AppHandle) -> Result<PathBuf, String> {
    let candidates = ["bin/wstunnel", "resources/bin/wstunnel"];
    for rel in candidates {
        if let Ok(p) = app
            .path()
            .resolve(rel, tauri::path::BaseDirectory::Resource)
        {
            if p.exists() {
                return Ok(p);
            }
        }
    }
    if let Ok(dir) = app.path().resource_dir() {
        for rel in [dir.join("bin/wstunnel"), dir.join("resources/bin/wstunnel")] {
            if rel.exists() {
                return Ok(rel);
            }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/bin/wstunnel");
    if dev.exists() {
        return Ok(dev);
    }
    Err("Bundled stealth engine (wstunnel) missing from the app".into())
}

#[tauri::command]
fn wireguard_available(app: AppHandle) -> bool {
    tunnel::backend().available(&app)
}

#[derive(Debug, Serialize)]
struct DesktopDeviceMetadata {
    device_platform: String,
    device_model: String,
    device_os_version: String,
    client_version: String,
}

fn desktop_platform_label(os: &str) -> String {
    match os {
        "linux" => "Linux".into(),
        "macos" => "macOS".into(),
        "windows" => "Windows".into(),
        "android" => "Android".into(),
        "" => "Desktop".into(),
        other => {
            let mut chars = other.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => "Desktop".into(),
            }
        }
    }
}

fn bound_device_text(raw: &str, limit: usize) -> String {
    let cleaned: String = raw.chars().filter(|c| !c.is_control()).collect();
    cleaned.trim().chars().take(limit).collect()
}

fn machine_hostname() -> String {
    if let Ok(raw) = fs::read_to_string("/etc/hostname") {
        let name = raw.trim();
        if !name.is_empty() {
            return name.to_string();
        }
    }
    if let Ok(output) = Command::new("hostname").output() {
        if output.status.success() {
            let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
    }
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn desktop_os_version() -> String {
    if let Ok(raw) = fs::read_to_string("/etc/os-release") {
        for line in raw.lines() {
            let line = line.trim();
            if let Some(value) = line.strip_prefix("PRETTY_NAME=") {
                let value = value.trim().trim_matches('"').trim();
                if !value.is_empty() {
                    return value.to_string();
                }
            }
        }
    }
    desktop_platform_label(std::env::consts::OS)
}

/// Display fields for POST /api/v1/wg/peers. device_name is intentionally
/// absent: a name the user set on the account page must survive reconnect.
fn collect_desktop_device_metadata() -> DesktopDeviceMetadata {
    let mut model = bound_device_text(&machine_hostname(), 100);
    if model.is_empty() {
        model = bound_device_text(std::env::consts::ARCH, 100);
    }
    DesktopDeviceMetadata {
        device_platform: bound_device_text(&desktop_platform_label(std::env::consts::OS), 32),
        device_model: model,
        device_os_version: bound_device_text(&desktop_os_version(), 48),
        client_version: bound_device_text(env!("CARGO_PKG_VERSION"), 48),
    }
}

#[tauri::command]
fn desktop_device_metadata() -> DesktopDeviceMetadata {
    collect_desktop_device_metadata()
}

#[tauri::command]
fn generate_wg_keys() -> Result<KeyPair, String> {
    let pair = veritas_core::generate_keypair();
    Ok(KeyPair {
        private_key: pair.private_key,
        public_key: pair.public_key,
    })
}

#[tauri::command]
async fn connect_wireguard(app: AppHandle, mut config: WgTunnelConfig) -> ConnectResult {
    CONNECT_IN_FLIGHT.store(true, Ordering::SeqCst);
    struct ConnectFlight;
    impl Drop for ConnectFlight {
        fn drop(&mut self) {
            mark_connect_finished();
        }
    }
    let _flight = ConnectFlight;
    let _ = tauri::async_runtime::spawn_blocking(close_recovery_exception_quiet).await;
    config.normalize_addresses();
    if config.validate().is_err() {
        return ConnectResult {
            success: false,
            message: connect_config_error_code(&config).into(),
            mode: "wireguard".into(),
            peer_id: config.peer_id,
        };
    }
    // Persist config for soft reconnect after network switch (Phase 3).
    let _ = network_switch::save_last_config(&network_switch::SavedTunnelConfig {
        private_key: config.private_key.clone(),
        address: config.address.clone(),
        dns: config.dns.clone(),
        server_public_key: config.server_public_key.clone(),
        endpoint: config.endpoint.clone(),
        allowed_ips: config.allowed_ips.clone(),
        peer_id: config.peer_id.clone(),
        preshared_key: config.preshared_key.clone(),
        stealth_endpoint: config.stealth_endpoint.clone(),
        stealth_path_prefix: config.stealth_path_prefix.clone(),
        endpoint_lan: config.endpoint_lan.clone(),
        endpoint_wan: config.endpoint_wan.clone(),
    });

    // Run elevated bring-up off the async runtime so the UI stays responsive
    // (avoids GTK "veritasvpn is not responding" during pkexec + handshake).
    let peer_id = config.peer_id.clone();
    let app_for_thread = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        tunnel::backend().bring_up(&app_for_thread, &config)
    })
    .await
    .unwrap_or_else(|e| Err(format!("connect task failed: {e}")));

    let connect_result = match result {
        Ok(msg) => {
            // Store AppHandle so soft reconnect can re-bring the tunnel up.
            let _ = APP_HANDLE_FOR_RECOVER.set(app.clone());
            network_switch::mark_reconnect_wanted();
            network_switch::clear_underlay_notice();
            // Start background watcher (Phase 1) for underlay flaps.
            start_network_switch_watcher_if_needed();
            ConnectResult {
                success: true,
                message: msg,
                mode: "wireguard".into(),
                peer_id,
            }
        }
        Err(e) => ConnectResult {
            success: false,
            message: e,
            mode: "wireguard".into(),
            peer_id,
        },
    };
    connect_result
}

/// Start the network-switch recovery watcher if not already running.
static NETWORK_SWITCH_WATCHER: std::sync::OnceLock<Arc<AtomicBool>> = std::sync::OnceLock::new();
static NETWORK_SWITCH_JOIN: std::sync::OnceLock<thread::JoinHandle<()>> =
    std::sync::OnceLock::new();

fn start_network_switch_watcher_if_needed() {
    // The thread is started once and then only paused. Stopping it used to
    // exit the thread while the OnceLock still held the finished handle, so
    // every connect after the first disconnect left the watcher dead and a
    // later underlay change sat behind the kill switch.
    let running = NETWORK_SWITCH_WATCHER.get_or_init(|| Arc::new(AtomicBool::new(false)));
    running.store(true, Ordering::SeqCst);
    network_switch::clear_underlay_watch();
    let _ = NETWORK_SWITCH_JOIN.get_or_init(|| {
        let running = NETWORK_SWITCH_WATCHER
            .get()
            .expect("watcher flag")
            .clone();
        thread::spawn(move || {
            loop {
                if running.load(Ordering::SeqCst) {
                    let _ = network_switch::recover_network_switch();
                }
                thread::sleep(Duration::from_secs(2));
            }
        })
    });
}

fn stop_network_switch_watcher() {
    if let Some(running) = NETWORK_SWITCH_WATCHER.get() {
        running.store(false, Ordering::SeqCst);
    }
    network_switch::clear_underlay_watch();
}

#[derive(Debug, Serialize)]
pub struct WgTransferStats {
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub last_handshake_sec: i64,
    pub interface_up: bool,
    /// Friendly sentence after the tunnel could not follow an underlay change.
    /// Empty the rest of the time. Read once.
    #[serde(default)]
    pub underlay_notice: String,
    /// True while a connected session is waiting to follow the network.
    #[serde(default)]
    pub underlay_reconnecting: bool,
    /// True after automatic reconnect gave up. The user has to tap connect.
    #[serde(default)]
    pub underlay_gave_up: bool,
    /// True when `ip route get` to the endpoint still uses the recorded
    /// interface and gateway. Metric is not part of this.
    #[serde(default)]
    pub underlay_path_ok: bool,
    /// True while received bytes are flat, sent bytes grow and the handshake is
    /// stale. The UI shows Reconnecting. No error text is attached.
    #[serde(default)]
    pub stalled: bool,
    /// Windows: the service answered but runs no session and is not about to
    /// resume one (it was restarted, or its saved session is gone). The window
    /// must stop showing Protected.
    #[serde(default)]
    pub service_session_gone: bool,
    /// Windows, only read when `service_session_gone`: the kill switch is
    /// still armed, so the internet is blocked until Restore internet.
    #[serde(default)]
    pub kill_switch_armed: bool,
}

#[tauri::command]
fn wireguard_stats() -> WgTransferStats {
    tunnel::backend().stats()
}

#[cfg(target_os = "linux")]
fn linux_iface_sysfs_stats(iface: &str) -> (bool, u64, u64) {
    let base = format!("/sys/class/net/{iface}");
    let oper = fs::read_to_string(format!("{base}/operstate"))
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let up = oper == "up" || Path::new(&base).exists();
    let rx = fs::read_to_string(format!("{base}/statistics/rx_bytes"))
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    let tx = fs::read_to_string(format!("{base}/statistics/tx_bytes"))
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    (up, rx, tx)
}

/// The root publisher writes one decimal unix time. Anything else is ignored
/// so a tampered or partial file cannot be treated as a handshake.
fn parse_published_handshake(text: &str) -> i64 {
    let text = text.trim();
    if text.is_empty() || text.len() > 20 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return 0;
    }
    match text.parse::<i64>() {
        Ok(n) if n > 0 => n,
        _ => 0,
    }
}

#[cfg(target_os = "linux")]
fn read_published_handshake() -> i64 {
    let Ok(dir) = privileged_state_dir() else {
        return 0;
    };
    // No iface file means this session is down, even if a stale integer remains.
    let Ok(iface) = fs::read_to_string(dir.join("iface")) else {
        return 0;
    };
    if iface.trim() != "veritas0" {
        return 0;
    }
    let Ok(text) = fs::read_to_string(dir.join("handshake")) else {
        return 0;
    };
    parse_published_handshake(&text)
}

/// A handshake newer than three minutes means the peer is answering.
/// Unprivileged callers use the published integer, never `wg show dump`.
#[cfg(target_os = "linux")]
pub(crate) fn published_handshake_fresh() -> bool {
    let ts = read_published_handshake();
    if ts <= 0 {
        return false;
    }
    let Ok(now) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) else {
        return false;
    };
    let age = (now.as_secs() as i64).saturating_sub(ts);
    (0..180).contains(&age)
}

/// Seconds since the published handshake, or None when there is none.
#[cfg(target_os = "linux")]
pub(crate) fn published_handshake_age_secs() -> Option<u64> {
    let ts = read_published_handshake();
    if ts <= 0 {
        return None;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some((now.as_secs() as i64).saturating_sub(ts).max(0) as u64)
}

fn passwordless_sudoers_installed() -> bool {
    Path::new("/etc/sudoers.d/veritasvpn-soft").is_file()
}

/// True while connect_wireguard is inside its elevated bring-up, and for a
/// few seconds after it returns, so a connect watchdog cannot tear the tunnel
/// down on the way back to the UI.
static CONNECT_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
static CONNECT_GUARD_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

fn connect_holds_tunnel() -> bool {
    if CONNECT_IN_FLIGHT.load(Ordering::SeqCst) {
        return true;
    }
    CONNECT_GUARD_UNTIL
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .map(|until| Instant::now() < until)
        .unwrap_or(false)
}

fn mark_connect_finished() {
    CONNECT_IN_FLIGHT.store(false, Ordering::SeqCst);
    let mut until = CONNECT_GUARD_UNTIL.lock().unwrap_or_else(|e| e.into_inner());
    *until = Some(Instant::now() + Duration::from_secs(5));
}

#[cfg(target_os = "linux")]
fn wireguard_stats_linux() -> WgTransferStats {
    let iface = iface_path()
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .unwrap_or_else(|| "veritas0".into())
        .trim()
        .to_string();
    if iface.is_empty() {
        return WgTransferStats {
            rx_bytes: 0,
            tx_bytes: 0,
            last_handshake_sec: 0,
            interface_up: false,
            underlay_notice: network_switch::take_underlay_notice(),
            underlay_reconnecting: network_switch::underlay_reconnecting(),
            underlay_gave_up: network_switch::underlay_gave_up(),
            underlay_path_ok: false,
            stalled: false,
            service_session_gone: false,
            kill_switch_armed: false,
        };
    }

    // Byte counters stay on sysfs. The handshake comes from a root-published
    // integer: unprivileged `wg show dump` is EPERM on in-kernel WireGuard,
    // and that dump's first line is the interface private key.
    let (sys_up, sys_rx, sys_tx) = linux_iface_sysfs_stats(&iface);
    let path_ok = network_switch::underlay_path_matches();
    if sys_up && path_ok {
        network_switch::note_healthy_session();
    }
    WgTransferStats {
        rx_bytes: sys_rx,
        tx_bytes: sys_tx,
        last_handshake_sec: read_published_handshake(),
        interface_up: sys_up,
        underlay_notice: network_switch::take_underlay_notice(),
        underlay_reconnecting: network_switch::underlay_reconnecting(),
        underlay_gave_up: network_switch::underlay_gave_up(),
        underlay_path_ok: path_ok,
        stalled: network_switch::tunnel_stalled_now(),
        service_session_gone: false,
        kill_switch_armed: false,
    }
}

#[tauri::command]
async fn disconnect_wireguard(app: AppHandle, soft: Option<bool>) -> ConnectResult {
    let soft = soft.unwrap_or(false);
    // Soft disconnect is used by auto-reconnect / timeouts — never prompt.
    // Intentional disconnect prefers the passwordless teardown helper and only
    // falls back to interactive elevation when that helper is missing.
    if !soft {
        // Intentional disconnect is the only path that drops reconnect intent.
        network_switch::clear_reconnect_wanted();
        stop_network_switch_watcher();
        network_switch::clear_underlay_notice();
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        if soft && connect_holds_tunnel() {
            return Ok("WireGuard connect still in progress".into());
        }
        close_recovery_exception_quiet();
        if soft {
            let _guard = SoftElevatedGuard::enter();
            tunnel::backend().bring_down(&app)
        } else {
            tunnel::backend().bring_down(&app)
        }
    })
    .await
    .unwrap_or_else(|e| Err(format!("disconnect task failed: {e}")));
    match result {
        Ok(msg) => ConnectResult {
            success: true,
            message: msg,
            mode: "wireguard".into(),
            peer_id: String::new(),
        },
        Err(e) => ConnectResult {
            success: false,
            message: e,
            mode: "wireguard".into(),
            peer_id: String::new(),
        },
    }
}

/// Soft recovery for Linux network switch (Phase 1–3). Exposed for diagnostics.
/// Prefer the background watcher; this is only for diagnostics and should
/// never be called from the UI poll loop.
#[tauri::command]
fn network_switch_recover() -> serde_json::Value {
    #[cfg(target_os = "linux")]
    {
        return serde_json::to_value(network_switch::recover_network_switch()).unwrap_or_else(|_| {
            serde_json::json!({"changed": false, "message": "recover failed", "action": "error"})
        });
    }
    #[cfg(target_os = "windows")]
    {
        let kicked = crate::win_pipe::kick_reconnect();
        return serde_json::json!({
            "changed": kicked,
            "message": if kicked { "Reconnecting." } else { "Couldn't refresh the route. Try again." },
            "action": "soft"
        });
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        serde_json::json!({
            "changed": false,
            "message": "network switch recovery is Linux-only",
            "action": "noop"
        })
    }
}

#[derive(Debug, Serialize)]
pub struct RouteRefreshResult {
    pub refreshed: bool,
    pub gateway: String,
    pub message: String,
}

/// Soft path adapt for Linux: when the underlay default gateway changes
/// (Wi-Fi↔Wi-Fi, Ethernet↔Wi-Fi, LAN→WAN), refresh the pinned endpoint host
/// route without tearing down the tunnel or recreating the peer.
#[tauri::command]
fn refresh_endpoint_route() -> RouteRefreshResult {
    #[cfg(target_os = "linux")]
    {
        return refresh_endpoint_route_linux();
    }
    #[cfg(target_os = "windows")]
    {
        return refresh_endpoint_route_windows();
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        RouteRefreshResult {
            refreshed: false,
            gateway: String::new(),
            message: "endpoint route refresh is Linux-only in this build".into(),
        }
    }
}

#[cfg(target_os = "windows")]
fn refresh_endpoint_route_windows() -> RouteRefreshResult {
    let kicked = crate::win_pipe::kick_reconnect();
    RouteRefreshResult {
        refreshed: kicked,
        gateway: String::new(),
        message: if kicked {
            "Route refreshed.".into()
        } else {
            "Couldn't refresh the route. Try again.".into()
        },
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn refresh_endpoint_route_linux() -> RouteRefreshResult {
    let iface_file = match iface_path() {
        Ok(p) => p,
        Err(e) => {
            return RouteRefreshResult {
                refreshed: false,
                gateway: String::new(),
                message: e,
            };
        }
    };
    let meta_file = PathBuf::from(format!("{}.meta", iface_file.display()));
    if !meta_file.exists() {
        return RouteRefreshResult {
            refreshed: false,
            gateway: String::new(),
            message: "not connected".into(),
        };
    }
    let meta = fs::read_to_string(&meta_file).unwrap_or_default();
    let mut endpoint_ip = String::new();
    let mut old_gw = String::new();
    let mut old_gw_if = String::new();
    let mut iface = String::new();
    for line in meta.lines() {
        if let Some((k, v)) = line.split_once('=') {
            match k.trim() {
                "endpoint_ip" => endpoint_ip = v.trim().to_string(),
                "gateway" => old_gw = v.trim().to_string(),
                "gw_if" => old_gw_if = v.trim().to_string(),
                "iface" => iface = v.trim().to_string(),
                _ => {}
            }
        }
    }
    if endpoint_ip.is_empty() || endpoint_ip == "127.0.0.1" {
        return RouteRefreshResult {
            refreshed: false,
            gateway: old_gw,
            message: "no endpoint host route to refresh".into(),
        };
    }

    // One rebind at a time, and never overlapping a teardown.
    let _flight = match network_switch::FlightGuard::enter(network_switch::FlightKind::Rebind) {
        Some(guard) => guard,
        None => {
            return RouteRefreshResult {
                refreshed: false,
                gateway: old_gw,
                message: "path rebind already in progress".into(),
            };
        }
    };
    // Helper rebinds on any underlay change, including same gateway IP.
    // The token lets that helper read the peer on the underlay. It is removed
    // before this function returns, including on failure.
    if Path::new(SOFT_PATH_ADAPT_HELPER).exists() {
        let _token = PeerCheckTokenGuard::install();
        match Command::new("timeout")
            .args(["-k", "2", "10", "sudo", "-n", SOFT_PATH_ADAPT_HELPER])
            .output()
        {
            Ok(out) if out.status.success() => {
                let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
                // Exit 0 without this line means the helper did not move the
                // underlay (no gateway yet, or it returned before writing meta).
                let rebound = msg.contains("ok path-adapt");
                return RouteRefreshResult {
                    refreshed: rebound,
                    gateway: old_gw,
                    message: if rebound {
                        msg
                    } else {
                        "path-adapt made no change".into()
                    },
                };
            }
            Ok(_) => {
                return RouteRefreshResult {
                    refreshed: false,
                    gateway: old_gw,
                    message: "path-adapt failed".into(),
                };
            }
            Err(_) => {
                return RouteRefreshResult {
                    refreshed: false,
                    gateway: old_gw,
                    message: "path-adapt failed".into(),
                };
            }
        }
    }

    // Prefer a unicast underlay default (skip blackhole kill-switch + tunnel).
    let detect = Command::new("bash")
        .arg("-c")
        .arg(format!(
            r#"
set -e
IFACE='{iface}'
# Unicast default via underlay (exclude blackhole + tunnel iface).
GW="$(ip -4 route show default | awk -v iface="$IFACE" '
  /blackhole/ {{ next }}
  /via/ {{
    for (i = 1; i <= NF; i++) if ($i == "dev") {{ d=$(i+1); break }}
    if (d == "" || d != iface) {{ print $3; exit }}
  }}
')"
GW_IF="$(ip -4 route show default | awk -v iface="$IFACE" '
  /blackhole/ {{ next }}
  /via/ {{
    for (i = 1; i <= NF; i++) if ($i == "dev") {{ d=$(i+1); break }}
    if (d == "" || d != iface) {{ print d; exit }}
  }}
')"
# Fallback: route to a public IP excluding the tunnel interface.
if [[ -z "$GW" ]]; then
  LINE="$(ip -4 route get 1.1.1.1 2>/dev/null | head -1 || true)"
  if [[ "$LINE" != *"dev $IFACE"* ]]; then
    GW="$(awk '{{for(i=1;i<=NF;i++) if($i=="via"){{print $(i+1); exit}}}}' <<<"$LINE")"
    GW_IF="$(awk '{{for(i=1;i<=NF;i++) if($i=="dev"){{print $(i+1); exit}}}}' <<<"$LINE")"
  fi
fi
printf '%s %s\n' "$GW" "$GW_IF"
"#,
            iface = iface.replace('\'', "'\\''")
        ))
        .output();
    let Ok(out) = detect else {
        return RouteRefreshResult {
            refreshed: false,
            gateway: old_gw,
            message: "could not detect underlay gateway".into(),
        };
    };
    let detected = String::from_utf8_lossy(&out.stdout);
    let mut parts = detected.split_whitespace();
    let new_gw = parts.next().unwrap_or("").to_string();
    let new_gw_if = parts.next().unwrap_or("").to_string();
    if new_gw.is_empty() {
        return RouteRefreshResult {
            refreshed: false,
            gateway: old_gw,
            message: "underlay gateway not ready yet".into(),
        };
    }
    // Same gateway IP on a different NIC is still a network change.
    if new_gw == old_gw && (new_gw_if.is_empty() || new_gw_if == old_gw_if) {
        return RouteRefreshResult {
            refreshed: false,
            gateway: old_gw,
            message: "gateway unchanged".into(),
        };
    }

    let dir = match state_dir() {
        Ok(d) => d,
        Err(e) => {
            return RouteRefreshResult {
                refreshed: false,
                gateway: old_gw,
                message: e,
            };
        }
    };
    let script_path = dir.join("refresh-route.sh");
    let script = format!(
        r#"#!/usr/bin/env bash
set -euo pipefail
ENDPOINT_IP='{endpoint}'
NEW_GW='{gw}'
NEW_GW_IF='{gw_if}'
META_FILE='{meta}'
IFACE='{iface}'
# Replace the pinned endpoint host route. Do not delete it first: a failed
# replace would leave the endpoint flowing into the tunnel /1 routes.
if [[ -n "$NEW_GW_IF" ]]; then
  ip route replace "$ENDPOINT_IP/32" via "$NEW_GW" dev "$NEW_GW_IF"
else
  ip route replace "$ENDPOINT_IP/32" via "$NEW_GW"
fi
got="$(ip -4 route get "$ENDPOINT_IP" 2>/dev/null | head -1 || true)"
if [[ -n "$NEW_GW_IF" && "$got" != *"dev $NEW_GW_IF"* ]]; then
  echo "endpoint route missing" >&2
  exit 1
fi
# Keep meta in sync so the next change detects correctly.
if [[ -f "$META_FILE" ]]; then
  tmp="$(mktemp)"
  awk -v gw="$NEW_GW" -v gif="$NEW_GW_IF" '
    BEGIN {{ updated_gw=0; updated_gif=0 }}
    /^gateway=/ {{ print "gateway=" gw; updated_gw=1; next }}
    /^gw_if=/ {{ print "gw_if=" gif; updated_gif=1; next }}
    {{ print }}
    END {{
      if (!updated_gw) print "gateway=" gw
      if (!updated_gif && gif != "") print "gw_if=" gif
    }}
  ' "$META_FILE" > "$tmp"
  mv "$tmp" "$META_FILE"
fi
echo "ok refreshed endpoint=$ENDPOINT_IP via=$NEW_GW dev=$NEW_GW_IF iface=$IFACE"
"#,
        endpoint = endpoint_ip.replace('\'', "'\\''"),
        gw = new_gw.replace('\'', "'\\''"),
        gw_if = new_gw_if.replace('\'', "'\\''"),
        meta = meta_file.display().to_string().replace('\'', "'\\''"),
        iface = iface.replace('\'', "'\\''"),
    );
    if let Err(e) = fs::write(&script_path, &script) {
        return RouteRefreshResult {
            refreshed: false,
            gateway: old_gw,
            message: format!("write refresh script: {e}"),
        };
    }
    let _ = Command::new("chmod")
        .args(["0700", &script_path.to_string_lossy()])
        .status();
    // Soft recovery / path adapt must never use interactive pkexec.
    // Soft path adapt only uses noninteractive elevation.
    match run_elevated_noninteractive(&script) {
        Ok(()) => RouteRefreshResult {
            refreshed: true,
            gateway: new_gw.clone(),
            message: format!("endpoint route moved {old_gw} → {new_gw}"),
        },
        Err(e) => RouteRefreshResult {
            refreshed: false,
            gateway: old_gw,
            message: e,
        },
    }
}

// ---------------------------------------------------------------------------
// Network-switch recovery helpers (Phase 1–3)
// ---------------------------------------------------------------------------

pub(crate) fn write_last_config_json(
    dir: &Path,
    config: &network_switch::SavedTunnelConfig,
) -> Result<(), String> {
    let path = dir.join("last-config.json");
    let raw = serde_json::to_string(config).map_err(|e| format!("serialize last-config: {e}"))?;
    write_secret_file(&path, raw.as_bytes()).map_err(|e| format!("write last-config: {e}"))
}

/// True if the tunnel is healthy enough for soft recovery to skip.
#[cfg(target_os = "linux")]
pub(crate) fn tunnel_is_healthy() -> Result<bool, String> {
    // Do not go through wireguard_stats_linux: that consumes the reconnect notice.
    let (up, _, _) = linux_iface_sysfs_stats("veritas0");
    if !up {
        return Ok(false);
    }
    // Always require working public egress. A recent handshake alone is NOT
    // enough: after a network switch the peer can still look "fresh" while the
    // endpoint host route is stale and the kill switch blackholes clearnet.
    Ok(public_egress_ok())
}

#[cfg(target_os = "linux")]
fn public_egress_ok() -> bool {
    // Best-effort: if curl fails for a short window, recovery is needed.
    // Timeout is short so soft recovery never hangs the UI.
    let out = Command::new("curl")
        .args(["-fsS", "--max-time", "2", "https://api.ipify.org"])
        .output()
        .ok();
    match out {
        Some(o) if o.status.success() => true,
        _ => false,
    }
}

/// Root-owned soft-recovery helpers installed at connect time.
const SOFT_CLEANUP_HELPER: &str = "/var/lib/veritasvpn/cleanup-killswitch.sh";
const PACKAGED_KILLSWITCH_CLEANUP: &str = "/usr/lib/veritasvpn/killswitch-cleanup.sh";
const SOFT_PATH_ADAPT_HELPER: &str = "/var/lib/veritasvpn/path-adapt.sh";
const SOFT_TEARDOWN_HELPER: &str = "/var/lib/veritasvpn/teardown.sh";
const SOFT_RECOVER_HELPER: &str = "/var/lib/veritasvpn/recover-swap.sh";
const SOFT_RECONNECT_HELPER: &str = "/var/lib/veritasvpn/reconnect.sh";

fn peer_check_token_path() -> Result<PathBuf, String> {
    Ok(state_dir()?.join("peer-check.token"))
}

/// Short-lived copy of the access token so the root peer read can authenticate
/// on the underlay. The value is never placed in an error string or a log.
fn write_peer_check_token() -> Result<(), ()> {
    let token = keyring_entry("access_token")
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .ok_or(())?;
    if token.is_empty()
        || token.len() > 4096
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(());
    }
    let path = peer_check_token_path().map_err(|_| ())?;
    write_secret_file(&path, token.as_bytes()).map_err(|_| ())
}

fn remove_peer_check_token() {
    let Ok(path) = peer_check_token_path() else {
        return;
    };
    if let Ok(mut file) = fs::OpenOptions::new().write(true).open(&path) {
        let _ = file.write_all(&[0u8; 32]);
        let _ = file.flush();
    }
    let _ = fs::remove_file(path);
}

struct PeerCheckTokenGuard;

impl PeerCheckTokenGuard {
    fn install() -> Self {
        let _ = write_peer_check_token();
        Self
    }
}

impl Drop for PeerCheckTokenGuard {
    fn drop(&mut self) {
        remove_peer_check_token();
    }
}

fn recover_result(success: bool) -> ConnectResult {
    ConnectResult {
        success,
        message: if success {
            "WireGuard reconnected".into()
        } else {
            "Reconnecting…".into()
        },
        mode: "wireguard".into(),
        peer_id: String::new(),
    }
}

fn run_recover_helper(args: &[&str], timeout_secs: u64) -> bool {
    if !Path::new(SOFT_RECOVER_HELPER).exists() {
        return false;
    }
    let secs = timeout_secs.clamp(1, 25).to_string();
    let mut command = Command::new("timeout");
    command.args([&secs, "sudo", "-n", SOFT_RECOVER_HELPER]);
    command.args(args);
    match command.output() {
        Ok(out) => out.status.success(),
        Err(_) => false,
    }
}

fn recovery_helper_budget(timeout_secs: Option<u64>) -> u64 {
    timeout_secs.unwrap_or(8).clamp(1, 8)
}

fn recovery_open_blocking(timeout_secs: u64) -> bool {
    let Some(token) = network_switch::recovery_lock_acquire_owned() else {
        return false;
    };
    if run_recover_helper(&["open"], timeout_secs) {
        true
    } else {
        network_switch::recovery_lock_abandon(token);
        false
    }
}

fn close_recovery_exception_quiet() {
    // Before the first successful connect, postinst has removed the sudoers
    // grant. `sudo -n recover-swap.sh` cannot succeed and only logs
    // "a password is required". There is nothing to close yet.
    if !passwordless_sudoers_installed() {
        return;
    }
    let _ = run_recover_helper(&["close"], 8);
}

fn recovery_close_blocking(release_lock: bool) {
    let _flight = match network_switch::FlightGuard::enter(network_switch::FlightKind::Close) {
        Some(guard) => guard,
        None => {
            if release_lock {
                network_switch::recovery_lock_release_owned();
            }
            return;
        }
    };
    close_recovery_exception_quiet();
    if release_lock {
        network_switch::recovery_lock_release_owned();
    }
}

/// Open a scoped API exception without touching the kill switch. Serialized
/// with path-adapt. Failure leaves the firewall up and returns no script output.
#[tauri::command]
async fn recovery_open(timeout_secs: Option<u64>) -> ConnectResult {
    let secs = recovery_helper_budget(timeout_secs);
    let ok = tauri::async_runtime::spawn_blocking(move || recovery_open_blocking(secs))
        .await
        .unwrap_or(false);
    recover_result(ok)
}

/// Remove only the temporary API exception opened for recovery.
/// `release_lock` is true for the close that pairs with recovery_open.
/// Startup, connect, and disconnect pass false so they cannot drop an
/// in-flight path-adapt lock they did not take.
#[tauri::command]
async fn recovery_close(release_lock: Option<bool>) -> ConnectResult {
    let release = release_lock.unwrap_or(true);
    let _ = tauri::async_runtime::spawn_blocking(move || recovery_close_blocking(release)).await;
    recover_result(true)
}

fn recovery_allowed_field(allowed: &[String]) -> Result<String, String> {
    let parts: Vec<String> = if allowed.is_empty() {
        vec!["0.0.0.0/0".to_string(), "::/0".to_string()]
    } else {
        allowed
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    };
    let parts = if parts.is_empty() {
        vec!["0.0.0.0/0".to_string(), "::/0".to_string()]
    } else {
        parts
    };
    for part in &parts {
        if part.len() > 64
            || !part.contains('/')
            || !part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b':' | b'/'))
        {
            return Err("could not store the tunnel config".into());
        }
    }
    Ok(parts.join(","))
}

fn write_recover_request(config: &WgTunnelConfig) -> Result<(), String> {
    config.validate()?;
    let dir = state_dir()?;
    let endpoint = if config.stealth_endpoint.trim().is_empty() {
        config.endpoint.trim().to_string()
    } else {
        "127.0.0.1:41820".into()
    };
    let allowed_joined = if config.allowed_ips.is_empty() {
        "0.0.0.0/0, ::/0".to_string()
    } else {
        config
            .allowed_ips
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
    };
    let allowed_field = recovery_allowed_field(&config.allowed_ips)?;
    let mut wg_conf = format!(
        "[Interface]\nPrivateKey = {}\n\n[Peer]\nPublicKey = {}\nEndpoint = {}\nPersistentKeepalive = 25\nAllowedIPs = {allowed_joined}\n",
        config.private_key.trim(),
        config.server_public_key.trim(),
        endpoint
    );
    if !config.preshared_key.trim().is_empty() {
        wg_conf.push_str(&format!(
            "PresharedKey = {}\n",
            config.preshared_key.trim()
        ));
    }
    write_secret_file(&dir.join("wg.conf"), wg_conf.as_bytes())
        .map_err(|_| "could not store the tunnel config".to_string())?;
    let dns = if config.dns.trim().is_empty() {
        "1.1.1.1"
    } else {
        config.dns.trim()
    };
    // wstunnel wants the bare server segment; see `normalize_path_prefix`.
    let stealth_prefix = if config.stealth_endpoint.trim().is_empty() {
        String::new()
    } else {
        normalize_path_prefix(&config.stealth_path_prefix).unwrap_or_default()
    };
    let request = format!(
        "address={}\nendpoint={}\nendpoint_wan={}\nendpoint_lan={}\nstealth_remote={}\nstealth_prefix={}\ndns={}\nfresh_ep={}\nfresh_stealth={}\nallowed={allowed_field}\n",
        config.address.trim(),
        config.endpoint.trim(),
        config.endpoint_wan.trim(),
        config.endpoint_lan.trim(),
        config.stealth_endpoint.trim(),
        stealth_prefix,
        dns,
        config.endpoint.trim(),
        config.stealth_endpoint.trim(),
    );
    if request.bytes().any(|b| b == 0 || b == b'\r') {
        return Err("could not store the tunnel config".into());
    }
    write_secret_file(&dir.join("recover-request"), request.as_bytes())
        .map_err(|_| "could not store the tunnel config".to_string())?;
    let _ = fs::write(peer_id_path()?, config.peer_id.as_bytes());
    let _ = network_switch::save_last_config(&network_switch::SavedTunnelConfig {
        private_key: config.private_key.clone(),
        address: config.address.clone(),
        dns: config.dns.clone(),
        server_public_key: config.server_public_key.clone(),
        endpoint: config.endpoint.clone(),
        allowed_ips: config.allowed_ips.clone(),
        peer_id: config.peer_id.clone(),
        preshared_key: config.preshared_key.clone(),
        stealth_endpoint: config.stealth_endpoint.clone(),
        stealth_path_prefix: config.stealth_path_prefix.clone(),
        endpoint_lan: config.endpoint_lan.clone(),
        endpoint_wan: config.endpoint_wan.clone(),
    });
    Ok(())
}

fn recover_wireguard_blocking(app: AppHandle, mut config: WgTunnelConfig, timeout_secs: u64) -> bool {
    #[cfg(target_os = "windows")]
    {
        let _ = (app, timeout_secs);
        return crate::win_pipe::soft_reconnect(&config);
    }
    #[cfg(not(target_os = "windows"))]
    {
    config.normalize_addresses();
    if write_recover_request(&config).is_err() {
        return false;
    }
    if !run_recover_helper(&["apply"], timeout_secs) {
        return false;
    }
    let _ = APP_HANDLE_FOR_RECOVER.set(app);
    network_switch::mark_reconnect_wanted();
    start_network_switch_watcher_if_needed();
    true
    }
}

/// Replace the WireGuard peer while the kill switch, sudoers, and helpers stay.
/// Script output is ignored so a server address cannot reach the UI.
#[tauri::command]
async fn recover_wireguard(
    app: AppHandle,
    config: WgTunnelConfig,
    timeout_secs: Option<u64>,
) -> ConnectResult {
    let secs = recovery_helper_budget(timeout_secs);
    let ok = tauri::async_runtime::spawn_blocking(move || {
        recover_wireguard_blocking(app, config, secs)
    })
    .await
    .unwrap_or(false);
    recover_result(ok)
}

#[derive(Serialize)]
struct StaleKillSwitchStatus {
    blocked: bool,
    cleared: bool,
}

fn nic_name_is_physical_candidate(name: &str) -> bool {
    if name.is_empty() || name.len() > 15 {
        return false;
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-'))
    {
        return false;
    }
    const BLOCKED: [&str; 6] = ["lo", "veritas0", "tailscale0", "docker0", "tun0", "wg0"];
    if BLOCKED.contains(&name) {
        return false;
    }
    const PREFIXES: [&str; 9] = [
        "tailscale", "docker", "veth", "br-", "virbr", "tun", "wg", "zt", "ifb",
    ];
    !PREFIXES.iter().any(|prefix| name.starts_with(prefix))
}

/// True only for a link this app set to `-DefaultRoute`, and only while the
/// tunnel is down. A NIC that merely has no resolver, and the underlay while
/// `veritas0` is up, are not leftovers.
fn recorded_underlay_needs_restore(tunnel_up: bool, recorded: bool, status: &str) -> bool {
    if tunnel_up || !recorded {
        return false;
    }
    status.lines().any(|line| line.contains("-DefaultRoute"))
}

#[cfg(target_os = "linux")]
fn recorded_link_names() -> Vec<String> {
    let Ok(dir) = privileged_state_dir() else {
        return Vec::new();
    };
    let mut names = Vec::new();
    let mut push = |raw: &str| {
        let name = raw.trim();
        if nic_name_is_physical_candidate(name) && !names.iter().any(|existing| existing == name) {
            names.push(name.to_string());
        }
    };
    if let Ok(text) = fs::read_to_string(dir.join("iface.meta.links")) {
        for line in text.lines() {
            push(line);
        }
    }
    if let Ok(text) = fs::read_to_string(dir.join("iface.meta")) {
        for line in text.lines() {
            if let Some(rest) = line.strip_prefix("gw_if=") {
                push(rest);
            }
        }
    }
    names
}

#[cfg(target_os = "linux")]
fn recorded_dns_stuck() -> bool {
    if command_succeeded("ip", &["link", "show", "veritas0"]) {
        return false;
    }
    for name in recorded_link_names() {
        let Ok(out) = Command::new("timeout")
            .args(["5", "resolvectl", "status", &name])
            .output()
        else {
            continue;
        };
        if !out.status.success() {
            continue;
        }
        if recorded_underlay_needs_restore(false, true, &String::from_utf8_lossy(&out.stdout)) {
            return true;
        }
    }
    false
}

fn line_is_app_blackhole(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();
    let metric_one = words
        .windows(2)
        .any(|pair| pair[0] == "metric" && pair[1] == "1");
    lower.contains("blackhole") && lower.contains("default") && metric_one
}

#[cfg(target_os = "linux")]
fn command_succeeded(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn app_blackhole_present() -> bool {
    for args in [["route", "show"].as_slice(), ["-6", "route", "show"].as_slice()] {
        let Ok(out) = Command::new("ip").args(args).output() else {
            continue;
        };
        if !out.status.success() {
            continue;
        }
        if String::from_utf8_lossy(&out.stdout)
            .lines()
            .any(line_is_app_blackhole)
        {
            return true;
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn nft_killswitch_present() -> bool {
    command_succeeded("nft", &["list", "table", "inet", "veritasvpn_killswitch"])
}

#[cfg(target_os = "linux")]
fn stale_kill_switch_present() -> bool {
    app_blackhole_present() || nft_killswitch_present() || recorded_dns_stuck()
}

#[cfg(target_os = "linux")]
fn sudo_n_root_script(path: &str) -> bool {
    if !Path::new(path).is_file() {
        return false;
    }
    command_succeeded("timeout", &["20", "sudo", "-n", "/bin/bash", path])
}

#[cfg(target_os = "linux")]
fn pkexec_root_script(path: &str) -> bool {
    let _hold = PKEXEC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    command_succeeded("pkexec", &["/bin/bash", path])
}

/// Clear a kill switch left behind after a package swap. One passwordless
/// attempt for the packaged script, one for the connect-time helper, then a
/// single pkexec prompt. Soft recovery never prompts. Stderr stays here.
#[cfg(target_os = "linux")]
fn clear_stale_kill_switch_blocking() -> StaleKillSwitchStatus {
    if !stale_kill_switch_present() {
        return StaleKillSwitchStatus {
            blocked: false,
            cleared: false,
        };
    }
    let _ = sudo_n_root_script(PACKAGED_KILLSWITCH_CLEANUP);
    if !stale_kill_switch_present() {
        return StaleKillSwitchStatus {
            blocked: false,
            cleared: true,
        };
    }
    let _ = sudo_n_root_script(SOFT_CLEANUP_HELPER);
    if !stale_kill_switch_present() {
        return StaleKillSwitchStatus {
            blocked: false,
            cleared: true,
        };
    }
    if is_soft_elevated() {
        return StaleKillSwitchStatus {
            blocked: true,
            cleared: false,
        };
    }
    if Path::new(PACKAGED_KILLSWITCH_CLEANUP).is_file() {
        let _ = pkexec_root_script(PACKAGED_KILLSWITCH_CLEANUP);
    } else {
        let _ = run_elevated(include_str!("../linux/killswitch-cleanup.sh"));
    }
    let still = stale_kill_switch_present();
    StaleKillSwitchStatus {
        blocked: still,
        cleared: !still,
    }
}

/// On window start: the session the service already runs, so the window can
/// show Connected for it. A reinstall, a crash of the window, or the boot
/// resume all leave the service connected while a new window opens.
#[tauri::command]
async fn service_session(app: AppHandle) -> service_session::AttachedSession {
    #[cfg(target_os = "windows")]
    {
        let found = tauri::async_runtime::spawn_blocking(crate::win_pipe::running_session)
            .await
            .unwrap_or(None);
        let attached = service_session::attached(found);
        if attached.active {
            // Same bookkeeping as a Connect that succeeded here.
            let _ = APP_HANDLE_FOR_RECOVER.set(app.clone());
            network_switch::mark_reconnect_wanted();
            network_switch::clear_underlay_notice();
            start_network_switch_watcher_if_needed();
        }
        return attached;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        service_session::AttachedSession::default()
    }
}

/// Before a Connect from Not connected: end any session the service still
/// runs, so its adapter cannot capture the new handshake. True when one was
/// ended.
#[tauri::command]
async fn release_stale_session() -> bool {
    #[cfg(target_os = "windows")]
    {
        return tauri::async_runtime::spawn_blocking(crate::win_pipe::release_stale_session)
            .await
            .unwrap_or(false);
    }
    #[cfg(not(target_os = "windows"))]
    false
}

/// User-facing Repair. Startup only looks; this is the button that releases the lock.
#[tauri::command]
async fn repair_kill_switch() -> StaleKillSwitchStatus {
    #[cfg(target_os = "windows")]
    {
        return tauri::async_runtime::spawn_blocking(|| {
            let status = crate::win_pipe::repair_lock();
            StaleKillSwitchStatus {
                blocked: status.blocked,
                cleared: status.cleared,
            }
        })
        .await
        .unwrap_or(StaleKillSwitchStatus {
            blocked: true,
            cleared: false,
        });
    }
    #[cfg(not(target_os = "windows"))]
    StaleKillSwitchStatus {
        blocked: false,
        cleared: false,
    }
}

#[tauri::command]
async fn clear_stale_kill_switch() -> StaleKillSwitchStatus {
    #[cfg(target_os = "linux")]
    {
        return tauri::async_runtime::spawn_blocking(clear_stale_kill_switch_blocking)
            .await
            .unwrap_or(StaleKillSwitchStatus {
                blocked: false,
                cleared: false,
            });
    }
    #[cfg(target_os = "windows")]
    {
        return tauri::async_runtime::spawn_blocking(|| {
            let status = crate::win_pipe::lock_status();
            StaleKillSwitchStatus {
                blocked: status.blocked,
                cleared: status.cleared,
            }
        })
        .await
        .unwrap_or(StaleKillSwitchStatus {
            blocked: false,
            cleared: false,
        });
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    StaleKillSwitchStatus {
        blocked: false,
        cleared: false,
    }
}

#[allow(dead_code)]
pub(crate) fn cleanup_kill_switch_noninteractive() -> Result<bool, String> {
    // Soft recovery MUST never prompt. Only the root-owned helper installed at
    // connect (via /etc/sudoers.d/veritasvpn-soft + sudo -n) is allowed.
    // Never fall back to pkexec — that spammed auth dialogs every watcher tick.
    if !Path::new(SOFT_CLEANUP_HELPER).exists() {
        return Err("soft cleanup helper not installed (reconnect once to install)".into());
    }
    match Command::new("timeout")
        .args(["15", "sudo", "-n", SOFT_CLEANUP_HELPER])
        .output()
    {
        Ok(out) if out.status.success() => Ok(true),
        Ok(out) => Err(format!(
            "soft cleanup helper failed: {}",
            String::from_utf8_lossy(&out.stderr)
        )),
        Err(e) => Err(format!("soft cleanup helper spawn failed: {e}")),
    }
}

/// Full rebuild from last-config.json when the tunnel was released and a
/// default route is back. Passwordless only: the caller holds soft-elevated.
#[cfg(target_os = "linux")]
pub(crate) fn bring_up_from_saved_config_soft() -> Result<String, String> {
    let saved = network_switch::load_last_config().map_err(|e| e)?;
    let mut config = WgTunnelConfig {
        private_key: saved.private_key,
        address: saved.address,
        dns: saved.dns,
        server_public_key: saved.server_public_key,
        endpoint: saved.endpoint,
        allowed_ips: saved.allowed_ips,
        peer_id: saved.peer_id,
        preshared_key: saved.preshared_key,
        stealth_endpoint: saved.stealth_endpoint,
        stealth_path_prefix: saved.stealth_path_prefix,
        endpoint_lan: saved.endpoint_lan,
        endpoint_wan: saved.endpoint_wan,
    };
    config.normalize_addresses();
    config.validate()?;
    // Soft reconnect: force noninteractive elevated only — never pkexec.
    // Soft reconnect is detached so soft recovery never freezes the watcher.
    // Soft reconnect is best-effort and may fail if passwordless sudo is
    // not available for soft recovery (user may need to reconnect).
    soft_reconnect_via_existing_bringup(&config)
}

/// Soft reconnect that reuses the normal bringup path but never falls back
/// to interactive pkexec. Soft reconnect is timed and non-blocking.
/// Soft reconnect is best-effort and never freezes the UI.
#[cfg(target_os = "linux")]
fn soft_reconnect_via_existing_bringup(config: &WgTunnelConfig) -> Result<String, String> {
    let app = get_app_handle_for_recover()
        .ok_or_else(|| String::from("no AppHandle for soft reconnect"))?;
    // Soft reconnect runs with noninteractive elevated only.
    // Soft reconnect is best-effort and may fail if passwordless sudo is
    // not available for soft recovery.
    // Soft recovery uses a dedicated soft mode so run_elevated never falls back
    // to interactive pkexec. Soft recovery never freezes the UI.
    let _guard = SoftElevatedGuard::enter();
    bring_up_wireguard(&app, config)
}

/// RAII guard so soft-elevated mode is always cleared.
struct SoftElevatedGuard;
impl SoftElevatedGuard {
    fn enter() -> Self {
        set_soft_elevated(true);
        SoftElevatedGuard
    }
}
impl Drop for SoftElevatedGuard {
    fn drop(&mut self) {
        set_soft_elevated(false);
    }
}

/// Soft-elevated mode: only for soft recovery. Soft recovery never freezes UI.
static SOFT_ELEVATED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn set_soft_elevated(on: bool) {
    SOFT_ELEVATED.store(on, std::sync::atomic::Ordering::SeqCst);
}

fn is_soft_elevated() -> bool {
    SOFT_ELEVATED.load(std::sync::atomic::Ordering::SeqCst)
}

fn get_app_handle_for_recover() -> Option<AppHandle> {
    APP_HANDLE_FOR_RECOVER.get().cloned()
}

// Stored when the first successful connect happens.
static APP_HANDLE_FOR_RECOVER: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
fn bring_up_wireguard(app: &AppHandle, config: &WgTunnelConfig) -> Result<String, String> {
    if !config.stealth_endpoint.trim().is_empty() {
        return Err("Stealth mode is available on Linux desktop in this build".into());
    }
    bring_up_wireguard_impl(app, config, build_bringup_script_macos)
}

#[cfg(target_os = "linux")]
fn bring_up_wireguard(app: &AppHandle, config: &WgTunnelConfig) -> Result<String, String> {
    bring_up_wireguard_linux_full(app, config)
}

/// Save the bring-up script as a root-only helper, then run that helper.
/// The saved file is what `sudo -n` is allowed to execute later.
#[cfg(target_os = "linux")]
fn wrap_reconnect_helper(script: &str) -> Result<String, String> {
    if script.lines().any(|line| line == "VERITAS_RECONNECT_BODY") {
        return Err("could not store the reconnect helper".into());
    }
    let mut wrapped = String::with_capacity(script.len() + 320);
    wrapped.push_str(
        "#!/bin/bash\nset -euo pipefail\ninstall -d -m 755 /var/lib/veritasvpn\ncat > /var/lib/veritasvpn/reconnect.sh <<'VERITAS_RECONNECT_BODY'\n",
    );
    wrapped.push_str(script);
    if !script.ends_with('\n') {
        wrapped.push('\n');
    }
    wrapped.push_str(
        "VERITAS_RECONNECT_BODY\nchmod 700 /var/lib/veritasvpn/reconnect.sh\nchown root:root /var/lib/veritasvpn/reconnect.sh\nbash /var/lib/veritasvpn/reconnect.sh\n",
    );
    Ok(wrapped)
}

#[cfg(target_os = "linux")]
fn run_saved_reconnect_helper() -> Result<(), String> {
    if !Path::new(SOFT_RECONNECT_HELPER).is_file() {
        return Err("reconnect helper is not installed".into());
    }
    // The helper reads the peer on the current underlay. The token is removed
    // when this function returns, including when the helper fails.
    let _token = PeerCheckTokenGuard::install();
    if command_succeeded(
        "timeout",
        &["-k", "2", "45", "sudo", "-n", SOFT_RECONNECT_HELPER],
    ) {
        Ok(())
    } else {
        Err("reconnect helper failed".into())
    }
}

fn bring_up_wireguard_impl(
    app: &AppHandle,
    config: &WgTunnelConfig,
    build_script: fn(
        wg_go: &Path,
        uapi_path: &Path,
        iface_file: &Path,
        pid_file: &Path,
        address: &str,
        dns: &str,
        endpoint: &str,
    ) -> String,
) -> Result<String, String> {
    let wg_go = resolve_wireguard_go(app)?;
    let dir = state_dir()?;
    let address = config
        .address
        .trim()
        .split('/')
        .next()
        .unwrap_or("")
        .to_string();
    if address.is_empty() {
        return Err("missing assigned address".into());
    }

    let priv_hex = b64_key_to_hex(&config.private_key)?;
    let pub_hex = b64_key_to_hex(&config.server_public_key)?;
    let endpoint = config.endpoint.trim().to_string();

    let allowed = if config.allowed_ips.is_empty() {
        vec!["0.0.0.0".into()]
    } else {
        config.allowed_ips.clone()
    };

    let mut uapi = format!(
        "set=1\nprivate_key={priv_hex}\nreplace_peers=true\npublic_key={pub_hex}\nendpoint={endpoint}\npersistent_keepalive_interval=25\n"
    );
    if !config.preshared_key.trim().is_empty() {
        let psk_hex = b64_key_to_hex(&config.preshared_key)?;
        uapi.push_str(&format!("preshared_key={psk_hex}\n"));
    }
    for ip in &allowed {
        uapi.push_str(&format!("allowed_ip={}\n", ip.trim()));
    }
    uapi.push('\n');

    let uapi_path = dir.join("uapi.txt");
    let script_path = dir.join("bringup.sh");
    let iface_file = iface_path()?;
    let pid_file = pid_path()?;

    fs::write(&uapi_path, &uapi).map_err(|e| format!("write uapi: {e}"))?;
    fs::write(
        conf_path()?,
        format!(
            "# VeritasVPN managed tunnel\n# endpoint {}\n# address {}\n",
            endpoint, config.address
        ),
    )
    .ok();
    fs::write(peer_id_path()?, config.peer_id.as_bytes()).ok();

    let script = build_script(
        &wg_go,
        &uapi_path,
        &iface_file,
        &pid_file,
        &address,
        if config.dns.trim().is_empty() {
            "1.1.1.1"
        } else {
            config.dns.trim()
        },
        &endpoint,
    );

    fs::write(&script_path, &script).map_err(|e| format!("write script: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&script_path)
            .map_err(|e| format!("stat script: {e}"))?
            .permissions();
        perms.set_mode(0o700);
        fs::set_permissions(&script_path, perms).ok();
    }

    run_elevated(&script)?;
    Ok(format!("WireGuard connected via {endpoint}"))
}

#[cfg(target_os = "macos")]
fn build_bringup_script_macos(
    wg_go: &Path,
    uapi_path: &Path,
    iface_file: &Path,
    pid_file: &Path,
    address: &str,
    dns: &str,
    endpoint: &str,
) -> String {
    format!(
        r#"#!/bin/bash
set -uo pipefail
WG_GO={wg_go}
UAPI={uapi}
IFACE_FILE={iface_file}
PID_FILE={pid_file}
META_FILE={iface_file}.meta
DNS_BACKUP="${{META_FILE}}.dns"
DNS_PID_FILE="${{META_FILE}}.dns-proxy.pid"
ADDR={address}
DNS={dns}
ENDPOINT={endpoint}
RUNTIME_DIR="$(dirname "$IFACE_FILE")"
install -d -m 0755 "$RUNTIME_DIR"
safe_stop_pid_file() {{
  local file="$1" expected="$2" pid="" uid="" command=""
  [[ -f "$file" && ! -L "$file" ]] || return 0
  pid="$(cat "$file" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]]; then
    uid="$(ps -o uid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
    command="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    if [[ "$uid" == "0" && "$command" == *"$expected"* ]]; then
      kill "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$file"
}}
trap 'rm -f "$UAPI"' EXIT

# --- tear down any previous Veritas tunnel (best-effort) ---
safe_stop_pid_file "$PID_FILE" "wireguard-go"
if [[ -f "$IFACE_FILE" ]]; then
  OLD="$(cat "$IFACE_FILE")"
  route -n delete -net 0.0.0.0/1 -interface "$OLD" 2>/dev/null || true
  route -n delete -net 128.0.0.0/1 -interface "$OLD" 2>/dev/null || true
  route -n delete -inet6 ::/1 ::1 2>/dev/null || true
  route -n delete -inet6 8000::/1 ::1 2>/dev/null || true
  ifconfig "$OLD" down 2>/dev/null || true
  rm -f "$IFACE_FILE"
fi
# Drop stale split-default routes even if iface file was lost
route -n delete -net 0.0.0.0/1 2>/dev/null || true
route -n delete -net 128.0.0.0/1 2>/dev/null || true
route -n delete -inet6 ::/1 ::1 2>/dev/null || true
route -n delete -inet6 8000::/1 ::1 2>/dev/null || true
rm -f /var/run/wireguard/*.sock 2>/dev/null || true
safe_stop_pid_file "$DNS_PID_FILE" "python3 - $DNS"
ifconfig lo0 -alias 127.0.0.2 2>/dev/null || true

# Capture the REAL default gateway BEFORE we install tunnel routes.
# Without a host route to the WG endpoint via this gateway, 0.0.0.0/1
# blackholes WireGuard UDP itself and kills all internet.
GW="$(route -n get default 2>/dev/null | awk '/gateway: / {{print $2; exit}}')"
GW_IF="$(route -n get default 2>/dev/null | awk '/interface: / {{print $2; exit}}')"
ENDPOINT_HOST="${{ENDPOINT%%:*}}"
ENDPOINT_IP=""
if [[ -n "$ENDPOINT_HOST" ]]; then
  if [[ "$ENDPOINT_HOST" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    ENDPOINT_IP="$ENDPOINT_HOST"
  else
    ENDPOINT_IP="$(dscacheutil -q host -a name "$ENDPOINT_HOST" 2>/dev/null | awk '/ip_address: /{{print $2; exit}}')"
    if [[ -z "$ENDPOINT_IP" ]]; then
      ENDPOINT_IP="$(python3 -c "import socket; print(socket.gethostbyname('$ENDPOINT_HOST'))" 2>/dev/null || true)"
    fi
  fi
fi

"$WG_GO" utun >/tmp/veritas-wg-go.log 2>&1 &
echo $! > "$PID_FILE"
sleep 0.5

IFACE=""
for _ in $(seq 1 40); do
  for sock in /var/run/wireguard/*.sock; do
    [[ -e "$sock" ]] || continue
    IFACE="$(basename "$sock" .sock)"
    break 2
  done
  sleep 0.1
done
if [[ -z "$IFACE" ]]; then
  echo "failed to start WireGuard engine" >&2
  cat /tmp/veritas-wg-go.log >&2 || true
  exit 1
fi
echo "$IFACE" > "$IFACE_FILE"

python3 - "$IFACE" "$UAPI" <<'PY'
import socket, sys, pathlib
iface, uapi = sys.argv[1], sys.argv[2]
sock_path = f"/var/run/wireguard/{{iface}}.sock"
data = pathlib.Path(uapi).read_bytes()
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sock_path)
s.sendall(data)
s.shutdown(socket.SHUT_WR)
resp = s.recv(4096).decode("utf-8", "replace")
s.close()
if "errno=0" not in resp:
    sys.stderr.write(resp + "\n")
    sys.exit(1)
PY

ifconfig "$IFACE" inet "$ADDR" "$ADDR" netmask 255.255.255.255 up
# Product default MTU 1280 (reliability on mobile/hostile paths); see docs/MTU_STRATEGY.md
ifconfig "$IFACE" mtu 1280

# Prove that WireGuard is exchanging encrypted traffic before changing the
# machine-wide default route or DNS. A failed handshake must never take the
# user's normal internet connection down.
route -n delete -net 10.0.0.0/24 -interface "$IFACE" 2>/dev/null || true
route -n add -net 10.0.0.0/24 -interface "$IFACE"
if ! ping -c 3 -W 1000 10.0.0.1 >/tmp/veritas-wg-handshake.log 2>&1; then
	python3 - "$IFACE" >/tmp/veritas-wg-status.log 2>/dev/null <<'PY' || true
import socket, sys
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(f"/var/run/wireguard/{{sys.argv[1]}}.sock")
s.sendall(b"get=1\n\n")
s.shutdown(socket.SHUT_WR)
data = s.recv(65536).decode("utf-8", "replace")
s.close()
safe = ("endpoint=", "last_handshake_time_sec=", "tx_bytes=", "rx_bytes=", "errno=")
print(" ".join(line for line in data.splitlines() if line.startswith(safe)))
PY
	WG_STATUS="$(cat /tmp/veritas-wg-status.log 2>/dev/null || true)"
  route -n delete -net 10.0.0.0/24 -interface "$IFACE" 2>/dev/null || true
  ifconfig "$IFACE" down 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  rm -f "$PID_FILE" "$IFACE_FILE" "$META_FILE" /var/run/wireguard/*.sock
	echo "VPN server did not respond at $ENDPOINT over UDP; normal internet was left unchanged. Check UDP 51820 forwarding/filtering. $WG_STATUS" >&2
  exit 1
fi

# Keep the VPN server reachable outside the tunnel.
if [[ -n "$ENDPOINT_IP" && -n "$GW" ]]; then
  route -n delete -host "$ENDPOINT_IP" 2>/dev/null || true
  route -n add -host "$ENDPOINT_IP" "$GW"
fi

# Split default (like wg-quick) so we don't replace the system default route entry.
route -n delete -net 0.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
route -n delete -net 128.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
route -n add -net 0.0.0.0/1 -interface "$IFACE"
route -n add -net 128.0.0.0/1 -interface "$IFACE"

# The current service is IPv4-only. Install two more-specific blackhole routes
# so IPv6 cannot bypass the VPN. Track these exact routes and remove only them
# during rollback/disconnect, leaving the user's normal IPv6 default intact.
if ! route -n add -inet6 -blackhole ::/1 ::1 2>/tmp/veritas-wg-killswitch-v6-error.log || \
   ! route -n add -inet6 -blackhole 8000::/1 ::1 2>>/tmp/veritas-wg-killswitch-v6-error.log; then
  route -n delete -inet6 ::/1 ::1 2>/dev/null || true
  route -n delete -inet6 8000::/1 ::1 2>/dev/null || true
  route -n delete -net 0.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
  route -n delete -net 128.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
  route -n delete -net 10.0.0.0/24 -interface "$IFACE" 2>/dev/null || true
  [[ -n "$ENDPOINT_IP" ]] && route -n delete -host "$ENDPOINT_IP" 2>/dev/null || true
  ifconfig "$IFACE" down 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  rm -f "$PID_FILE" "$IFACE_FILE" "$META_FILE" /var/run/wireguard/*.sock
  echo "Could not install the IPv6 VPN kill switch; normal internet was restored" >&2
  exit 1
fi

# Active network service for DNS (not "first listed").
SERVICE="$(networksetup -listnetworkserviceorder 2>/dev/null | awk -v iface="$GW_IF" '
  /^\([0-9]+\) / {{
    name=$0
    sub(/^\([0-9]+\) /, "", name)
  }}
  /Device: / {{
    dev=$0
    sub(/^.*Device: /, "", dev)
    sub(/\).*/, "", dev)
    if (iface != "" && dev == iface) {{ print name; exit }}
  }}
')"
if [[ -z "$SERVICE" ]]; then
  SERVICE="$(networksetup -listallnetworkservices 2>/dev/null | awk 'NR==2{{print; exit}}')"
fi
if [[ -z "$SERVICE" ]]; then SERVICE="Wi-Fi"; fi
networksetup -getdnsservers "$SERVICE" > "$DNS_BACKUP" 2>/dev/null || true
# Never preserve a resolver owned by a previous interrupted Veritas session.
if grep -Eq '^(10\.0\.0\.1|127\.0\.0\.[12])$' "$DNS_BACKUP" 2>/dev/null; then
  printf '%s\n' 'There are not any DNS Servers set on this service.' > "$DNS_BACKUP"
fi
# macOS scopes DNS configured on a physical service to that interface. A DNS
# server reached through a userspace utun would therefore be bypassed. Bind a
# loopback forwarder and let its upstream socket follow the VPN routing table.
ifconfig lo0 alias 127.0.0.2 255.255.255.255
python3 - "$DNS" >/tmp/veritas-dns-proxy.log 2>&1 <<'PY' &
import signal, socket, socketserver, struct, sys, threading

upstream = (sys.argv[1], 53)

def exchange(payload):
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(5)
    try:
        sock.sendto(payload, upstream)
        return sock.recvfrom(65535)[0]
    finally:
        sock.close()

class UDP(socketserver.ThreadingUDPServer):
    allow_reuse_address = True
    daemon_threads = True

class UDPHandler(socketserver.BaseRequestHandler):
    def handle(self):
        data, client = self.request
        try:
            client.sendto(exchange(data), self.client_address)
        except OSError:
            pass

class TCP(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

class TCPHandler(socketserver.BaseRequestHandler):
    def handle(self):
        header = self.request.recv(2)
        if len(header) != 2:
            return
        remaining = struct.unpack("!H", header)[0]
        chunks = []
        while remaining:
            chunk = self.request.recv(remaining)
            if not chunk:
                return
            chunks.append(chunk)
            remaining -= len(chunk)
        try:
            answer = exchange(b"".join(chunks))
            self.request.sendall(struct.pack("!H", len(answer)) + answer)
        except OSError:
            pass

udp = UDP(("127.0.0.2", 53), UDPHandler)
tcp = TCP(("127.0.0.2", 53), TCPHandler)
threading.Thread(target=udp.serve_forever, daemon=True).start()
threading.Thread(target=tcp.serve_forever, daemon=True).start()
signal.pause()
PY
echo $! > "$DNS_PID_FILE"
for _ in $(seq 1 30); do
  dig +time=1 +tries=1 @127.0.0.2 api.ipify.org A +short 2>/dev/null | \
    grep -Eq '^[0-9]+(\.[0-9]+){{3}}$' && break
  sleep 0.1
done
if ! kill -0 "$(cat "$DNS_PID_FILE")" 2>/dev/null || \
   ! networksetup -setdnsservers "$SERVICE" 127.0.0.2; then
  networksetup -setdnsservers "$SERVICE" Empty 2>/dev/null || true
  route -n delete -net 0.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
  route -n delete -net 128.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
  route -n delete -inet6 ::/1 ::1 2>/dev/null || true
  route -n delete -inet6 8000::/1 ::1 2>/dev/null || true
  route -n delete -net 10.0.0.0/24 -interface "$IFACE" 2>/dev/null || true
  [[ -n "$ENDPOINT_IP" ]] && route -n delete -host "$ENDPOINT_IP" 2>/dev/null || true
  ifconfig "$IFACE" down 2>/dev/null || true
  safe_stop_pid_file "$DNS_PID_FILE" "python3 - $DNS"
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  ifconfig lo0 -alias 127.0.0.2 2>/dev/null || true
  rm -f "$DNS_PID_FILE" "$PID_FILE" "$IFACE_FILE" "$META_FILE" "$DNS_BACKUP" /var/run/wireguard/*.sock
  dscacheutil -flushcache 2>/dev/null || true
  killall -HUP mDNSResponder 2>/dev/null || true
  echo "Could not configure VPN DNS on $SERVICE" >&2
  exit 1
fi
dscacheutil -flushcache 2>/dev/null || true
killall -HUP mDNSResponder 2>/dev/null || true

# Persist enough state for a reliable teardown even if the app crashes.
printf 'endpoint_ip=%s\ngateway=%s\nservice=%s\niface=%s\n' \
  "$ENDPOINT_IP" "$GW" "$SERVICE" "$IFACE" > "$META_FILE"

# Do not report Connected unless DNS and HTTPS both work. Keeping the checks
# separate makes failures actionable and prevents a false Connected UI.
DNS_OK=0
for _ in $(seq 1 20); do
  dscacheutil -q host -a name api.ipify.org \
    >/tmp/veritas-wg-dns.log 2>/tmp/veritas-wg-dns-error.log && \
    grep -q 'ip_address:' /tmp/veritas-wg-dns.log && DNS_OK=1 && break
  sleep 0.25
done
HTTPS_OK=0
if [[ "$DNS_OK" -eq 1 ]] && \
   /usr/bin/curl -4 -fsS --connect-timeout 5 --max-time 12 https://api.ipify.org \
     >/tmp/veritas-wg-egress.log 2>/tmp/veritas-wg-egress-error.log; then
  HTTPS_OK=1
fi
if [[ "$DNS_OK" -ne 1 || "$HTTPS_OK" -ne 1 ]]; then
  route -n delete -net 0.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
  route -n delete -net 128.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
  route -n delete -inet6 ::/1 ::1 2>/dev/null || true
  route -n delete -inet6 8000::/1 ::1 2>/dev/null || true
  route -n delete -net 10.0.0.0/24 -interface "$IFACE" 2>/dev/null || true
  [[ -n "$ENDPOINT_IP" ]] && route -n delete -host "$ENDPOINT_IP" 2>/dev/null || true
  route -n delete -host 1.1.1.1 2>/dev/null || true
  route -n delete -host 8.8.8.8 2>/dev/null || true
  DNS_VALUES=()
  while IFS= read -r VALUE; do
    [[ "$VALUE" =~ ^[0-9a-fA-F:.]+$ && "$VALUE" != "10.0.0.1" && "$VALUE" != "127.0.0.1" && "$VALUE" != "127.0.0.2" ]] && DNS_VALUES+=("$VALUE")
  done < "$DNS_BACKUP"
  if [[ ${{#DNS_VALUES[@]}} -gt 0 ]]; then
    networksetup -setdnsservers "$SERVICE" "${{DNS_VALUES[@]}}" 2>/dev/null || true
  else
    networksetup -setdnsservers "$SERVICE" Empty 2>/dev/null || true
  fi
  ifconfig "$IFACE" down 2>/dev/null || true
  safe_stop_pid_file "$DNS_PID_FILE" "python3 - $DNS"
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  ifconfig lo0 -alias 127.0.0.2 2>/dev/null || true
  rm -f "$DNS_PID_FILE" "$PID_FILE" "$IFACE_FILE" "$META_FILE" "$DNS_BACKUP" /var/run/wireguard/*.sock
  dscacheutil -flushcache 2>/dev/null || true
  killall -HUP mDNSResponder 2>/dev/null || true
  if [[ "$DNS_OK" -ne 1 ]]; then
    echo "VPN DNS validation failed; normal internet was restored" >&2
  else
    echo "VPN internet egress validation failed; normal internet was restored" >&2
  fi
  exit 1
fi

echo "ok iface=$IFACE endpoint_ip=$ENDPOINT_IP gw=$GW"
"#,
        wg_go = shell_quote(&wg_go.display().to_string()),
        uapi = shell_quote(&uapi_path.display().to_string()),
        iface_file = shell_quote(&iface_file.display().to_string()),
        pid_file = shell_quote(&pid_file.display().to_string()),
        address = shell_quote(address),
        dns = shell_quote(dns),
        endpoint = shell_quote(endpoint),
    )
}

#[cfg(target_os = "linux")]
fn bring_up_wireguard_linux_full(
    app: &AppHandle,
    config: &WgTunnelConfig,
) -> Result<String, String> {
    let wg_go = resolve_wireguard_go(app)?;
    let stealth_remote = config.stealth_endpoint.trim().to_string();
    let stealth_prefix = if stealth_remote.is_empty() {
        String::new()
    } else {
        normalize_path_prefix(&config.stealth_path_prefix).unwrap_or_default()
    };
    let wstunnel = if stealth_remote.is_empty() {
        PathBuf::new()
    } else {
        if stealth_prefix.is_empty() {
            return Err(CONNECT_STEALTH_UNAVAILABLE.into());
        }
        resolve_wstunnel(app)?
    };

    let dir = state_dir()?;
    let address = ensure_host_cidr(config.address.trim());
    if !address.contains('/') {
        return Err("missing assigned address".into());
    }

    let priv_hex = b64_key_to_hex(&config.private_key)?;
    let pub_hex = b64_key_to_hex(&config.server_public_key)?;
    let endpoint = if stealth_remote.is_empty() {
        config.endpoint.trim().to_string()
    } else {
        "127.0.0.1:41820".into()
    };

    let allowed = if config.allowed_ips.is_empty() {
        vec!["0.0.0.0".into()]
    } else {
        config.allowed_ips.clone()
    };

    let mut uapi = format!(
        "set=1\nprivate_key={priv_hex}\nreplace_peers=true\npublic_key={pub_hex}\nendpoint={endpoint}\npersistent_keepalive_interval=25\n"
    );
    if !config.preshared_key.trim().is_empty() {
        let psk_hex = b64_key_to_hex(&config.preshared_key)?;
        uapi.push_str(&format!("preshared_key={psk_hex}\n"));
    }
    for ip in &allowed {
        uapi.push_str(&format!("allowed_ip={}\n", ip.trim()));
    }
    uapi.push('\n');

    // Kernel `wg setconf` wants base64 keys (same form the API returns).
    let allowed_joined = allowed
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let mut wg_conf = format!(
        "[Interface]\nPrivateKey = {}\n\n[Peer]\nPublicKey = {}\nEndpoint = {}\nPersistentKeepalive = 25\nAllowedIPs = {allowed_joined}\n",
        config.private_key.trim(),
        config.server_public_key.trim(),
        endpoint
    );
    if !config.preshared_key.trim().is_empty() {
        wg_conf.push_str(&format!("PresharedKey = {}\n", config.preshared_key.trim()));
    }

    let uapi_path = dir.join("uapi.txt");
    let wg_conf_path = dir.join("wg.conf");
    let script_path = dir.join("bringup.sh");
    let iface_file = iface_path()?;
    let pid_file = pid_path()?;
    let stealth_pid = stealth_pid_path()?;

    write_secret_file(&uapi_path, uapi.as_bytes()).map_err(|e| format!("write uapi: {e}"))?;
    write_secret_file(&wg_conf_path, wg_conf.as_bytes())
        .map_err(|e| format!("write wg.conf: {e}"))?;
    fs::write(
        conf_path()?,
        format!(
            "# VeritasVPN managed tunnel\n# endpoint {}\n# stealth {}\n# address {}\n",
            endpoint, stealth_remote, config.address
        ),
    )
    .ok();
    fs::write(peer_id_path()?, config.peer_id.as_bytes()).ok();

    let script = build_bringup_script_linux(
        &wg_go,
        &uapi_path,
        &wg_conf_path,
        &iface_file,
        &pid_file,
        &address,
        if config.dns.trim().is_empty() {
            "1.1.1.1"
        } else {
            config.dns.trim()
        },
        &endpoint,
        &stealth_remote,
        &wstunnel,
        &stealth_prefix,
        &stealth_pid,
        config.endpoint_lan.trim(),
        config.endpoint_wan.trim(),
    );

    fs::write(&script_path, &script).map_err(|e| format!("write script: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&script_path)
            .map_err(|e| format!("stat script: {e}"))?
            .permissions();
        perms.set_mode(0o700);
        fs::set_permissions(&script_path, perms).ok();
    }

    // The first connect installs a root-owned copy. A later network return runs
    // that copy with sudo -n, so resolved changes stay inside the helper and
    // polkit is never asked.
    if is_soft_elevated() {
        run_saved_reconnect_helper()?;
    } else {
        run_elevated(&wrap_reconnect_helper(&script)?)?;
    }
    if stealth_remote.is_empty() {
        Ok("WireGuard connected".into())
    } else {
        Ok("WireGuard connected via stealth".into())
    }
}

#[cfg(target_os = "linux")]
fn build_bringup_script_linux(
    wg_go: &Path,
    uapi_path: &Path,
    wg_conf_path: &Path,
    iface_file: &Path,
    pid_file: &Path,
    address: &str,
    dns: &str,
    endpoint: &str,
    stealth_remote: &str,
    wstunnel: &Path,
    stealth_prefix: &str,
    stealth_pid: &Path,
    endpoint_lan: &str,
    endpoint_wan: &str,
) -> String {
    format!(
        r#"#!/bin/bash
set -uo pipefail
WG_GO={wg_go}
UAPI={uapi}
WG_CONF={wg_conf}
IFACE_FILE={iface_file}
PID_FILE={pid_file}
STEALTH_PID_FILE={stealth_pid}
WSTUNNEL={wstunnel}
STEALTH_REMOTE={stealth_remote}
STEALTH_PREFIX={stealth_prefix}
META_FILE={iface_file}.meta
DNS_BACKUP="${{META_FILE}}.dns"
ADDR={address}
DNS={dns}
ENDPOINT={endpoint}
ENDPOINT_LAN={endpoint_lan}
ENDPOINT_WAN={endpoint_wan}
IFACE_NAME="veritas0"
ENDPOINT_PORT="${{ENDPOINT##*:}}"
KILLSWITCH_TABLE="veritasvpn_killswitch"
KILLSWITCH_CHAIN="VERITASVPN_KILLSWITCH"
IFACE=""
ENGINE=""
RUNTIME_DIR="$(dirname "$IFACE_FILE")"
install -d -m 0755 "$RUNTIME_DIR"
rm -f "$RUNTIME_DIR/fresh-read"

{endpoint_fns}
{fresh_fns}
{handshake_fns}
{dns_fns}
{underlay_fns}

safe_stop_pid_file() {{
  local file="$1" expected="$2" pid="" uid="" command=""
  [[ -f "$file" && ! -L "$file" ]] || return 0
  pid="$(cat "$file" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]]; then
    uid="$(ps -o uid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
    command="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    if [[ "$uid" == "0" && "$command" == *"$expected"* ]]; then
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.1
      done
      kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$file"
}}

cleanup_killswitch() {{
  clear_tunnel_input || true
  if command -v nft >/dev/null 2>&1; then
    nft delete table inet "$KILLSWITCH_TABLE" 2>/dev/null || true
  fi
  if command -v iptables >/dev/null 2>&1; then
    while iptables -C OUTPUT -j "$KILLSWITCH_CHAIN" 2>/dev/null; do
      iptables -D OUTPUT -j "$KILLSWITCH_CHAIN" 2>/dev/null || break
    done
    iptables -F "$KILLSWITCH_CHAIN" 2>/dev/null || true
    iptables -X "$KILLSWITCH_CHAIN" 2>/dev/null || true
  fi
  if command -v ip6tables >/dev/null 2>&1; then
    while ip6tables -C OUTPUT -j "${{KILLSWITCH_CHAIN}}_V6" 2>/dev/null; do
      ip6tables -D OUTPUT -j "${{KILLSWITCH_CHAIN}}_V6" 2>/dev/null || break
    done
    ip6tables -F "${{KILLSWITCH_CHAIN}}_V6" 2>/dev/null || true
    ip6tables -X "${{KILLSWITCH_CHAIN}}_V6" 2>/dev/null || true
  fi
}}

install_killswitch() {{
  cleanup_killswitch
  if command -v nft >/dev/null 2>&1; then
    nft add table inet "$KILLSWITCH_TABLE" || return 1
    nft "add chain inet $KILLSWITCH_TABLE output {{ type filter hook output priority -5; policy accept; }}" || return 1
    nft add rule inet "$KILLSWITCH_TABLE" output oifname "lo" accept || return 1
    nft add rule inet "$KILLSWITCH_TABLE" output oifname "$IFACE_NAME" accept || return 1
    seen=""
    for ip in $ROUTE_IP $LAN_HOST $WAN_HOST; do
      [[ -n "$ip" && "$ip" != "127.0.0.1" ]] || continue
      case " $seen " in *" $ip "*) continue ;; esac
      seen="$seen $ip"
      if [[ -n "$STEALTH_REMOTE" ]]; then
        nft add rule inet "$KILLSWITCH_TABLE" output oifname != "$IFACE_NAME" oifname != "lo" ip daddr "$ip" tcp dport "$ROUTE_PORT" accept comment \"veritas-outside\" || return 1
      else
        nft add rule inet "$KILLSWITCH_TABLE" output oifname != "$IFACE_NAME" oifname != "lo" ip daddr "$ip" udp dport "$ROUTE_PORT" accept comment \"veritas-outside\" || return 1
      fi
    done
    nft add rule inet "$KILLSWITCH_TABLE" output oifname != "$IFACE_NAME" oifname != "lo" drop || return 1
    nft add rule inet "$KILLSWITCH_TABLE" output meta nfproto ipv6 oifname "lo" accept || return 1
    nft add rule inet "$KILLSWITCH_TABLE" output meta nfproto ipv6 oifname "$IFACE_NAME" accept || return 1
    nft add rule inet "$KILLSWITCH_TABLE" output meta nfproto ipv6 drop || return 1
    return 0
  fi
  if command -v iptables >/dev/null 2>&1; then
    iptables -N "$KILLSWITCH_CHAIN" 2>/dev/null || true
    iptables -F "$KILLSWITCH_CHAIN" || return 1
    iptables -C OUTPUT -j "$KILLSWITCH_CHAIN" 2>/dev/null || iptables -I OUTPUT 1 -j "$KILLSWITCH_CHAIN" || return 1
    iptables -A "$KILLSWITCH_CHAIN" -o lo -j ACCEPT || return 1
    iptables -A "$KILLSWITCH_CHAIN" -o "$IFACE_NAME" -j ACCEPT || return 1
    seen=""
    for ip in $ROUTE_IP $LAN_HOST $WAN_HOST; do
      [[ -n "$ip" && "$ip" != "127.0.0.1" && -n "$ROUTE_PORT" ]] || continue
      case " $seen " in *" $ip "*) continue ;; esac
      seen="$seen $ip"
      if [[ -n "$STEALTH_REMOTE" ]]; then
        iptables -A "$KILLSWITCH_CHAIN" -d "$ip" -p tcp --dport "$ROUTE_PORT" -m comment --comment veritas-outside -j ACCEPT || return 1
      else
        iptables -A "$KILLSWITCH_CHAIN" -d "$ip" -p udp --dport "$ROUTE_PORT" -m comment --comment veritas-outside -j ACCEPT || return 1
      fi
    done
    iptables -A "$KILLSWITCH_CHAIN" -j DROP || return 1
    if command -v ip6tables >/dev/null 2>&1; then
      ip6tables -N "${{KILLSWITCH_CHAIN}}_V6" 2>/dev/null || true
      ip6tables -F "${{KILLSWITCH_CHAIN}}_V6" || return 1
      ip6tables -C OUTPUT -j "${{KILLSWITCH_CHAIN}}_V6" 2>/dev/null || ip6tables -I OUTPUT 1 -j "${{KILLSWITCH_CHAIN}}_V6" || return 1
      ip6tables -A "${{KILLSWITCH_CHAIN}}_V6" -o lo -j ACCEPT || return 1
      ip6tables -A "${{KILLSWITCH_CHAIN}}_V6" -o "$IFACE_NAME" -j ACCEPT || return 1
      ip6tables -A "${{KILLSWITCH_CHAIN}}_V6" -j DROP || return 1
    fi
    return 0
  fi
  return 1
}}

trap 'rm -f "$UAPI"' EXIT

# --- tear down any previous Veritas tunnel (best-effort) ---
stop_handshake_publisher "$RUNTIME_DIR"
cleanup_killswitch
ip -6 route del blackhole default metric 1 2>/dev/null || true
safe_stop_pid_file "$PID_FILE" "wireguard-go"
safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
if [[ -f "$IFACE_FILE" ]]; then
  OLD="$(cat "$IFACE_FILE")"
  ip route del 0.0.0.0/1 dev "$OLD" 2>/dev/null || true
  ip route del 128.0.0.0/1 dev "$OLD" 2>/dev/null || true
  ip link set "$OLD" down 2>/dev/null || true
  rm -f "$IFACE_FILE"
fi
ip route del 0.0.0.0/1 2>/dev/null || true
ip route del 128.0.0.0/1 2>/dev/null || true
# Remove only the dedicated Veritas kill-switch route left by an interrupted session.
ip route del blackhole default metric 1 2>/dev/null || true
rm -f /var/run/wireguard/*.sock 2>/dev/null || true

# Gateway and interface are chosen at run time, after the helpers below.
GW=""
GW_IF=""
UNDERLAY_SRC=""
ROUTE_IP=""
ROUTE_HOST=""
ROUTE_PORT=""
ENDPOINT_IP=""
API_IP=""
LAN_HOST=""
WAN_HOST=""

same_ipv4_24() {{
  local a="$1" b="$2"
  [[ "$a" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || {{ echo no; return; }}
  [[ "$b" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || {{ echo no; return; }}
  [[ "${{a%.*}}" == "${{b%.*}}" ]] && echo yes || echo no
}}

bind_host_route() {{
  local ip="$1" gw="$2" gif="$3" src="$4"
  [[ -n "$ip" && "$ip" != "127.0.0.1" ]] || return 0
  ip route del "$ip" 2>/dev/null || true
  ip route del "$ip/32" 2>/dev/null || true
  if [[ -n "$src" && -n "$gif" ]] && [[ "$(same_ipv4_24 "$ip" "$src")" == "yes" ]]; then
    ip route replace "$ip/32" dev "$gif" ${{src:+src $src}} 2>/dev/null || \
      ip route replace "$ip" dev "$gif" 2>/dev/null || true
  elif [[ -n "$gw" ]]; then
    ip route replace "$ip/32" via "$gw" ${{gif:+dev $gif}} 2>/dev/null || \
      ip route replace "$ip" via "$gw" ${{gif:+dev $gif}} 2>/dev/null || true
  fi
}}

unbind_host_routes() {{
  local ip
  for ip in $ROUTE_IP $LAN_HOST $WAN_HOST; do
    [[ -n "$ip" && "$ip" != "127.0.0.1" ]] || continue
    ip route del "$ip" 2>/dev/null || true
    ip route del "$ip/32" 2>/dev/null || true
  done
}}

rewrite_saved_endpoint() {{
  local ep="$1" file="$2" tmp=""
  [[ "$ep" =~ ^[A-Za-z0-9.-]+:[0-9]{{1,5}}$ ]] || return 1
  [[ -f "$file" && ! -L "$file" ]] || return 0
  tmp="$(mktemp)"
  awk -v ep="$ep" '
    /^endpoint=/ {{ print "endpoint=" ep; next }}
    /^Endpoint = / {{ print "Endpoint = " ep; next }}
    {{ print }}
  ' "$file" > "$tmp" || {{ rm -f "$tmp"; return 1; }}
  cat "$tmp" > "$file"
  rm -f "$tmp"
}}

# The saved reconnect helper is this script. Each run reads the underlay the
# OS is using now. A connect-time gateway, interface, or source address is
# never reused. A stored LAN endpoint is kept only when this source is still
# on that /24; otherwise the public WAN endpoint is installed before the
# handshake. A peer read, when the access token is present, can override both.
for _ in 1 2 3 4; do
  if read -r GW GW_IF <<<"$(pick_underlay "$IFACE_NAME" 2>/dev/null || true)"; then
    [[ -n "$GW" && -n "$GW_IF" ]] && break
  fi
  GW=""
  GW_IF=""
  sleep 0.25
done
if [[ -z "$GW" || -z "$GW_IF" ]]; then
  echo "underlay not ready" >&2
  exit 1
fi
UNDERLAY_SRC="$(ip -4 -o addr show dev "$GW_IF" 2>/dev/null | awk '{{print $4; exit}}')"
UNDERLAY_SRC="${{UNDERLAY_SRC%%/*}}"
[[ "$UNDERLAY_SRC" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || UNDERLAY_SRC=""
LAN_HOST="${{ENDPOINT_LAN%%:*}}"
WAN_HOST="${{ENDPOINT_WAN%%:*}}"
[[ "$LAN_HOST" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || LAN_HOST=""
[[ "$WAN_HOST" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || WAN_HOST=""
if [[ -z "$LAN_HOST" ]]; then
  _baked="${{ENDPOINT%%:*}}"
  if is_rfc1918 "$_baked"; then
    LAN_HOST="$_baked"
    [[ -n "$ENDPOINT_LAN" ]] || ENDPOINT_LAN="$ENDPOINT"
  fi
fi
if command -v timeout >/dev/null 2>&1; then
  API_IP="$(timeout 2 getent ahostsv4 api.veritasvpn.cloud 2>/dev/null | awk '{{print $1; exit}}' || true)"
else
  API_IP="$(getent ahostsv4 api.veritasvpn.cloud 2>/dev/null | awk '{{print $1; exit}}' || true)"
fi
[[ "$API_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || API_IP=""
STATE_DIR="$RUNTIME_DIR"
FRESH_EP=""
FRESH_STEALTH=""
NEW_SRC="$UNDERLAY_SRC"
NEW_GW="$GW"
NEW_GW_IF="$GW_IF"
_fresh="$(maybe_fresh_lines "$GW" "$GW_IF" "$UNDERLAY_SRC" || true)"
_fresh_code="$(printf '%s\n' "$_fresh" | sed -n '1p')"
CHOOSE_EP=""
CHOOSE_IP=""
STEALTH_DIAL=""
if [[ "$_fresh_code" == "200" ]]; then
  FRESH_EP="$(printf '%s\n' "$_fresh" | sed -n '2p')"
  FRESH_STEALTH="$(printf '%s\n' "$_fresh" | sed -n '3p')"
fi
if [[ "$_fresh_code" == "200" ]]; then
  apply_endpoint_choice
elif [[ -n "$STEALTH_REMOTE" ]]; then
  _shost="${{STEALTH_REMOTE%%:*}}"
  if is_rfc1918 "$_shost" && [[ -n "$UNDERLAY_SRC" ]] && [[ "$(same_ipv4_24 "$_shost" "$UNDERLAY_SRC")" == yes ]]; then
    CHOOSE_IP="$(resolve_ipv4 "$_shost")"
    CHOOSE_EP="127.0.0.1:41820"
    STEALTH_DIAL=""
  else
    apply_endpoint_choice
  fi
else
  _ehost="${{ENDPOINT%%:*}}"
  if is_rfc1918 "$_ehost" && [[ -n "$UNDERLAY_SRC" ]] && [[ "$(same_ipv4_24 "$_ehost" "$UNDERLAY_SRC")" == yes ]]; then
    CHOOSE_EP="$ENDPOINT"
    CHOOSE_IP="$_ehost"
  else
    apply_endpoint_choice
  fi
fi
if [[ -n "$STEALTH_REMOTE" ]]; then
  [[ -n "${{STEALTH_DIAL:-}}" ]] && STEALTH_REMOTE="$STEALTH_DIAL"
  ROUTE_HOST="${{STEALTH_REMOTE%%:*}}"
  ROUTE_PORT="${{STEALTH_REMOTE##*:}}"
  ROUTE_IP="$CHOOSE_IP"
  ENDPOINT="127.0.0.1:41820"
else
  ENDPOINT="$CHOOSE_EP"
  ROUTE_HOST="${{ENDPOINT%%:*}}"
  ROUTE_PORT="${{ENDPOINT##*:}}"
  ROUTE_IP="$CHOOSE_IP"
fi
if [[ ! "$ROUTE_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  ROUTE_IP="$(resolve_ipv4 "$ROUTE_HOST")"
fi
ENDPOINT_IP="$ROUTE_IP"
if [[ ! "$ROUTE_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ || "$ROUTE_IP" == "127.0.0.1" ]]; then
  echo "WireGuard handshake with the VPN server failed; normal internet was left unchanged" >&2
  exit 1
fi
if [[ -z "$STEALTH_REMOTE" ]]; then
  rewrite_saved_endpoint "$ENDPOINT" "$WG_CONF" || true
  rewrite_saved_endpoint "$ENDPOINT" "$UAPI" || true
fi

# Optional stealth sidecar: local UDP → TLS/WebSocket → server WG
if [[ -n "$STEALTH_REMOTE" ]]; then
  if [[ ! -x "$WSTUNNEL" ]]; then
    echo "stealth engine missing: $WSTUNNEL" >&2
    exit 1
  fi
  WST_URL="wss://${{STEALTH_REMOTE}}"
  WST_SNI=""
  if [[ -n "$ROUTE_IP" || -n "$STEALTH_REMOTE" ]]; then
    while IFS= read -r _wst_line; do
      case "$_wst_line" in
        url\ *) WST_URL="${{_wst_line#url }}" ;;
        sni\ *) WST_SNI="${{_wst_line#sni }}" ;;
      esac
    done < <(wstunnel_prepare_line "$STEALTH_REMOTE" "$ROUTE_IP")
  fi
  touch "$RUNTIME_DIR/wstunnel.log"
  chmod 600 "$RUNTIME_DIR/wstunnel.log"
  if [[ -n "$WST_SNI" && "$WST_SNI" =~ ^[A-Za-z0-9.-]+$ ]]; then
    "$WSTUNNEL" client \
      --tls-sni-override "$WST_SNI" \
      --http-upgrade-path-prefix "$STEALTH_PREFIX" \
      -L "udp://127.0.0.1:41820:127.0.0.1:51820?timeout_sec=0" \
      "$WST_URL" \
      > >(capped_log_sink "$RUNTIME_DIR/wstunnel.log") 2>&1 &
  else
    "$WSTUNNEL" client \
      --http-upgrade-path-prefix "$STEALTH_PREFIX" \
      -L "udp://127.0.0.1:41820:127.0.0.1:51820?timeout_sec=0" \
      "$WST_URL" \
      > >(capped_log_sink "$RUNTIME_DIR/wstunnel.log") 2>&1 &
  fi
  echo $! > "$STEALTH_PID_FILE"
  sleep 0.4
  _wst_actual="$(actual_wstunnel_ip "$(cat "$STEALTH_PID_FILE" 2>/dev/null || true)")"
  if [[ "$_wst_actual" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    ROUTE_IP="$_wst_actual"
  fi
  if ! kill -0 "$(cat "$STEALTH_PID_FILE")" 2>/dev/null; then
    echo "failed to start stealth transport" >&2
    exit 1
  fi
  ENDPOINT_IP="$ROUTE_IP"
  # The connect dial counts as the restart for this network, so a healthy
  # tunnel is not torn down by the first path-adapt a few seconds later.
  _stealth_now="$(date +%s 2>/dev/null || echo 0)"
  [[ "$_stealth_now" =~ ^[0-9]+$ ]] || _stealth_now=0
  printf 'issued=%s|%s\nissued_at=%s\nbaseline_rx=0\ndials=1\n' "$GW" "$GW_IF" "$_stealth_now" > "$RUNTIME_DIR/stealth-roam"
  chmod 600 "$RUNTIME_DIR/stealth-roam" 2>/dev/null || true
fi

# Pin the endpoint through the current gateway before WireGuard starts.
# The handshake check below runs before the tunnel owns the default route,
# and a host route from the previous network would still point at that NIC.
prepare_repath "$GW_IF" ""
if ! follow_underlay_route "$ROUTE_IP" "$GW" "$GW_IF" "$UNDERLAY_SRC"; then
  unbind_host_routes
  safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
  echo "endpoint route missing" >&2
  exit 1
fi
if [[ -n "$WAN_HOST" && "$WAN_HOST" != "$ROUTE_IP" && "$WAN_HOST" != "127.0.0.1" ]]; then
  follow_underlay_route "$WAN_HOST" "$GW" "$GW_IF" "$UNDERLAY_SRC" || true
fi

# Start WireGuard: prefer in-kernel (stable under pkexec). wireguard-go's
# self-daemonize can drop the UAPI socket before we configure it, which
# produced FileNotFoundError + "Cannot find device veritas0" for users.
ip link delete "$IFACE_NAME" 2>/dev/null || true
if command -v wg >/dev/null 2>&1 && ip link add "$IFACE_NAME" type wireguard 2>/tmp/veritas-wg-kernel.log; then
  ENGINE=kernel
  IFACE="$IFACE_NAME"
  if ! wg setconf "$IFACE_NAME" "$WG_CONF" 2>>/tmp/veritas-wg-kernel.log; then
    ip link delete "$IFACE_NAME" 2>/dev/null || true
    unbind_host_routes
    echo "failed to configure kernel WireGuard" >&2
    cat /tmp/veritas-wg-kernel.log >&2 || true
    safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
    exit 1
  fi
else
  ENGINE=userspace
  : > /tmp/veritas-wg-go.log
  # -f keeps the process in the foreground so nohup owns a stable PID/socket.
  nohup "$WG_GO" -f "$IFACE_NAME" >>/tmp/veritas-wg-go.log 2>&1 &
  echo $! > "$PID_FILE"
  sleep 0.3
  for _ in $(seq 1 50); do
    if [[ -S "/var/run/wireguard/${{IFACE_NAME}}.sock" ]]; then
      IFACE="$IFACE_NAME"
      break
    fi
    if [[ -f "$PID_FILE" ]] && ! kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
      break
    fi
    sleep 0.1
  done
  if [[ -z "$IFACE" ]]; then
    echo "failed to start WireGuard engine" >&2
    cat /tmp/veritas-wg-go.log >&2 || true
    cat /tmp/veritas-wg-kernel.log >&2 || true
    unbind_host_routes
    safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
    exit 1
  fi

  # The UAPI socket stays root-only. Delegating it would expose the private
  # key in `wg show dump`. LIVE STATS reads the published handshake integer.
  if ! python3 - "$IFACE" "$UAPI" <<'PY'
import socket, sys, pathlib
iface, uapi = sys.argv[1], sys.argv[2]
sock_path = f"/var/run/wireguard/{{iface}}.sock"
data = pathlib.Path(uapi).read_bytes()
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sock_path)
s.sendall(data)
s.shutdown(socket.SHUT_WR)
resp = s.recv(4096).decode("utf-8", "replace")
s.close()
if "errno=0" not in resp:
    sys.stderr.write(resp + "\n")
    sys.exit(1)
PY
  then
    echo "failed to configure userspace WireGuard" >&2
    safe_stop_pid_file "$PID_FILE" "wireguard-go"
    safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
    rm -f "$PID_FILE" "$IFACE_FILE" /var/run/wireguard/*.sock
    ip link delete "$IFACE_NAME" 2>/dev/null || true
    unbind_host_routes
    exit 1
  fi
fi
echo "$IFACE_NAME" > "$IFACE_FILE"

if ! ip addr replace "$ADDR" dev "$IFACE_NAME" >/tmp/veritas-wg-addr.log 2>&1; then
  unbind_host_routes
  ip link delete "$IFACE_NAME" 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
  echo "Could not start the tunnel. Try connecting again." >&2
  exit 1
fi
ip link set "$IFACE_NAME" up
# Product default MTU 1280 (reliability on mobile/hostile paths); see docs/MTU_STRATEGY.md
ip link set "$IFACE_NAME" mtu 1280
# Accept decrypted packets on veritas0 and loosen rp_filter on this underlay
# before any re-path. UFW's default deny otherwise drops return traffic.
prepare_repath "$GW_IF" ""

# Prove WireGuard handshake before changing system routes
ip route add 10.0.0.0/24 dev "$IFACE_NAME" 2>/dev/null
if ! ping -c 3 -W 1 10.0.0.1 >/tmp/veritas-wg-handshake.log 2>&1; then
  ip route del 10.0.0.0/24 dev "$IFACE_NAME" 2>/dev/null || true
  unbind_host_routes
  ip link set "$IFACE_NAME" down 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
  ip link delete "$IFACE_NAME" 2>/dev/null || true
  rm -f "$PID_FILE" "$STEALTH_PID_FILE" "$IFACE_FILE" "$META_FILE" /var/run/wireguard/*.sock
  echo "WireGuard handshake with the VPN server failed; normal internet was left unchanged" >&2
  exit 1
fi

# The host route was installed before WireGuard started. Refuse to add the
# tunnel default routes if that pin is no longer on the current underlay.
if ! endpoint_route_ok "$ROUTE_IP" "$GW_IF"; then
  ip route del 10.0.0.0/24 dev "$IFACE_NAME" 2>/dev/null || true
  unbind_host_routes
  ip link set "$IFACE_NAME" down 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
  ip link delete "$IFACE_NAME" 2>/dev/null || true
  rm -f "$PID_FILE" "$STEALTH_PID_FILE" "$IFACE_FILE" "$META_FILE" /var/run/wireguard/*.sock
  echo "endpoint route missing" >&2
  exit 1
fi

# Split default via the tunnel
ip route del 0.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
ip route del 128.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
ip route add 0.0.0.0/1 dev "$IFACE_NAME"
ip route add 128.0.0.0/1 dev "$IFACE_NAME"

# Linux kill switch: keep a dedicated fail-closed default route beneath the
# tunnel's /1 routes. If WireGuard disappears or the split routes are removed,
# traffic hits this blackhole instead of falling back to the normal gateway.
if ! ip route replace blackhole default metric 1 2>/tmp/veritas-wg-killswitch-error.log; then
  ip route del 0.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
  ip route del 128.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
  ip route del 10.0.0.0/24 dev "$IFACE_NAME" 2>/dev/null || true
  unbind_host_routes
  ip link set "$IFACE_NAME" down 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
  rm -f "$PID_FILE" "$STEALTH_PID_FILE" "$IFACE_FILE" "$META_FILE" /var/run/wireguard/*.sock
  echo "Could not install the VPN kill switch; normal internet was left unchanged" >&2
  cat /tmp/veritas-wg-killswitch-error.log >&2 || true
  exit 1
fi
# If IPv6 is enabled, require the same fail-closed default route safeguard.
if ! ip -6 route replace blackhole default metric 1 2>/tmp/veritas-wg-killswitch-v6-error.log; then
  cleanup_killswitch
  ip route del 0.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
  ip route del 128.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
  ip route del blackhole default metric 1 2>/dev/null || true
  ip route del 10.0.0.0/24 dev "$IFACE_NAME" 2>/dev/null || true
  unbind_host_routes
  ip link set "$IFACE_NAME" down 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
  rm -f "$PID_FILE" "$STEALTH_PID_FILE" "$IFACE_FILE" "$META_FILE" /var/run/wireguard/*.sock
  echo "Could not install the IPv6 VPN kill switch; normal internet was left unchanged" >&2
  cat /tmp/veritas-wg-killswitch-v6-error.log >&2 || true
  exit 1
fi

# Firewall kill switch is mandatory (no off option; parity with Android lockdown).
# Blackhole routes alone are not enough — abort if nftables/iptables rules cannot be installed.
if ! install_killswitch; then
  cleanup_killswitch
  ip route del 0.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
  ip route del 128.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
  ip route del blackhole default metric 1 2>/dev/null || true
  ip -6 route del blackhole default metric 1 2>/dev/null || true
  ip route del 10.0.0.0/24 dev "$IFACE_NAME" 2>/dev/null || true
  unbind_host_routes
  ip link set "$IFACE_NAME" down 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
  ip link delete "$IFACE_NAME" 2>/dev/null || true
  rm -f "$PID_FILE" "$STEALTH_PID_FILE" "$IFACE_FILE" "$META_FILE" /var/run/wireguard/*.sock
  echo "Could not install the firewall kill switch; install nftables or iptables and try again. Normal internet was left unchanged" >&2
  exit 1
fi

# DNS goes to veritas0. The physical link keeps its own servers and loses
# the default DNS route until disconnect turns that route back on. Overwriting
# stub-resolv.conf is only the fallback when resolvectl is missing.
LINKS_FILE="${{META_FILE}}.links"
if ! apply_tunnel_dns "$DNS" "$GW_IF" "$LINKS_FILE"; then
  cp /etc/resolv.conf "$DNS_BACKUP" 2>/dev/null || true
  if [[ -w /etc/resolv.conf ]]; then
    echo "nameserver $DNS" > /etc/resolv.conf
  fi
fi

# Persist state for teardown / path rebind
UNDERLAY_SRC=""
if [[ -n "$GW_IF" ]]; then
  UNDERLAY_SRC="$(ip -4 -o addr show dev "$GW_IF" 2>/dev/null | awk '{{print $4; exit}}')"
  UNDERLAY_SRC="${{UNDERLAY_SRC%%/*}}"
fi
printf 'endpoint_ip=%s\nendpoint=%s\nendpoint_lan=%s\nendpoint_wan=%s\ngateway=%s\niface=%s\ngw_if=%s\nunderlay_src=%s\ndns=%s\nstealth_remote=%s\nstealth_prefix=%s\nwstunnel_bin=%s\napi_ip=%s\nstealth_bound=%s\nengine=%s\n' \
  "$ROUTE_IP" "$ENDPOINT" "$ENDPOINT_LAN" "$ENDPOINT_WAN" "$GW" "$IFACE_NAME" "$GW_IF" "$UNDERLAY_SRC" "$DNS" "$STEALTH_REMOTE" "$STEALTH_PREFIX" "$WSTUNNEL" "$API_IP" "${{GW}}|${{GW_IF}}" "$ENGINE" > "$META_FILE"

restore_after_validation_fail() {{
  local msg="$1"
  cleanup_killswitch
  ip route del 0.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
  ip route del 128.0.0.0/1 dev "$IFACE_NAME" 2>/dev/null || true
  ip route del blackhole default metric 1 2>/dev/null || true
  ip -6 route del blackhole default metric 1 2>/dev/null || true
  ip route del 10.0.0.0/24 dev "$IFACE_NAME" 2>/dev/null || true
  unbind_host_routes
  restore_veritas_dns "${{META_FILE}}.links" "$DNS_BACKUP" "$META_FILE" "$GW_IF" || true
  ip link set "$IFACE_NAME" down 2>/dev/null || true
  safe_stop_pid_file "$PID_FILE" "wireguard-go"
  safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
  ip link delete "$IFACE_NAME" 2>/dev/null || true
  rm -f "$PID_FILE" "$STEALTH_PID_FILE" "$IFACE_FILE" "$META_FILE" /var/run/wireguard/*.sock
  echo "$msg" >&2
  exit 1
}}

# Do not report Connected unless tunnel DNS filtering and HTTPS egress both work.
DNS_OK=0
for _ in $(seq 1 20); do
  # Built-in agent test domain must NXDOMAIN through the protected gateway.
  if command -v dig >/dev/null 2>&1; then
    STATUS="$(dig +time=1 +tries=1 @"$DNS" dns-protection-test.veritasvpn.invalid A 2>/dev/null | awk '/status:/{{print $6}}' | tr -d ',')"
    if [[ "$STATUS" == "NXDOMAIN" ]]; then
      DNS_OK=1
      break
    fi
  elif getent hosts api.ipify.org >/tmp/veritas-wg-dns.log 2>/tmp/veritas-wg-dns-error.log; then
    DNS_OK=1
    break
  fi
  sleep 0.25
done
if [[ "$DNS_OK" -ne 1 ]]; then
  restore_after_validation_fail "VPN DNS validation failed; normal internet was restored"
fi

if ! curl -4 -fsS --connect-timeout 5 --max-time 12 https://api.ipify.org \
     >/tmp/veritas-wg-egress.log 2>/tmp/veritas-wg-egress-error.log; then
  restore_after_validation_fail "VPN internet egress validation failed; normal internet was restored"
fi

# Install passwordless soft-recovery helpers. These live under /var/lib/veritasvpn
# (root-owned, not user-writable) so local replace cannot escalate to root —
# unlike ~/.veritasvpn/*.sh which must never get NOPASSWD.
SOFT_DIR=/var/lib/veritasvpn
install -d -o root -g root -m 0755 "$SOFT_DIR"
DESKTOP_USER=""
DESKTOP_UID=""
if [[ -n "${{SUDO_USER:-}}" && "$SUDO_USER" != "root" ]]; then
  DESKTOP_USER="$SUDO_USER"
  DESKTOP_UID="${{SUDO_UID:-}}"
elif [[ "${{PKEXEC_UID:-}}" =~ ^[0-9]+$ ]]; then
  DESKTOP_UID="$PKEXEC_UID"
  DESKTOP_USER="$(getent passwd "$DESKTOP_UID" | cut -d: -f1 || true)"
fi
if [[ ! "$DESKTOP_USER" =~ ^[A-Za-z_][A-Za-z0-9_-]{{0,31}}$ ]] ||
   [[ ! "$DESKTOP_UID" =~ ^[0-9]+$ ]] ||
   [[ "$(id -u "$DESKTOP_USER" 2>/dev/null || true)" != "$DESKTOP_UID" ]] ||
   [[ "$RUNTIME_DIR" != "/var/lib/veritasvpn/state/$DESKTOP_UID" ]]; then
  DESKTOP_USER=""
  DESKTOP_UID=""
fi

cat > "$SOFT_DIR/cleanup-killswitch.sh" <<'SOFT_CLEANUP'
#!/bin/bash
set -uo pipefail
{dns_fns}
{underlay_fns}
[[ -n "${{SUDO_USER:-}}" && "$SUDO_USER" != "root" ]] || exit 1
RUNTIME_UID="$(id -u "$SUDO_USER")"
[[ "$RUNTIME_UID" =~ ^[0-9]+$ ]] || exit 1
STATE_DIR="/var/lib/veritasvpn/state/$RUNTIME_UID"
IFACE="$(cat "$STATE_DIR/iface" 2>/dev/null || echo veritas0)"
META="$STATE_DIR/iface.meta"
DNS_BACKUP="${{META}}.dns"
GW_IF=""
if [[ -f "$META" && ! -L "$META" ]]; then
  GW_IF="$(awk -F= '$1 == "gw_if" {{ print substr($0, index($0, "=") + 1); exit }}' "$META")"
fi
[[ "$GW_IF" =~ ^[A-Za-z0-9_.:-]{{1,15}}$ ]] || GW_IF=""
IFACE="veritas0"
stop_path_adapt || true
clear_tunnel_input || true
if command -v nft >/dev/null 2>&1; then
  nft delete table inet veritasvpn_killswitch 2>/dev/null || true
fi
if command -v iptables >/dev/null 2>&1; then
  while iptables -C OUTPUT -j VERITASVPN_KILLSWITCH 2>/dev/null; do
    iptables -D OUTPUT -j VERITASVPN_KILLSWITCH 2>/dev/null || break
  done
  iptables -F VERITASVPN_KILLSWITCH 2>/dev/null || true
  iptables -X VERITASVPN_KILLSWITCH 2>/dev/null || true
fi
if command -v ip6tables >/dev/null 2>&1; then
  while ip6tables -C OUTPUT -j VERITASVPN_KILLSWITCH_V6 2>/dev/null; do
    ip6tables -D OUTPUT -j VERITASVPN_KILLSWITCH_V6 2>/dev/null || break
  done
  ip6tables -F VERITASVPN_KILLSWITCH_V6 2>/dev/null || true
  ip6tables -X VERITASVPN_KILLSWITCH_V6 2>/dev/null || true
fi
ip route del blackhole default metric 1 2>/dev/null || true
ip -6 route del blackhole default metric 1 2>/dev/null || true
ip route del 0.0.0.0/1 dev "$IFACE" 2>/dev/null || true
ip route del 128.0.0.0/1 dev "$IFACE" 2>/dev/null || true
ip route del 0.0.0.0/1 2>/dev/null || true
ip route del 128.0.0.0/1 2>/dev/null || true
ip route del 10.0.0.0/24 dev "$IFACE" 2>/dev/null || true
restore_veritas_dns "${{META}}.links" "$DNS_BACKUP" "$META" "$GW_IF" || true
echo ok
SOFT_CLEANUP
chmod 755 "$SOFT_DIR/cleanup-killswitch.sh"
chown root:root "$SOFT_DIR/cleanup-killswitch.sh"

cat > "$SOFT_DIR/path-adapt.sh" <<'SOFT_PATH'
#!/bin/bash
# Rebind the WireGuard endpoint onto the current underlay without tearing
# the tunnel down. Same behavior as Android: stay connected across network
# changes (including Wi-Fi→Wi-Fi with the same gateway IP).
set -uo pipefail
# Bound the helper itself. `timeout` around sudo does not always kill the
# root script, and sudoers does not allow `sudo timeout`.
ADAPT_DEADLINE=$((SECONDS + 8))
{endpoint_fns}
{fresh_fns}
{stealth_fns}
{handshake_fns}
{dns_fns}
{underlay_fns}
[[ -n "${{SUDO_USER:-}}" && "$SUDO_USER" != "root" ]] || exit 1
RUNTIME_UID="$(id -u "$SUDO_USER")"
[[ "$RUNTIME_UID" =~ ^[0-9]+$ ]] || exit 1
STATE_DIR="/var/lib/veritasvpn/state/$RUNTIME_UID"
META="$STATE_DIR/iface.meta"
[[ -f "$META" && ! -L "$META" ]] || exit 0
start_handshake_publisher "$STATE_DIR" || true
meta_value() {{
  awk -F= -v wanted="$1" '$1 == wanted {{ print substr($0, index($0, "=") + 1); exit }}' "$META"
}}
ENDPOINT_IP="$(meta_value endpoint_ip)"
IFACE="veritas0"
DNS="$(meta_value dns)"
ENDPOINT="$(meta_value endpoint)"
ENDPOINT_LAN="$(meta_value endpoint_lan)"
ENDPOINT_WAN="$(meta_value endpoint_wan)"
OLD_IF="$(meta_value gw_if)"
[[ "$ENDPOINT_IP" =~ ^[0-9A-Fa-f:.]+$ ]] || exit 0
[[ -z "$DNS" || "$DNS" =~ ^[0-9A-Fa-f:.]+$ ]] || DNS=""
[[ -z "$ENDPOINT" || "$ENDPOINT" =~ ^[A-Za-z0-9.:[\]-]+$ ]] || ENDPOINT=""
[[ -z "$ENDPOINT_LAN" || "$ENDPOINT_LAN" =~ ^[A-Za-z0-9.:[\]-]+$ ]] || ENDPOINT_LAN=""
[[ -z "$ENDPOINT_WAN" || "$ENDPOINT_WAN" =~ ^[A-Za-z0-9.:[\]-]+$ ]] || ENDPOINT_WAN=""
[[ -z "$OLD_IF" || "$OLD_IF" =~ ^[A-Za-z0-9_.:-]{{1,15}}$ ]] || OLD_IF=""
WAN_HOST="${{ENDPOINT_WAN%%:*}}"
[[ "$WAN_HOST" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || WAN_HOST=""
[[ -n "$ENDPOINT_IP" ]] || exit 0

NEW_GW=""; NEW_GW_IF=""; NEW_SRC=""
for _ in 1 2 3 4; do
  if read -r NEW_GW NEW_GW_IF <<<"$(pick_underlay "$IFACE" 2>/dev/null || true)"; then
    [[ -n "$NEW_GW" && -n "$NEW_GW_IF" ]] && break
  fi
  NEW_GW=""; NEW_GW_IF=""
  sleep 0.25
done
if [[ -z "$NEW_GW" || -z "$NEW_GW_IF" ]] && command -v nmcli >/dev/null 2>&1; then
  if command -v timeout >/dev/null 2>&1; then
    nm_list="$(timeout 2 nmcli -t -f DEVICE,TYPE,STATE device 2>/dev/null || true)"
  else
    nm_list="$(nmcli -t -f DEVICE,TYPE,STATE device 2>/dev/null || true)"
  fi
  while IFS=: read -r dev type state; do
    [[ "$state" == "connected" ]] || continue
    case "$type" in wifi|ethernet|802-11-wireless|802-3-ethernet) ;; *) continue ;; esac
    [[ -n "$dev" && "$dev" != "$IFACE" && "$dev" != "lo" ]] || continue
    iface_oper_up "$dev" || continue
    if command -v timeout >/dev/null 2>&1; then
      NEW_GW="$(timeout 2 nmcli -g IP4.GATEWAY device show "$dev" 2>/dev/null | head -1 || true)"
    else
      NEW_GW="$(nmcli -g IP4.GATEWAY device show "$dev" 2>/dev/null | head -1 || true)"
    fi
    NEW_GW_IF="$dev"
    [[ -n "$NEW_GW" ]] && break
    NEW_GW=""; NEW_GW_IF=""
  done <<<"$nm_list"
fi
if [[ -n "$NEW_GW_IF" ]]; then
  NEW_SRC="$(ip -4 -o addr show dev "$NEW_GW_IF" 2>/dev/null | awk '{{print $4; exit}}')"
  NEW_SRC="${{NEW_SRC%%/*}}"
fi
# Not ready is a failure. Exit 0 here used to be reported as a successful
# rebind, so the watcher stopped retrying while the kill switch still
# pointed at the interface that had just disappeared.
if [[ -z "$NEW_GW" || -z "$NEW_GW_IF" ]]; then
  echo "underlay not ready" >&2
  exit 1
fi
# UFW/rp_filter/conntrack before the route move, so return packets on the
# new path are not dropped while the host route is being replaced.
prepare_repath "$NEW_GW_IF" "$OLD_IF"
# Move the current endpoint before any peer read. The read needs this path,
# and waiting for it first let the helper hit its deadline without rebinding.
if ! follow_underlay_route "$ENDPOINT_IP" "$NEW_GW" "$NEW_GW_IF" "$NEW_SRC"; then
  echo "endpoint route missing" >&2
  exit 1
fi
if [[ -n "$WAN_HOST" && "$WAN_HOST" != "$ENDPOINT_IP" && "$WAN_HOST" != "127.0.0.1" ]]; then
  ip route del "$WAN_HOST" 2>/dev/null || true
  ip route del "$WAN_HOST/32" 2>/dev/null || true
  ip route replace "$WAN_HOST/32" via "$NEW_GW" dev "$NEW_GW_IF" 2>/dev/null || true
fi

# A shared /24 is not proof we are on the node LAN. Use a private endpoint
# only when a fresh peer read on this underlay returned that private address.
# Otherwise stay on the public endpoint. Stealth keeps WireGuard on loopback.
STEALTH_REMOTE="$(meta_value stealth_remote)"
STEALTH_PREFIX="$(meta_value stealth_prefix)"
WSTUNNEL_BIN="$(meta_value wstunnel_bin)"
case "$STEALTH_REMOTE" in
  "") ;;
  *[!A-Za-z0-9.:-]*) exit 0 ;;
esac
# wstunnel builds /<prefix>/events itself: keep one bare segment.
STEALTH_PREFIX="${{STEALTH_PREFIX#/}}"
case "$STEALTH_PREFIX" in
  *..*) STEALTH_PREFIX="" ;;
esac
if [[ -n "$STEALTH_PREFIX" && ! "$STEALTH_PREFIX" =~ ^[A-Za-z0-9._~-]{{1,128}}$ ]]; then
  STEALTH_PREFIX=""
fi
case "$WSTUNNEL_BIN" in
  /*) ;;
  *) WSTUNNEL_BIN="" ;;
esac
case "$WSTUNNEL_BIN" in
  *..*|*[!A-Za-z0-9/._~+-]*) WSTUNNEL_BIN="" ;;
esac
FRESH_EP=""
FRESH_STEALTH=""
STEALTH_BOUND_NOW=""
# Open the new underlay in the kill switch before the read, using the
# endpoint already on the tunnel. A later fresh read may narrow it.
if [[ -z "$STEALTH_REMOTE" ]]; then
  _allow_port="$(port_of "$ENDPOINT" 2>/dev/null || true)"
  [[ -n "$_allow_port" ]] && allow_outside_ip "$ENDPOINT_IP" "$_allow_port" udp
fi
if [[ "$SECONDS" -ge "$ADAPT_DEADLINE" ]]; then
  echo "path-adapt deadline" >&2
  exit 1
fi
if [[ -n "$DNS" && "$NEW_GW_IF" != "$OLD_IF" ]]; then
  if [[ -n "$OLD_IF" ]] && dns_link_name_ok "$OLD_IF"; then
    dns_run 3 resolvectl default-route "$OLD_IF" true
  fi
  apply_tunnel_dns "$DNS" "$NEW_GW_IF" "$STATE_DIR/iface.meta.links" || true
fi
if [[ "$SECONDS" -ge "$ADAPT_DEADLINE" ]]; then
  echo "path-adapt deadline" >&2
  exit 1
fi
_fresh="$(maybe_fresh_lines "$NEW_GW" "$NEW_GW_IF" "$NEW_SRC" || true)"
_fresh_code="$(printf '%s\n' "$_fresh" | sed -n '1p')"
if [[ "$_fresh_code" == "200" ]]; then
  FRESH_EP="$(printf '%s\n' "$_fresh" | sed -n '2p')"
  FRESH_STEALTH="$(printf '%s\n' "$_fresh" | sed -n '3p')"
fi
apply_endpoint_choice
if [[ ! "$CHOOSE_IP" =~ ^([0-9]{{1,3}}\.){{3}}[0-9]{{1,3}}$ || "$CHOOSE_IP" == "127.0.0.1" ]]; then
  # Stealth stays on loopback, but the underlay record still has to follow
  # the OS default route or the next change looks unchanged.
  maybe_restart_stealth
  tmp="$(mktemp)"
  awk -v gw="$NEW_GW" -v gwif="$NEW_GW_IF" -v src="$NEW_SRC" -v bound="$STEALTH_BOUND_NOW" '
    BEGIN{{gw_set=0; gwif_set=0; src_set=0; bound_set=0}}
    /^gateway=/ {{print "gateway=" gw; gw_set=1; next}}
    /^gw_if=/ {{print "gw_if=" gwif; gwif_set=1; next}}
    /^underlay_src=/ {{print "underlay_src=" src; src_set=1; next}}
    /^stealth_bound=/ {{
      if (bound != "") {{ print "stealth_bound=" bound; bound_set=1; next }}
      print
      bound_set=1
      next
    }}
    {{print}}
    END{{
      if (!gw_set) print "gateway=" gw
      if (!gwif_set) print "gw_if=" gwif
      if (!src_set && src != "") print "underlay_src=" src
      if (!bound_set && bound != "") print "stealth_bound=" bound
    }}
  ' "$META" > "$tmp"
  mv "$tmp" "$META"
  echo "ok path-adapt"
  exit 0
fi

OLD_EP_IP="$ENDPOINT_IP"
if ! follow_underlay_route "$CHOOSE_IP" "$NEW_GW" "$NEW_GW_IF" "$NEW_SRC"; then
  echo "endpoint route missing" >&2
  exit 1
fi
if [[ -n "$NEW_SRC" ]] && [[ "$(same_ipv4_24 "$CHOOSE_IP" "$NEW_SRC")" == "yes" ]]; then
  # Refresh ARP for the on-link VPN node; do not flush the whole neighbor table.
  ip neigh del "$CHOOSE_IP" dev "$NEW_GW_IF" 2>/dev/null || true
  ping -c 1 -W 1 -I "$NEW_GW_IF" "$CHOOSE_IP" >/dev/null 2>&1 || true
fi
if [[ -n "$WAN_HOST" && "$WAN_HOST" != "$CHOOSE_IP" ]]; then
  ip route del "$WAN_HOST" 2>/dev/null || true
  ip route del "$WAN_HOST/32" 2>/dev/null || true
  ip route replace "$WAN_HOST/32" via "$NEW_GW" ${{NEW_GW_IF:+dev $NEW_GW_IF}} 2>/dev/null || true
fi
if command -v conntrack >/dev/null 2>&1; then
  if command -v timeout >/dev/null 2>&1; then
    timeout 2 conntrack -D -p udp --dst "$OLD_EP_IP" >/dev/null 2>&1 || true
    timeout 2 conntrack -D -p tcp --dst "$OLD_EP_IP" >/dev/null 2>&1 || true
    timeout 2 conntrack -D -p udp --dst "$CHOOSE_IP" >/dev/null 2>&1 || true
    timeout 2 conntrack -D -p tcp --dst "$CHOOSE_IP" >/dev/null 2>&1 || true
  else
    conntrack -D -p udp --dst "$OLD_EP_IP" >/dev/null 2>&1 || true
    conntrack -D -p tcp --dst "$OLD_EP_IP" >/dev/null 2>&1 || true
    conntrack -D -p udp --dst "$CHOOSE_IP" >/dev/null 2>&1 || true
    conntrack -D -p tcp --dst "$CHOOSE_IP" >/dev/null 2>&1 || true
  fi
fi
if [[ -z "$STEALTH" ]] && [[ "$CHOOSE_EP" != 127.0.0.1:* ]] && command -v wg >/dev/null 2>&1 && ip link show "$IFACE" >/dev/null 2>&1; then
  PEER="$(wg show "$IFACE" peers 2>/dev/null | head -1)"
  if [[ -n "$PEER" ]]; then
    wg set "$IFACE" peer "$PEER" endpoint "$CHOOSE_EP" 2>/dev/null || true
  fi
fi
# Open the new path without removing the kill-switch drop rule.
if [[ -n "$STEALTH" ]]; then
  _allow_port="$(port_of "${{STEALTH_DIAL:-$STEALTH}}" 2>/dev/null || true)"
  [[ -n "$_allow_port" ]] && allow_outside_ip "$CHOOSE_IP" "$_allow_port" tcp
else
  _allow_port="$(port_of "$CHOOSE_EP" 2>/dev/null || true)"
  [[ -n "$_allow_port" ]] && allow_outside_ip "$CHOOSE_IP" "$_allow_port" udp
fi
maybe_restart_stealth
if [[ -n "$DNS" ]]; then
  if [[ -n "$OLD_IF" && "$OLD_IF" != "$NEW_GW_IF" ]] && dns_link_name_ok "$OLD_IF"; then
    dns_run 3 resolvectl default-route "$OLD_IF" true
  fi
  apply_tunnel_dns "$DNS" "$NEW_GW_IF" "$STATE_DIR/iface.meta.links" || true
fi
if ! endpoint_route_ok "$CHOOSE_IP" "$NEW_GW_IF"; then
  echo "endpoint route missing" >&2
  exit 1
fi
tmp="$(mktemp)"
awk -v gw="$NEW_GW" -v gwif="$NEW_GW_IF" -v src="$NEW_SRC" -v epip="$CHOOSE_IP" -v ep="$CHOOSE_EP" -v bound="$STEALTH_BOUND_NOW" '
  BEGIN{{gw_set=0; gwif_set=0; src_set=0; epip_set=0; ep_set=0; bound_set=0}}
  /^gateway=/ {{print "gateway=" gw; gw_set=1; next}}
  /^gw_if=/ {{print "gw_if=" gwif; gwif_set=1; next}}
  /^underlay_src=/ {{print "underlay_src=" src; src_set=1; next}}
  /^endpoint_ip=/ {{print "endpoint_ip=" epip; epip_set=1; next}}
  /^endpoint=/ {{print "endpoint=" ep; ep_set=1; next}}
  /^stealth_bound=/ {{
    if (bound != "") {{ print "stealth_bound=" bound; bound_set=1; next }}
    print
    bound_set=1
    next
  }}
  {{print}}
  END{{
    if (!gw_set) print "gateway=" gw
    if (!gwif_set) print "gw_if=" gwif
    if (!src_set && src != "") print "underlay_src=" src
    if (!epip_set) print "endpoint_ip=" epip
    if (!ep_set) print "endpoint=" ep
    if (!bound_set && bound != "") print "stealth_bound=" bound
  }}
' "$META" > "$tmp"
mv "$tmp" "$META"
echo "ok path-adapt"
SOFT_PATH
chmod 755 "$SOFT_DIR/path-adapt.sh"
chown root:root "$SOFT_DIR/path-adapt.sh"

cat > "$SOFT_DIR/recover-swap.sh" <<'RECOVER_SWAP'
#!/bin/bash
set -uo pipefail
{endpoint_fns}
{fresh_fns}
{stealth_fns}
{handshake_fns}
{dns_fns}
{recover_fns}
recovery_main "$@"
RECOVER_SWAP
chmod 755 "$SOFT_DIR/recover-swap.sh"
chown root:root "$SOFT_DIR/recover-swap.sh"
rm -f "$SOFT_DIR/peer-check.sh"

# Remove the legacy root dispatcher. Network changes are handled by the
# desktop watcher, which preserves SUDO_USER for state isolation.
rm -f /etc/NetworkManager/dispatcher.d/50-veritasvpn

if [[ -n "$DESKTOP_USER" ]]; then
  # Install a root-owned, fixed-command teardown helper for noninteractive
  # recovery. It never executes scripts or metadata from the user directory.
  cat > "$SOFT_DIR/teardown.sh" <<'SOFT_TEARDOWN'
#!/bin/bash
set -uo pipefail
{handshake_fns}
{dns_fns}
{underlay_fns}
release_nm_connectivity || true
[[ -n "${{SUDO_USER:-}}" && "$SUDO_USER" != "root" ]] || {{ echo "SUDO_USER is required" >&2; exit 1; }}
RUNTIME_UID="$(id -u "$SUDO_USER")"
[[ "$RUNTIME_UID" =~ ^[0-9]+$ ]] || {{ echo "invalid runtime uid" >&2; exit 1; }}
STATE_DIR="/var/lib/veritasvpn/state/$RUNTIME_UID"
stop_handshake_publisher "$STATE_DIR" || true
IFACE_FILE="$STATE_DIR/iface"
PID_FILE="$STATE_DIR/wireguard-go.pid"
STEALTH_PID_FILE="$STATE_DIR/wstunnel.pid"
META_FILE="$STATE_DIR/iface.meta"
DNS_BACKUP="${{META_FILE}}.dns"
ENDPOINT_IP=""
LAN_HOST=""
WAN_HOST=""
IFACE=""
GW_IF=""
safe_stop_pid_file() {{
  local file="$1" expected="$2" pid="" uid="" command=""
  [[ -f "$file" && ! -L "$file" ]] || return 0
  pid="$(cat "$file" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]]; then
    uid="$(ps -o uid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
    command="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    if [[ "$uid" == "0" && "$command" == *"$expected"* ]]; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$file"
}}
if [[ -f "$META_FILE" && ! -L "$META_FILE" ]]; then
  meta_value() {{
    awk -F= -v wanted="$1" '$1 == wanted {{ print substr($0, index($0, "=") + 1); exit }}' "$META_FILE"
  }}
  ENDPOINT_IP="$(meta_value endpoint_ip)"
  LAN_HOST="$(meta_value endpoint_lan)"; LAN_HOST="${{LAN_HOST%%:*}}"
  WAN_HOST="$(meta_value endpoint_wan)"; WAN_HOST="${{WAN_HOST%%:*}}"
  GW_IF="$(meta_value gw_if)"
fi
IFACE="veritas0"
[[ -z "$ENDPOINT_IP" || "$ENDPOINT_IP" =~ ^[0-9A-Fa-f:.]+$ ]] || ENDPOINT_IP=""
[[ -z "$GW_IF" || "$GW_IF" =~ ^[A-Za-z0-9_.:-]{{1,15}}$ ]] || GW_IF=""
if [[ -z "$IFACE" && -f "$IFACE_FILE" ]]; then
  IFACE="$(cat "$IFACE_FILE")"
fi
stop_path_adapt || true
clear_tunnel_input || true
ip route del blackhole default metric 1 2>/dev/null || true
if command -v nft >/dev/null 2>&1; then
  nft delete table inet veritasvpn_killswitch 2>/dev/null || true
fi
if command -v iptables >/dev/null 2>&1; then
  while iptables -C OUTPUT -j VERITASVPN_KILLSWITCH 2>/dev/null; do
    iptables -D OUTPUT -j VERITASVPN_KILLSWITCH 2>/dev/null || break
  done
  iptables -F VERITASVPN_KILLSWITCH 2>/dev/null || true
  iptables -X VERITASVPN_KILLSWITCH 2>/dev/null || true
fi
if command -v ip6tables >/dev/null 2>&1; then
  while ip6tables -C OUTPUT -j VERITASVPN_KILLSWITCH_V6 2>/dev/null; do
    ip6tables -D OUTPUT -j VERITASVPN_KILLSWITCH_V6 2>/dev/null || break
  done
  ip6tables -F VERITASVPN_KILLSWITCH_V6 2>/dev/null || true
  ip6tables -X VERITASVPN_KILLSWITCH_V6 2>/dev/null || true
fi
ip route del blackhole default metric 1 2>/dev/null || true
ip -6 route del blackhole default metric 1 2>/dev/null || true
if [[ -n "$IFACE" ]]; then
  ip route del 10.0.0.0/24 dev "$IFACE" 2>/dev/null || true
  ip route del 0.0.0.0/1 dev "$IFACE" 2>/dev/null || true
  ip route del 128.0.0.0/1 dev "$IFACE" 2>/dev/null || true
  ip link set "$IFACE" down 2>/dev/null || true
  ip link delete "$IFACE" 2>/dev/null || true
fi
ip route del 0.0.0.0/1 2>/dev/null || true
ip route del 128.0.0.0/1 2>/dev/null || true
for ep in $ENDPOINT_IP $LAN_HOST $WAN_HOST; do
  [[ -n "$ep" && "$ep" != "127.0.0.1" ]] || continue
  [[ "$ep" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || continue
  ip route del "$ep" 2>/dev/null || true
  ip route del "$ep/32" 2>/dev/null || true
done
safe_stop_pid_file "$PID_FILE" "wireguard-go"
rm -f /var/run/wireguard/*.sock 2>/dev/null || true
safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"
rm -f "$IFACE_FILE" "$STATE_DIR/stealth-roam" "$STATE_DIR/fresh-read"
restore_veritas_dns "${{META_FILE}}.links" "$DNS_BACKUP" "$META_FILE" "$GW_IF" || true
# Optional on intentional disconnect. Soft reconnect omits this flag so the
# passwordless helpers stay available for the next recovery.
if [[ "${{1:-}}" == "--purge" ]]; then
  rm -f /etc/sudoers.d/veritasvpn-soft
  rm -f /etc/NetworkManager/dispatcher.d/50-veritasvpn
  rm -f /var/lib/veritasvpn/cleanup-killswitch.sh /var/lib/veritasvpn/path-adapt.sh /var/lib/veritasvpn/teardown.sh /var/lib/veritasvpn/peer-check.sh /var/lib/veritasvpn/recover-swap.sh /var/lib/veritasvpn/handshake.sh /var/lib/veritasvpn/reconnect.sh
  rmdir /var/lib/veritasvpn 2>/dev/null || true
fi
echo ok
SOFT_TEARDOWN
  chmod 755 "$SOFT_DIR/teardown.sh"
  chown root:root "$SOFT_DIR/teardown.sh"

  printf '%s ALL=(root) NOPASSWD: %s/path-adapt.sh, %s/teardown.sh, %s/recover-swap.sh, %s/reconnect.sh\n' \
    "$DESKTOP_USER" "$SOFT_DIR" "$SOFT_DIR" "$SOFT_DIR" "$SOFT_DIR" > /etc/sudoers.d/veritasvpn-soft
  chmod 440 /etc/sudoers.d/veritasvpn-soft
fi

hold_nm_connectivity || true
start_handshake_publisher "$RUNTIME_DIR" || true
echo "ok iface=$IFACE_NAME engine=$ENGINE"
"#,
        wg_go = shell_quote(&wg_go.display().to_string()),
        uapi = shell_quote(&uapi_path.display().to_string()),
        wg_conf = shell_quote(&wg_conf_path.display().to_string()),
        iface_file = shell_quote(&iface_file.display().to_string()),
        pid_file = shell_quote(&pid_file.display().to_string()),
        stealth_pid = shell_quote(&stealth_pid.display().to_string()),
        wstunnel = shell_quote(&wstunnel.display().to_string()),
        stealth_remote = shell_quote(stealth_remote),
        stealth_prefix = shell_quote(stealth_prefix),
        address = shell_quote(address),
        dns = shell_quote(dns),
        endpoint = shell_quote(endpoint),
        endpoint_lan = shell_quote(endpoint_lan),
        endpoint_wan = shell_quote(endpoint_wan),
        endpoint_fns = include_str!("endpoint_choice.sh"),
        fresh_fns = include_str!("fresh_peer.sh"),
        stealth_fns = include_str!("stealth_apply.sh"),
        recover_fns = include_str!("recover_swap.sh"),
        handshake_fns = include_str!("handshake_publish.sh"),
        dns_fns = include_str!("dns_restore.sh"),
        underlay_fns = include_str!("underlay_follow.sh"),
    )
}

#[cfg(target_os = "macos")]
fn bring_down_wireguard(_app: &AppHandle) -> Result<String, String> {
    bring_down_wireguard_macos(_app)
}

#[cfg(target_os = "linux")]
fn bring_down_wireguard(app: &AppHandle) -> Result<String, String> {
    bring_down_wireguard_linux(app)
}

#[cfg(target_os = "macos")]
fn bring_down_wireguard_macos(_app: &AppHandle) -> Result<String, String> {
    let script_path = state_dir()?.join("teardown.sh");
    let iface_file = iface_path()?;
    let pid_file = pid_path()?;
    let meta_file = privileged_state_dir()?.join("iface.meta");
    // Never use `set -e` here — partial cleanup must still complete.
    let script = format!(
        r#"#!/bin/bash
set -uo pipefail
IFACE_FILE={iface_file}
PID_FILE={pid_file}
META_FILE={meta_file}
DNS_BACKUP="${{META_FILE}}.dns"
DNS_PID_FILE="${{META_FILE}}.dns-proxy.pid"

ENDPOINT_IP=""
GW=""
SERVICE=""
IFACE=""

if [[ -f "$META_FILE" && ! -L "$META_FILE" ]]; then
  meta_value() {{
    awk -F= -v wanted="$1" '$1 == wanted {{ print substr($0, index($0, "=") + 1); exit }}' "$META_FILE"
  }}
  ENDPOINT_IP="$(meta_value endpoint_ip)"
  GW="$(meta_value gateway)"
  SERVICE="$(meta_value service)"
  IFACE="$(meta_value iface)"
fi
[[ -z "$ENDPOINT_IP" || "$ENDPOINT_IP" =~ ^[0-9A-Fa-f:.]+$ ]] || ENDPOINT_IP=""
[[ -z "$GW" || "$GW" =~ ^[0-9A-Fa-f:.]+$ ]] || GW=""
[[ -z "$IFACE" || "$IFACE" =~ ^[A-Za-z0-9_.:-]{{1,15}}$ ]] || IFACE=""
[[ -z "$SERVICE" || "$SERVICE" =~ ^[A-Za-z0-9_.()\ -]{{1,128}}$ ]] || SERVICE=""
if [[ -z "$IFACE" && -f "$IFACE_FILE" ]]; then
  IFACE="$(cat "$IFACE_FILE")"
fi

# Restore physical-service DNS before stopping the local forwarder or tunnel.
# This keeps disconnect fail-open and avoids an offline transition window.
if [[ -z "$SERVICE" ]]; then
  SERVICE="$(networksetup -listallnetworkservices 2>/dev/null | awk 'NR==2{{print; exit}}')"
fi
if [[ -n "$SERVICE" ]]; then
  DNS_VALUES=()
  if [[ -f "$DNS_BACKUP" ]]; then
    while IFS= read -r VALUE; do
      [[ "$VALUE" =~ ^[0-9a-fA-F:.]+$ && "$VALUE" != "10.0.0.1" && "$VALUE" != "127.0.0.1" && "$VALUE" != "127.0.0.2" ]] && DNS_VALUES+=("$VALUE")
    done < "$DNS_BACKUP"
  fi
  if [[ ${{#DNS_VALUES[@]}} -gt 0 ]]; then
    networksetup -setdnsservers "$SERVICE" "${{DNS_VALUES[@]}}" 2>/dev/null || true
  else
    networksetup -setdnsservers "$SERVICE" Empty 2>/dev/null || true
  fi
fi
dscacheutil -flushcache 2>/dev/null || true
killall -HUP mDNSResponder 2>/dev/null || true

# Remove full-tunnel split routes (by iface and globally).
if [[ -n "$IFACE" ]]; then
  route -n delete -net 10.0.0.0/24 -interface "$IFACE" 2>/dev/null || true
  route -n delete -net 0.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
  route -n delete -net 128.0.0.0/1 -interface "$IFACE" 2>/dev/null || true
  ifconfig "$IFACE" down 2>/dev/null || true
fi
route -n delete -net 0.0.0.0/1 2>/dev/null || true
route -n delete -net 128.0.0.0/1 2>/dev/null || true
route -n delete -inet6 ::/1 ::1 2>/dev/null || true
route -n delete -inet6 8000::/1 ::1 2>/dev/null || true

# Remove pinned endpoint host route.
if [[ -n "$ENDPOINT_IP" ]]; then
  route -n delete -host "$ENDPOINT_IP" 2>/dev/null || true
fi

# Remove the temporary physical DNS routes used by the unsigned test build.
route -n delete -host 1.1.1.1 2>/dev/null || true
route -n delete -host 8.8.8.8 2>/dev/null || true

# Stop only the processes recorded for this connection. Give each a bounded
# graceful shutdown, then force it only if it is still alive.
stop_pid_file() {{
  local file="$1" expected="$2" pid="" uid="" command=""
  [[ -f "$file" && ! -L "$file" ]] || return 0
  pid="$(cat "$file" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]]; then
    uid="$(ps -o uid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
    command="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    if [[ "$uid" == "0" && "$command" == *"$expected"* ]]; then
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.1
      done
      kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$file"
}}
stop_pid_file "$DNS_PID_FILE" "python3 -"
stop_pid_file "$PID_FILE" "wireguard-go"
ifconfig lo0 -alias 127.0.0.2 2>/dev/null || true
rm -f /var/run/wireguard/*.sock 2>/dev/null || true
rm -f "$IFACE_FILE" "$META_FILE"
rm -f "$DNS_BACKUP"

echo ok
"#,
        iface_file = shell_quote(&iface_file.display().to_string()),
        pid_file = shell_quote(&pid_file.display().to_string()),
        meta_file = shell_quote(&meta_file.display().to_string()),
    );
    fs::write(&script_path, &script).map_err(|e| format!("write teardown: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&script_path)
            .map_err(|e| format!("stat teardown: {e}"))?
            .permissions();
        perms.set_mode(0o700);
        fs::set_permissions(&script_path, perms).ok();
    }
    // Prefer elevated teardown; if the user cancels the password prompt, still
    // try a best-effort non-elevated cleanup so we don't leave them offline.
    if let Err(elev_err) = run_elevated(&script) {
        let _ = fs::remove_file(conf_path()?);
        let _ = fs::remove_file(peer_id_path()?);
        return Err(format!(
            "disconnect needs administrator authorization: {elev_err}"
        ));
    }
    let _ = fs::remove_file(conf_path()?);
    let _ = fs::remove_file(peer_id_path()?);
    Ok("WireGuard disconnected".into())
}

/// Drop pkexec/polkit text. Callers only learn whether the kill switch may
/// still be holding traffic.
fn user_facing_disconnect_error(_elevation_error: &str, remnants_visible: bool) -> String {
    if remnants_visible {
        "kill switch teardown may still be incomplete".into()
    } else {
        "disconnect authorization dismissed".into()
    }
}

/// Unprivileged check for the tunnel iface or the blackhole kill-switch route.
/// Both are installed with the firewall kill switch. If `ip` cannot be run,
/// assume the teardown may be incomplete.
#[cfg(target_os = "linux")]
fn linux_kill_switch_remains_visible() -> bool {
    let route = Command::new("ip").args(["route", "show"]).output();
    let link = Command::new("ip").args(["link", "show", "dev", "veritas0"]).output();
    if route.is_err() && link.is_err() {
        return true;
    }
    let route_text = route
        .ok()
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
        .unwrap_or_default();
    let blackhole = route_text.lines().any(|line| {
        let lower = line.to_ascii_lowercase();
        lower.contains("blackhole") && lower.contains("default")
    });
    let iface_up = link
        .ok()
        .map(|out| out.status.success() && String::from_utf8_lossy(&out.stdout).contains("veritas0"))
        .unwrap_or(false);
    blackhole || iface_up
}

#[cfg(target_os = "linux")]
fn bring_down_wireguard_linux(app: &AppHandle) -> Result<String, String> {
    let _flight = match network_switch::FlightGuard::enter(network_switch::FlightKind::Teardown) {
        Some(guard) => guard,
        None => return Ok("WireGuard disconnected".into()),
    };
    let wg_go = resolve_wireguard_go(app)?;
    let _ = wg_go;
    let script_path = state_dir()?.join("teardown.sh");
    let iface_file = iface_path()?;
    let pid_file = pid_path()?;
    let meta_file = privileged_state_dir()?.join("iface.meta");
    let script = format!(
        r#"#!/bin/bash
set -uo pipefail
IFACE_FILE={iface_file}
PID_FILE={pid_file}
STEALTH_PID_FILE={stealth_pid}
META_FILE={meta_file}
DNS_BACKUP="${{META_FILE}}.dns"
{handshake_fns}
{dns_fns}
{underlay_fns}
stop_handshake_publisher "$(dirname "$IFACE_FILE")" || true

ENDPOINT_IP=""
GW=""
IFACE=""
GW_IF=""

safe_stop_pid_file() {{
  local file="$1" expected="$2" pid="" uid="" command=""
  [[ -f "$file" && ! -L "$file" ]] || return 0
  pid="$(cat "$file" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]]; then
    uid="$(ps -o uid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
    command="$(ps -o command= -p "$pid" 2>/dev/null || true)"
    if [[ "$uid" == "0" && "$command" == *"$expected"* ]]; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$file"
}}

if [[ -f "$META_FILE" && ! -L "$META_FILE" ]]; then
  meta_value() {{
    awk -F= -v wanted="$1" '$1 == wanted {{ print substr($0, index($0, "=") + 1); exit }}' "$META_FILE"
  }}
  ENDPOINT_IP="$(meta_value endpoint_ip)"
  GW="$(meta_value gateway)"
  GW_IF="$(meta_value gw_if)"
fi
IFACE="veritas0"
[[ -z "$ENDPOINT_IP" || "$ENDPOINT_IP" =~ ^[0-9A-Fa-f:.]+$ ]] || ENDPOINT_IP=""
[[ -z "$GW" || "$GW" =~ ^[0-9A-Fa-f:.]+$ ]] || GW=""
[[ -z "$GW_IF" || "$GW_IF" =~ ^[A-Za-z0-9_.:-]{{1,15}}$ ]] || GW_IF=""

stop_path_adapt || true
clear_tunnel_input || true
# Remove the dedicated kill switch before intentionally restoring normal internet.
ip route del blackhole default metric 1 2>/dev/null || true

if command -v nft >/dev/null 2>&1; then
  nft delete table inet veritasvpn_killswitch 2>/dev/null || true
fi
if command -v iptables >/dev/null 2>&1; then
  while iptables -C OUTPUT -j VERITASVPN_KILLSWITCH 2>/dev/null; do
    iptables -D OUTPUT -j VERITASVPN_KILLSWITCH 2>/dev/null || break
  done
  iptables -F VERITASVPN_KILLSWITCH 2>/dev/null || true
  iptables -X VERITASVPN_KILLSWITCH 2>/dev/null || true
fi
if command -v ip6tables >/dev/null 2>&1; then
  while ip6tables -C OUTPUT -j VERITASVPN_KILLSWITCH_V6 2>/dev/null; do
    ip6tables -D OUTPUT -j VERITASVPN_KILLSWITCH_V6 2>/dev/null || break
  done
  ip6tables -F VERITASVPN_KILLSWITCH_V6 2>/dev/null || true
  ip6tables -X VERITASVPN_KILLSWITCH_V6 2>/dev/null || true
fi
ip route del blackhole default metric 1 2>/dev/null || true
ip -6 route del blackhole default metric 1 2>/dev/null || true

# Soft-recovery helpers (installed at connect) — remove on intentional disconnect.
rm -f /etc/sudoers.d/veritasvpn-soft
rm -f /etc/NetworkManager/dispatcher.d/50-veritasvpn
rm -f /var/lib/veritasvpn/cleanup-killswitch.sh /var/lib/veritasvpn/path-adapt.sh /var/lib/veritasvpn/teardown.sh /var/lib/veritasvpn/peer-check.sh /var/lib/veritasvpn/recover-swap.sh /var/lib/veritasvpn/handshake.sh /var/lib/veritasvpn/reconnect.sh
rm -f "$(dirname "$META_FILE")/stealth-roam"
rmdir /var/lib/veritasvpn 2>/dev/null || true

# Remove split-tunnel routes
if [[ -n "$IFACE" ]]; then
  ip route del 10.0.0.0/24 dev "$IFACE" 2>/dev/null || true
  ip route del 0.0.0.0/1 dev "$IFACE" 2>/dev/null || true
  ip route del 128.0.0.0/1 dev "$IFACE" 2>/dev/null || true
  ip link set "$IFACE" down 2>/dev/null || true
  ip link delete "$IFACE" 2>/dev/null || true
fi
ip route del 0.0.0.0/1 2>/dev/null || true
ip route del 128.0.0.0/1 2>/dev/null || true

# Remove endpoint host route
if [[ -n "$ENDPOINT_IP" && "$ENDPOINT_IP" != "127.0.0.1" ]]; then
  ip route del "$ENDPOINT_IP" 2>/dev/null || true
fi

# Stop userspace WireGuard
safe_stop_pid_file "$PID_FILE" "wireguard-go"
rm -f /var/run/wireguard/*.sock 2>/dev/null || true

# Stop stealth sidecar
safe_stop_pid_file "$STEALTH_PID_FILE" "wstunnel"

rm -f "$IFACE_FILE" "$(dirname "$IFACE_FILE")/fresh-read"

# Revert every link this session touched, then any physical NIC still left
# without DNS. Delete the backup and metadata only after that succeeds.
restore_veritas_dns "${{META_FILE}}.links" "$DNS_BACKUP" "$META_FILE" "$GW_IF" || true

echo ok
"#,
        iface_file = shell_quote(&iface_file.display().to_string()),
        pid_file = shell_quote(&pid_file.display().to_string()),
        stealth_pid = shell_quote(&stealth_pid_path()?.display().to_string()),
        meta_file = shell_quote(&meta_file.display().to_string()),
        handshake_fns = include_str!("handshake_publish.sh"),
        dns_fns = include_str!("dns_restore.sh"),
        underlay_fns = include_str!("underlay_follow.sh"),
    );
    fs::write(&script_path, &script).map_err(|e| format!("write teardown: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&script_path)
            .map_err(|e| format!("stat teardown: {e}"))?
            .permissions();
        perms.set_mode(0o700);
        fs::set_permissions(&script_path, perms).ok();
    }

    // Passwordless helper first for both soft reconnect and intentional
    // disconnect. `--purge` removes the NOPASSWD helpers after the tunnel and
    // kill switch are down; soft reconnect must leave them in place.
    if Path::new(SOFT_TEARDOWN_HELPER).exists() {
        let helper = if is_soft_elevated() {
            Command::new("timeout")
                .args(["-k", "2", "20", "sudo", "-n", SOFT_TEARDOWN_HELPER])
                .output()
        } else {
            Command::new("timeout")
                .args(["-k", "2", "20", "sudo", "-n", SOFT_TEARDOWN_HELPER, "--purge"])
                .output()
        };
        match helper {
            Ok(out) if out.status.success() => {
                let _ = fs::remove_file(conf_path()?);
                let _ = fs::remove_file(peer_id_path()?);
                return Ok(if is_soft_elevated() {
                    "WireGuard disconnected (soft)".into()
                } else {
                    "WireGuard disconnected".into()
                });
            }
            Ok(out) if is_soft_elevated() => {
                return Err(format!(
                    "soft teardown helper failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            Err(e) if is_soft_elevated() => {
                return Err(format!("soft teardown helper spawn failed: {e}"));
            }
            _ => {
                // Intentional disconnect: helper missing a sudoers grant, or the
                // script failed. Fall through to interactive elevation.
            }
        }
    } else if is_soft_elevated() {
        // Fallback: sudo -n on the user-home script — still never pkexec.
        match run_elevated_noninteractive(&script) {
            Ok(()) => {
                let _ = fs::remove_file(conf_path()?);
                let _ = fs::remove_file(peer_id_path()?);
                return Ok("WireGuard disconnected (soft)".into());
            }
            Err(e) => return Err(e),
        }
    }

    if is_soft_elevated() {
        return Err("soft teardown did not run".into());
    }

    if let Err(elev_err) = run_elevated(&script) {
        let _ = fs::remove_file(conf_path()?);
        let _ = fs::remove_file(peer_id_path()?);
        return Err(user_facing_disconnect_error(
            &elev_err,
            linux_kill_switch_remains_visible(),
        ));
    }
    let _ = fs::remove_file(conf_path()?);
    let _ = fs::remove_file(peer_id_path()?);
    Ok("WireGuard disconnected".into())
}

/// Drop the tunnel and kill switch without deleting the passwordless helpers
/// and without a password prompt. Used when an underlay change could not be
/// followed before the deadline.
#[cfg(target_os = "linux")]
pub(crate) fn soft_release_tunnel() -> bool {
    let Some(app) = get_app_handle_for_recover() else {
        return false;
    };
    let _guard = SoftElevatedGuard::enter();
    match bring_down_wireguard(&app) {
        Ok(_) => !linux_kill_switch_remains_visible(),
        Err(_) => false,
    }
}

/// Execute a privileged script from an application-owned memory buffer.
///
/// Passing the script over stdin closes the old time-of-check/time-of-use gap
/// where another process running as the desktop user could replace a generated
/// `~/.veritasvpn/*.sh` file while an authorization prompt was open.
fn command_with_script(mut command: Command, script: &str) -> Result<Output, String> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("spawn privileged command: {e}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "privileged command stdin unavailable".to_string())?;
    let script = script.as_bytes().to_vec();
    let writer = thread::spawn(move || stdin.write_all(&script));
    let output = child
        .wait_with_output()
        .map_err(|e| format!("wait for privileged command: {e}"))?;
    writer
        .join()
        .map_err(|_| "privileged script writer panicked".to_string())?
        .map_err(|e| format!("write privileged script: {e}"))?;
    Ok(output)
}

/// Serializes interactive pkexec so one user action cannot open a stack of prompts.
static PKEXEC_LOCK: Mutex<()> = Mutex::new(());

/// Elevated execution without interactive password prompts.
/// Never falls back to pkexec (which shows a password dialog and freezes the UI).
fn run_elevated_noninteractive(script: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return run_elevated(script);
    }

    #[cfg(target_os = "linux")]
    {
        let timeout = if is_soft_elevated() { "30" } else { "20" };
        let mut command = Command::new("sudo");
        command.args(["-n", "timeout", timeout, "bash", "-s", "--"]);
        let out = command_with_script(command, script)?;
        if out.status.success() {
            Ok(())
        } else {
            Err(format!(
                "noninteractive sudo failed (status={}): {}",
                out.status,
                String::from_utf8_lossy(&out.stderr)
            ))
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let mut command = Command::new("bash");
        command.args(["-s", "--"]);
        let out = command_with_script(command, script)?;
        if out.status.success() {
            Ok(())
        } else {
            Err(format!(
                "script failed: {}",
                String::from_utf8_lossy(&out.stderr)
            ))
        }
    }
}

fn run_elevated(script: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Base64 keeps the in-memory shell program out of AppleScript quoting
        // and avoids executing a mutable user-owned script path as root.
        let encoded = STANDARD.encode(script.as_bytes());
        let apple = format!(
            r#"do shell script "printf %s {encoded} | /usr/bin/base64 -D | /bin/bash" with administrator privileges"#
        );
        let output = Command::new("osascript")
            .args(["-e", &apple])
            .output()
            .map_err(|e| format!("osascript: {e}"))?;
        if !output.status.success() {
            return Err(format!(
                "privilege operation failed: {} {}",
                String::from_utf8_lossy(&output.stderr),
                String::from_utf8_lossy(&output.stdout)
            ));
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        // `sudo -n bash -s` is not a passwordless helper. Trying it before the
        // sudoers file exists only logs "a password is required" and can make
        // the first tap look failed. After sudoers exists it still is not
        // allowed, so the interactive path is the one pkexec prompt.
        if is_soft_elevated() {
            return Err("soft recovery cannot use interactive elevation".into());
        }
        // One password dialog at a time. Overlapping connects used to open
        // several prompts for a single click.
        let _hold = PKEXEC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut pkexec = Command::new("pkexec");
        pkexec.args(["bash", "-s", "--"]);
        let output = command_with_script(pkexec, script).map_err(|e| format!("pkexec: {e}"))?;
        if !output.status.success() {
            return Err(format!(
                "privilege operation failed: {}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let mut command = Command::new("bash");
        command.args(["-s", "--"]);
        let output = command_with_script(command, script)?;
        if !output.status.success() {
            return Err(format!(
                "operation failed: {}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn get_active_network_service() -> Result<String, String> {
    let output = Command::new("sh")
        .arg("-c")
        .arg("networksetup -listnetworkserviceorder | grep -B1 \"$(route -n get default 2>/dev/null | grep interface | awk '{print $2}')\" | head -1 | sed 's/^([0-9]*) //'")
        .output()
        .map_err(|e| format!("Failed to detect network service: {}", e))?;

    let service = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if service.is_empty() {
        for candidate in &["Wi-Fi", "Ethernet", "USB 10/100/1000 LAN"] {
            let check = Command::new("networksetup")
                .args(["-getinfo", candidate])
                .output();
            if check.is_ok() {
                return Ok(candidate.to_string());
            }
        }
        return Err("Could not detect active network service".into());
    }
    Ok(service)
}

#[cfg(target_os = "macos")]
fn set_proxy_macos(host: &str, port: u16) -> Result<String, String> {
    let service = get_active_network_service()?;
    let port_str = port.to_string();
    Command::new("networksetup")
        .args(["-setsocksfirewallproxy", &service, host, &port_str])
        .output()
        .map_err(|e| format!("Failed to set SOCKS proxy: {}", e))?;
    Command::new("networksetup")
        .args(["-setsocksfirewallproxystate", &service, "on"])
        .output()
        .map_err(|e| format!("Failed to enable SOCKS proxy: {}", e))?;
    Ok(format!(
        "SOCKS5 proxy set on {} -> {}:{}",
        service, host, port
    ))
}

#[cfg(target_os = "macos")]
fn remove_proxy_macos() -> Result<String, String> {
    let service = get_active_network_service()?;
    Command::new("networksetup")
        .args(["-setsocksfirewallproxystate", &service, "off"])
        .output()
        .map_err(|e| format!("Failed to disable SOCKS proxy: {}", e))?;
    Ok(format!("SOCKS5 proxy disabled on {}", service))
}

#[cfg(target_os = "linux")]
fn set_proxy_linux(host: &str, port: u16) -> Result<String, String> {
    let port_str = port.to_string();
    let _ = Command::new("gsettings")
        .args(["set", "org.gnome.system.proxy", "mode", "'manual'"])
        .output();
    let _ = Command::new("gsettings")
        .args([
            "set",
            "org.gnome.system.proxy.socks",
            "host",
            &format!("'{}'", host),
        ])
        .output();
    let _ = Command::new("gsettings")
        .args(["set", "org.gnome.system.proxy.socks", "port", &port_str])
        .output();
    Ok(format!("SOCKS5 proxy set (GNOME) -> {}:{}", host, port))
}

#[cfg(target_os = "linux")]
fn remove_proxy_linux() -> Result<String, String> {
    let _ = Command::new("gsettings")
        .args(["set", "org.gnome.system.proxy", "mode", "'none'"])
        .output();
    Ok("System proxy disabled (GNOME)".into())
}

#[cfg(test)]
mod security_tests {
    use super::*;

    fn valid_config() -> WgTunnelConfig {
        let key = STANDARD.encode([7u8; 32]);
        WgTunnelConfig {
            private_key: key.clone(),
            address: "10.0.0.2/32".into(),
            dns: "10.0.0.1".into(),
            server_public_key: key,
            endpoint: "vpn.example.com:51820".into(),
            allowed_ips: vec!["0.0.0.0/0".into()],
            peer_id: "peer-123".into(),
            preshared_key: String::new(),
            stealth_endpoint: String::new(),
            stealth_path_prefix: String::new(),
            endpoint_lan: "192.168.0.6:51820".into(),
            endpoint_wan: "203.0.113.10:51820".into(),
        }
    }

    #[test]
    fn accepts_typed_tunnel_config() {
        valid_config().validate().unwrap();
    }

    #[test]
    fn reused_bare_peer_address_is_a_host_route() {
        assert_eq!(ensure_host_cidr("10.7.0.2"), "10.7.0.2/32");
        assert_eq!(ensure_host_cidr(" 10.7.0.2 "), "10.7.0.2/32");
        assert_eq!(ensure_host_cidr("10.7.0.2/32"), "10.7.0.2/32");
        assert_eq!(ensure_host_cidr("fd00::2"), "fd00::2/128");
        assert_eq!(ensure_host_cidr(""), "");
        assert_eq!(ensure_host_cidr("not-an-address"), "not-an-address");
        let mut config = valid_config();
        config.address = "10.7.0.2".into();
        config.normalize_addresses();
        config.validate().expect("bare host address");
        assert_eq!(config.address, "10.7.0.2/32");
    }

    #[test]
    fn rejects_shell_syntax_in_privileged_fields() {
        for malicious in ["1.1.1.1'; id #", "$(id)", "host:51820\nwhoami"] {
            let mut config = valid_config();
            config.endpoint = malicious.into();
            assert!(
                config.validate().is_err(),
                "accepted endpoint: {malicious:?}"
            );
        }
        let mut config = valid_config();
        config.dns = "1.1.1.1'; id #".into();
        assert!(config.validate().is_err());
        let mut config = valid_config();
        config.stealth_endpoint = "vpn.example.com:443".into();
        config.stealth_path_prefix = "/safe/../../tmp/x".into();
        assert!(config.validate().is_err());
    }

    #[test]
    fn shell_quote_is_single_argument_safe() {
        assert_eq!(shell_quote("a'b"), r#"'a'\''b'"#);
    }

    #[test]
    fn disconnect_failure_hides_polkit_text() {
        let raw = "privilege operation failed: Error executing command as another user: Request dismissed";
        let still_up = user_facing_disconnect_error(raw, true);
        let cleared = user_facing_disconnect_error(raw, false);
        assert!(
            !still_up.to_lowercase().contains("pkexec")
                && !still_up.contains("Request dismissed")
                && !still_up.contains("privilege operation failed"),
            "{still_up}"
        );
        assert!(still_up.contains("kill switch"));
        assert_eq!(cleared, "disconnect authorization dismissed");
        assert!(!cleared.contains("Request dismissed"));
    }

    #[test]
    fn desktop_platform_labels_match_the_account_page() {
        assert_eq!(desktop_platform_label("linux"), "Linux");
        assert_eq!(desktop_platform_label("macos"), "macOS");
        assert_eq!(desktop_platform_label("windows"), "Windows");
    }

    #[test]
    fn device_text_drops_controls_and_caps_length() {
        assert_eq!(bound_device_text("  framework\n", 100), "framework");
        assert_eq!(bound_device_text("abcdefghij", 4), "abcd");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn bringup_helpers_are_valid_bash() {
        let script = build_bringup_script_linux(
            Path::new("/usr/bin/wireguard-go"),
            Path::new("/tmp/uapi.txt"),
            Path::new("/tmp/wg.conf"),
            Path::new("/var/lib/veritasvpn/state/1000/iface"),
            Path::new("/tmp/wireguard-go.pid"),
            "10.0.0.2/32",
            "10.0.0.1",
            "203.0.113.10:51820",
            "vpn.example.com:443",
            Path::new("/usr/lib/veritasvpn/wstunnel"),
            "/vpn",
            Path::new("/tmp/wstunnel.pid"),
            "192.168.0.6:51820",
            "203.0.113.10:51820",
        );
        let dir = std::env::temp_dir();
        let check = |name: &str, body: &str| {
            let path = dir.join(name);
            std::fs::write(&path, body).unwrap();
            let status = std::process::Command::new("bash")
                .arg("-n")
                .arg(&path)
                .status()
                .expect("bash -n");
            let _ = std::fs::remove_file(&path);
            assert!(status.success(), "{name} has a syntax error");
        };
        check("veritas-bringup-syntax.sh", &script);
        // reconnect.sh is this script, saved at the first connect. It must
        // not snapshot that connect's gateway or interface.
        assert!(
            !script.contains("awk '/default via/"),
            "reconnect helper still reads only the first default route"
        );
        assert!(!script.contains("eno1"), "reconnect helper hardcodes an interface");
        assert!(
            !script.contains("198.51.100.1"),
            "reconnect helper hardcodes a gateway"
        );
        assert!(!script.contains("wlx90de802153e1"));
        assert!(!script.contains("GW='"));
        assert!(!script.contains("GW_IF='"));
        let pick_at = script
            .find("pick_underlay \"$IFACE_NAME\"")
            .expect("runtime underlay selection");
        let choose_at = script
            .find("apply_endpoint_choice\n")
            .expect("runtime endpoint choice");
        let pin_at = script
            .find("follow_underlay_route \"$ROUTE_IP\"")
            .expect("endpoint pin");
        let setconf_at = script.find("wg setconf").expect("wg setconf");
        let ping_at = script
            .find("ping -c 3 -W 1 10.0.0.1")
            .expect("handshake ping");
        assert!(
            pick_at < choose_at && choose_at < pin_at && pin_at < setconf_at && setconf_at < ping_at,
            "endpoint choice and the current host route must precede the handshake"
        );
        assert!(
            script.contains("maybe_fresh_lines \"$GW\""),
            "reconnect does not re-read the peer on the current underlay"
        );
        let heredoc = |marker: &str| {
            let start_token = format!("<<'{marker}'\n");
            let start = script
                .find(&start_token)
                .unwrap_or_else(|| panic!("missing {marker}"))
                + start_token.len();
            let end_token = format!("\n{marker}\n");
            let end = script[start..]
                .find(&end_token)
                .unwrap_or_else(|| panic!("unclosed {marker}"))
                + start;
            script[start..end].to_string()
        };
        let path_adapt = heredoc("SOFT_PATH");
        assert!(path_adapt.contains("apply_endpoint_choice"));
        assert!(path_adapt.contains("maybe_fresh_lines"));
        assert!(path_adapt.contains("maybe_restart_stealth"));
        assert!(path_adapt.contains("follow_underlay_route"));
        assert!(path_adapt.contains("prepare_repath"));
        assert!(path_adapt.contains("endpoint_route_ok"));
        assert!(path_adapt.contains("dns_run 3 resolvectl default-route"));
        assert!(
            !path_adapt.contains("resolvectl default-route \"$OLD_IF\" true >/dev/null"),
            "resolvectl on a dead interface must be wrapped in a timeout"
        );
        assert!(path_adapt.contains("underlay not ready"));
        let rust_src = include_str!("lib.rs");
        assert!(rust_src.contains("[\"-k\", \"2\", \"10\", \"sudo\", \"-n\", SOFT_PATH_ADAPT_HELPER]"));
        let follow_at = path_adapt
            .find("follow_underlay_route \"$ENDPOINT_IP\"")
            .expect("follow call");
        let fresh_at = path_adapt
            .find("maybe_fresh_lines \"$NEW_GW\"")
            .expect("fresh call");
        assert!(
            follow_at < fresh_at,
            "the endpoint route must move before the peer read"
        );
        assert!(
            !path_adapt.contains("[[ -n \"$NEW_GW\" ]] || exit 0"),
            "a missing underlay must not look like a successful rebind"
        );
        assert!(!path_adapt.contains("CHOOSE_IP=\"$LAN_HOST\""));
        assert!(!path_adapt.contains("LAN_HOST="));
        check("veritas-path-adapt-syntax.sh", &path_adapt);
        let recover = heredoc("RECOVER_SWAP");
        assert!(recover.contains("recovery_main"));
        assert!(recover.contains("systemd-run"));
        assert!(recover.contains("expire-after"));
        assert!(recover.contains("start_handshake_publisher"));
        assert!(!recover.contains("10.0.0.0/24"));
        assert!(!recover.contains("nft delete table"));
        assert!(!recover.contains("cleanup_killswitch"));
        assert!(!recover.contains("ip route del blackhole"));
        check("veritas-recover-syntax.sh", &recover);
        assert!(path_adapt.contains("start_handshake_publisher"));
        assert!(script.contains("stop_handshake_publisher"));
        assert!(script.contains(
            "exec 9>&-; wg show veritas0 dump 2>/dev/null | handshake_from_dump"
        ));
        assert!(script.contains("sleep 2 9>&-"));
        assert!(script.contains("kill -- \"-$pid\""));
        assert!(!script.contains("chmod 600 \"$dir/handshake\""));
        assert!(!script.contains("chown \"$uid:\" \"$dir/handshake\""));
        assert!(!script.contains("chown \"$uid:\""));
        assert!(script.contains("logger -t veritasvpn-handshake"));
        assert!(script.contains("apply_tunnel_dns"));
        assert!(script.contains("resolvectl dns veritas0"));
        assert!(script.contains("resolvectl default-route veritas0 true"));
        assert!(script.contains("ip addr replace \"$ADDR\""));
        assert!(script.contains("10.0.0.2/32"));
        assert!(!script.contains("resolvectl dns \"$GW_IF\""));
        assert!(!script.contains("resolvectl dns \"$NEW_GW_IF\""));
        assert!(!script.contains("resolvectl revert \"$gw_if\""));
        assert!(!script.contains("chown \"$DESKTOP_USER:\" \"/var/run/wireguard/"));
        let sudoers = script.find("NOPASSWD").expect("sudoers grant");
        let sudoers_end = script[sudoers..].find('\n').unwrap() + sudoers;
        let sudoers_line = &script[sudoers..sudoers_end];
        assert!(
            !sudoers_line.contains("handshake.sh"),
            "handshake publisher must not be passwordless sudo"
        );
        assert!(
            script.contains("%s/reconnect.sh"),
            "reconnect helper must be passwordless so a network return does not prompt"
        );
        assert!(!sudoers_line.contains("cleanup-killswitch.sh"));
        assert!(!sudoers_line.contains("killswitch-cleanup.sh"));
        let cleanup = heredoc("SOFT_CLEANUP");
        assert!(cleanup.contains("nft delete table inet veritasvpn_killswitch"));
        assert!(cleanup.contains("ip route del blackhole default metric 1"));
        assert!(cleanup.contains("ip -6 route del blackhole default metric 1"));
        assert!(!cleanup.contains("ip rule"));
        assert!(!cleanup.contains("table 52"));
        check("veritas-cleanup-syntax.sh", &cleanup);
    }

    #[test]
    fn app_blackhole_line_is_metric_one_only() {
        assert!(line_is_app_blackhole("blackhole default metric 1"));
        assert!(line_is_app_blackhole(
            "blackhole default proto static metric 1"
        ));
        assert!(!line_is_app_blackhole("blackhole default metric 10"));
        assert!(!line_is_app_blackhole("blackhole default metric 100"));
        assert!(!line_is_app_blackhole(
            "default via 192.0.2.1 dev eth0 metric 1"
        ));
        assert!(!line_is_app_blackhole("blackhole 10.0.0.0/8 metric 1"));
    }

    #[test]
    fn recorded_underlay_only_when_this_app_cleared_the_default_route() {
        let off = "Protocols: -DefaultRoute\nDNS Servers: 1.1.1.1\n";
        let on = "Protocols: +DefaultRoute\nDNS Servers: 1.1.1.1\n";
        let no_dns = "Protocols: +DefaultRoute\nCurrent Scopes: none\n";
        assert!(recorded_underlay_needs_restore(false, true, off));
        assert!(!recorded_underlay_needs_restore(true, true, off));
        assert!(!recorded_underlay_needs_restore(false, false, off));
        assert!(!recorded_underlay_needs_restore(false, true, on));
        assert!(!recorded_underlay_needs_restore(false, false, no_dns));
    }

    #[test]
    fn physical_nic_filter_skips_tailscale_and_docker() {
        assert!(nic_name_is_physical_candidate("eno1"));
        assert!(nic_name_is_physical_candidate("enp0s3"));
        assert!(nic_name_is_physical_candidate("wlan0"));
        assert!(!nic_name_is_physical_candidate("tailscale0"));
        assert!(!nic_name_is_physical_candidate("docker0"));
        assert!(!nic_name_is_physical_candidate("veth7191c24"));
        assert!(!nic_name_is_physical_candidate("br-1234"));
        assert!(!nic_name_is_physical_candidate("veritas0"));
        assert!(!nic_name_is_physical_candidate("lo"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn packaged_killswitch_cleanup_stays_inside_veritas() {
        let script = include_str!("../linux/killswitch-cleanup.sh");
        assert!(script.contains("nft delete table inet veritasvpn_killswitch"));
        assert!(script.contains("ip route del blackhole default metric 1"));
        assert!(script.contains("ip -6 route del blackhole default metric 1"));
        assert!(script.contains("ip link delete veritas0"));
        assert!(script.contains("veritas-tun-in"));
        assert!(script.contains("exit 0"));
        assert!(script.contains("restore_veritas_dns"));
        assert!(script.contains("resolvectl default-route"));
        assert!(script.contains("nmcli device reapply"));
        assert!(script.contains("systemctl reload NetworkManager"));
        assert!(script.contains("timeout"));
        assert!(!script.contains("physical_links"));
        assert!(!script.contains("resolvectl revert \"$link\""));
        assert!(script.contains("tailscale0"));
        let embedded = script
            .split_once("# BEGIN dns_restore.sh\n")
            .and_then(|(_, rest)| rest.split_once("# END dns_restore.sh\n"))
            .map(|(body, _)| body)
            .expect("packaged cleanup embeds dns restore");
        assert_eq!(embedded, include_str!("dns_restore.sh"));
        assert!(!script.contains("ip rule"));
        assert!(!script.contains("table 52"));
        assert!(!script.contains("5210"));
        assert!(!script.contains("nft flush ruleset"));
        let conf = include_str!("../tauri.conf.json");
        assert!(conf.contains("\"preInstallScript\": \"./linux/killswitch-cleanup.sh\""));
        assert!(conf.contains("\"preRemoveScript\": \"./linux/killswitch-cleanup.sh\""));
        assert!(conf.contains("\"/usr/lib/veritasvpn/killswitch-cleanup.sh\""));
    }

    #[test]
    fn published_handshake_is_a_positive_integer_only() {
        assert_eq!(parse_published_handshake("1700000000\n"), 1700000000);
        assert_eq!(parse_published_handshake(" 42 "), 42);
        assert_eq!(parse_published_handshake("0"), 0);
        assert_eq!(parse_published_handshake("PRIVKEY_DO_NOT_LEAK"), 0);
        assert_eq!(parse_published_handshake("-1"), 0);
        assert_eq!(parse_published_handshake("12\n34"), 0);
        assert_eq!(parse_published_handshake("9223372036854775808"), 0);
        assert_eq!(parse_published_handshake(""), 0);
    }

    #[test]
    fn recovery_allowed_field_keeps_cidr_charset() {
        let field = recovery_allowed_field(&["0.0.0.0/0".into(), "::/0".into()]).unwrap();
        assert_eq!(field, "0.0.0.0/0,::/0");
        assert_eq!(recovery_allowed_field(&[]).unwrap(), "0.0.0.0/0,::/0");
        assert!(recovery_allowed_field(&["10.0.0.0/24;id".into()]).is_err());
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn reconnect_policy_matches_android() {
        let output = std::process::Command::new("bash")
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/src/reconnect_policy_test.sh"
            ))
            .output()
            .expect("run reconnect policy tests");
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success(),
            "reconnect policy tests failed\n{stdout}{stderr}"
        );
    }

    #[test]
    fn peer_metadata_has_platform_and_omits_a_custom_name() {
        let metadata = collect_desktop_device_metadata();
        assert!(!metadata.device_platform.is_empty());
        assert!(!metadata.device_model.is_empty());
        assert!(!metadata.client_version.is_empty());
        let encoded = serde_json::to_string(&metadata).unwrap();
        assert!(
            !encoded.contains("device_name"),
            "reconnect payload must not send device_name, got {encoded}"
        );
    }
    #[test]
    fn connect_config_errors_are_fixed_codes() {
        let hex = "0123456789abcdef0123456789abcdef";
        let mut config = valid_config();
        config.stealth_endpoint = "vpn.example.com:443".into();
        config.stealth_path_prefix = hex.into();
        assert!(config.validate().is_ok(), "server hex prefix must validate");
        config.stealth_path_prefix = String::new();
        assert_eq!(connect_config_error_code(&config), CONNECT_STEALTH_UNAVAILABLE);
        config.stealth_path_prefix = "/a/../b".into();
        assert_eq!(connect_config_error_code(&config), CONNECT_STEALTH_UNAVAILABLE);
        let mut config = valid_config();
        config.dns = "not-an-ip".into();
        assert!(config.validate().is_err());
        assert_eq!(connect_config_error_code(&config), CONNECT_INVALID_CONFIG);
        for code in [CONNECT_STEALTH_UNAVAILABLE, CONNECT_INVALID_CONFIG] {
            assert!(code.starts_with("connect.") && !code.contains(' '));
        }
    }

}

#[cfg(target_os = "windows")]
fn open_parity_screen(window: &tauri::WebviewWindow) {
    let Ok(screen) = std::env::var("VERITAS_PARITY") else {
        return;
    };
    if screen.len() > 32 || !screen.chars().all(|c| c.is_ascii_lowercase()) {
        return;
    }
    let window = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(700));
        let js = format!(
            "if (!location.search.includes('parity=')) location.replace(location.origin + location.pathname + '?parity={screen}');"
        );
        let _ = window.eval(js);
        std::thread::sleep(std::time::Duration::from_millis(900));
        let _ = window.set_title(&format!("VeritasVPN parity {screen}"));
    });
}

#[cfg(target_os = "windows")]
pub fn pipe_check() -> i32 {
    win_pipe::write_hello_marker()
}

#[cfg(target_os = "windows")]
pub fn service_health_marker() -> i32 {
    service_health::write_marker()
}

/// Service manager plus one pipe hello. Other systems stay "ok" so a stray
/// call cannot raise a false warning.
#[tauri::command]
async fn service_health() -> String {
    #[cfg(target_os = "windows")]
    {
        return tauri::async_runtime::spawn_blocking(service_health::probe_label)
            .await
            .unwrap_or_else(|_| "ok".to_string());
    }
    #[cfg(not(target_os = "windows"))]
    "ok".to_string()
}

/// UAC prompt, then `veritas-service.exe ensure-running`. Does not clear the
/// kill switch or the saved session.
#[tauri::command]
async fn service_ensure_running() -> String {
    #[cfg(target_os = "windows")]
    {
        return tauri::async_runtime::spawn_blocking(|| service_health::elevate("ensure-running"))
            .await
            .unwrap_or_else(|_| "failed".to_string());
    }
    #[cfg(not(target_os = "windows"))]
    "failed".to_string()
}

/// UAC prompt, then the existing `repair` command, used when the pipe is down
/// and Restore internet cannot reach the service.
#[tauri::command]
async fn service_repair_elevated() -> String {
    #[cfg(target_os = "windows")]
    {
        return tauri::async_runtime::spawn_blocking(|| service_health::elevate("repair"))
            .await
            .unwrap_or_else(|_| "failed".to_string());
    }
    #[cfg(not(target_os = "windows"))]
    "failed".to_string()
}

#[tauri::command]
fn autostart_enabled() -> bool {
    #[cfg(target_os = "windows")]
    {
        windows_shell::autostart_enabled()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[tauri::command]
fn set_autostart(enabled: bool) -> bool {
    #[cfg(target_os = "windows")]
    {
        windows_shell::set_autostart(enabled)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        false
    }
}

#[tauri::command]
fn set_session_resident(connected: bool) -> bool {
    #[cfg(target_os = "windows")]
    {
        windows_shell::set_resident(connected);
        true
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = connected;
        false
    }
}

/// Tray label only: Connect instead of Disconnect while the service is down
/// after Protected. It does not change close-to-tray.
#[tauri::command]
fn set_tray_service_hold(held: bool) -> bool {
    #[cfg(target_os = "windows")]
    {
        windows_shell::set_service_hold(held);
        true
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = held;
        false
    }
}


#[tauri::command]
fn connection_history_load() -> connection_history::ConnectionHistoryStore {
    #[cfg(target_os = "linux")]
    {
        connection_history::load_from_path(&connection_history::default_history_path())
    }
    #[cfg(not(target_os = "linux"))]
    {
        connection_history::ConnectionHistoryStore::default()
    }
}

#[tauri::command]
fn connection_history_save(
    store: connection_history::ConnectionHistoryStore,
    now_ms: u64,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        connection_history::save_to_path(&connection_history::default_history_path(), &store, now_ms)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (store, now_ms);
        Ok(())
    }
}

#[tauri::command]
fn connection_history_clear(enabled: bool) -> Result<connection_history::ConnectionHistoryStore, String> {
    #[cfg(target_os = "linux")]
    {
        connection_history::clear_at_path(&connection_history::default_history_path(), enabled)
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(connection_history::ConnectionHistoryStore {
            enabled,
            open_session: None,
            entries: Vec::new(),
        })
    }
}

#[tauri::command]
fn data_usage_load() -> data_usage::DataUsageStore {
    #[cfg(target_os = "linux")]
    {
        data_usage::load_from_path(&data_usage::default_usage_path())
    }
    #[cfg(not(target_os = "linux"))]
    {
        data_usage::DataUsageStore::default()
    }
}

#[tauri::command]
fn data_usage_save(store: data_usage::DataUsageStore) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        data_usage::save_to_path(&data_usage::default_usage_path(), &store)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = store;
        Ok(())
    }
}

#[tauri::command]
fn data_usage_reset(day_key: String, month_key: String) -> Result<data_usage::DataUsageStore, String> {
    #[cfg(target_os = "linux")]
    {
        data_usage::reset_at_path(&data_usage::default_usage_path(), day_key, month_key)
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(data_usage::DataUsageStore {
            day_key,
            month_key,
            today_rx: 0,
            today_tx: 0,
            month_rx: 0,
            month_tx: 0,
        })
    }
}

#[tauri::command]
fn trusted_wifi_load() -> trusted_wifi::TrustedWifiStore {
    #[cfg(target_os = "linux")]
    {
        trusted_wifi::ensure_salt(trusted_wifi::load_from_path(&trusted_wifi::default_wifi_path()))
    }
    #[cfg(not(target_os = "linux"))]
    {
        trusted_wifi::TrustedWifiStore::default()
    }
}

#[tauri::command]
fn trusted_wifi_save(store: trusted_wifi::TrustedWifiStore) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        trusted_wifi::save_to_path(&trusted_wifi::default_wifi_path(), &store)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = store;
        Ok(())
    }
}

/// Read-only current Wi-Fi SSID via NetworkManager (`nmcli`). Returns an empty
/// string when no Wi-Fi connection is active or nmcli is unavailable.
#[tauri::command]
fn current_wifi_ssid() -> String {
    #[cfg(target_os = "linux")]
    {
        use std::process::Command;
        let Ok(output) = Command::new("nmcli")
            .args(["-t", "-f", "ACTIVE,SSID", "dev", "wifi"])
            .output()
        else {
            return String::new();
        };
        if !output.status.success() {
            return String::new();
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .find_map(|line| {
                let mut parts = line.splitn(2, ':');
                let active = parts.next().unwrap_or("");
                let ssid = parts.next().unwrap_or("").trim();
                if active == "yes" && !ssid.is_empty() {
                    Some(ssid.to_string())
                } else {
                    None
                }
            })
            .unwrap_or_default()
    }
    #[cfg(not(target_os = "linux"))]
    {
        String::new()
    }
}

#[tauri::command]
fn set_linux_tray_state(connected: bool, mode: String, lang: String) -> bool {
    #[cfg(target_os = "linux")]
    {
        linux_tray::update_tray(connected, &mode, &lang)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (connected, mode, lang);
        false
    }
}

#[tauri::command]
fn linux_tray_finish_quit(app: tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    {
        app.exit(0);
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
    }
}

#[tauri::command]
fn linux_control_set_snapshot(
    connected: bool,
    mode: String,
    server: String,
    signed_in: bool,
) -> bool {
    #[cfg(target_os = "linux")]
    {
        if let Some(handle) = LINUX_CONTROL_SNAPSHOT.get() {
            if let Ok(mut snap) = handle.lock() {
                snap.connected = connected;
                snap.mode = mode;
                snap.server = server;
                snap.signed_in = signed_in;
                return true;
            }
        }
        false
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (connected, mode, server, signed_in);
        false
    }
}

#[tauri::command]
fn linux_control_take_pending() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        let Some(handle) = LINUX_CONTROL_PENDING.get() else {
            return None;
        };
        let Ok(mut slot) = handle.lock() else {
            return None;
        };
        match slot.take() {
            Some(linux_control::ControlOp::Connect) => Some("connect".into()),
            Some(linux_control::ControlOp::Disconnect) => Some("disconnect".into()),
            Some(linux_control::ControlOp::Mode) => Some("mode".into()),
            Some(linux_control::ControlOp::Status) | None => None,
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    if !windows_shell::acquire_instance() {
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            // Native dark title bar on Windows only. Linux keeps its system frame.
            #[cfg(target_os = "windows")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_theme(Some(tauri::Theme::Dark));
                    windows_shell::watch_close(&window);
                    open_parity_screen(&window);
                }
                windows_shell::install_tray(app.handle().clone());
            }
            #[cfg(target_os = "linux")]
            {
                linux_tray::install_tray(app.handle().clone());
                let snapshot = std::sync::Arc::new(std::sync::Mutex::new(linux_control::ControlSnapshot::default()));
                let pending = std::sync::Arc::new(std::sync::Mutex::new(None));
                let _ = LINUX_CONTROL_SNAPSHOT.set(snapshot.clone());
                let _ = LINUX_CONTROL_PENDING.set(pending.clone());
                let _ = linux_control::start_control_server(
                    linux_control::default_socket_path(),
                    snapshot,
                    pending,
                );
            }
            #[cfg(not(any(target_os = "windows", target_os = "linux")))]
            let _ = app;
            tauri::async_runtime::spawn_blocking(close_recovery_exception_quiet);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            api_http::api_fetch,
            secure_credential_set,
            secure_credential_get,
            secure_credential_delete,
            wireguard_available,
            desktop_device_metadata,
            generate_wg_keys,
            connect_wireguard,
            disconnect_wireguard,
            wireguard_stats,
            refresh_endpoint_route,
            network_switch_recover,
            recovery_open,
            recovery_close,
            recover_wireguard,
            clear_stale_kill_switch,
            repair_kill_switch,
            service_session,
            release_stale_session,
            service_health,
            service_ensure_running,
            service_repair_elevated,
            autostart_enabled,
            set_autostart,
            set_session_resident,
            set_tray_service_hold,
            connection_history_load,
            connection_history_save,
            connection_history_clear,
            data_usage_load,
            data_usage_save,
            data_usage_reset,
            trusted_wifi_load,
            trusted_wifi_save,
            current_wifi_ssid,
            set_linux_tray_state,
            linux_tray_finish_quit,
            linux_control_set_snapshot,
            linux_control_take_pending
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
