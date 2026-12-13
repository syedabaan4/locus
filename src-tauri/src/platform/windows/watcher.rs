use std::path::PathBuf;
use std::sync::mpsc::Sender;
use std::sync::OnceLock;
use windows::core::PWSTR;
use windows::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, EnumChildWindows, GetForegroundWindow, GetMessageW, GetWindowTextLengthW,
    GetWindowTextW, GetWindowThreadProcessId, TranslateMessage, CHILDID_SELF,
    EVENT_OBJECT_NAMECHANGE, EVENT_SYSTEM_FOREGROUND, MSG, OBJID_WINDOW, WINEVENT_OUTOFCONTEXT,
};

#[derive(Debug, Clone)]
pub struct ForegroundChange {
    pub hwnd: isize,
    pub app_exe: String,
    pub exe_path: String,
    pub title: String,
}

static WATCHER_TX: OnceLock<Sender<ForegroundChange>> = OnceLock::new();

struct ChildSearch {
    host_pid: u32,
    found_pid: Option<u32>,
}

unsafe extern "system" fn enum_child_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam.0 as *mut ChildSearch);
    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid != 0 && pid != ctx.host_pid {
        ctx.found_pid = Some(pid);
        return BOOL(0);
    }
    BOOL(1)
}

fn process_image_path(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut size,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if ok && size > 0 {
            Some(String::from_utf16_lossy(&buf[..size as usize]))
        } else {
            None
        }
    }
}

fn window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = GetWindowTextW(hwnd, &mut buf);
        if copied > 0 {
            String::from_utf16_lossy(&buf[..copied as usize])
        } else {
            String::new()
        }
    }
}

/// Helium (imputnet/helium-windows) ships its Chromium binary as `chrome.exe` inside a
/// `Helium` directory (e.g. `%LOCALAPPDATA%\imput\Helium\Application\chrome.exe`).
/// Normalize its logical exe name to `"helium.exe"` so it gets its own label, rules, and icon.
pub fn normalize_exe_name(exe_lower: &str, exe_path: &str) -> String {
    if exe_lower == "chrome.exe" {
        let in_helium_dir = exe_path
            .split(&['\\', '/'][..])
            .any(|seg| seg.eq_ignore_ascii_case("helium"));
        if in_helium_dir {
            return "helium.exe".to_string();
        }
    }
    exe_lower.to_string()
}

pub fn inspect_hwnd(hwnd: HWND) -> Option<ForegroundChange> {
    if hwnd.is_invalid() {
        return None;
    }
    unsafe {
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return None;
        }
        let mut exe_path = process_image_path(pid)?;
        let mut exe_name = PathBuf::from(&exe_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_lowercase();

        // Unwrap UWP apps hosted inside ApplicationFrameHost.exe
        if exe_name == "applicationframehost.exe" {
            let mut search = ChildSearch {
                host_pid: pid,
                found_pid: None,
            };
            let _ = EnumChildWindows(
                hwnd,
                Some(enum_child_proc),
                LPARAM(&mut search as *mut ChildSearch as isize),
            );
            if let Some(inner_pid) = search.found_pid {
                if let Some(inner_path) = process_image_path(inner_pid) {
                    exe_path = inner_path;
                    exe_name = PathBuf::from(&exe_path)
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or_default()
                        .to_lowercase();
                }
            }
        }

        exe_name = normalize_exe_name(&exe_name, &exe_path);

        if exe_name.is_empty() {
            return None;
        }

        let title = window_title(hwnd);
        Some(ForegroundChange {
            hwnd: hwnd.0 as isize,
            app_exe: exe_name,
            exe_path,
            title,
        })
    }
}

pub fn inspect_foreground() -> Option<ForegroundChange> {
    unsafe { inspect_hwnd(GetForegroundWindow()) }
}

unsafe extern "system" fn win_event_proc(
    _hook: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    id_object: i32,
    id_child: i32,
    _id_event_thread: u32,
    _dwms_event_time: u32,
) {
    if event == EVENT_OBJECT_NAMECHANGE {
        if id_object != OBJID_WINDOW.0 || id_child != CHILDID_SELF as i32 {
            return;
        }
        if hwnd.is_invalid() || hwnd != GetForegroundWindow() {
            return;
        }
    }
    if let Some(change) = inspect_hwnd(hwnd) {
        if let Some(tx) = WATCHER_TX.get() {
            let _ = tx.send(change);
        }
    }
}

pub fn spawn_foreground_watcher(tx: Sender<ForegroundChange>) {
    let _ = WATCHER_TX.set(tx.clone());
    let _ = std::thread::Builder::new()
        .name("locus-foreground-watcher".to_string())
        .spawn(move || unsafe {
            let fg = GetForegroundWindow();
            if let Some(initial) = inspect_hwnd(fg) {
                let _ = tx.send(initial);
            }
            let _fg_hook = SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                None,
                Some(win_event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );
            let _name_hook = SetWinEventHook(
                EVENT_OBJECT_NAMECHANGE,
                EVENT_OBJECT_NAMECHANGE,
                None,
                Some(win_event_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
}
