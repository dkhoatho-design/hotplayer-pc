//! Native Win32 System Tray Icon & Minimize-to-Tray Controller for AURELIA-Rust.exe
//! - Displays golden AURELIA Hi-Fi icon in Windows System Tray
//! - Automatically hides minimized AURELIA app window into System Tray (with balloon tip)
//! - Single/Double-click tray icon restores window to foreground
//! - Right-click menu: Mở AURELIA Hi-Fi / Mở trình duyệt / Thoát AURELIA (cleanly stops mpv!)

#![allow(non_snake_case, non_camel_case_types, dead_code)]

use crate::media_engine::MediaEngine;
use std::ffi::{c_void, OsStr};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::ptr;
use std::sync::{Mutex, OnceLock};

type HWND = *mut c_void;
type HINSTANCE = *mut c_void;
type HICON = *mut c_void;
type HMENU = *mut c_void;
type HCURSOR = *mut c_void;
type HBRUSH = *mut c_void;
type WPARAM = usize;
type LPARAM = isize;
type LRESULT = isize;
type BOOL = i32;

const WM_DESTROY: u32 = 0x0002;
const WM_CLOSE: u32 = 0x0010;
const WM_COMMAND: u32 = 0x0111;
const WM_TIMER: u32 = 0x0113;
const WM_LBUTTONUP: u32 = 0x0202;
const WM_LBUTTONDBLCLK: u32 = 0x0203;
const WM_RBUTTONUP: u32 = 0x0205;
const WM_USER: u32 = 0x0400;
const WM_TRAYICON: u32 = WM_USER + 42;
const WM_AURELIA_RESTORE: u32 = WM_USER + 43;
const WM_NCLBUTTONDOWN: u32 = 0x00A1;
const HTCAPTION: usize = 2;
const SPI_GETWORKAREA: u32 = 0x0030;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_SHOWWINDOW: u32 = 0x0040;
const HWND_TOPMOST: isize = -1;
const HWND_NOTOPMOST: isize = -2;
const DEFAULT_WIN_W: i32 = 1270;
const DEFAULT_WIN_H: i32 = 830;
const MINI_W: i32 = 430;
const MINI_H: i32 = 340;
const ERROR_ALREADY_EXISTS: u32 = 183;
const SINGLE_INSTANCE_MUTEX: &str = "Local\\AURELIA_HiFi_SingleInstance_Mutex";

const NIM_ADD: u32 = 0x0000_0000;
const NIM_MODIFY: u32 = 0x0000_0001;
const NIM_DELETE: u32 = 0x0000_0002;
const NIF_MESSAGE: u32 = 0x0000_0001;
const NIF_ICON: u32 = 0x0000_0002;
const NIF_TIP: u32 = 0x0000_0004;
const NIF_INFO: u32 = 0x0000_0010;
const NIIF_INFO: u32 = 0x0000_0001;

const SW_HIDE: i32 = 0;
const SW_SHOW: i32 = 5;
const SW_RESTORE: i32 = 9;

const MF_STRING: u32 = 0x0000_0000;
const MF_SEPARATOR: u32 = 0x0000_0800;
const TPM_RIGHTBUTTON: u32 = 0x0002;
const TPM_RETURNCMD: u32 = 0x0100;

