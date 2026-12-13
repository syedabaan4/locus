use std::collections::VecDeque;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker,
    IUIAutomationValuePattern, UIA_ComboBoxControlTypeId, UIA_CustomControlTypeId,
    UIA_EditControlTypeId, UIA_GroupControlTypeId, UIA_HeaderControlTypeId,
    UIA_PaneControlTypeId, UIA_TitleBarControlTypeId, UIA_ToolBarControlTypeId,
    UIA_ValuePatternId, UIA_WindowControlTypeId,
};

const MAX_BFS_DEPTH: u8 = 14;
const MAX_BFS_NODES: usize = 400;

pub fn is_browser_exe(exe_lower: &str) -> bool {
    matches!(
        exe_lower,
        "brave.exe"
            | "chrome.exe"
            | "msedge.exe"
            | "firefox.exe"
            | "arc.exe"
            | "helium.exe"
            | "opera.exe"
            | "opera_gx.exe"
            | "vivaldi.exe"
            | "zen.exe"
            | "floorp.exe"
            | "waterfox.exe"
            | "librewolf.exe"
            | "chromium.exe"
            | "thorium.exe"
            | "comet.exe"
            | "dia.exe"
            | "yandex.exe"
    )
}

/// Extracts only the normalized hostname/domain from a browser address bar string.
/// Returns `None` for empty strings, search queries (containing whitespace), internal
/// browser schemes (`brave://`, `chrome://`, `about:`, etc.), or non-host tokens.
pub fn extract_host_from_url_bar(raw: &str) -> Option<String> {
    let mut s = raw.trim();
    if s.is_empty() || s.chars().any(char::is_whitespace) {
        return None;
    }

    let lower = s.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("view-source:") {
        let offset = s.len() - rest.len();
        s = &s[offset..];
    }

    let lower = s.to_ascii_lowercase();
    for blocked in [
        "brave://",
        "chrome://",
        "edge://",
        "opera://",
        "vivaldi://",
        "about:",
        "file://",
        "chrome-extension://",
        "moz-extension://",
        "extension://",
        "data:",
        "javascript:",
        "blob:",
        "mailto:",
    ] {
        if lower.starts_with(blocked) {
            return None;
        }
    }

    if let Some(idx) = s.find("://") {
        let scheme = &s[..idx];
        if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
            return None;
        }
        s = &s[idx + 3..];
    }

    // Take authority before path, query, or fragment
    let authority = s.split(&['/', '?', '#'][..]).next().unwrap_or("");
    if authority.is_empty() {
        return None;
    }

    // Strip optional userinfo@
    let host_port = authority.rsplit('@').next().unwrap_or("");
    if host_port.is_empty() {
        return None;
    }

    // Strip optional :port (handling bracketed IPv6 if ever encountered)
    let host = if host_port.starts_with('[') {
        host_port
            .strip_prefix('[')
            .and_then(|rest| rest.split(']').next())
            .unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };

    let host = host.trim_end_matches('.').to_lowercase();
    if host.is_empty() {
        return None;
    }
    if host == "localhost" {
        return Some(host);
    }

    if !host.contains('.') {
        return None;
    }

    let mut has_alnum = false;
    for label in host.split('.') {
        if label.is_empty() {
            return None;
        }
        for ch in label.chars() {
            if ch.is_alphanumeric() {
                has_alnum = true;
            } else if ch != '-' && ch != '_' {
                return None;
            }
        }
    }

    if !has_alnum {
        return None;
    }

    Some(host)
}

fn is_likely_address_bar(
    name: &str,
    automation_id: &str,
    accelerator_key: &str,
    access_key: &str,
) -> bool {
    let id = automation_id.to_ascii_lowercase();
    if id.contains("urlbar") || id.contains("address") || id.contains("omnibox") {
        return true;
    }
    let n = name.to_ascii_lowercase();
    if n.contains("address") || n.contains("url") || n.contains("omnibox") || n.contains("location")
    {
        return true;
    }
    let acc = accelerator_key.to_ascii_lowercase();
    let key = access_key.to_ascii_lowercase();
    acc.contains("ctrl+l")
        || acc.contains("alt+d")
        || key.contains("ctrl+l")
        || key.contains("alt+d")
}

