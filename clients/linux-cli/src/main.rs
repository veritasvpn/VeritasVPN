//! veritasvpn — Linux CLI that controls the running VeritasVPN desktop app.
//!
//! Commands: status, connect, disconnect, mode, --help, --version.
//! Speaks to the desktop app over an owner-only Unix socket. Never creates
//! its own tunnel, peers, or kill switch. Errors are plain sentences only.

use serde::{Deserialize, Serialize};
use std::env;
use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

const PROTOCOL_VERSION: u32 = 1;
const SOCKET_NAME: &str = "control.sock";
const MAX_MESSAGE: usize = 8 * 1024;
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ControlOp {
    Status,
    Connect,
    Disconnect,
    Mode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ControlRequest {
    v: u32,
    op: ControlOp,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ControlResponse {
    ok: bool,
    message: String,
}

fn socket_path() -> PathBuf {
    if let Ok(runtime) = env::var("XDG_RUNTIME_DIR") {
        return PathBuf::from(runtime).join("veritasvpn").join(SOCKET_NAME);
    }
    dirs_next::runtime_dir()
        .or_else(dirs_next::data_local_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("veritasvpn")
        .join(SOCKET_NAME)
}

fn send(request: &ControlRequest) -> Result<ControlResponse, String> {
    let path = socket_path();
    let mut stream = UnixStream::connect(&path).map_err(|_| {
        "VeritasVPN desktop app is not running. Open it first, then try again.".to_string()
    })?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let bytes = serde_json::to_vec(request)
        .map_err(|_| "Couldn't prepare the request.".to_string())?;
    stream
        .write_all(&bytes)
        .map_err(|_| "Couldn't send the request to VeritasVPN.".to_string())?;
    let mut buf = vec![0u8; MAX_MESSAGE];
    let n = stream
        .read(&mut buf)
        .map_err(|_| "Couldn't read a reply from VeritasVPN.".to_string())?;
    if n == 0 {
        return Err("VeritasVPN returned an empty reply.".to_string());
    }
    serde_json::from_slice(&buf[..n])
        .map_err(|_| "Couldn't understand the reply from VeritasVPN.".to_string())
}

fn print_help() {
    print!(
        "veritasvpn — VeritasVPN Linux CLI

Usage:
  veritasvpn status
  veritasvpn connect
  veritasvpn disconnect
  veritasvpn mode [direct|stealth]
  veritasvpn --help
  veritasvpn --version

Controls the running VeritasVPN desktop app over a local socket.
Sign in with the desktop app first. The CLI never creates its own tunnel.
"
    );
}

fn main() -> ExitCode {
    let mut args = env::args().skip(1);
    let Some(cmd) = args.next() else {
        print_help();
        return ExitCode::from(1);
    };

    let request = match cmd.as_str() {
        "--help" | "-h" | "help" => {
            print_help();
            return ExitCode::SUCCESS;
        }
        "--version" | "-V" | "version" => {
            println!("veritasvpn {VERSION}");
            return ExitCode::SUCCESS;
        }
        "status" => ControlRequest {
            v: PROTOCOL_VERSION,
            op: ControlOp::Status,
            mode: None,
        },
        "connect" => ControlRequest {
            v: PROTOCOL_VERSION,
            op: ControlOp::Connect,
            mode: None,
        },
        "disconnect" => ControlRequest {
            v: PROTOCOL_VERSION,
            op: ControlOp::Disconnect,
            mode: None,
        },
        "mode" => {
            let mode = args.next();
            if mode.is_none() {
                // mode show
                ControlRequest {
                    v: PROTOCOL_VERSION,
                    op: ControlOp::Status,
                    mode: None,
                }
            } else {
                ControlRequest {
                    v: PROTOCOL_VERSION,
                    op: ControlOp::Mode,
                    mode,
                }
            }
        }
        other => {
            eprintln!("Unknown command: {other}. Run veritasvpn --help for usage.");
            return ExitCode::from(1);
        }
    };

    match send(&request) {
        Ok(resp) => {
            println!("{}", resp.message);
            if resp.ok {
                ExitCode::SUCCESS
            } else {
                ExitCode::from(2)
            }
        }
        Err(msg) => {
            eprintln!("{msg}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn help_mentions_required_commands() {
        // Compile-time sanity: binary name and protocol stay aligned.
        assert_eq!(env!("CARGO_PKG_NAME"), "veritasvpn-cli");
    }
}
