//! Windows service health. The window reads the service manager itself and
//! combines that with one pipe hello. A standard user can query status and
//! start type on the default service DACL. If that read is refused, this
//! does not invent a stopped warning.
//!
//! A clean stop reports exit code 0 and is `stopped`. Windows restarts the
//! service only after a crash, which it records as a process abort, so that
//! case is `starting` and the window's grace covers the recovery delays.

#![cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceHealth {
    Ok,
    Starting,
    Stopped,
    Disabled,
    Missing,
    Denied,
    Unresponsive,
}

impl ServiceHealth {
    pub fn label(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Starting => "starting",
            Self::Stopped => "stopped",
            Self::Disabled => "disabled",
            Self::Missing => "missing",
            Self::Denied => "denied",
            Self::Unresponsive => "unresponsive",
        }
    }

    pub fn marker(self) -> &'static str {
        match self {
            Self::Ok => "SERVICE_OK",
            Self::Starting => "SERVICE_STARTING",
            Self::Stopped => "SERVICE_STOPPED",
            Self::Disabled => "SERVICE_DISABLED",
            Self::Missing => "SERVICE_MISSING",
            Self::Denied => "SERVICE_DENIED",
            Self::Unresponsive => "SERVICE_UNRESPONSIVE",
        }
    }
}

/// What the service manager said. `Unreadable` means this user could not
/// query it, which is not the same as the service being stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScmView {
    Unreadable,
    Missing,
    Present {
        running: bool,
        start_pending: bool,
        stop_pending: bool,
        paused: bool,
        stopped: bool,
        disabled: bool,
        /// The process was killed. Recovery will start it again.
        abrupt_stop: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipeView {
    Ok,
    Denied,
    Unavailable,
}

pub fn classify(scm: ScmView, pipe: PipeView) -> ServiceHealth {
    if pipe == PipeView::Ok {
        return ServiceHealth::Ok;
    }
    if pipe == PipeView::Denied {
        return ServiceHealth::Denied;
    }
    match scm {
        ScmView::Unreadable => ServiceHealth::Ok,
        ScmView::Missing => ServiceHealth::Missing,
        ScmView::Present {
            running,
            start_pending,
            stop_pending,
            paused,
            stopped,
            disabled,
            abrupt_stop,
        } => {
            if start_pending || stop_pending {
                ServiceHealth::Starting
            } else if running || paused {
                ServiceHealth::Unresponsive
            } else if disabled {
                ServiceHealth::Disabled
            } else if stopped && abrupt_stop {
                ServiceHealth::Starting
            } else if stopped {
                ServiceHealth::Stopped
            } else {
                ServiceHealth::Unresponsive
            }
        }
    }
}

/// The tray's middle item. After Protected, while the service is down, it is
/// Connect (it only points at the card). Otherwise it follows the connection.
pub fn tray_toggle_label(connected: bool, service_hold: bool) -> &'static str {
    if connected && !service_hold {
        "Disconnect"
    } else {
        "Connect"
    }
}

/// The only arguments the app may pass to the installed service binary.
pub fn allowed_elevation_arg(arg: &str) -> bool {
    arg == "ensure-running" || arg == "repair"
}

/// Image path from the service manager, never from the window.
/// Only an absolute path whose file name is the service binary is accepted.
pub fn service_binary_from_image(image: &str) -> Option<String> {
    let image = image.trim().trim_matches('\0');
    if image.is_empty() {
        return None;
    }
    let path = if let Some(rest) = image.strip_prefix('"') {
        let end = rest.find('"')?;
        rest[..end].trim()
    } else {
        image.split_whitespace().next()?.trim()
    };
    if path.is_empty() || path.contains('\0') {
        return None;
    }
    let absolute = path.starts_with(r"\\")
        || (path.len() >= 3
            && path.as_bytes()[1] == b':'
            && (path.as_bytes()[2] == b'\\' || path.as_bytes()[2] == b'/'));
    if !absolute {
        return None;
    }
    let mut name = "";
    for part in path.split(['\\', '/']) {
        if part.is_empty() {
            continue;
        }
        if part == ".." {
            return None;
        }
        name = part;
    }
    if !name.eq_ignore_ascii_case("veritas-service.exe") {
        return None;
    }
    Some(path.to_string())
}

#[cfg(target_os = "windows")]
pub fn probe_label() -> String {
    probe().label().to_string()
}

#[cfg(target_os = "windows")]
pub fn write_marker() -> i32 {
    let text = probe().marker();
    let _ = std::fs::write(
        std::env::temp_dir().join("veritasvpn-service-health.txt"),
        text,
    );
    println!("{text}");
    0
}

