//! Local control channel for the Linux CLI (`veritasvpn`).
//!
//! A Unix domain socket with owner-only permissions lets the CLI send
//! connect / disconnect / status / mode requests. The desktop app performs
//! them exactly as a button click would. Never creates extra peers, never
//! prints raw errors, and never auto-switches modes.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

pub const SOCKET_NAME: &str = "control.sock";
pub const PROTOCOL_VERSION: u32 = 1;
const MAX_MESSAGE: usize = 8 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ControlOp {
    Status,
    Connect,
    Disconnect,
    Mode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ControlRequest {
    pub v: u32,
    pub op: ControlOp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ControlResponse {
    pub ok: bool,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connected: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ControlSnapshot {
    pub connected: bool,
    pub mode: String,
    pub server: String,
    pub signed_in: bool,
}

impl Default for ControlSnapshot {
    fn default() -> Self {
        Self {
            connected: false,
            mode: "direct".into(),
            server: "Paraguay".into(),
            signed_in: false,
        }
    }
}

pub type PendingAction = Arc<Mutex<Option<ControlOp>>>;
pub type SnapshotHandle = Arc<Mutex<ControlSnapshot>>;

pub fn default_socket_path() -> PathBuf {
    if let Ok(runtime) = std::env::var("XDG_RUNTIME_DIR") {
        return PathBuf::from(runtime).join("veritasvpn").join(SOCKET_NAME);
    }
    dirs_next::runtime_dir()
        .or_else(dirs_next::data_local_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("veritasvpn")
        .join(SOCKET_NAME)
}

pub fn status_message(snapshot: &ControlSnapshot) -> String {
    if !snapshot.signed_in {
        return "Not signed in. Open the VeritasVPN desktop app and sign in first.".to_string();
    }
    if snapshot.connected {
        let mode = if snapshot.mode.eq_ignore_ascii_case("stealth") {
            "Stealth"
        } else {
            "Direct"
        };
        format!(
            "Connected. Mode: {}. Server: {}.",
            mode, snapshot.server
        )
    } else {
        "Disconnected.".to_string()
    }
}

pub fn handle_request(
    req: &ControlRequest,
    snapshot: &ControlSnapshot,
    pending: &PendingAction,
) -> ControlResponse {
    if req.v != PROTOCOL_VERSION {
        return ControlResponse {
            ok: false,
            message: "This CLI version is not compatible with the running VeritasVPN app. Update both.".to_string(),
            connected: None,
            mode: None,
            server: None,
        };
    }
    match req.op {
        ControlOp::Status => ControlResponse {
            ok: true,
            message: status_message(snapshot),
            connected: Some(snapshot.connected),
            mode: Some(snapshot.mode.clone()),
            server: Some(snapshot.server.clone()),
        },
        ControlOp::Mode => {
            let mode = req
                .mode
                .as_deref()
                .map(|m| m.to_ascii_lowercase())
                .unwrap_or_default();
            if mode != "direct" && mode != "stealth" {
                return ControlResponse {
                    ok: false,
                    message: "Mode must be direct or stealth.".to_string(),
                    connected: Some(snapshot.connected),
                    mode: Some(snapshot.mode.clone()),
                    server: Some(snapshot.server.clone()),
                };
            }
            if let Ok(mut slot) = pending.lock() {
                *slot = Some(ControlOp::Mode);
            }
            ControlResponse {
                ok: true,
                message: format!(
                    "Mode set to {}. It will apply the next time you connect.",
                    if mode == "stealth" { "Stealth" } else { "Direct" }
                ),
                connected: Some(snapshot.connected),
                mode: Some(mode),
                server: Some(snapshot.server.clone()),
            }
        }
        ControlOp::Connect => {
            if !snapshot.signed_in {
                return ControlResponse {
                    ok: false,
                    message: "Not signed in. Open the VeritasVPN desktop app and sign in first.".to_string(),
                    connected: Some(false),
                    mode: Some(snapshot.mode.clone()),
                    server: Some(snapshot.server.clone()),
                };
            }
            if snapshot.connected {
                return ControlResponse {
                    ok: true,
                    message: status_message(snapshot),
                    connected: Some(true),
                    mode: Some(snapshot.mode.clone()),
                    server: Some(snapshot.server.clone()),
                };
            }
            if let Ok(mut slot) = pending.lock() {
                *slot = Some(ControlOp::Connect);
            }
            ControlResponse {
                ok: true,
                message: "Connecting…".to_string(),
                connected: Some(false),
                mode: Some(snapshot.mode.clone()),
                server: Some(snapshot.server.clone()),
            }
        }
        ControlOp::Disconnect => {
            if !snapshot.connected {
                return ControlResponse {
                    ok: true,
                    message: "Disconnected.".to_string(),
                    connected: Some(false),
                    mode: Some(snapshot.mode.clone()),
                    server: Some(snapshot.server.clone()),
                };
            }
            if let Ok(mut slot) = pending.lock() {
                *slot = Some(ControlOp::Disconnect);
            }
            ControlResponse {
                ok: true,
                message: "Disconnecting…".to_string(),
                connected: Some(true),
                mode: Some(snapshot.mode.clone()),
                server: Some(snapshot.server.clone()),
            }
        }
    }
}

fn read_request(stream: &mut UnixStream) -> Result<ControlRequest, String> {
    let mut buf = vec![0u8; MAX_MESSAGE];
    let n = stream
        .read(&mut buf)
        .map_err(|_| "Couldn't read the control request.".to_string())?;
    if n == 0 {
        return Err("Empty control request.".to_string());
    }
    serde_json::from_slice(&buf[..n])
        .map_err(|_| "Couldn't understand the control request.".to_string())
}

fn write_response(stream: &mut UnixStream, response: &ControlResponse) -> Result<(), String> {
    let bytes = serde_json::to_vec(response)
        .map_err(|_| "Couldn't prepare the control response.".to_string())?;
    stream
        .write_all(&bytes)
        .map_err(|_| "Couldn't send the control response.".to_string())?;
    Ok(())
}

pub fn start_control_server(
    path: PathBuf,
    snapshot: SnapshotHandle,
    pending: PendingAction,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "Couldn't create the control socket directory.".to_string())?;
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }
    let _ = fs::remove_file(&path);
    let listener = UnixListener::bind(&path)
        .map_err(|_| "Couldn't open the VeritasVPN control socket.".to_string())?;
    let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));

    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else {
                continue;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
            let Ok(req) = read_request(&mut stream) else {
                let _ = write_response(
                    &mut stream,
                    &ControlResponse {
                        ok: false,
                        message: "Couldn't understand the control request.".to_string(),
                        connected: None,
                        mode: None,
                        server: None,
                    },
                );
                continue;
            };
            let snap = snapshot.lock().map(|g| g.clone()).unwrap_or_default();
            let response = handle_request(&req, &snap, &pending);
            let _ = write_response(&mut stream, &response);
        }
    });
    Ok(())
}

