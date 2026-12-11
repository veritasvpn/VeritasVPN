//! Rules for a session the window did not start, kept free of Windows calls
//! so they run in the Linux unit tests too.
//!
//! The service keeps a session across its own restart (crash recovery and the
//! boot resume). A reinstall used to restart it with the old session still on
//! disk, so the new service brought the old tunnel back while the new window
//! showed Not connected. These rules decide what Connect, Restore internet,
//! Disconnect, and the installer do with such a session.

use veritas_ipc::SessionInfo;

/// One step of tearing a session down. The service runs them in this order
/// while it holds the session lock, so the monitor can never resume the
/// session between steps.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Teardown {
    /// Delete the sealed session on disk so nothing resumes it.
    ForgetSaved,
    /// Drop the helper, the server pin, the routes, and the adapter.
    ReleaseTunnel,
    /// Reset the reconnect monitor so it shows no Reconnecting state.
    ClearMonitor,
    /// Remove the kill-switch filters and the DNS policy.
    ReleaseLock,
    /// Turn off any adapter named VeritasVPN this session does not hold.
    StaleAdapter,
}

/// Disconnect and Restore internet both end with no tunnel, no lock, no
/// saved session, and no VeritasVPN adapter. Restore used to only remove the
/// filters, so a live tunnel kept every route.
pub const FULL_TEARDOWN: [Teardown; 5] = [
    Teardown::ForgetSaved,
    Teardown::ReleaseTunnel,
    Teardown::ClearMonitor,
    Teardown::ReleaseLock,
    Teardown::StaleAdapter,
];

/// What Connect does before it brings a tunnel up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectStart {
    /// Nothing is running.
    Fresh,
    /// A session the window does not know about is still up. It is torn down
    /// first (the lock stays and is re-armed for the new tunnel in one
    /// transaction) so the old adapter cannot capture the new handshake.
    ReplaceStale,
}

pub fn connect_start(has_adapter: bool, has_saved: bool) -> ConnectStart {
    if has_adapter || has_saved {
        ConnectStart::ReplaceStale
    } else {
        ConnectStart::Fresh
    }
}

/// Steps run before a replacing Connect. The lock is not released: the new
/// tunnel re-arms it, and if the new tunnel fails the lock is released then.
pub const REPLACE_TEARDOWN: [Teardown; 4] = [
    Teardown::ForgetSaved,
    Teardown::ReleaseTunnel,
    Teardown::ClearMonitor,
    Teardown::StaleAdapter,
];

/// A Connect that failed after it replaced a session must not leave the old
/// lock blocking a machine that now has no tunnel. A fresh Connect that fails
/// armed nothing, so there is nothing to release.
pub fn release_lock_after_failed_connect(start: ConnectStart) -> bool {
    start == ConnectStart::ReplaceStale
}

/// The part of a running session a newly opened window may adopt.
pub fn session_info(peer_id: &str, stealth_endpoint: &str, dns: &str) -> SessionInfo {
    SessionInfo {
        peer_id: peer_id.trim().to_string(),
        stealth: !stealth_endpoint.trim().is_empty(),
        dns: dns.trim().to_string(),
    }
}

/// The installer hooks, as shipped. Checked in tests so a reinstall always
/// clears the old session before the new service starts.
#[cfg(test)]
const INSTALLER_HOOKS: &str = include_str!("../../../windows/hooks.nsh");
#[cfg(test)]
const INSTALLER_TEMPLATE: &str = include_str!("../../../windows/installer.nsi");

#[cfg(test)]
mod tests {
    use super::*;