const ID_MENU_OPEN: usize = 1001;
const ID_MENU_BROWSER: usize = 1002;
const ID_MENU_EXIT: usize = 1003;
const TIMER_WATCH_MIN: usize = 2001;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[repr(C)]
struct WNDCLASSW {
    style: u32,
    lpfnWndProc: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
    cbClsExtra: i32,
    cbWndExtra: i32,
    hInstance: HINSTANCE,
    hIcon: HICON,
    hCursor: HCURSOR,
    hbrBackground: HBRUSH,
    lpszMenuName: *const u16,
    lpszClassName: *const u16,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
struct MSG {
    hwnd: HWND,
    message: u32,
    wParam: WPARAM,
    lParam: LPARAM,
    time: u32,
    pt: POINT,
}

#[repr(C)]
struct GUID {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

#[repr(C)]
struct NOTIFYICONDATAW {
    cbSize: u32,
    hWnd: HWND,
    uID: u32,
    uFlags: u32,
    uCallbackMessage: u32,
    hIcon: HICON,
    szTip: [u16; 128],
    dwState: u32,
    dwStateMask: u32,
    szInfo: [u16; 256],
    uTimeoutOrVersion: u32,
    szInfoTitle: [u16; 64],
    dwInfoFlags: u32,
    guidItem: GUID,
    hBalloonIcon: HICON,
}

type EnumWindowsProc = unsafe extern "system" fn(HWND, LPARAM) -> BOOL;

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(lpModuleName: *const u16) -> HINSTANCE;
    fn CreateMutexW(lpMutexAttributes: *const c_void, bInitialOwner: BOOL, lpName: *const u16) -> *mut c_void;
    fn GetLastError() -> u32;
    fn CloseHandle(hObject: *mut c_void) -> BOOL;
}

#[link(name = "user32")]
extern "system" {
    fn FindWindowW(lpClassName: *const u16, lpWindowName: *const u16) -> HWND;
    fn RegisterClassW(lpWndClass: *const WNDCLASSW) -> u16;
    fn CreateWindowExW(
        dwExStyle: u32,
        lpClassName: *const u16,
        lpWindowName: *const u16,
        dwStyle: u32,
        x: i32,
        y: i32,
        nWidth: i32,
        nHeight: i32,
        hWndParent: HWND,
        hMenu: HMENU,
        hInstance: HINSTANCE,
        lpParam: *mut c_void,
    ) -> HWND;
    fn DefWindowProcW(hWnd: HWND, Msg: u32, wParam: WPARAM, lParam: LPARAM) -> LRESULT;
    fn GetMessageW(lpMsg: *mut MSG, hWnd: HWND, wMsgFilterMin: u32, wMsgFilterMax: u32) -> BOOL;
    fn TranslateMessage(lpMsg: *const MSG) -> BOOL;
    fn DispatchMessageW(lpMsg: *const MSG) -> LRESULT;
    fn PostQuitMessage(nExitCode: i32);
    fn PostMessageW(hWnd: HWND, Msg: u32, wParam: WPARAM, lParam: LPARAM) -> BOOL;
    fn SetTimer(hWnd: HWND, nIDEvent: usize, uElapse: u32, lpTimerFunc: *const c_void) -> usize;
    fn KillTimer(hWnd: HWND, uIDEvent: usize) -> BOOL;
    fn LoadIconW(hInstance: HINSTANCE, lpIconName: *const u16) -> HICON;
    fn CreatePopupMenu() -> HMENU;
    fn AppendMenuW(hMenu: HMENU, uFlags: u32, uIDNewItem: usize, lpNewItem: *const u16) -> BOOL;
    fn SetMenuDefaultItem(hMenu: HMENU, uItem: u32, fByPos: u32) -> BOOL;
    fn TrackPopupMenu(hMenu: HMENU, uFlags: u32, x: i32, y: i32, nReserved: i32, hWnd: HWND, prcRect: *const c_void) -> i32;
    fn DestroyMenu(hMenu: HMENU) -> BOOL;
    fn GetCursorPos(lpPoint: *mut POINT) -> BOOL;
    fn SetForegroundWindow(hWnd: HWND) -> BOOL;
    fn ShowWindow(hWnd: HWND, nCmdShow: i32) -> BOOL;
    fn IsWindow(hWnd: HWND) -> BOOL;
    fn IsWindowVisible(hWnd: HWND) -> BOOL;
    fn IsIconic(hWnd: HWND) -> BOOL;
    fn EnumWindows(lpEnumFunc: EnumWindowsProc, lParam: LPARAM) -> BOOL;
    fn GetWindowTextW(hWnd: HWND, lpString: *mut u16, nMaxCount: i32) -> i32;
    fn GetClassNameW(hWnd: HWND, lpClassName: *mut u16, nMaxCount: i32) -> i32;
    fn GetWindowRect(hWnd: HWND, lpRect: *mut RECT) -> BOOL;
    fn SetWindowPos(hWnd: HWND, hWndInsertAfter: HWND, x: i32, y: i32, cx: i32, cy: i32, uFlags: u32) -> BOOL;
    fn SystemParametersInfoW(uiAction: u32, uiParam: u32, pvParam: *mut c_void, fWinIni: u32) -> BOOL;
    fn ReleaseCapture() -> BOOL;
}

#[link(name = "shell32")]
extern "system" {
    fn Shell_NotifyIconW(dwMessage: u32, lpData: *const NOTIFYICONDATAW) -> BOOL;
}

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

fn copy_wide(dst: &mut [u16], s: &str) {
    dst.fill(0);
    for (i, ch) in OsStr::new(s).encode_wide().take(dst.len() - 1).enumerate() {
        dst[i] = ch;
    }
}

struct TrayShared {
    url: String,
    profile_dir: String,
    engine: MediaEngine,
    tray_hwnd: usize,
    tray_icon: usize,
    tracked_app_hwnd: usize,
    hidden_app_hwnd: usize,
    initial_size_applied: bool,
    mini_mode: bool,
    saved_full_rect: Option<RECT>,
    last_mini_pos: Option<(i32, i32)>,
    close_miss_ticks: u32,
    balloon_shown: bool,
}

static TRAY_STATE: OnceLock<Mutex<TrayShared>> = OnceLock::new();

unsafe extern "system" fn enum_find_aurelia_win(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    // Strictly match ONLY Chromium/Edge/Chrome app windows (NEVER Explorer, IDE, or Terminal!)
    let mut cls_buf = [0u16; 128];
    let cn = GetClassNameW(hwnd, cls_buf.as_mut_ptr(), cls_buf.len() as i32);
    if cn <= 0 {
        return 1;
    }
    let cls_name = String::from_utf16_lossy(&cls_buf[..cn as usize]);
    if !cls_name.starts_with("Chrome_WidgetWin_") {
        return 1;
    }
    let mut buf = [0u16; 256];
    let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
    if n > 0 {
        let title = String::from_utf16_lossy(&buf[..n as usize]);
        if (title.contains("HotPlayer — Hi-Fi") || title.contains("AURELIA — Hi-Fi") || title == "HotPlayer")
            && !title.contains("AureliaTrayHidden")
        {
            let out_ptr = lparam as *mut usize;
            *out_ptr = hwnd as usize;
            return 0; // Stop enumerating
        }
    }
    1
}

pub struct SingleInstanceGuard(usize);

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                CloseHandle(self.0 as *mut c_void);
            }
        }
    }
}

