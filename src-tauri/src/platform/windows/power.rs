use std::sync::mpsc::Sender;
use windows::core::w;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::RemoteDesktop::{
    WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
};
use windows::Win32::System::Power::{SetThreadExecutionState, ES_SYSTEM_REQUIRED};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    TranslateMessage, MSG, PBT_APMRESUMEAUTOMATIC, PBT_APMSUSPEND, SPI_SETWORKAREA,
    WM_DISPLAYCHANGE, WM_DPICHANGED, WM_POWERBROADCAST, WM_SETTINGCHANGE, WNDCLASSW,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
};

const WM_WTSSESSION_CHANGE_ID: u32 = 0x02B1;
const WTS_SESSION_LOCK_ID: usize = 0x7;
const WTS_SESSION_UNLOCK_ID: usize = 0x8;

#[derive(Debug, Clone, Copy)]
pub enum PowerEvent {
    Suspended,
    Resumed,
    SessionLocked,
    SessionUnlocked,
    DisplayChanged,
}

static POWER_TX: std::sync::OnceLock<Sender<PowerEvent>> = std::sync::OnceLock::new();

pub fn unbiased_now_ms() -> u64 {
    unsafe {
        let mut ticks_100ns: u64 = 0;
        if QueryUnbiasedInterruptTime(&mut ticks_100ns).as_bool() {
            ticks_100ns / 10_000
        } else {
            GetTickCount() as u64
        }
    }
}

/// Restarts Windows' countdown to sleep. The screen can still turn off. Call it repeatedly for as
/// long as the computer should stay awake.
pub fn keep_awake() {
    unsafe {
        SetThreadExecutionState(ES_SYSTEM_REQUIRED);
    }
}

pub fn idle_time_ms() -> u64 {
    unsafe {
        let mut lii = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        if GetLastInputInfo(&mut lii).as_bool() {
            let now = GetTickCount();
            now.wrapping_sub(lii.dwTime) as u64
        } else {
            0
        }
    }
}

unsafe extern "system" fn power_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_POWERBROADCAST => {
            let wp = wparam.0 as u32;
            if wp == PBT_APMSUSPEND {
                if let Some(tx) = POWER_TX.get() {
                    let _ = tx.send(PowerEvent::Suspended);
                }
            } else if wp == PBT_APMRESUMEAUTOMATIC {
                if let Some(tx) = POWER_TX.get() {
                    let _ = tx.send(PowerEvent::Resumed);
                }
            }
        }
        WM_WTSSESSION_CHANGE_ID => {
            if wparam.0 == WTS_SESSION_LOCK_ID {
                if let Some(tx) = POWER_TX.get() {
                    let _ = tx.send(PowerEvent::SessionLocked);
                }
            } else if wparam.0 == WTS_SESSION_UNLOCK_ID {
                if let Some(tx) = POWER_TX.get() {
                    let _ = tx.send(PowerEvent::SessionUnlocked);
                }
            }
        }
        WM_DISPLAYCHANGE | WM_DPICHANGED => {
            if let Some(tx) = POWER_TX.get() {
                let _ = tx.send(PowerEvent::DisplayChanged);
            }
        }
        WM_SETTINGCHANGE => {
            if wparam.0 as u32 == SPI_SETWORKAREA.0 {
                if let Some(tx) = POWER_TX.get() {
                    let _ = tx.send(PowerEvent::DisplayChanged);
                }
            }
        }
        _ => {}
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

pub fn spawn_power_monitor(tx: Sender<PowerEvent>) {
    let _ = POWER_TX.set(tx);
    let _ = std::thread::Builder::new()
        .name("locus-power-monitor".to_string())
        .spawn(|| unsafe {
            let hinstance = GetModuleHandleW(None).unwrap_or_default();
            let class_name = w!("LocusPowerMonitorWindow");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(power_wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: class_name,
                ..Default::default()
            };
            RegisterClassW(&wc);

            // Must be a hidden top-level window (NOT HWND_MESSAGE) so Windows delivers broadcast
            // messages such as WM_DISPLAYCHANGE and WM_SETTINGCHANGE (SPI_SETWORKAREA).
            if let Ok(hwnd) = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                class_name,
                w!("LocusPower"),
                WS_POPUP,
                0,
                0,
                0,
                0,
                None,
                None,
                HINSTANCE::from(hinstance),
                None,
            ) {
                let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let _ = WTSUnRegisterSessionNotification(hwnd);
            }
        });
}