/// Reads the active tab's hostname from supported Windows browsers using UI Automation.
/// Must be created and used on a single dedicated background thread (not the UI thread).
pub struct BrowserUrlReader {
    automation: Option<IUIAutomation>,
    walker: Option<IUIAutomationTreeWalker>,
}

impl BrowserUrlReader {
    pub fn new() -> Self {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let automation: Option<IUIAutomation> =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();
            let walker = automation
                .as_ref()
                .and_then(|a| a.ControlViewWalker().ok());
            Self { automation, walker }
        }
    }

    pub fn read_host(&self, hwnd: isize, exe_lower: &str) -> Option<String> {
        if hwnd == 0 || !is_browser_exe(exe_lower) {
            return None;
        }
        let automation = self.automation.as_ref()?;
        let walker = self.walker.as_ref()?;

        unsafe {
            let root = automation
                .ElementFromHandle(HWND(hwnd as *mut core::ffi::c_void))
                .ok()?;

            let mut queue: VecDeque<(IUIAutomationElement, u8)> = VecDeque::new();
            queue.push_back((root, 0));
            let mut visited: usize = 0;
            let mut fallback_host: Option<String> = None;

            while let Some((elem, depth)) = queue.pop_front() {
                if visited >= MAX_BFS_NODES {
                    break;
                }
                visited += 1;

                let ctrl_type = elem.CurrentControlType().ok();
                if let Some(ct) = ctrl_type {
                    if ct == UIA_EditControlTypeId {
                        if let Ok(vp) =
                            elem.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                        {
                            if let Ok(val) = vp.CurrentValue() {
                                if let Some(host) = extract_host_from_url_bar(&val.to_string()) {
                                    let name = elem
                                        .CurrentName()
                                        .map(|s| s.to_string())
                                        .unwrap_or_default();
                                    let auto_id = elem
                                        .CurrentAutomationId()
                                        .map(|s| s.to_string())
                                        .unwrap_or_default();
                                    let accel = elem
                                        .CurrentAcceleratorKey()
                                        .map(|s| s.to_string())
                                        .unwrap_or_default();
                                    let access = elem
                                        .CurrentAccessKey()
                                        .map(|s| s.to_string())
                                        .unwrap_or_default();

                                    if is_likely_address_bar(&name, &auto_id, &accel, &access) {
                                        return Some(host);
                                    }
                                    if fallback_host.is_none() {
                                        fallback_host = Some(host);
                                    }
                                }
                            }
                        }
                        continue;
                    }

                    // Only descend into browser chrome containers; never enter web Documents,
                    // tab strips, bookmark/extension buttons, menus, lists, or trees.
                    let is_chrome_container = ct == UIA_WindowControlTypeId
                        || ct == UIA_PaneControlTypeId
                        || ct == UIA_ToolBarControlTypeId
                        || ct == UIA_GroupControlTypeId
                        || ct == UIA_ComboBoxControlTypeId
                        || ct == UIA_CustomControlTypeId
                        || ct == UIA_TitleBarControlTypeId
                        || ct == UIA_HeaderControlTypeId;
                    if !is_chrome_container {
                        continue;
                    }
                }

                if depth < MAX_BFS_DEPTH {
                    if let Ok(mut child) = walker.GetFirstChildElement(&elem) {
                        loop {
                            let next = walker.GetNextSiblingElement(&child).ok();
                            queue.push_back((child, depth + 1));
                            if queue.len() + visited >= MAX_BFS_NODES * 2 {
                                break;
                            }
                            match next {
                                Some(n) => child = n,
                                None => break,
                            }
                        }
                    }
                }
            }

            fallback_host
        }
    }
}