fn http_local_req(port: u16, method: &str, path: &str) -> Option<String> {
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(220)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(220)));
    let req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    let mut resp = String::new();
    let _ = stream.read_to_string(&mut resp);
    Some(resp)
}

fn wake_existing_instance() {
    unsafe {
        let cls = to_wide("AureliaRustTrayClass");
        let title = to_wide("AureliaTrayHidden");
        let tray_hw = FindWindowW(cls.as_ptr(), title.as_ptr());
        if !tray_hw.is_null() {
            PostMessageW(tray_hw, WM_AURELIA_RESTORE, 0, 0);
        }
        if let Some(hw) = find_visible_aurelia_window() {
            ShowWindow(hw, SW_SHOW);
            ShowWindow(hw, SW_RESTORE);
            SetForegroundWindow(hw);
        }
    }
}

/// Strictly allows only ONE HotPlayer instance across editions.
/// - Same version already running -> restores/brings existing window to foreground via HTTP + Win32, returns `None`.
/// - Older version running -> cleanly shuts it down via `/api/shutdown` and takes over!
pub fn acquire_single_instance(expected_version: &str) -> Option<SingleInstanceGuard> {
    let try_create = || unsafe {
        let name = to_wide(SINGLE_INSTANCE_MUTEX);
        let h = CreateMutexW(ptr::null(), 1, name.as_ptr());
        if h.is_null() {
            return (0usize, false);
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            CloseHandle(h);
            return (0usize, true);
        }
        (h as usize, false)
    };

    let (handle, exists) = try_create();
    if !exists {
        return Some(SingleInstanceGuard(handle));
    }

    // Another instance holds the mutex: check its HTTP health endpoint
    for port in 5179u16..=5185u16 {
        if let Some(resp) = http_local_req(port, "GET", "/api/health") {
            if resp.contains("\"ok\":true") {
                if resp.contains(expected_version) {
                    // Exact same version is running -> wake via HTTP restore + Win32!
                    let _ = http_local_req(port, "POST", "/api/window/restore");
                    wake_existing_instance();
                    return None;
                } else {
                    // Older version is running -> ask it to shut down cleanly and take over!
                    let _ = http_local_req(port, "POST", "/api/shutdown");
                    for _ in 0..10 {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                        let (h2, ex2) = try_create();
                        if !ex2 {
                            return Some(SingleInstanceGuard(h2));
                        }
                    }
                    // Older pre-3.2.3 build didn't have /api/shutdown -> terminate stale older HotPlayer PIDs and take over cleanly!
                    let my_pid = std::process::id();
                    let _ = Command::new("taskkill")
                        .creation_flags(CREATE_NO_WINDOW)
                        .args(["/F", "/FI", &format!("PID ne {my_pid}"), "/IM", "HotPlayer.exe"])
                        .output();
                    for _ in 0..15 {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                        let (h2, ex2) = try_create();
                        if !ex2 {
                            return Some(SingleInstanceGuard(h2));
                        }
                    }
                    let _ = http_local_req(port, "POST", "/api/window/restore");
                    wake_existing_instance();
                    return None;
                }
            }
        }
    }

    // Mutex exists but no HTTP server responded -> wake any tray/window, retry once
    wake_existing_instance();
    std::thread::sleep(std::time::Duration::from_millis(250));
    let (h3, ex3) = try_create();
    if !ex3 {
        return Some(SingleInstanceGuard(h3));
    }
    None
}

