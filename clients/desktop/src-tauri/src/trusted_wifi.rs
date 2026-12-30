//! Trusted Wi-Fi reminder (Linux).
//!
//! Watches NetworkManager for Wi-Fi joins while the VPN is disconnected.
//! Stores salted SSID hashes locally (owner-only). Never connects,
//! disconnects, or switches Direct/Stealth / networks by itself.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct TrustedWifiStore {
    pub enabled: bool,
    pub salt: String,
    pub trusted: Vec<String>,
}

pub fn default_wifi_path() -> PathBuf {
    dirs_next::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("veritasvpn")
        .join("trusted-wifi.json")
}

pub fn load_from_path(path: &Path) -> TrustedWifiStore {
    let Ok(raw) = fs::read_to_string(path) else {
        return TrustedWifiStore::default();
    };
    serde_json::from_str::<TrustedWifiStore>(&raw).unwrap_or_default()
}

pub fn save_to_path(path: &Path, store: &TrustedWifiStore) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "Couldn't save trusted Wi-Fi list on this device.".to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let json = serde_json::to_string(store)
        .map_err(|_| "Couldn't save trusted Wi-Fi list on this device.".to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json.as_bytes())
        .map_err(|_| "Couldn't save trusted Wi-Fi list on this device.".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)
        .map_err(|_| "Couldn't save trusted Wi-Fi list on this device.".to_string())?;
    Ok(())
}

pub fn ensure_salt(mut store: TrustedWifiStore) -> TrustedWifiStore {
    if store.salt.is_empty() {
        store.salt = format!("vwifi-{}", std::process::id());
    }
    store
}

pub fn hash_ssid(salt: &str, ssid: &str) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    salt.hash(&mut hasher);
    ssid.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WifiReminderDecision {
    Show,
    SkipTrusted,
    SkipConnected,
    SkipDisabled,
    SkipAlreadyShown,
    SkipNoSsid,
}

pub fn decide_wifi_reminder(
    enabled: bool,
    vpn_connected: bool,
    ssid: Option<&str>,
    trusted_hashes: &[String],
    salt: &str,
    last_shown_hash: Option<&str>,
) -> WifiReminderDecision {
    if !enabled {
        return WifiReminderDecision::SkipDisabled;
    }
    if vpn_connected {
        return WifiReminderDecision::SkipConnected;
    }
    let Some(ssid) = ssid.filter(|s| !s.trim().is_empty()) else {
        return WifiReminderDecision::SkipNoSsid;
    };
    let hash = hash_ssid(salt, ssid.trim());
    if trusted_hashes.iter().any(|t| t == &hash) {
        return WifiReminderDecision::SkipTrusted;
    }
    if last_shown_hash == Some(hash.as_str()) {
        return WifiReminderDecision::SkipAlreadyShown;
    }
    WifiReminderDecision::Show
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decision_never_returns_connect() {
        // Static proof: the enum has no Connect variant; every path returns SHOW or SKIP_*.
        assert_eq!(
            decide_wifi_reminder(false, false, Some("Home"), &[], "salt", None),
            WifiReminderDecision::SkipDisabled
        );
        assert_eq!(
            decide_wifi_reminder(true, true, Some("Home"), &[], "salt", None),
            WifiReminderDecision::SkipConnected
        );
        assert_eq!(
            decide_wifi_reminder(true, false, None, &[], "salt", None),
            WifiReminderDecision::SkipNoSsid
        );
        let salt = "salt";
        let hash = hash_ssid(salt, "Home");
        assert_eq!(
            decide_wifi_reminder(true, false, Some("Home"), &[hash.clone()], salt, None),
            WifiReminderDecision::SkipTrusted
        );
        assert_eq!(
            decide_wifi_reminder(true, false, Some("Cafe"), &[], salt, Some(hash_ssid(salt, "Cafe").as_str())),
            WifiReminderDecision::SkipAlreadyShown
        );
        assert_eq!(
            decide_wifi_reminder(true, false, Some("Cafe"), &[], salt, None),
            WifiReminderDecision::Show
        );
    }

    #[test]
    fn save_load_owner_only() {
        let dir = std::env::temp_dir().join(format!("veritas-wifi-test-{}", std::process::id()));
        let path = dir.join("trusted-wifi.json");
        let store = TrustedWifiStore {
            enabled: true,
            salt: "abc".to_string(),
            trusted: vec!["deadbeef".to_string()],
        };
        save_to_path(&path, &store).expect("save");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).expect("meta").permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        assert_eq!(load_from_path(&path), store);
        let _ = fs::remove_dir_all(&dir);
    }
}
