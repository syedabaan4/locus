use base64::Engine;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use windows::core::PCWSTR;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

static ICON_MEM_CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();

fn mem_cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    ICON_MEM_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_file_path(cache_dir: &Path, exe_name: &str) -> PathBuf {
    let safe: String = exe_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
        .collect();
    cache_dir.join(format!("{safe}.png"))
}

pub fn lookup_cached_icon_uri(exe_name: &str, cache_dir: &Path) -> Option<String> {
    let key = exe_name.trim().to_lowercase();
    if key.is_empty() {
        return None;
    }
    if let Ok(guard) = mem_cache().lock() {
        if let Some(cached) = guard.get(&key) {
            return cached.clone();
        }
    }

    let path = cache_file_path(cache_dir, &key);
    if path.exists() {
        if let Ok(bytes) = std::fs::read(&path) {
            let uri = format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            );
            if let Ok(mut guard) = mem_cache().lock() {
                guard.insert(key, Some(uri.clone()));
            }
            return Some(uri);
        }
    }

    None
}

pub fn ensure_exe_icon_cached(exe_name: &str, exe_full_path: &str, cache_dir: &Path) -> Option<String> {
    let key = exe_name.trim().to_lowercase();
    if let Some(uri) = lookup_cached_icon_uri(&key, cache_dir) {
        return Some(uri);
    }
    if exe_full_path.is_empty() {
        return None;
    }

    let png_bytes = extract_icon_png(exe_full_path)?;
    let _ = std::fs::create_dir_all(cache_dir);
    let path = cache_file_path(cache_dir, &key);
    let _ = std::fs::write(&path, &png_bytes);

    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png_bytes)
    );
    if let Ok(mut guard) = mem_cache().lock() {
        guard.insert(key, Some(uri.clone()));
    }
    Some(uri)
}

fn extract_icon_png(exe_path: &str) -> Option<Vec<u8>> {
    let wide: Vec<u16> = exe_path.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let mut sfi = SHFILEINFOW::default();
        let res = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut sfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if res == 0 || sfi.hIcon.is_invalid() {
            return None;
        }
        let hicon = sfi.hIcon;

        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            let _ = DestroyIcon(hicon);
            return None;
        }

        let bmp_handle = if !icon_info.hbmColor.is_invalid() {
            icon_info.hbmColor
        } else {
            icon_info.hbmMask
        };

        let mut bmp = BITMAP::default();
        let got_obj = GetObjectW(
            bmp_handle,
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bmp as *mut _ as *mut std::ffi::c_void),
        );
        if got_obj == 0 || bmp.bmWidth <= 0 || bmp.bmHeight <= 0 {
            if !icon_info.hbmColor.is_invalid() {
                let _ = DeleteObject(icon_info.hbmColor);
            }
            if !icon_info.hbmMask.is_invalid() {
                let _ = DeleteObject(icon_info.hbmMask);
            }
            let _ = DestroyIcon(hicon);
            return None;
        }

        let w = bmp.bmWidth as usize;
        let h = bmp.bmHeight as usize;
        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w as i32,
                biHeight: -(h as i32), // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut pixels = vec![0u8; w * h * 4];
        let hdc = CreateCompatibleDC(None);
        let scanlines = GetDIBits(
            hdc,
            bmp_handle,
            0,
            h as u32,
            Some(pixels.as_mut_ptr() as *mut std::ffi::c_void),
            &mut bi,
            DIB_RGB_COLORS,
        );
        let _ = DeleteDC(hdc);

        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(icon_info.hbmColor);
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(icon_info.hbmMask);
        }
        let _ = DestroyIcon(hicon);

        if scanlines == 0 {
            return None;
        }

        let mut has_nonzero_alpha = false;
        for chunk in pixels.chunks_exact_mut(4) {
            chunk.swap(0, 2); // BGRA -> RGBA
            if chunk[3] != 0 {
                has_nonzero_alpha = true;
            }
        }
        if !has_nonzero_alpha {
            for chunk in pixels.chunks_exact_mut(4) {
                if chunk[0] != 0 || chunk[1] != 0 || chunk[2] != 0 {
                    chunk[3] = 255;
                }
            }
        }

        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, w as u32, h as u32);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().ok()?;
            writer.write_image_data(&pixels).ok()?;
        }
        Some(out)
    }
}