pub fn request_clean_exit() {
    let tray_hw = TRAY_STATE
        .get()
        .map(|lock| lock.lock().unwrap().tray_hwnd)
        .unwrap_or(0);
    if tray_hw != 0 {
        clean_exit_all(tray_hw as HWND);
    } else {
        std::process::exit(0);
    }
}

fn find_visible_aurelia_window() -> Option<HWND> {
    let mut found: usize = 0;
    unsafe {
        EnumWindows(enum_find_aurelia_win, (&mut found as *mut usize) as LPARAM);
    }
    if found != 0 { Some(found as HWND) } else { None }
}

pub fn open_app_window(url: &str, data_dir: &Path) {
    let profile_dir = data_dir.join("app_profile");
    let _ = std::fs::create_dir_all(&profile_dir);
    let profile_arg = format!("--user-data-dir={}", profile_dir.to_string_lossy());

    let candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ];
    for browser in candidates {
        if Path::new(browser).is_file() {
            if Command::new(browser)
                .args([
                    &format!("--app={url}"),
                    "--window-size=1270,830",
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--enable-accelerated-2d-canvas",
                    "--ignore-gpu-blocklist",
                    &profile_arg,
                ])
                .spawn()
                .is_ok()
            {
                return;
            }
        }
    }
    let _ = Command::new("cmd")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["/C", "start", "", url])
        .spawn();
}

fn open_default_browser(url: &str) {
    let _ = Command::new("cmd")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["/C", "start", "", url])
        .spawn();
}

