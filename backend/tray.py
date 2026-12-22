"""Native Windows System Tray & Minimize-to-Tray controller for AURELIA (pure ctypes Win32, zero deps)."""

from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import os
import threading
import time
from pathlib import Path
from typing import Callable, Optional

if os.name == "nt":
    user32 = ctypes.windll.user32
    shell32 = ctypes.windll.shell32
    kernel32 = ctypes.windll.kernel32

    # 64-bit safe Win32 signatures
    LRESULT = ctypes.c_ssize_t
    WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
    ENUMWINDOWSPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

    user32.DefWindowProcW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
    user32.DefWindowProcW.restype = LRESULT
    user32.RegisterClassW.argtypes = [ctypes.c_void_p]
    user32.RegisterClassW.restype = wt.ATOM
    user32.CreateWindowExW.argtypes = [
        wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID,
    ]
    user32.CreateWindowExW.restype = wt.HWND
    user32.LoadImageW.argtypes = [wt.HINSTANCE, wt.LPCWSTR, wt.UINT, ctypes.c_int, ctypes.c_int, wt.UINT]
    user32.LoadImageW.restype = wt.HANDLE
    user32.LoadIconW.argtypes = [wt.HINSTANCE, wt.LPCWSTR]
    user32.LoadIconW.restype = wt.HICON
    user32.CreatePopupMenu.restype = wt.HMENU
    user32.AppendMenuW.argtypes = [wt.HMENU, wt.UINT, ctypes.c_size_t, wt.LPCWSTR]
    user32.TrackPopupMenu.argtypes = [wt.HMENU, wt.UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.HWND, ctypes.c_void_p]
    user32.TrackPopupMenu.restype = wt.BOOL
    user32.DestroyMenu.argtypes = [wt.HMENU]
    user32.SetForegroundWindow.argtypes = [wt.HWND]
    user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
    user32.IsIconic.argtypes = [wt.HWND]
    user32.IsIconic.restype = wt.BOOL
    user32.IsWindowVisible.argtypes = [wt.HWND]
    user32.IsWindowVisible.restype = wt.BOOL
    user32.IsWindow.argtypes = [wt.HWND]
    user32.IsWindow.restype = wt.BOOL
    user32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
    user32.GetWindowTextLengthW.argtypes = [wt.HWND]
    user32.EnumWindows.argtypes = [ENUMWINDOWSPROC, wt.LPARAM]
    user32.GetCursorPos.argtypes = [ctypes.POINTER(wt.POINT)]
    user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
    user32.PostQuitMessage.argtypes = [ctypes.c_int]
    user32.DestroyWindow.argtypes = [wt.HWND]
    user32.GetMessageW.argtypes = [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT]
    user32.TranslateMessage.argtypes = [ctypes.POINTER(wt.MSG)]
    user32.DispatchMessageW.argtypes = [ctypes.POINTER(wt.MSG)]
    kernel32.GetModuleHandleW.argtypes = [wt.LPCWSTR]
    kernel32.GetModuleHandleW.restype = wt.HMODULE

    WM_USER = 0x0400
    WM_TRAY = WM_USER + 42
    WM_COMMAND = 0x0111
    WM_DESTROY = 0x0002
    WM_LBUTTONUP = 0x0202
    WM_LBUTTONDBLCLK = 0x0203
    WM_RBUTTONUP = 0x0205

    NIM_ADD = 0x00000000
    NIM_MODIFY = 0x00000001
    NIM_DELETE = 0x00000002

    NIF_MESSAGE = 0x00000001
    NIF_ICON = 0x00000002
    NIF_TIP = 0x00000004
    NIF_INFO = 0x00000010

    MF_STRING = 0x00000000
    MF_SEPARATOR = 0x00000800
    TPM_RIGHTBUTTON = 0x0002
    TPM_BOTTOMALIGN = 0x0020
    TPM_LEFTALIGN = 0x0000

    SW_HIDE = 0
    SW_RESTORE = 9
    SW_SHOW = 5

    IMAGE_ICON = 1
    LR_LOADFROMFILE = 0x00000010
    LR_DEFAULTSIZE = 0x00000040

    ID_RESTORE = 1001
    ID_OPEN_DIR = 1002
    ID_EXIT = 1003

    class WNDCLASSW(ctypes.Structure):
        _fields_ = [
            ("style", wt.UINT),
            ("lpfnWndProc", WNDPROC),
            ("cbClsExtra", ctypes.c_int),
            ("cbWndExtra", ctypes.c_int),
            ("hInstance", wt.HINSTANCE),
            ("hIcon", wt.HICON),
            ("hCursor", wt.HANDLE),
            ("hbrBackground", wt.HBRUSH),
            ("lpszMenuName", wt.LPCWSTR),
            ("lpszClassName", wt.LPCWSTR),
        ]

    class NOTIFYICONDATAW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wt.DWORD),
            ("hWnd", wt.HWND),
            ("uID", wt.UINT),
            ("uFlags", wt.UINT),
            ("uCallbackMessage", wt.UINT),
            ("hIcon", wt.HICON),
            ("szTip", wt.WCHAR * 128),
            ("dwState", wt.DWORD),
            ("dwStateMask", wt.DWORD),
            ("szInfo", wt.WCHAR * 256),
            ("uVersion", wt.UINT),
            ("szInfoTitle", wt.WCHAR * 64),
            ("dwInfoFlags", wt.DWORD),
        ]

    shell32.Shell_NotifyIconW.argtypes = [wt.DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
    shell32.Shell_NotifyIconW.restype = wt.BOOL


def find_aurelia_window() -> Optional[int]:
    """Locate the live AURELIA desktop app window (Edge/Chrome --app window)."""
    if os.name != "nt":
        return None
    found: list[int] = []

    def cb(hwnd: int, _lparam: int) -> bool:
        length = user32.GetWindowTextLengthW(hwnd)
        if length > 0:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            title = buf.value
            if "AURELIA" in title and ("Hi-Fi" in title or "Media Center" in title):
                found.append(hwnd)
                return False
        return True

    user32.EnumWindows(ENUMWINDOWSPROC(cb), 0)
    return found[0] if found else None


class AureliaTray:
    """System Tray icon with automatic Minimize-to-Tray and 1-click Restore."""

    def __init__(
        self,
        icon_path: Path,
        app_root: Path,
        on_open_window: Callable[[], None],
        on_exit: Callable[[], None],
    ) -> None:
        self.icon_path = icon_path
        self.app_root = app_root
        self.on_open_window = on_open_window
        self.on_exit = on_exit
        self._hwnd: Optional[int] = None
        self._hidden_app_hwnd: Optional[int] = None
        self._running = False
        self._balloon_shown = False
        self._nid: Optional[NOTIFYICONDATAW] = None
        self._wndproc_ref = None

    def start(self) -> None:
        if os.name != "nt":
            return
        self._running = True
        threading.Thread(target=self._run_message_loop, daemon=True).start()
        threading.Thread(target=self._watch_minimize_loop, daemon=True).start()

    def stop(self) -> None:
        self._running = False
        if os.name == "nt" and self._hwnd:
            try:
                user32.PostMessageW(self._hwnd, WM_DESTROY, 0, 0)
            except Exception:
                pass

    def restore_window(self) -> None:
        if os.name != "nt":
            self.on_open_window()
            return
        target = None
        if self._hidden_app_hwnd and user32.IsWindow(self._hidden_app_hwnd):
            target = self._hidden_app_hwnd
        else:
            target = find_aurelia_window()

        if target:
            user32.ShowWindow(target, SW_SHOW)
            user32.ShowWindow(target, SW_RESTORE)
            user32.SetForegroundWindow(target)
            self._hidden_app_hwnd = None
        else:
            self.on_open_window()

    def _show_balloon(self, title: str, msg: str) -> None:
        if not self._nid or not self._hwnd:
            return
        self._nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_INFO
        self._nid.szInfoTitle = title[:63]
        self._nid.szInfo = msg[:255]
        self._nid.dwInfoFlags = 1  # NIIF_INFO
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(self._nid))

    def _watch_minimize_loop(self) -> None:
        """Whenever the user clicks Minimize (_) on AURELIA, tuck it neatly into the System Tray."""
        while self._running:
            time.sleep(0.3)
            try:
                hwnd = find_aurelia_window()
                if hwnd and user32.IsWindowVisible(hwnd) and user32.IsIconic(hwnd):
                    self._hidden_app_hwnd = hwnd
                    user32.ShowWindow(hwnd, SW_HIDE)
                    if not self._balloon_shown:
                        self._balloon_shown = True
                        self._show_balloon(
                            "AURELIA đang chạy dưới khay hệ thống",
                            "Nhấn vào biểu tượng AURELIA ở System Tray để mở lại cửa sổ.",
                        )
            except Exception:
                pass

    def _run_message_loop(self) -> None:
        hinst = kernel32.GetModuleHandleW(None)
        class_name = f"AureliaTrayHiddenWnd_{os.getpid()}"

        def wndproc(hwnd, msg, wparam, lparam):
            if msg == WM_TRAY:
                ev = lparam & 0xFFFF
                if ev in (WM_LBUTTONUP, WM_LBUTTONDBLCLK):
                    self.restore_window()
                    return 0
                if ev == WM_RBUTTONUP:
                    self._show_context_menu(hwnd)
                    return 0
            elif msg == WM_COMMAND:
                cmd = wparam & 0xFFFF
                if cmd == ID_RESTORE:
                    self.restore_window()
                elif cmd == ID_OPEN_DIR:
                    try:
                        os.startfile(str(self.app_root))
                    except Exception:
                        pass
                elif cmd == ID_EXIT:
                    if self._hidden_app_hwnd and user32.IsWindow(self._hidden_app_hwnd):
                        user32.PostMessageW(self._hidden_app_hwnd, 0x0010, 0, 0)  # WM_CLOSE
                    self._remove_tray_icon()
                    self.on_exit()
                    user32.PostQuitMessage(0)
                return 0
            elif msg == WM_DESTROY:
                self._remove_tray_icon()
                user32.PostQuitMessage(0)
                return 0
            return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

        self._wndproc_ref = WNDPROC(wndproc)
        wc = WNDCLASSW()
        wc.lpfnWndProc = self._wndproc_ref
        wc.hInstance = hinst
        wc.lpszClassName = class_name
        user32.RegisterClassW(ctypes.byref(wc))

        hwnd = user32.CreateWindowExW(0, class_name, "AureliaTray", 0, 0, 0, 0, 0, None, None, hinst, None)
        self._hwnd = hwnd

        hicon = None
        if self.icon_path.exists():
            hicon = user32.LoadImageW(None, str(self.icon_path), IMAGE_ICON, 0, 0, LR_LOADFROMFILE | LR_DEFAULTSIZE)
        if not hicon:
            hicon = user32.LoadIconW(None, ctypes.cast(32512, wt.LPCWSTR))  # IDI_APPLICATION

        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = hwnd
        nid.uID = 1
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP
        nid.uCallbackMessage = WM_TRAY
        nid.hIcon = hicon
        nid.szTip = "AURELIA — Hi-Fi Music & Media Center (Nhấn để mở lại)"
        self._nid = nid
        shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid))

        msg = wt.MSG()
        while self._running and user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))

    def _show_context_menu(self, hwnd: int) -> None:
        menu = user32.CreatePopupMenu()
        user32.AppendMenuW(menu, MF_STRING, ID_RESTORE, "Mở / Hiện cửa sổ AURELIA")
        user32.AppendMenuW(menu, MF_STRING, ID_OPEN_DIR, "Mở thư mục ứng dụng")
        user32.AppendMenuW(menu, MF_SEPARATOR, 0, None)
        user32.AppendMenuW(menu, MF_STRING, ID_EXIT, "Thoát hẳn AURELIA")

        pt = wt.POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        user32.SetForegroundWindow(hwnd)
        user32.TrackPopupMenu(menu, TPM_LEFTALIGN | TPM_BOTTOMALIGN | TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, None)
        user32.DestroyMenu(menu)

    def _remove_tray_icon(self) -> None:
        if self._nid:
            try:
                shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(self._nid))
            except Exception:
                pass
            self._nid = None