    fn macro_body<'a>(hooks: &'a str, name: &str) -> &'a str {
        let start = hooks
            .find(&format!("!macro {name}"))
            .unwrap_or_else(|| panic!("{name} missing"));
        let rest = &hooks[start..];
        let end = rest.find("!macroend").expect("macroend");
        &rest[..end]
    }

    fn position(body: &str, needle: &str) -> usize {
        body.find(needle).unwrap_or_else(|| panic!("{needle} missing in\n{body}"))
    }

    #[test]
    fn disconnect_and_restore_remove_everything() {
        for step in [
            Teardown::ForgetSaved,
            Teardown::ReleaseTunnel,
            Teardown::ClearMonitor,
            Teardown::ReleaseLock,
            Teardown::StaleAdapter,
        ] {
            assert!(FULL_TEARDOWN.contains(&step), "{step:?}");
        }
        // The saved session goes first so the monitor cannot resume it.
        assert_eq!(FULL_TEARDOWN[0], Teardown::ForgetSaved);
        let tunnel = FULL_TEARDOWN.iter().position(|s| *s == Teardown::ReleaseTunnel).unwrap();
        let lock = FULL_TEARDOWN.iter().position(|s| *s == Teardown::ReleaseLock).unwrap();
        // Routes go before the filters, so nothing leaks through a dead tunnel
        // route the moment the lock lifts.
        assert!(tunnel < lock);
    }

    #[test]
    fn connect_replaces_a_stale_session_and_keeps_the_lock() {
        assert_eq!(connect_start(false, false), ConnectStart::Fresh);
        assert_eq!(connect_start(true, false), ConnectStart::ReplaceStale);
        assert_eq!(connect_start(false, true), ConnectStart::ReplaceStale);
        assert_eq!(connect_start(true, true), ConnectStart::ReplaceStale);
        assert!(!REPLACE_TEARDOWN.contains(&Teardown::ReleaseLock));
        assert!(REPLACE_TEARDOWN.contains(&Teardown::ReleaseTunnel));
        assert!(REPLACE_TEARDOWN.contains(&Teardown::StaleAdapter));
        assert_eq!(REPLACE_TEARDOWN[0], Teardown::ForgetSaved);
        assert!(release_lock_after_failed_connect(ConnectStart::ReplaceStale));
        assert!(!release_lock_after_failed_connect(ConnectStart::Fresh));
    }

    #[test]
    fn session_info_carries_no_keys() {
        let info = session_info(" peer-9 ", "vpn.example:443", " 10.8.0.1 ");
        assert_eq!(info.peer_id, "peer-9");
        assert!(info.stealth);
        assert_eq!(info.dns, "10.8.0.1");
        assert!(!session_info("p", "  ", "d").stealth);
        let text = serde_json::to_string(&info).unwrap();
        for word in ["private", "preshared", "endpoint"] {
            assert!(!text.contains(word), "{text}");
        }
    }

    #[test]
    fn reinstall_clears_the_old_session_before_the_new_service_starts() {
        let post = macro_body(INSTALLER_HOOKS, "NSIS_HOOK_POSTINSTALL");
        let reset = position(post, "veritas-service.exe\" reset");
        let install = position(post, "veritas-service.exe\" install");
        let start = position(post, "veritas-service.exe\" start");
        assert!(reset < install && install < start, "reset must run before install and start");

        // The old service is stopped first, then asked to clear its session.
        // An older service that has no reset command just prints its usage.
        // Both happen after the app file check, never in PREINSTALL.
        let upgrade = macro_body(INSTALLER_HOOKS, "VeritasStopServiceForUpgrade");
        let stop = position(upgrade, "veritas-service.exe\" stop");
        let pre_probe = position(upgrade, "VeritasProbeCriticalFiles pre_reset_probe");
        let pre_reset = position(upgrade, "veritas-service.exe\" reset");
        assert!(stop < pre_probe && pre_probe < pre_reset);
        let pre = macro_body(INSTALLER_HOOKS, "NSIS_HOOK_PREINSTALL");
        for cmd in ["stop", "reset", "uninstall"] {
            let needle = format!("veritas-service.exe\" {cmd}");
            assert!(!pre.contains(&needle), "PREINSTALL must not run {cmd}");
        }
    }

    #[test]
    fn reinstall_waits_for_the_window_to_exit_before_the_running_app_check() {
        // Tauri's CheckIfAppIsRunning runs immediately after PREINSTALL.
        // The hook must kill the window and wait until it is gone, or
        // Restart Manager still lists the exiting PID and the installer
        // aborts with "Failed to kill VeritasVPN".
        let stop_helper = macro_body(INSTALLER_HOOKS, "StopDesktopAndHelper");
        assert!(
            stop_helper.contains("VeritasCloseImage \"veritasvpn-desktop.exe\""),
            "StopDesktopAndHelper closes the window through VeritasCloseImage"
        );
        let close = macro_body(INSTALLER_HOOKS, "VeritasCloseImage");
        let kill = position(close, "taskkill /F /IM ${image}");
        let wait = position(close, "WaitUntilImageGone \"${image}\"");
        assert!(kill < wait, "must wait after taskkill, not before");
        // Wait-Process reports failure when the process is already gone, which
        // is the normal case just after a forced close. It made the hook log
        // proc_wait=timeout when nothing had timed out. The task list is the
        // only wait, and a timeout means the image was still listed.
        let code: String = INSTALLER_HOOKS
            .lines()
            .filter(|line| !line.trim_start().starts_with(';'))
            .collect::<Vec<_>>()
            .join("\n")
            .to_lowercase();
        assert!(!code.contains("wait-process"), "no Wait-Process: a gone process is not a timeout");
        assert!(!code.contains("powershell"), "the close hook does not depend on PowerShell");
        let timeout = position(close, "StrCpy $R4 \"timeout\"");
        assert!(
            close[..timeout].trim_end().ends_with("${If} $R7 == 0"),
            "timeout is logged only when the image was still listed after the last try"
        );

        let wait_macro = macro_body(INSTALLER_HOOKS, "WaitUntilImageGone");
        assert!(wait_macro.contains("tasklist"), "wait must check that the process has exited");
        assert!(wait_macro.contains("Sleep"), "the wait must be bounded and retried");
        // 30 tries of 500 ms is 15s; an already-gone process leaves on the first check.
        assert!(wait_macro.contains("attempts"), "the loop is bounded");

        let pre = macro_body(INSTALLER_HOOKS, "NSIS_HOOK_PREINSTALL");
        assert!(pre.contains("StopDesktopAndHelper"), "PREINSTALL closes the window");
        let upgrade = macro_body(INSTALLER_HOOKS, "VeritasStopServiceForUpgrade");
        let reset = position(upgrade, "veritas-service.exe\" reset");
        let after = position(upgrade, "WaitUntilImageGone \"veritasvpn-desktop.exe\" desktop2");
        assert!(reset < after, "wait again after reset, in case of a brief restart");

        let uninstall = macro_body(INSTALLER_HOOKS, "NSIS_HOOK_PREUNINSTALL");
        assert!(uninstall.contains("StopDesktopAndHelper"), "uninstall has the same race");
    }

    #[test]
    fn service_stops_only_after_the_app_file_is_free_and_comes_back_on_failure() {
        // 0.2.104 stopped the service in PREINSTALL, then Tauri's Restart
        // Manager check aborted on a Windows service reading the app file,
        // and the VPN service stayed stopped.
        let template = INSTALLER_TEMPLATE;
        assert!(!template.contains("!insertmacro CheckIfAppIsRunning"));
        let section = &template[position(template, "Section Install")..];
        let check = position(section, "!insertmacro VeritasCheckAppFree");
        let stop = position(section, "!insertmacro VeritasStopServiceForUpgrade");
        let precopy = position(section, "!insertmacro VeritasPreCopyProbe");
        let copy = position(section, "!insertmacro VeritasRetryFile main");
        assert!(check < stop && stop < precopy && precopy < copy, "check, then stop, then copy");
        let failed = &template[position(template, "Function .onInstFailed")..];
        let failed = &failed[..position(failed, "FunctionEnd")];
        assert!(failed.contains("VeritasRestoreService"), "a failed install starts the service again");

        let upgrade = macro_body(INSTALLER_HOOKS, "VeritasStopServiceForUpgrade");
        let stop = position(upgrade, "veritas-service.exe\" stop");
        let probe = position(upgrade, "VeritasWaitFileFree \"$INSTDIR\\service\\veritas-service.exe\"");
        let restore = position(upgrade, "VeritasRestoreService");
        let again = position(upgrade, "VeritasProbeCriticalFiles pre_reset_probe");
        let reset = position(upgrade, "veritas-service.exe\" reset");
        assert!(stop < probe && probe < restore && restore < again && again < reset);
        assert!(
            !upgrade.contains("StrCpy $VeritasFilesTouched 1"),
            "the stop must not mark files copied before a File instruction succeeds"
        );
        let retry = macro_body(INSTALLER_TEMPLATE, "VeritasRetryFile");
        assert!(retry.contains("SetOverwrite try"), "a locked file must not raise the stock dialog");
        assert!(retry.contains("IfErrors"));
        let copied = position(retry, "File \"");
        let touched = position(retry, "StrCpy $VeritasFilesTouched 1");
        assert!(copied < touched, "mark files copied only after a File succeeds");

        // Restore only a service that was running, and only before any file
        // was copied; after that the app's stopped-service card takes over.
        let restore = macro_body(INSTALLER_HOOKS, "VeritasRestoreService");
        assert!(restore.contains("${If} $VeritasFilesTouched != 1"));
        assert!(restore.contains("${AndIf} $VeritasSvcWasRunning == 1"));

        // Uninstall removes the service only after its own app file check.
        let unpre = macro_body(INSTALLER_HOOKS, "NSIS_HOOK_PREUNINSTALL");
        assert!(!unpre.contains("veritas-service.exe\" uninstall"));
        let unsection = &template[position(template, "Section Uninstall")..];
        let uncheck = position(unsection, "!insertmacro VeritasCheckUninstallFree");
        let unprobe = position(unsection, "!insertmacro VeritasPreDeleteProbe");
        let unremove = position(unsection, "!insertmacro VeritasRemoveService");
        let undelete = position(unsection, "!insertmacro VeritasRetryDelete");
        assert!(uncheck < unprobe && unprobe < unremove && unremove < undelete);
        let remove = macro_body(INSTALLER_HOOKS, "VeritasRemoveService");
        assert!(remove.contains("veritas-service.exe\" uninstall"));
    }

    #[test]
    fn the_close_prompt_is_for_the_normal_window_only() {
        let pre = macro_body(INSTALLER_HOOKS, "NSIS_HOOK_PREINSTALL");
        let prompt = position(pre, "MessageBox MB_OKCANCEL");
        let close = position(pre, "!insertmacro StopDesktopAndHelper");
        assert!(prompt < close, "ask before closing anything");
        let guard = &pre[..prompt];
        for needle in ["${IfNot} ${Silent}", "${AndIf} $PassiveMode != 1", "${AndIf} $UpdateMode != 1"] {
            assert!(guard.contains(needle), "{needle}");
        }
        let line = &pre[prompt..];
        let line = &line[..line.find('\n').unwrap_or(line.len())];
        assert!(!line.replace("$\\n", "").chars().any(|c| c.is_ascii_digit()), "no codes in {line}");
    }

    #[test]
    fn ensure_running_does_not_touch_the_session_or_the_lock() {
        let src = include_str!("svc.rs");
        let start = src.find("pub fn ensure_running").expect("ensure_running");
        let rest = &src[start..];
        let end = rest.find("\nfn query_start_type").expect("helper follows ensure_running");
        let body = &rest[..end];
        assert!(body.contains("set_recovery"), "recovery actions are re-applied");
        assert!(body.contains("SERVICE_AUTO_START"), "a disabled service is set back to automatic");
        for word in ["release_lock", "forget_saved", "session.bin", "reset_offline"] {
            assert!(!body.contains(word), "{word} must stay out of ensure_running");
        }
    }
}