fn get_work_area() -> RECT {
    let mut rc = RECT { left: 0, top: 0, right: 1280, bottom: 720 };
    unsafe {
        SystemParametersInfoW(SPI_GETWORKAREA, 0, (&mut rc as *mut RECT) as *mut c_void, 0);
    }
    rc
}

pub fn is_mini_mode() -> bool {
    TRAY_STATE
        .get()
        .map(|lock| lock.lock().unwrap().mini_mode)
        .unwrap_or(false)
}

pub fn begin_window_drag() {
    let hw = TRAY_STATE
        .get()
        .map(|lock| lock.lock().unwrap().tracked_app_hwnd)
        .unwrap_or(0);
    if hw != 0 {
        unsafe {
            if IsWindow(hw as HWND) != 0 {
                ReleaseCapture();
                PostMessageW(hw as HWND, WM_NCLBUTTONDOWN, HTCAPTION, 0);
            }
        }
    }
}

pub fn hide_to_tray_now() {
    let Some(lock) = TRAY_STATE.get() else { return };
    let hw = {
        let g = lock.lock().unwrap();
        g.tracked_app_hwnd
    };
    if hw != 0 && unsafe { IsWindow(hw as HWND) != 0 } {
        unsafe {
            ShowWindow(hw as HWND, SW_HIDE);
        }
        let mut g = lock.lock().unwrap();
        g.hidden_app_hwnd = hw;
        g.close_miss_ticks = 0;
    }
}

fn enter_mini_player_mode(hw: HWND, tray_hwnd: HWND) {
    let Some(lock) = TRAY_STATE.get() else { return };
    let work = get_work_area();
    let default_x = (work.right - MINI_W - 16).max(work.left + 16);
    let default_y = (work.bottom - MINI_H - 16).max(work.top + 16);

    let (mx, my, hicon, need_balloon) = {
        let mut g = lock.lock().unwrap();
        g.tracked_app_hwnd = hw as usize;
        g.hidden_app_hwnd = 0;
        g.mini_mode = true;
        g.close_miss_ticks = 0;
        let (x, y) = g.last_mini_pos.unwrap_or((default_x, default_y));
        let nb = !g.balloon_shown;
        g.balloon_shown = true;
        (x, y, g.tray_icon as HICON, nb)
    };

    unsafe {
        ShowWindow(hw, SW_RESTORE);
        SetWindowPos(
            hw,
            HWND_TOPMOST as HWND,
            mx,
            my,
            MINI_W,
            MINI_H,
            SWP_SHOWWINDOW | SWP_NOACTIVATE,
        );
    }

    if need_balloon && !tray_hwnd.is_null() {
        show_tray_balloon(
            tray_hwnd,
            hicon,
            "HotPlayer Mini-Player",
            "Đã thu gọn về góc phải dưới — kéo để di chuyển bất kỳ vị trí nào hoặc bấm ⤢ để mở rộng.",
        );
    }
}