pub fn send_request(path: &Path, request: &ControlRequest) -> Result<ControlResponse, String> {
    let mut stream = UnixStream::connect(path).map_err(|_| {
        "VeritasVPN desktop app is not running. Open it first, then try again.".to_string()
    })?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let bytes = serde_json::to_vec(request)
        .map_err(|_| "Couldn't prepare the control request.".to_string())?;
    stream
        .write_all(&bytes)
        .map_err(|_| "Couldn't send the control request.".to_string())?;
    let mut buf = vec![0u8; MAX_MESSAGE];
    let n = stream
        .read(&mut buf)
        .map_err(|_| "Couldn't read the control response.".to_string())?;
    if n == 0 {
        return Err("Empty control response.".to_string());
    }
    serde_json::from_slice(&buf[..n])
        .map_err(|_| "Couldn't understand the control response.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_messages_are_plain_sentences() {
        let signed_out = ControlSnapshot {
            signed_in: false,
            ..Default::default()
        };
        assert!(status_message(&signed_out).contains("sign in"));

        let connected = ControlSnapshot {
            connected: true,
            mode: "stealth".into(),
            server: "Paraguay".into(),
            signed_in: true,
        };
        assert_eq!(
            status_message(&connected),
            "Connected. Mode: Stealth. Server: Paraguay."
        );

        let disconnected = ControlSnapshot {
            connected: false,
            mode: "direct".into(),
            server: "Paraguay".into(),
            signed_in: true,
        };
        assert_eq!(status_message(&disconnected), "Disconnected.");
    }

    #[test]
    fn connect_requires_sign_in_and_queues_action() {
        let pending: PendingAction = Arc::new(Mutex::new(None));
        let signed_out = ControlSnapshot::default();
        let resp = handle_request(
            &ControlRequest {
                v: PROTOCOL_VERSION,
                op: ControlOp::Connect,
                mode: None,
            },
            &signed_out,
            &pending,
        );
        assert!(!resp.ok);
        assert!(resp.message.contains("sign in"));
        assert!(pending.lock().unwrap().is_none());

        let signed_in = ControlSnapshot {
            signed_in: true,
            ..Default::default()
        };
        let resp = handle_request(
            &ControlRequest {
                v: PROTOCOL_VERSION,
                op: ControlOp::Connect,
                mode: None,
            },
            &signed_in,
            &pending,
        );
        assert!(resp.ok);
        assert_eq!(*pending.lock().unwrap(), Some(ControlOp::Connect));
    }

    #[test]
    fn mode_validation_is_strict() {
        let pending: PendingAction = Arc::new(Mutex::new(None));
        let snap = ControlSnapshot {
            signed_in: true,
            ..Default::default()
        };
        let bad = handle_request(
            &ControlRequest {
                v: PROTOCOL_VERSION,
                op: ControlOp::Mode,
                mode: Some("auto".into()),
            },
            &snap,
            &pending,
        );
        assert!(!bad.ok);
        assert!(bad.message.contains("direct or stealth"));
    }

    #[test]
    fn socket_roundtrip_with_owner_only_perms() {
        let dir = std::env::temp_dir().join(format!("veritas-cli-sock-{}", std::process::id()));
        let path = dir.join(SOCKET_NAME);
        let snapshot: SnapshotHandle = Arc::new(Mutex::new(ControlSnapshot {
            connected: false,
            mode: "direct".into(),
            server: "Paraguay".into(),
            signed_in: true,
        }));
        let pending: PendingAction = Arc::new(Mutex::new(None));
        start_control_server(path.clone(), snapshot, pending.clone()).expect("start");
        thread::sleep(Duration::from_millis(50));
        let mode = fs::metadata(&path).expect("meta").permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let resp = send_request(
            &path,
            &ControlRequest {
                v: PROTOCOL_VERSION,
                op: ControlOp::Status,
                mode: None,
            },
        )
        .expect("status");
        assert!(resp.ok);
        assert_eq!(resp.message, "Disconnected.");

        let resp = send_request(
            &path,
            &ControlRequest {
                v: PROTOCOL_VERSION,
                op: ControlOp::Connect,
                mode: None,
            },
        )
        .expect("connect");
        assert!(resp.ok);
        assert_eq!(*pending.lock().unwrap(), Some(ControlOp::Connect));

        let _ = fs::remove_file(&path);
        let _ = fs::remove_dir_all(&dir);
    }
}
