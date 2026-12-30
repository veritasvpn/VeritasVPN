//! On-device connection history storage (Linux).
//!
//! Stores only start/end timestamps, duration, mode ("direct" | "stealth"),
//! and end reason ("user" | "lost") in an owner-only JSON file under the
//! user's local app data directory. Never stores IPs, SSIDs, or endpoints,
//! and never transmits anything to a server.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_ENTRIES: usize = 200;
pub const MAX_AGE_MS: u64 = 90 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HistoryEntry {
    pub start_ms: u64,
    pub end_ms: u64,
    pub duration_ms: u64,
    pub mode: String,
    pub end_reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OpenSession {
    pub start_ms: u64,
    pub last_seen_ms: u64,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ConnectionHistoryStore {
    pub enabled: bool,
    pub open_session: Option<OpenSession>,
    pub entries: Vec<HistoryEntry>,
}

fn sanitize_mode(mode: &str) -> String {
    if mode.eq_ignore_ascii_case("stealth") {
        "stealth".to_string()
    } else {
        "direct".to_string()
    }
}

fn sanitize_reason(reason: &str) -> String {
    if reason.eq_ignore_ascii_case("user") {
        "user".to_string()
    } else {
        "lost".to_string()
    }
}

pub fn normalize_store(mut store: ConnectionHistoryStore, now_ms: u64) -> ConnectionHistoryStore {
    let cutoff = now_ms.saturating_sub(MAX_AGE_MS);
    if let Some(ref mut open) = store.open_session {
        open.mode = sanitize_mode(&open.mode);
    }
    store.entries = store
        .entries
        .into_iter()
        .filter(|e| e.start_ms >= cutoff || now_ms == 0)
        .map(|mut e| {
            e.mode = sanitize_mode(&e.mode);
            e.end_reason = sanitize_reason(&e.end_reason);
            if e.end_ms < e.start_ms {
                e.end_ms = e.start_ms;
            }
            e
        })
        .collect();
    store.entries.sort_by(|a, b| b.start_ms.cmp(&a.start_ms));
    store.entries.truncate(MAX_ENTRIES);
    store
}

pub fn default_history_path() -> PathBuf {
    dirs_next::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("veritasvpn")
        .join("connection-history.json")
}

pub fn load_from_path(path: &Path) -> ConnectionHistoryStore {
    let Ok(raw) = fs::read_to_string(path) else {
        return ConnectionHistoryStore::default();
    };
    serde_json::from_str::<ConnectionHistoryStore>(&raw).unwrap_or_default()
}

pub fn save_to_path(path: &Path, store: &ConnectionHistoryStore, now_ms: u64) -> Result<(), String> {
    let normalized = normalize_store(store.clone(), now_ms);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "Couldn't save connection history on this device.".to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let json = serde_json::to_string(&normalized)
        .map_err(|_| "Couldn't save connection history on this device.".to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json.as_bytes())
        .map_err(|_| "Couldn't save connection history on this device.".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)
        .map_err(|_| "Couldn't save connection history on this device.".to_string())?;
    Ok(())
}

pub fn clear_at_path(path: &Path, enabled: bool) -> Result<ConnectionHistoryStore, String> {
    let empty = ConnectionHistoryStore {
        enabled,
        open_session: None,
        entries: Vec::new(),
    };
    save_to_path(path, &empty, 0)?;
    Ok(empty)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_is_off_and_empty() {
        let s = ConnectionHistoryStore::default();
        assert!(!s.enabled);
        assert!(s.open_session.is_none());
        assert!(s.entries.is_empty());
    }

    #[test]
    fn trims_to_max_entries_and_age() {
        let now = 200 * 24 * 60 * 60 * 1000u64;
        let old = HistoryEntry {
            start_ms: now - MAX_AGE_MS - 1000,
            end_ms: now - MAX_AGE_MS,
            duration_ms: 1000,
            mode: "direct".to_string(),
            end_reason: "user".to_string(),
        };
        let mut entries = vec![old];
        for i in 0..(MAX_ENTRIES + 25) {
            entries.push(HistoryEntry {
                start_ms: now - (i as u64) * 1000,
                end_ms: now - (i as u64) * 1000 + 500,
                duration_ms: 500,
                mode: if i % 2 == 0 { "stealth" } else { "direct" }.to_string(),
                end_reason: "user".to_string(),
            });
        }
        let store = normalize_store(
            ConnectionHistoryStore {
                enabled: true,
                open_session: None,
                entries,
            },
            now,
        );
        assert_eq!(store.entries.len(), MAX_ENTRIES);
        assert!(store.entries.iter().all(|e| e.start_ms >= now - MAX_AGE_MS));
        assert!(store.entries[0].start_ms >= store.entries[1].start_ms);
    }

    #[test]
    fn save_load_clear_roundtrip_with_owner_only_perms() {
        let dir = std::env::temp_dir().join(format!("veritas-hist-test-{}", std::process::id()));
        let path = dir.join("connection-history.json");
        let store = ConnectionHistoryStore {
            enabled: true,
            open_session: None,
            entries: vec![HistoryEntry {
                start_ms: 1_700_000_000_000,
                end_ms: 1_700_000_060_000,
                duration_ms: 60_000,
                mode: "stealth".to_string(),
                end_reason: "user".to_string(),
            }],
        };
        save_to_path(&path, &store, 1_700_000_100_000).expect("save");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).expect("meta").permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let loaded = load_from_path(&path);
        assert_eq!(loaded, store);
        let cleared = clear_at_path(&path, true).expect("clear");
        assert!(cleared.entries.is_empty());
        assert!(cleared.enabled);
        let _ = fs::remove_dir_all(&dir);
    }
}