pub fn restore_or_open_window() {
    let (hidden_ptr, tracked_ptr, was_mini, saved_rc, url, profile_dir) = {
        let Some(lock) = TRAY_STATE.get() else { return };
        let mut g = lock.lock().unwrap();
        let h = g.hidden_app_hwnd;
        let t = g.tracked_app_hwnd;
        let wm = g.mini_mode;
        let rc = g.saved_full_rect;
        g.hidden_app_hwnd = 0;
        g.mini_mode = false;
        g.close_miss_ticks = 0;
        (h, t, wm, rc, g.url.clone(), g.profile_dir.clone())
    };

    unsafe {
        let target = if hidden_ptr != 0 && IsWindow(hidden_ptr as HWND) != 0 {
            Some(hidden_ptr as HWND)
        } else if tracked_ptr != 0 && IsWindow(tracked_ptr as HWND) != 0 {
            Some(tracked_ptr as HWND)
        } else {
            find_visible_aurelia_window()
        };

        if let Some(hw) = target {
            ShowWindow(hw, SW_SHOW);
            ShowWindow(hw, SW_RESTORE);
            if was_mini {
                let (x, y, w, h) = if let Some(rc) = saved_rc {
                    let rw = (rc.right - rc.left).max(960);
                    let rh = (rc.bottom - rc.top).max(660);
                    (rc.left, rc.top, rw, rh)
                } else {
                    let wk = get_work_area();
                    let w = DEFAULT_WIN_W.min((wk.right - wk.left - 20).max(640));
                    let h = DEFAULT_WIN_H.min((wk.bottom - wk.top - 20).max(480));
                    (wk.left + (wk.right - wk.left - w) / 2, wk.top + (wk.bottom - wk.top - h) / 2, w, h)
                };
                SetWindowPos(hw, HWND_NOTOPMOST as HWND, x, y, w, h, SWP_SHOWWINDOW);
            } else {
                SetWindowPos(hw, HWND_NOTOPMOST as HWND, 0, 0, 0, 0, 0x0001 | 0x0002 | SWP_SHOWWINDOW);
            }
            SetForegroundWindow(hw);
            if let Some(lock) = TRAY_STATE.get() {
                let mut g = lock.lock().unwrap();
                g.tracked_app_hwnd = hw as usize;
            }
            return;
        }
    }
    open_app_window(&url, Path::new(&profile_dir));
}

fn clean_exit_all(hwnd: HWND) {
    // Remove tray icon immediately, stop mpv, close any remaining app window, and exit 100% out of RAM!
    let mut nid: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
    nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    nid.hWnd = hwnd;
    nid.uID = 1;
    unsafe {
        KillTimer(hwnd, TIMER_WATCH_MIN);
        Shell_NotifyIconW(NIM_DELETE, &nid);
    }
    if let Some(lock) = TRAY_STATE.get() {
        let (eng, hidden_hw, tracked_hw) = {
            let g = lock.lock().unwrap();
            (g.engine.clone(), g.hidden_app_hwnd, g.tracked_app_hwnd)
        };
        eng.stop_mpv();
        unsafe {
            if hidden_hw != 0 && IsWindow(hidden_hw as HWND) != 0 {
                PostMessageW(hidden_hw as HWND, WM_CLOSE, 0, 0);
            } else if tracked_hw != 0 && IsWindow(tracked_hw as HWND) != 0 {
                PostMessageW(tracked_hw as HWND, WM_CLOSE, 0, 0);
            } else if let Some(vis) = find_visible_aurelia_window() {
                PostMessageW(vis, WM_CLOSE, 0, 0);
            }
        }
    }
    unsafe {
        PostQuitMessage(0);
    }
    std::process::exit(0);
}

fn show_tray_balloon(tray_hwnd: HWND, hicon: HICON, title: &str, body: &str) {
    let mut nid: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
    nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    nid.hWnd = tray_hwnd;
    nid.uID = 1;
    nid.uFlags = NIF_INFO | NIF_ICON;
    nid.hIcon = hicon;
    nid.dwInfoFlags = NIIF_INFO;
    copy_wide(&mut nid.szInfoTitle, title);
    copy_wide(&mut nid.szInfo, body);
    unsafe {
        Shell_NotifyIconW(NIM_MODIFY, &nid);
    }
}