/// `ok`, `declined` (the user dismissed the UAC prompt), or `failed`.
#[cfg(target_os = "windows")]
pub fn elevate(argument: &str) -> String {
    if !allowed_elevation_arg(argument) {
        return "failed".to_string();
    }
    let Some(path) = installed_service_binary() else {
        return "failed".to_string();
    };
    elevate_path(&path, argument)
}

#[cfg(target_os = "windows")]
fn probe() -> ServiceHealth {
    classify(read_scm(), read_pipe())
}

#[cfg(target_os = "windows")]
fn read_pipe() -> PipeView {
    match crate::win_pipe::health_probe() {
        "ok" => PipeView::Ok,
        "denied" => PipeView::Denied,
        _ => PipeView::Unavailable,
    }
}

#[cfg(target_os = "windows")]
fn read_scm() -> ScmView {
    use std::ptr;

    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_ACCESS_DENIED, ERROR_PROCESS_ABORTED, ERROR_SERVICE_DOES_NOT_EXIST,
    };
    use windows_sys::Win32::System::Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT,
        SERVICE_CONTINUE_PENDING, SERVICE_DISABLED, SERVICE_PAUSED, SERVICE_PAUSE_PENDING,
        SERVICE_QUERY_CONFIG, SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_START_PENDING,
        SERVICE_STATUS, SERVICE_STOPPED, SERVICE_STOP_PENDING,
    };

    const NAME: &str = "VeritasVPN";

    unsafe {
        let scm = OpenSCManagerW(ptr::null(), ptr::null(), SC_MANAGER_CONNECT);
        if scm.is_null() {
            return ScmView::Unreadable;
        }
        let name = wide(NAME);
        let mut service = OpenServiceW(
            scm,
            name.as_ptr(),
            SERVICE_QUERY_STATUS | SERVICE_QUERY_CONFIG,
        );
        let mut can_read_config = !service.is_null();
        if service.is_null() {
            let err = GetLastError();
            if err == ERROR_SERVICE_DOES_NOT_EXIST {
                CloseServiceHandle(scm);
                return ScmView::Missing;
            }
            if err == ERROR_ACCESS_DENIED {
                service = OpenServiceW(scm, name.as_ptr(), SERVICE_QUERY_STATUS);
                can_read_config = false;
            }
            if service.is_null() {
                CloseServiceHandle(scm);
                return ScmView::Unreadable;
            }
        }
        let mut status = std::mem::zeroed::<SERVICE_STATUS>();
        if QueryServiceStatus(service, &mut status) == 0 {
            CloseServiceHandle(service);
            CloseServiceHandle(scm);
            return ScmView::Unreadable;
        }
        let mut disabled = false;
        if can_read_config {
            if let Some(start_type) = start_type_of(service) {
                disabled = start_type == SERVICE_DISABLED;
            }
        }
        CloseServiceHandle(service);
        CloseServiceHandle(scm);
        let state = status.dwCurrentState;
        ScmView::Present {
            running: state == SERVICE_RUNNING,
            start_pending: state == SERVICE_START_PENDING || state == SERVICE_CONTINUE_PENDING,
            stop_pending: state == SERVICE_STOP_PENDING || state == SERVICE_PAUSE_PENDING,
            paused: state == SERVICE_PAUSED,
            stopped: state == SERVICE_STOPPED,
            disabled,
            abrupt_stop: state == SERVICE_STOPPED
                && status.dwWin32ExitCode == ERROR_PROCESS_ABORTED,
        }
    }
}

#[cfg(target_os = "windows")]
fn start_type_of(service: windows_sys::Win32::System::Services::SC_HANDLE) -> Option<u32> {
    use std::ptr;

    use windows_sys::Win32::System::Services::{QueryServiceConfigW, QUERY_SERVICE_CONFIGW};

    unsafe {
        let mut needed = 0u32;
        QueryServiceConfigW(service, ptr::null_mut(), 0, &mut needed);
        if needed < std::mem::size_of::<QUERY_SERVICE_CONFIGW>() as u32 {
            return None;
        }
        let mut buf = vec![0u64; (needed as usize / 8) + 2];
        let bytes = (buf.len() * std::mem::size_of::<u64>()) as u32;
        if QueryServiceConfigW(service, buf.as_mut_ptr().cast(), bytes, &mut needed) == 0 {
            return None;
        }
        let config = &*buf.as_ptr().cast::<QUERY_SERVICE_CONFIGW>();
        Some(config.dwStartType)
    }
}

