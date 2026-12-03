//! Windows service that owns the WireGuardNT adapter.
//!
//! The window never touches the adapter. It sends versioned messages on the
//! named pipe. The kill switch is a persistent WFP lock. Reconnect keeps that
//! lock and never changes Direct or Stealth.

#[cfg(windows)]
mod engine;
#[cfg(windows)]
mod net;
#[cfg(windows)]
mod pipe;
#[cfg(windows)]
mod stealth;
#[cfg(windows)]
mod svc;
#[cfg(windows)]
mod wfp;
mod reconnect;
#[cfg_attr(not(windows), allow(dead_code))]
mod session_policy;
#[cfg_attr(any(not(windows), not(test)), allow(dead_code))]
mod stealth_watch;
#[cfg_attr(not(windows), allow(dead_code))]
mod underlay;
mod wfp_plan;
#[cfg(windows)]
mod wg;
#[cfg_attr(not(windows), allow(dead_code))]
mod wg_blob;

#[cfg(windows)]
pub use engine::ensure_api;
#[cfg(windows)]
pub use pipe::transact;
#[cfg(windows)]
pub use svc::{install, start, stop_service, uninstall};
#[cfg(windows)]
pub use net::{management_snapshot, ManagementSnapshot};
#[cfg(windows)]
pub use wg::{AdapterHandle, TestPeer};

#[cfg(windows)]
pub fn console_main() -> i32 {
    let mut args = std::env::args().skip(1);
    let cmd = args.next().unwrap_or_default();
    let result = match cmd.as_str() {
        "install" => install_from_args(args.collect()),
        "uninstall" => uninstall(),
        "start" => start(),
        "stop" => stop_service(),
        "repair" => repair(),
        "ensure-running" => svc::ensure_running(),
        "reset" => reset(),
        "run" => svc::run_service(),
        "call" => call_from_args(args.collect()),
        "leftover" => leftover(),
        _ => {
            eprintln!("usage: veritas-service install|uninstall|start|stop|repair|ensure-running|reset|run|call");
            Err(2)
        }
    };
    match result {
        Ok(()) => 0,
        Err(code) => code,
    }
}

#[cfg(windows)]
fn install_from_args(args: Vec<String>) -> Result<(), i32> {
    let mut client = None;
    let mut dll = None;
    let mut helper = None;
    let mut iter = args.into_iter();
    while let Some(flag) = iter.next() {
        match flag.as_str() {
            "--client" => client = iter.next(),
            "--dll" => dll = iter.next(),
            "--helper" => helper = iter.next(),
            _ => return Err(2),
        }
    }
    let client = client.ok_or(2)?;
    install(
        std::path::Path::new(&client),
        dll.as_deref().map(std::path::Path::new),
        helper.as_deref().map(std::path::Path::new),
    )
}

#[cfg(windows)]
fn leftover() -> Result<(), i32> {
    let service = u8::from(svc::service_installed());
    let filters = u8::from(wfp::is_armed());
    println!("LEFTOVER_SERVICE {service}");
    println!("LEFTOVER_FILTERS {filters}");
    match engine::dll_path().and_then(|path| wg::adapter_present(&path).map_err(|_| ())) {
        Ok(present) => {
            println!("LEFTOVER_ADAPTER {}", u8::from(present));
            if service == 0 && filters == 0 && !present {
                Ok(())
            } else {
                Err(4)
            }
        }
        Err(()) => {
            println!("LEFTOVER_ADAPTER unchecked");
            Err(3)
        }
    }
}

/// Console Repair. Also deletes the saved session: a service restarted by
/// its recovery action used to resume that session right after Repair and
/// arm the lock again. A resume already under way can still arm it once, so
/// the lock is checked again for a few seconds while the service runs.
#[cfg(windows)]
fn repair() -> Result<(), i32> {
    engine::forget_saved_session();
    let mut result = engine::release_lock().map_err(|code| {
        engine::log_code("repair", code);
        3
    });
    for _ in 0..3 {
        if !svc::service_running() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(1000));
        if wfp::is_armed() {
            engine::log_line("repair", "rearmed_by_resume");
            result = engine::release_lock().map_err(|code| {
                engine::log_code("repair", code);
                3
            });
        }
    }
    result
}

/// Installer step for a reinstall or upgrade, also safe by hand. Stops the
/// service, then clears the saved session, the kill switch, the DNS policy,
/// any VeritasVPN adapter, and the Stealth helper, so the service that starts
/// next comes up disconnected instead of resuming the old tunnel.
#[cfg(windows)]
fn reset() -> Result<(), i32> {
    let _ = stop_service();
    svc::kill_helper();
    let lock_ok = engine::reset_offline();
    let adapter_gone = svc::remove_adapter();
    println!("RESET_LOCK {}", u8::from(lock_ok));
    println!("RESET_ADAPTER {}", u8::from(adapter_gone));
    if lock_ok && adapter_gone {
        Ok(())
    } else {
        Err(3)
    }
}

#[cfg(windows)]
fn call_from_args(args: Vec<String>) -> Result<(), i32> {
    let op = args.first().map(String::as_str).unwrap_or("");
    let mut request = veritas_ipc::Request::new(1, op);
    if op == veritas_ipc::OP_CONNECT {
        let path = args.get(1).ok_or(2)?;
        let text = std::fs::read_to_string(path).map_err(|_| 3)?;
        request.config = Some(serde_json::from_str(&text).map_err(|_| 3)?);
    } else if op == veritas_ipc::OP_SET_OPTIONS {
        request.local_network = Some(args.get(1).map(|v| v == "1").unwrap_or(false));
        request.stealth = Some(false);
    }
    match transact(&request, 20_000) {
        Ok(response) if response.ok => {
            println!("CALL_OK");
            if let Some(status) = response.status {
                println!(
                    "CALL_STATUS up={} rx={} tx={} handshake={}",
                    status.up as u8, status.rx, status.tx, status.handshake
                );
            }
            Ok(())
        }
        Ok(response) => {
            println!("CALL_CODE {}", response.code);
            Err(4)
        }
        Err(veritas_ipc::CODE_DENIED) => {
            println!("CALL_OPEN_DENIED");
            Err(5)
        }
        Err(_) => {
            println!("CALL_FAIL");
            Err(6)
        }
    }
}

#[cfg(not(windows))]
pub fn console_main() -> i32 {
    0
}