fn watch_window_lifecycle(tray_hwnd: HWND) {
    let Some(lock) = TRAY_STATE.get() else { return };

    let (hidden_hw, tracked_hw, in_mini) = {
        let g = lock.lock().unwrap();
        (g.hidden_app_hwnd, g.tracked_app_hwnd, g.mini_mode)
    };

    // 1. Currently tucked cleanly in System Tray
    if hidden_hw != 0 {
        let alive = unsafe { IsWindow(hidden_hw as HWND) != 0 };
        if alive {
            return;
        }
        clean_exit_all(tray_hwnd);
        return;
    }

    // 2. Active window is currently tracked & still alive
    if tracked_hw != 0 && unsafe { IsWindow(tracked_hw as HWND) != 0 } {
        let hw = tracked_hw as HWND;
        let minimized = unsafe { IsIconic(hw) != 0 };
        if minimized {
            if !in_mini {
                // First Minimize (_) -> transform into draggable bottom-left floating Mini-Player!
                enter_mini_player_mode(hw, tray_hwnd);
            } else {
                // Second Minimize (_) while already in Mini-Player -> tuck cleanly into System Tray!
                unsafe {
                    ShowWindow(hw, SW_HIDE);
                }
                let mut g = lock.lock().unwrap();
                g.hidden_app_hwnd = tracked_hw;
                g.close_miss_ticks = 0;
            }
        } else {
            // Track window geometry continuously so we remember both Full size & user-dragged Mini position!
            let mut rc = RECT::default();
            if unsafe { GetWindowRect(hw, &mut rc) != 0 } {
                let rw = rc.right - rc.left;
                let rh = rc.bottom - rc.top;
                let mut g = lock.lock().unwrap();
                g.close_miss_ticks = 0;
                if in_mini {
                    g.last_mini_pos = Some((rc.left, rc.top));
                } else if rw >= 600 && rh >= 420 {
                    g.saved_full_rect = Some(rc);
                }
            }
        }
        return;
    }

    // 3. Look for a visible HotPlayer window (initial launch or reopened window)
    if let Some(hw) = find_visible_aurelia_window() {
        let minimized = unsafe { IsIconic(hw) != 0 };
        if minimized {
            enter_mini_player_mode(hw, tray_hwnd);
        } else {
            // Enforce default 1270x830 centered geometry on first launch (1920x1080 friendly!)
            let need_init_size = {
                let mut g = lock.lock().unwrap();
                let need = !g.initial_size_applied;
                g.initial_size_applied = true;
                need
            };
            if need_init_size {
                let wk = get_work_area();
                let work_w = (wk.right - wk.left).max(800);
                let work_h = (wk.bottom - wk.top).max(600);
                let tw = DEFAULT_WIN_W.min(work_w - 16);
                let th = DEFAULT_WIN_H.min(work_h - 16);
                let tx = wk.left + (work_w - tw) / 2;
                let ty = wk.top + (work_h - th) / 2;
                unsafe {
                    SetWindowPos(hw, HWND_NOTOPMOST as HWND, tx, ty, tw, th, SWP_SHOWWINDOW);
                }
            }
            let mut rc = RECT::default();
            let has_rc = unsafe { GetWindowRect(hw, &mut rc) != 0 };
            let mut g = lock.lock().unwrap();
            g.tracked_app_hwnd = hw as usize;
            g.close_miss_ticks = 0;
            if has_rc && (rc.right - rc.left) >= 600 && (rc.bottom - rc.top) >= 420 {
                g.saved_full_rect = Some(rc);
            }
        }
        return;
    }

    // 4. Window was previously open (tracked_hw != 0) and is now GONE (user clicked Close X!)
    if tracked_hw != 0 {
        let should_exit = {
            let mut g = lock.lock().unwrap();
            g.close_miss_ticks += 1;
            g.close_miss_ticks >= 4
        };
        if should_exit {
            clean_exit_all(tray_hwnd);
        }
    }
}

fn show_context_menu(hwnd: HWND) {
    unsafe {
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }
        let s_open = to_wide("Mở HotPlayer");
        let s_browser = to_wide("Mở bằng trình duyệt web");
        let s_exit = to_wide("Thoát HotPlayer");

        AppendMenuW(menu, MF_STRING, ID_MENU_OPEN, s_open.as_ptr());
        SetMenuDefaultItem(menu, 0, 1);
        AppendMenuW(menu, MF_STRING, ID_MENU_BROWSER, s_browser.as_ptr());
        AppendMenuW(menu, MF_SEPARATOR, 0, ptr::null());
        AppendMenuW(menu, MF_STRING, ID_MENU_EXIT, s_exit.as_ptr());

        let mut pt = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pt);
        SetForegroundWindow(hwnd);
        let cmd = TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_RETURNCMD, pt.x, pt.y, 0, hwnd, ptr::null());
        DestroyMenu(menu);

        if cmd > 0 {
            handle_menu_command(hwnd, cmd as usize);
        }
    }
}

