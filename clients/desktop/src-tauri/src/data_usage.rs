//! Local on-device VPN data usage storage (Linux).
//!
//! Tracks today's and this month's download/upload bytes through the WireGuard
//! interface, stored only in an owner-only (0600) JSON file on this device.
//! Never transmitted to any server.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct DataUsageStore {
    pub day_key: String,
    pub month_key: String,
    pub today_rx: u64,
    pub today_tx: u64,
    pub month_rx: u64,
    pub month_tx: u64,
}

pub fn default_usage_path() -> PathBuf {
    dirs_next::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("veritasvpn")
        .join("data-usage.json")
}

pub fn load_from_path(path: &Path) -> DataUsageStore {
    let Ok(raw) = fs::read_to_string(path) else {
        return DataUsageStore::default();
    };
    serde_json::from_str::<DataUsageStore>(&raw).unwrap_or_default()
}

pub fn save_to_path(path: &Path, store: &DataUsageStore) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "Couldn't save data usage on this device.".to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let json = serde_json::to_string(store)
        .map_err(|_| "Couldn't save data usage on this device.".to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json.as_bytes())
        .map_err(|_| "Couldn't save data usage on this device.".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)
        .map_err(|_| "Couldn't save data usage on this device.".to_string())?;
    Ok(())
}

pub fn reset_at_path(path: &Path, day_key: String, month_key: String) -> Result<DataUsageStore, String> {
    let empty = DataUsageStore {
        day_key,
        month_key,
        today_rx: 0,
        today_tx: 0,
        month_rx: 0,
        month_tx: 0,
    };
    save_to_path(path, &empty)?;
    Ok(empty)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_load_reset_roundtrip_owner_only() {
        let dir = std::env::temp_dir().join(format!("veritas-usage-test-{}", std::process::id()));
        let path = dir.join("data-usage.json");
        let store = DataUsageStore {
            day_key: "2026-12-30".to_string(),
            month_key: "2026-12".to_string(),
            today_rx: 123_456,
            today_tx: 65_432,
            month_rx: 9_876_543,
            month_tx: 1_234_567,
        };
        save_to_path(&path, &store).expect("save");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).expect("meta").permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        assert_eq!(load_from_path(&path), store);
        let cleared = reset_at_path(&path, "2026-12-30".to_string(), "2026-12".to_string()).expect("reset");
        assert_eq!(cleared.today_rx, 0);
        assert_eq!(cleared.month_rx, 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