#[cfg(target_os = "windows")]
fn installed_service_binary() -> Option<String> {
    use std::ptr;

    use windows_sys::Win32::System::Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceConfigW,
        QUERY_SERVICE_CONFIGW, SC_MANAGER_CONNECT, SERVICE_QUERY_CONFIG,
    };

    const NAME: &str = "VeritasVPN";

    unsafe {
        let scm = OpenSCManagerW(ptr::null(), ptr::null(), SC_MANAGER_CONNECT);
        if scm.is_null() {
            return None;
        }
        let name = wide(NAME);
        let service = OpenServiceW(scm, name.as_ptr(), SERVICE_QUERY_CONFIG);
        if service.is_null() {
            CloseServiceHandle(scm);
            return None;
        }
        let mut needed = 0u32;
        QueryServiceConfigW(service, ptr::null_mut(), 0, &mut needed);
        if needed < std::mem::size_of::<QUERY_SERVICE_CONFIGW>() as u32 {
            CloseServiceHandle(service);
            CloseServiceHandle(scm);
            return None;
        }
        let mut buf = vec![0u64; (needed as usize / 8) + 2];
        let bytes = (buf.len() * std::mem::size_of::<u64>()) as u32;
        let ok = QueryServiceConfigW(service, buf.as_mut_ptr().cast(), bytes, &mut needed);
        let image = if ok == 0 {
            None
        } else {
            let config = &*buf.as_ptr().cast::<QUERY_SERVICE_CONFIGW>();
            Some(wide_ptr_to_string(config.lpBinaryPathName))
        };
        CloseServiceHandle(service);
        CloseServiceHandle(scm);
        service_binary_from_image(&image?)
    }
}

#[cfg(target_os = "windows")]
fn elevate_path(path: &str, argument: &str) -> String {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_CANCELLED,
    };
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };

    let verb = wide("runas");
    let file = wide(path);
    let params = wide(argument);
    let mut info = SHELLEXECUTEINFOW::default();
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = params.as_ptr();
    info.nShow = 0;
    let launched = unsafe { ShellExecuteExW(&mut info) };
    if launched == 0 {
        let err = unsafe { GetLastError() };
        if err == ERROR_CANCELLED || err == ERROR_ACCESS_DENIED {
            return "declined".to_string();
        }
        return "failed".to_string();
    }
    if info.hProcess.is_null() {
        return "failed".to_string();
    }
    // ensure-running waits up to 20s. Leave room for the prompt and the start.
    let wait = unsafe { WaitForSingleObject(info.hProcess, 45_000) };
    let mut code = 1u32;
    if wait == 0 {
        unsafe { GetExitCodeProcess(info.hProcess, &mut code) };
    }
    unsafe { CloseHandle(info.hProcess) };
    if wait == 0 && code == 0 {
        "ok".to_string()
    } else {
        "failed".to_string()
    }
}