fn handle_menu_command(hwnd: HWND, cmd: usize) {
    match cmd {
        ID_MENU_OPEN => restore_or_open_window(),
        ID_MENU_BROWSER => {
            if let Some(lock) = TRAY_STATE.get() {
                let url = lock.lock().unwrap().url.clone();
                open_default_browser(&url);
            }
        }
        ID_MENU_EXIT => {
            clean_exit_all(hwnd);
        }
        _ => {}
    }
}

unsafe extern "system" fn tray_wnd_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_TRAYICON => {
            let ev = (lparam & 0xFFFF) as u32;
            if ev == WM_LBUTTONUP || ev == WM_LBUTTONDBLCLK {
                restore_or_open_window();
            } else if ev == WM_RBUTTONUP {
                show_context_menu(hwnd);
            }
            0
        }
        WM_AURELIA_RESTORE => {
            restore_or_open_window();
            0
        }
        WM_TIMER => {
            if wparam == TIMER_WATCH_MIN {
                watch_window_lifecycle(hwnd);
            }
            0
        }
        WM_COMMAND => {
            handle_menu_command(hwnd, wparam & 0xFFFF);
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

pub fn start_system_tray(url: String, data_dir: &Path, engine: MediaEngine) {
    let _ = TRAY_STATE.set(Mutex::new(TrayShared {
        url,
        profile_dir: data_dir.to_string_lossy().to_string(),
        engine,
        tray_hwnd: 0,
        tray_icon: 0,
        tracked_app_hwnd: 0,
        hidden_app_hwnd: 0,
        initial_size_applied: false,
        mini_mode: false,
        saved_full_rect: None,
        last_mini_pos: None,
        close_miss_ticks: 0,
        balloon_shown: false,
    }));

    std::thread::spawn(move || unsafe {
        let hinst = GetModuleHandleW(ptr::null());
        // Load embedded RT_GROUP_ICON #1 (generated by build.rs from assets/aurelia.ico!)
        let hicon = LoadIconW(hinst, 1usize as *const u16);

        let cls_name = to_wide("AureliaRustTrayClass");
        let win_name = to_wide("AureliaTrayHidden");

        let wc = WNDCLASSW {
            style: 0,
            lpfnWndProc: tray_wnd_proc,
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinst,
            hIcon: hicon,
            hCursor: ptr::null_mut(),
            hbrBackground: ptr::null_mut(),
            lpszMenuName: ptr::null(),
            lpszClassName: cls_name.as_ptr(),
        };
        RegisterClassW(&wc);

        let hwnd = CreateWindowExW(
            0,
            cls_name.as_ptr(),
            win_name.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            hinst,
            ptr::null_mut(),
        );
        if hwnd.is_null() {
            return;
        }

        if let Some(lock) = TRAY_STATE.get() {
            let mut g = lock.lock().unwrap();
            g.tray_hwnd = hwnd as usize;
            g.tray_icon = hicon as usize;
        }

        let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
        nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        nid.hWnd = hwnd;
        nid.uID = 1;
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        nid.uCallbackMessage = WM_TRAYICON;
        nid.hIcon = hicon;
        copy_wide(&mut nid.szTip, "HotPlayer — Hi-Fi Music & Media Center");
        Shell_NotifyIconW(NIM_ADD, &nid);

        // Poll every 150ms for instant Minimize-to-Tray (_) and Clean Exit-on-Close (X)
        SetTimer(hwnd, TIMER_WATCH_MIN, 150, ptr::null());

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });
}