#[cfg(target_os = "windows")]
fn wide(value: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(target_os = "windows")]
fn wide_ptr_to_string(ptr: windows_sys::core::PWSTR) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0usize;
    unsafe {
        while *ptr.add(len) != 0 {
            len += 1;
            if len > 32_768 {
                break;
            }
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(
        running: bool,
        start_pending: bool,
        stop_pending: bool,
        paused: bool,
        stopped: bool,
        disabled: bool,
        abrupt_stop: bool,
    ) -> ScmView {
        ScmView::Present {
            running,
            start_pending,
            stop_pending,
            paused,
            stopped,
            disabled,
            abrupt_stop,
        }
    }

    #[test]
    fn pipe_ok_wins() {
        assert_eq!(
            classify(
                view(true, false, false, false, false, false, false),
                PipeView::Ok
            ),
            ServiceHealth::Ok
        );
        assert_eq!(classify(ScmView::Missing, PipeView::Ok), ServiceHealth::Ok);
        assert_eq!(
            classify(ScmView::Unreadable, PipeView::Ok),
            ServiceHealth::Ok
        );
    }

    #[test]
    fn pipe_denied_is_the_other_windows_account() {
        assert_eq!(
            classify(
                view(false, false, false, false, true, false, false),
                PipeView::Denied
            ),
            ServiceHealth::Denied
        );
        assert_eq!(
            classify(ScmView::Missing, PipeView::Denied),
            ServiceHealth::Denied
        );
        assert_eq!(
            classify(ScmView::Unreadable, PipeView::Denied),
            ServiceHealth::Denied
        );
    }

    #[test]
    fn unreadable_service_manager_does_not_warn() {
        assert_eq!(
            classify(ScmView::Unreadable, PipeView::Unavailable),
            ServiceHealth::Ok
        );
    }

    #[test]
    fn missing_service() {
        assert_eq!(
            classify(ScmView::Missing, PipeView::Unavailable),
            ServiceHealth::Missing
        );
    }

    #[test]
    fn clean_stop_disabled_and_transitions() {
        assert_eq!(
            classify(
                view(false, false, false, false, true, false, false),
                PipeView::Unavailable
            ),
            ServiceHealth::Stopped
        );
        assert_eq!(
            classify(
                view(false, false, false, false, true, true, false),
                PipeView::Unavailable
            ),
            ServiceHealth::Disabled
        );
        assert_eq!(
            classify(
                view(false, true, false, false, false, false, false),
                PipeView::Unavailable
            ),
            ServiceHealth::Starting
        );
        assert_eq!(
            classify(
                view(false, false, true, false, false, false, false),
                PipeView::Unavailable
            ),
            ServiceHealth::Starting
        );
        assert_eq!(
            classify(
                view(true, false, false, false, false, false, false),
                PipeView::Unavailable
            ),
            ServiceHealth::Unresponsive
        );
        assert_eq!(
            classify(
                view(false, false, false, true, false, false, false),
                PipeView::Unavailable
            ),
            ServiceHealth::Unresponsive
        );
    }

    #[test]
    fn a_killed_process_is_starting_so_recovery_can_finish() {
        assert_eq!(
            classify(
                view(false, false, false, false, true, false, true),
                PipeView::Unavailable
            ),
            ServiceHealth::Starting
        );
        assert_eq!(
            classify(
                view(false, false, false, false, true, true, true),
                PipeView::Unavailable
            ),
            ServiceHealth::Disabled
        );
    }

    #[test]
    fn elevation_arguments_are_fixed() {
        assert!(allowed_elevation_arg("ensure-running"));
        assert!(allowed_elevation_arg("repair"));
        assert!(!allowed_elevation_arg("reset"));
        assert!(!allowed_elevation_arg("uninstall"));
        assert!(!allowed_elevation_arg("ensure-running repair"));
        assert!(!allowed_elevation_arg(""));
    }

    #[test]
    fn service_binary_path_comes_from_the_image_path_only() {
        let installed = r#""C:\Program Files\VeritasVPN\service\veritas-service.exe" run"#;
        assert_eq!(
            service_binary_from_image(installed).as_deref(),
            Some(r"C:\Program Files\VeritasVPN\service\veritas-service.exe")
        );
        assert_eq!(
            service_binary_from_image(r"C:\VeritasVPN\veritas-service.exe run").as_deref(),
            Some(r"C:\VeritasVPN\veritas-service.exe")
        );
        assert_eq!(
            service_binary_from_image(r"\\?\C:\VeritasVPN\veritas-service.exe").as_deref(),
            Some(r"\\?\C:\VeritasVPN\veritas-service.exe")
        );
        assert!(service_binary_from_image("veritas-service.exe").is_none());
        assert!(service_binary_from_image(r"C:\Windows\System32\cmd.exe").is_none());
        assert!(
            service_binary_from_image(r"C:\VeritasVPN\veritas-service.exe\..\cmd.exe").is_none()
        );
        assert!(service_binary_from_image("").is_none());
        assert!(service_binary_from_image(r"C:veritas-service.exe").is_none());
    }

    #[test]
    fn tray_item_is_connect_while_the_service_is_down_after_protected() {
        assert_eq!(tray_toggle_label(false, false), "Connect");
        assert_eq!(tray_toggle_label(true, false), "Disconnect");
        assert_eq!(tray_toggle_label(true, true), "Connect");
        assert_eq!(tray_toggle_label(false, true), "Connect");
    }

    #[test]
    fn labels_are_the_words_the_window_matches() {
        assert_eq!(ServiceHealth::Stopped.label(), "stopped");
        assert_eq!(ServiceHealth::Stopped.marker(), "SERVICE_STOPPED");
        assert_eq!(ServiceHealth::Missing.marker(), "SERVICE_MISSING");
        for health in [
            ServiceHealth::Ok,
            ServiceHealth::Starting,
            ServiceHealth::Stopped,
            ServiceHealth::Disabled,
            ServiceHealth::Missing,
            ServiceHealth::Denied,
            ServiceHealth::Unresponsive,
        ] {
            assert!(!health.label().contains(' '));
            assert!(!health.marker().chars().any(|c| c.is_ascii_digit()));
        }
    }
}
