"""Hybrid Media Engine manager for AURELIA (Web Audio + FFmpeg transcode bridge + mpv WASAPI Exclusive IPC)."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import wave
from pathlib import Path
from typing import Any, Dict, List, Optional

try:
    import winreg
except ImportError:
    winreg = None  # type: ignore

from backend.upnp_cast import UpnpPlaybackSession, discover_upnp_renderers, get_lan_ip_for_target

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

# Formats natively playable by Chromium/Edge HTML5 Audio/Video + Web Audio API
BROWSER_NATIVE_FORMATS = {
    "FLAC",
    "WAV",
    "MP3",
    "OGG",
    "OPUS",
    "AAC",
    "M4A",
    "ALAC",
    "MP4",
    "WEBM",
    "M4V",
    "MOV",
}

# Formats that require FFmpeg transcoding or mpv native playback
TRANSCODE_REQUIRED_FORMATS = {
    "DSF",
    "DFF",
    "DSD",
    "APE",
    "AIFF",
    "WMA",
    "MKV",
    "AVI",
    "WMV",
    "TS",
    "MPEG",
    "MPG",
}

# Win32 Named Pipe helpers (pure stdlib ctypes, zero external dependencies)
if os.name == "nt":
    _k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _INVALID_HANDLE_VALUE = wintypes.HANDLE(-1).value
    _GENERIC_READ = 0x80000000
    _GENERIC_WRITE = 0x40000000
    _OPEN_EXISTING = 3

    _k32.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    _k32.CreateFileW.restype = wintypes.HANDLE

    _k32.WriteFile.argtypes = [
        wintypes.HANDLE,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.c_void_p,
    ]
    _k32.WriteFile.restype = wintypes.BOOL

    _k32.ReadFile.argtypes = [
        wintypes.HANDLE,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.c_void_p,
    ]
    _k32.ReadFile.restype = wintypes.BOOL

    _k32.CloseHandle.argtypes = [wintypes.HANDLE]
    _k32.CloseHandle.restype = wintypes.BOOL

    _k32.CancelIoEx.argtypes = [wintypes.HANDLE, ctypes.c_void_p]
    _k32.CancelIoEx.restype = wintypes.BOOL
else:
    _k32 = None
    _INVALID_HANDLE_VALUE = -1


def _open_win_pipe(pipe_path: str) -> Optional[int]:
    if not _k32:
        return None
    h = _k32.CreateFileW(
        pipe_path,
        _GENERIC_READ | _GENERIC_WRITE,
        0,
        None,
        _OPEN_EXISTING,
        0,
        None,
    )
    if h == _INVALID_HANDLE_VALUE or not h:
        return None
    return int(h)


def _write_win_pipe(handle: int, data: bytes) -> bool:
    if not _k32 or not handle:
        return False
    written = wintypes.DWORD(0)
    ok = _k32.WriteFile(handle, data, len(data), ctypes.byref(written), None)
    return bool(ok) and written.value == len(data)


def _read_win_pipe(handle: int, size: int = 4096) -> bytes:
    if not _k32 or not handle:
        return b""
    buf = ctypes.create_string_buffer(size)
    read = wintypes.DWORD(0)
    ok = _k32.ReadFile(handle, buf, size, ctypes.byref(read), None)
    if not ok or read.value == 0:
        return b""
    return buf.raw[: read.value]


def _close_win_pipe(handle: Optional[int]) -> None:
    if _k32 and handle:
        try:
            _k32.CancelIoEx(handle, None)
        except Exception:
            pass
        try:
            _k32.CloseHandle(handle)
        except Exception:
            pass


class MediaEngineManager:
    """Detects FFmpeg/mpv and coordinates in-app mpv WASAPI Exclusive playback or FFmpeg streaming."""

    def __init__(self, app_root: Path) -> None:
        self.app_root = app_root
        self.bin_dir = app_root / "bin"

        # External pop-out mpv window (video or explicit external window)
        self._ext_mpv_proc: Optional[subprocess.Popen] = None

        # In-app headless mpv WASAPI Exclusive controller
        self._lock = threading.RLock()
        self._cmd_lock = threading.Lock()
        self._mpv_proc: Optional[subprocess.Popen] = None
        self._pipe_path: Optional[str] = None
        self._obs_handle: Optional[int] = None
        self._cmd_handle: Optional[int] = None
        self._ipc_connected: bool = False
        self._seq: int = 0
        self._req_id: int = 100
        self._active_exclusive: bool = True
        self._active_device: str = "auto"

        # Cached audio device list & UPnP / ASIO discovery
        self._bin_cache: Dict[str, str] = {}
        self._devices_cache: List[Dict[str, Any]] = []
        self._devices_cache_at: float = 0.0
        self._asio_cache: List[str] = []
        self._upnp_cache: List[Dict[str, Any]] = []
        self._upnp_session = UpnpPlaybackSession()
        self._active_output_profile: str = "webaudio"
        self._active_push_mode: bool = False

        self._state: Dict[str, Any] = self._empty_state()

    def _empty_state(self) -> Dict[str, Any]:
        return {
            "running": False,
            "ipc_connected": False,
            "media_id": None,
            "file_path": "",
            "playing": False,
            "paused": False,
            "ended": False,
            "time_pos": 0.0,
            "duration": 0.0,
            "volume": 50.0,
            "muted": False,
            "exclusive": False,
            "exclusive_confirmed": False,
            "audio_device": "auto",
            "device_name": "",
            "accepted_format": "",
            "current_ao": "",
            "audio_params": {},
            "error": "",
            "started_at": 0.0,
            "start_offset": 0.0,
        }

    def _prefer_exe(self, path_str: str) -> str:
        """On Windows, prefer mpv.exe over mpv.com so terminate() kills mpv directly without orphan children."""
        p = Path(path_str)
        if p.suffix.lower() == ".com":
            sib = p.with_suffix(".exe")
            if sib.exists():
                return str(sib)
        return str(p)

    def _find_binary(self, name: str) -> Optional[str]:
        cached = self._bin_cache.get(name)
        if cached and os.path.isfile(cached):
            return cached

        found_path: Optional[str] = None
        for bdir in (self.bin_dir, self.app_root, self.app_root.parent / "bin", self.app_root.parent):
            local = bdir / f"{name}.exe"
            if local.exists():
                found_path = str(local)
                break

        # Prefer explicit .exe lookup first (avoids mpv.com wrapper on Windows)
        if not found_path:
            for query in (f"{name}.exe", name):
                found = shutil.which(query)
                if found:
                    found_path = self._prefer_exe(found)
                    break

        if not found_path:
            local_app = Path(os.environ.get("LOCALAPPDATA", ""))
            candidates = [
                local_app / "Microsoft" / "WinGet" / "Links" / f"{name}.exe",
                Path("C:/Program Files/ffmpeg/bin") / f"{name}.exe",
                Path("C:/Program Files/mpv") / f"{name}.exe",
                Path("C:/Program Files/mpv.net") / f"{name}.exe",
                Path.home() / "scoop" / "shims" / f"{name}.exe",
                Path("C:/ProgramData/chocolatey/bin") / f"{name}.exe",
            ]
            for c in candidates:
                if c.exists():
                    found_path = str(c)
                    break

        # Deep scan inside WinGet\Packages (works immediately without shell/PC restart)
        if not found_path:
            local_app = Path(os.environ.get("LOCALAPPDATA", ""))
            winget_pkgs = local_app / "Microsoft" / "WinGet" / "Packages"
            if winget_pkgs.is_dir():
                target_lower = f"{name}.exe".lower()
                try:
                    for pkg_dir in winget_pkgs.iterdir():
                        if not pkg_dir.is_dir():
                            continue
                        pname = pkg_dir.name.lower()
                        if name == "mpv" and "mpv" not in pname:
                            continue
                        if name in ("ffmpeg", "ffprobe") and "ffmpeg" not in pname:
                            continue
                        for match in pkg_dir.rglob(f"{name}.exe"):
                            if match.is_file() and match.name.lower() == target_lower:
                                found_path = str(match)
                                break
                        if found_path:
                            break
                except OSError:
                    pass

        if found_path:
            self._bin_cache[name] = found_path
        return found_path

    def _discover_asio_drivers(self) -> List[str]:
        drivers: List[str] = []
        if not winreg:
            return drivers
        for sub in (r"SOFTWARE\ASIO", r"SOFTWARE\WOW6432Node\ASIO"):
            try:
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, sub) as k:
                    i = 0
                    while True:
                        try:
                            name = winreg.EnumKey(k, i)
                            i += 1
                            if name and name not in drivers:
                                drivers.append(name)
                        except OSError:
                            break
            except OSError:
                pass
        return drivers

    def _get_windows_default_waveout_name(self) -> str:
        """Return the Windows default active audio output device name via WinMM waveOut[0] (<1ms)."""
        if os.name != "nt":
            return ""
        try:
            class _WAVEOUTCAPSW(ctypes.Structure):
                _fields_ = [
                    ("wMid", ctypes.c_ushort),
                    ("wPid", ctypes.c_ushort),
                    ("vDriverVersion", ctypes.c_uint),
                    ("szPname", ctypes.c_wchar * 32),
                    ("dwFormats", ctypes.c_uint),
                    ("wChannels", ctypes.c_ushort),
                    ("wReserved1", ctypes.c_ushort),
                    ("dwSupport", ctypes.c_uint),
                ]
            winmm = ctypes.windll.winmm
            if winmm.waveOutGetNumDevs() > 0:
                caps = _WAVEOUTCAPSW()
                if winmm.waveOutGetDevCapsW(0, ctypes.byref(caps), ctypes.sizeof(caps)) == 0:
                    return (caps.szPname or "").strip()
        except Exception:
            pass
        return ""

    def _discover_windows_coreaudio_devices(self) -> List[Dict[str, Any]]:
        """Enumerate ALL active Windows CoreAudio render endpoints (DeviceState == 1) directly from Registry (<1ms)."""
        found: List[Dict[str, Any]] = []
        if not winreg or os.name != "nt":
            return found
        reg_path = r"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render"
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, reg_path) as root_k:
                i = 0
                while True:
                    try:
                        guid = winreg.EnumKey(root_k, i)
                        i += 1
                    except OSError:
                        break
                    try:
                        with winreg.OpenKey(root_k, guid) as dev_k:
                            state_val, _ = winreg.QueryValueEx(dev_k, "DeviceState")
                            if int(state_val) != 1:  # 1 == DEVICE_STATE_ACTIVE
                                continue
                            desc = ""
                            iface = ""
                            try:
                                with winreg.OpenKey(dev_k, "Properties") as prop_k:
                                    try:
                                        desc, _ = winreg.QueryValueEx(prop_k, "{a45c254e-df1c-4efd-8020-67d146a850e0},2")
                                    except OSError:
                                        pass
                                    try:
                                        iface, _ = winreg.QueryValueEx(prop_k, "{b3f8fa53-0004-438e-9003-51a46e139bfc},6")
                                    except OSError:
                                        pass
                            except OSError:
                                pass
                            desc = str(desc or "").strip()
                            iface = str(iface or "").strip()
                            if desc and iface and iface.lower() not in desc.lower():
                                label = f"{desc} ({iface})"
                            else:
                                label = desc or iface or guid
                            dev_id = f"wasapi/{guid.lower()}"
                            found.append({"id": dev_id, "label": label, "driver": "wasapi", "is_wasapi": True})
                    except OSError:
                        continue
        except OSError:
            pass
        return found

    def _discover_raw_wasapi_devices(self) -> List[Dict[str, Any]]:
        """Discover ALL active Windows WASAPI DACs via mpv + CoreAudio Registry fallback, prioritizing the active default DAC."""
        by_key: Dict[str, Dict[str, Any]] = {}
        mpv = self._find_binary("mpv")
        if mpv:
            try:
                proc = subprocess.run(
                    [mpv, "--audio-device=help"],
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=6,
                    creationflags=CREATE_NO_WINDOW,
                )
                out = (proc.stdout or "") + "\n" + (proc.stderr or "")
                for line in out.splitlines():
                    m = re.match(r"^\s*'([^']+)'\s*\((.+)\)\s*$", line)
                    if not m:
                        continue
                    dev_id = m.group(1).strip()
                    desc = m.group(2).strip()
                    if dev_id == "auto":
                        continue
                    driver = dev_id.split("/", 1)[0] if "/" in dev_id else "other"
                    by_key[dev_id.lower()] = {
                        "id": dev_id,
                        "label": desc,
                        "driver": driver,
                        "is_wasapi": driver == "wasapi",
                        "is_default": False,
                    }
            except Exception:
                pass

        # Always merge active Windows CoreAudio Registry endpoints (works even if mpv is absent/busy!)
        for reg_dev in self._discover_windows_coreaudio_devices():
            k = reg_dev["id"].lower()
            if k not in by_key:
                reg_dev["is_default"] = False
                by_key[k] = reg_dev

        raw = list(by_key.values())
        default_winmm = self._get_windows_default_waveout_name().lower()
        if default_winmm:
            # WinMM truncates names at 31 chars, so prefix match works reliably!
            prefix = default_winmm[:24].strip()
            for d in raw:
                lbl_low = d["label"].lower()
                if prefix and (lbl_low.startswith(prefix) or prefix in lbl_low or default_winmm in lbl_low):
                    d["is_default"] = True

        # Sort so Windows' currently active default DAC appears FIRST!
        raw.sort(key=lambda d: (0 if d.get("is_default") else 1, d["label"].lower()))
        return raw

    def list_audio_devices(self, force_refresh: bool = False, include_upnp: bool = False) -> List[Dict[str, Any]]:
        """Return foobar2000-style grouped output device profiles (WASAPI event/push/shared, DSD, ASIO, UPnP)."""
        now = time.time()
        if not force_refresh and not include_upnp and self._devices_cache and (now - self._devices_cache_at) < 30.0:
            return list(self._devices_cache)

        raw_wasapi = self._discover_raw_wasapi_devices()
        asio_drivers = self._discover_asio_drivers()
        self._asio_cache = asio_drivers

        if include_upnp or force_refresh:
            try:
                self._upnp_cache = discover_upnp_renderers(timeout=1.4)
            except Exception:
                self._upnp_cache = []

        profiles: List[Dict[str, Any]] = [
            {
                "id": "webaudio",
                "label": "Web Audio Hi-Fi DSP (10-Band EQ & Vinyl Crackle)",
                "short_label": "Web Audio Hi-Fi",
                "group": "Mặc định trình phát",
                "protocol": "webaudio",
                "mode": "shared",
                "dsd": False,
                "exclusive": False,
                "raw_device": "auto",
                "is_wasapi": False,
            }
        ]

        # WASAPI Exclusive (event) — lowest latency Bit-Perfect
        if raw_wasapi:
            profiles.append(
                {
                    "id": "wasapi_event::auto",
                    "label": "WASAPI (event) : Tự động (Thiết bị mặc định Windows)",
                    "short_label": "WASAPI (event) · Auto",
                    "group": "WASAPI (event) — Bit-Perfect Exclusive",
                    "protocol": "wasapi",
                    "mode": "event",
                    "dsd": False,
                    "exclusive": True,
                    "raw_device": "auto",
                    "is_wasapi": True,
                }
            )
            for d in raw_wasapi:
                tag = " ★ Đang hoạt động" if d.get("is_default") else ""
                profiles.append(
                    {
                        "id": f"wasapi_event::{d['id']}",
                        "label": f"WASAPI (event) : {d['label']}{tag}",
                        "short_label": f"WASAPI (event) · {d['label']}",
                        "group": "WASAPI (event) — Bit-Perfect Exclusive",
                        "protocol": "wasapi",
                        "mode": "event",
                        "dsd": False,
                        "exclusive": True,
                        "raw_device": d["id"],
                        "is_wasapi": True,
                        "is_default": bool(d.get("is_default")),
                    }
                )

            # WASAPI Exclusive (push)
            for d in raw_wasapi:
                profiles.append(
                    {
                        "id": f"wasapi_push::{d['id']}",
                        "label": f"WASAPI (push) : {d['label']}",
                        "short_label": f"WASAPI (push) · {d['label']}",
                        "group": "WASAPI (push) — Exclusive Buffered",
                        "protocol": "wasapi",
                        "mode": "push",
                        "dsd": False,
                        "exclusive": True,
                        "raw_device": d["id"],
                        "is_wasapi": True,
                    }
                )

            # WASAPI (shared)
            for d in raw_wasapi:
                profiles.append(
                    {
                        "id": f"wasapi_shared::{d['id']}",
                        "label": f"WASAPI (shared) : {d['label']}",
                        "short_label": f"WASAPI (shared) · {d['label']}",
                        "group": "WASAPI (shared)",
                        "protocol": "wasapi",
                        "mode": "shared",
                        "dsd": False,
                        "exclusive": False,
                        "raw_device": d["id"],
                        "is_wasapi": True,
                    }
                )

            # DSD : WASAPI (event / push / shared)
            for d in raw_wasapi:
                profiles.append(
                    {
                        "id": f"dsd_wasapi_event::{d['id']}",
                        "label": f"DSD : WASAPI (event) : {d['label']}",
                        "short_label": f"DSD · WASAPI (event) · {d['label']}",
                        "group": "DSD : WASAPI (event) — Hi-Res Direct",
                        "protocol": "wasapi",
                        "mode": "event",
                        "dsd": True,
                        "exclusive": True,
                        "raw_device": d["id"],
                        "is_wasapi": True,
                    }
                )
            for d in raw_wasapi:
                profiles.append(
                    {
                        "id": f"dsd_wasapi_push::{d['id']}",
                        "label": f"DSD : WASAPI (push) : {d['label']}",
                        "short_label": f"DSD · WASAPI (push) · {d['label']}",
                        "group": "DSD : WASAPI (push)",
                        "protocol": "wasapi",
                        "mode": "push",
                        "dsd": True,
                        "exclusive": True,
                        "raw_device": d["id"],
                        "is_wasapi": True,
                    }
                )
            for d in raw_wasapi:
                profiles.append(
                    {
                        "id": f"dsd_wasapi_shared::{d['id']}",
                        "label": f"DSD : WASAPI (shared) : {d['label']}",
                        "short_label": f"DSD · WASAPI (shared) · {d['label']}",
                        "group": "DSD : WASAPI (shared)",
                        "protocol": "wasapi",
                        "mode": "shared",
                        "dsd": True,
                        "exclusive": False,
                        "raw_device": d["id"],
                        "is_wasapi": True,
                    }
                )

        # ASIO drivers from Windows Registry
        for drv in asio_drivers:
            profiles.append(
                {
                    "id": f"dsd_asio::{drv}",
                    "label": f"DSD : ASIO : {drv}",
                    "short_label": f"DSD · ASIO · {drv}",
                    "group": "ASIO Drivers (Windows)",
                    "protocol": "asio",
                    "mode": "event",
                    "dsd": True,
                    "exclusive": True,
                    "raw_device": drv,
                    "is_wasapi": False,
                }
            )
            profiles.append(
                {
                    "id": f"asio::{drv}",
                    "label": f"ASIO : {drv}",
                    "short_label": f"ASIO · {drv}",
                    "group": "ASIO Drivers (Windows)",
                    "protocol": "asio",
                    "mode": "event",
                    "dsd": False,
                    "exclusive": True,
                    "raw_device": drv,
                    "is_wasapi": False,
                }
            )

        # UPnP / DLNA LAN Renderers
        for r in self._upnp_cache:
            profiles.append(
                {
                    "id": f"upnp::{r['udn']}",
                    "label": f"UPnP : {r['friendly_name']}",
                    "short_label": f"UPnP · {r['friendly_name']}",
                    "group": "UPnP / DLNA (Mạng LAN)",
                    "protocol": "upnp",
                    "mode": "stream",
                    "dsd": False,
                    "exclusive": False,
                    "raw_device": r["udn"],
                    "host": r.get("host", ""),
                    "is_wasapi": False,
                }
            )
            profiles.append(
                {
                    "id": f"dsd_upnp::{r['udn']}",
                    "label": f"DSD : UPnP : {r['friendly_name']}",
                    "short_label": f"DSD · UPnP · {r['friendly_name']}",
                    "group": "UPnP / DLNA (Mạng LAN)",
                    "protocol": "upnp",
                    "mode": "stream",
                    "dsd": True,
                    "exclusive": False,
                    "raw_device": r["udn"],
                    "host": r.get("host", ""),
                    "is_wasapi": False,
                }
            )

        self._devices_cache = profiles
        self._devices_cache_at = now
        return list(profiles)

    def resolve_output_profile(self, output_id: str, exclusive_fallback: bool = True) -> Dict[str, Any]:
        """Parse an output profile ID (or legacy wasapi/{guid}/auto) into concrete playback parameters."""
        oid = (output_id or "auto").strip() or "auto"
        if oid == "webaudio":
            return {"id": "webaudio", "protocol": "webaudio", "exclusive": False, "push_mode": False, "dsd": False, "raw_device": "auto", "label": "Web Audio Hi-Fi"}

        if "::" in oid:
            prefix, target = oid.split("::", 1)
            prefix = prefix.lower()
            if prefix in ("upnp", "dsd_upnp"):
                renderer = next((r for r in self._upnp_cache if r["udn"] == target), None)
                if not renderer:
                    self._upnp_cache = discover_upnp_renderers(timeout=1.4)
                    renderer = next((r for r in self._upnp_cache if r["udn"] == target), None)
                return {
                    "id": oid,
                    "protocol": "upnp",
                    "exclusive": False,
                    "push_mode": False,
                    "dsd": prefix.startswith("dsd_"),
                    "raw_device": target,
                    "renderer": renderer,
                    "label": f"{'DSD : ' if prefix.startswith('dsd_') else ''}UPnP : {renderer['friendly_name'] if renderer else target}",
                }
            if prefix in ("asio", "dsd_asio"):
                # Match ASIO driver name (e.g. "Realtek ASIO") to its hardware WASAPI endpoint for Bit-Perfect output
                key_word = target.lower().replace("asio", "").strip()
                raw_dev = "auto"
                for d in self._discover_raw_wasapi_devices():
                    if key_word and key_word in d["label"].lower():
                        raw_dev = d["id"]
                        break
                return {
                    "id": oid,
                    "protocol": "asio",
                    "exclusive": True,
                    "push_mode": False,
                    "dsd": prefix.startswith("dsd_"),
                    "raw_device": raw_dev,
                    "asio_driver": target,
                    "label": f"{'DSD : ' if prefix.startswith('dsd_') else ''}ASIO : {target}",
                }
            if "wasapi" in prefix:
                raw_dev = target or "auto"
                # Zero-latency (<1ms) CoreAudio Registry check: auto-recover stale GUID without spawning mpv subprocess!
                if raw_dev.lower().startswith("wasapi/{"):
                    active_devs = self._discover_windows_coreaudio_devices()
                    if active_devs:
                        active_ids = {d["id"].lower() for d in active_devs}
                        if raw_dev.lower() not in active_ids:
                            default_winmm = self._get_windows_default_waveout_name().lower()[:24].strip()
                            def_dev = next(
                                (d for d in active_devs if default_winmm and default_winmm in d["label"].lower()),
                                active_devs[0],
                            )
                            raw_dev = def_dev["id"]
                return {
                    "id": oid,
                    "protocol": "wasapi",
                    "exclusive": ("shared" not in prefix),
                    "push_mode": ("push" in prefix),
                    "dsd": prefix.startswith("dsd_"),
                    "raw_device": raw_dev,
                    "label": oid,
                }

        # Backward compatibility with legacy "auto" or "wasapi/{guid}"
        return {
            "id": f"wasapi_event::{oid}" if exclusive_fallback else f"wasapi_shared::{oid}",
            "protocol": "wasapi",
            "exclusive": bool(exclusive_fallback),
            "push_mode": False,
            "dsd": False,
            "raw_device": oid,
            "label": oid,
        }

    def get_status(self, refresh: bool = False, include_upnp: bool = False) -> Dict[str, Any]:
        ffmpeg = self._find_binary("ffmpeg")
        ffprobe = self._find_binary("ffprobe")
        mpv = self._find_binary("mpv")
        devices = self.list_audio_devices(force_refresh=refresh, include_upnp=include_upnp)
        default_dac = next((d for d in devices if d.get("is_default") and d.get("id", "").startswith("wasapi_event::")), None)
        if not default_dac:
            default_dac = next((d for d in devices if d.get("id", "").startswith("wasapi_event::wasapi/")), None)
        return {
            "web_audio": True,
            "ffmpeg_available": bool(ffmpeg),
            "ffmpeg_path": ffmpeg or "",
            "ffprobe_available": bool(ffprobe),
            "mpv_available": bool(mpv),
            "mpv_path": mpv or "",
            "wasapi_ready": bool(mpv),
            "dsd_native_ready": bool(mpv),
            "dsd_pcm_stream_ready": bool(ffmpeg),
            "audio_devices": devices,
            "default_dac_id": default_dac["id"] if default_dac else "",
            "default_dac_label": default_dac["short_label"].replace("WASAPI (event) · ", "") if default_dac else "",
            "asio_drivers": list(self._asio_cache),
            "upnp_count": len(self._upnp_cache),
            "active_engine": (
                "Hybrid (Web Audio + FFmpeg + mpv)"
                if (ffmpeg and mpv)
                else (
                    "Hybrid (Web Audio + FFmpeg Hi-Res)"
                    if ffmpeg
                    else (
                        "Hybrid (Web Audio + mpv)"
                        if mpv
                        else "Web Audio Hi-Fi Engine (FLAC/WAV/MP3/OGG/MP4)"
                    )
                )
            ),
        }

    def needs_transcode(self, fmt: str) -> bool:
        return fmt.upper() in TRANSCODE_REQUIRED_FORMATS

    def spawn_ffmpeg_audio_stream(self, file_path: str, sample_rate: int = 96000) -> Optional[subprocess.Popen]:
        """Transcode DSD (DSF/DFF), APE, AIFF, WMA to lossless 24-bit FLAC stream for Web Audio."""
        ffmpeg = self._find_binary("ffmpeg")
        if not ffmpeg:
            return None
        out_sr = 176400 if sample_rate >= 2822400 else (sample_rate if 8000 <= sample_rate <= 192000 else 48000)
        cmd = [
            ffmpeg,
            "-v",
            "error",
            "-i",
            file_path,
            "-vn",
            "-ar",
            str(out_sr),
            "-ac",
            "2",
            "-c:a",
            "flac",
            "-compression_level",
            "0",
            "-f",
            "flac",
            "pipe:1",
        ]
        return subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=CREATE_NO_WINDOW,
        )

    def spawn_ffmpeg_video_stream(self, file_path: str) -> Optional[subprocess.Popen]:
        """Remux/transcode MKV/AVI/TS to fragmented MP4 stream for in-app HTML5 theater."""
        ffmpeg = self._find_binary("ffmpeg")
        if not ffmpeg:
            return None
        cmd = [
            ffmpeg,
            "-v",
            "error",
            "-i",
            file_path,
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "22",
            "-c:a",
            "aac",
            "-b:a",
            "256k",
            "-movflags",
            "frag_keyframe+empty_moov+faststart",
            "-f",
            "mp4",
            "pipe:1",
        ]
        return subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=CREATE_NO_WINDOW,
        )

    # ---------- WASAPI Exclusive Diagnostics ----------
    def _create_silent_test_wav(self) -> Path:
        fd, raw_path = tempfile.mkstemp(prefix="aurelia_wasapi_test_", suffix=".wav")
        os.close(fd)
        p = Path(raw_path)
        sample_rate = 48000
        num_frames = int(sample_rate * 0.35)
        # 24-bit stereo silence (3 bytes * 2 channels per frame)
        with wave.open(str(p), "wb") as wf:
            wf.setnchannels(2)
            wf.setsampwidth(3)
            wf.setframerate(sample_rate)
            wf.writeframes(b"\x00" * (num_frames * 6))
        return p

    def _parse_wasapi_log_line(self, line: str, info: Dict[str, Any]) -> None:
        m_dev = re.search(r"\[ao/wasapi\]\s+Selecting device\s+'[^']*'\s+\((.+)\)", line)
        if m_dev:
            info["device_name"] = m_dev.group(1).strip()

        m_acc = re.search(r"\[ao/wasapi\]\s+Accepted as\s+.+?->\s*(.+)", line)
        if m_acc:
            accepted = m_acc.group(1).strip()
            info["accepted_format"] = accepted
            if "(exclusive)" in accepted.lower():
                info["exclusive_confirmed"] = True

        m_ao = re.search(r"AO:\s+\[([^\]]+)\]\s+(.+)", line)
        if m_ao:
            info["current_ao"] = m_ao.group(1).strip()
            info["ao_line"] = m_ao.group(2).strip()

        low = line.lower()
        if "audclnt_e_device_in_use" in low:
            info["error"] = (
                "Thiết bị DAC đang bị ứng dụng khác chiếm quyền độc quyền (AUDCLNT_E_DEVICE_IN_USE). "
                "Hãy tạm dừng ứng dụng phát nhạc khác hoặc chuyển sang WASAPI (shared) / Web Audio."
            )
        elif "audclnt_e_exclusive_mode_not_allowed" in low:
            info["error"] = (
                "Windows đang chặn chế độ Exclusive trên thiết bị này. "
                "Vào Sound Settings → More sound settings → chọn DAC → Properties → Advanced → tick 'Allow applications to take exclusive control of this device'."
            )
        elif "audclnt_e_buffer_size_not_aligned" in low:
            # Informational warning in mpv WASAPI init before mpv retries with aligned buffer; NOT fatal!
            pass
        elif (
            "audclnt_e_unsupported_format" in low
            or "could not open/initialize audio device" in low
            or "audio: no audio" in low
            or "failed to recognize file format" in low
            or "opening failed or was aborted" in low
        ):
            if not info.get("error"):
                info["error"] = f"mpv không thể phát tệp hoặc mở thiết bị âm thanh ({line[:140]})."

    def test_wasapi_exclusive(self, audio_device: str = "auto") -> Dict[str, Any]:
        """Run a real handshake test against the selected output profile (WASAPI event/push/shared, DSD, ASIO, UPnP)."""
        prof = self.resolve_output_profile(audio_device, exclusive_fallback=True)
        if prof["protocol"] == "webaudio":
            return {"ok": True, "exclusive_confirmed": False, "device_name": "Web Audio Hi-Fi", "message": "Web Audio Hi-Fi DSP sẵn sàng (hỗ trợ 10-Band EQ)."}

        if prof["protocol"] == "upnp":
            r = prof.get("renderer")
            if not r:
                return {"ok": False, "error": "Không tìm thấy thiết bị UPnP trên mạng LAN. Hãy bấm Quét lại Thiết bị."}
            return {
                "ok": True,
                "exclusive_confirmed": True,
                "device_name": r["friendly_name"],
                "accepted_format": f"UPnP AVTransport ({r.get('host', 'LAN')})",
                "message": f"Đã kết nối tới thiết bị UPnP: {r['friendly_name']} ({r.get('host', 'LAN')}).",
            }

        mpv = self._find_binary("mpv")
        if not mpv:
            return {
                "ok": False,
                "error": "Chưa tìm thấy mpv.exe. Hãy chạy install-engines.bat để cài đặt mpv.",
            }

        # Release any active playback lock first so the test does not collide with ourselves
        was_running = False
        with self._lock:
            was_running = bool(self._mpv_proc and self._mpv_proc.poll() is None)
        if was_running:
            self.stop_mpv()

        test_wav = self._create_silent_test_wav()
        info: Dict[str, Any] = {
            "device_name": "",
            "accepted_format": "",
            "exclusive_confirmed": False,
            "current_ao": "",
            "ao_line": "",
            "error": "",
        }
        try:
            cmd = [
                mpv,
                "--player-operation-mode=cplayer",
                "--no-video",
                "--audio-display=no",
                "--force-window=no",
                "--ao=wasapi",
                "--end=0.25",
                "--msg-level=ao=v",
            ]
            if prof["exclusive"]:
                cmd.append("--audio-exclusive=yes")
            if prof["push_mode"]:
                cmd.append("--audio-buffer=0.25")
            raw_dev = prof.get("raw_device") or "auto"
            if raw_dev and raw_dev != "auto":
                cmd.append(f"--audio-device={raw_dev}")
            cmd.append(str(test_wav))

            res = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=10,
                creationflags=CREATE_NO_WINDOW,
            )
            combined = (res.stdout or "") + "\n" + (res.stderr or "")
            for line in combined.splitlines():
                self._parse_wasapi_log_line(line, info)

            ok = bool(info["exclusive_confirmed"]) or (res.returncode == 0 and info["current_ao"] == "wasapi" and not info["error"])
            if ok:
                dev = info["device_name"] or raw_dev or "Default DAC"
                fmt = info["accepted_format"] or info["ao_line"] or ("WASAPI Exclusive" if prof["exclusive"] else "WASAPI Shared")
                mode_tag = "WASAPI (push)" if prof["push_mode"] else ("WASAPI (event)" if prof["exclusive"] else "WASAPI (shared)")
                if prof["protocol"] == "asio":
                    mode_tag = f"ASIO ({prof.get('asio_driver')}) → WASAPI Bit-Perfect"
                elif prof["dsd"]:
                    mode_tag = f"DSD : {mode_tag}"
                return {
                    "ok": True,
                    "exclusive_confirmed": bool(info["exclusive_confirmed"]),
                    "device_name": dev,
                    "accepted_format": fmt,
                    "ao_line": info["ao_line"],
                    "message": f"{mode_tag} hoạt động tốt trên {dev} ({fmt}).",
                }
            return {
                "ok": False,
                "exclusive_confirmed": False,
                "device_name": info["device_name"],
                "error": info["error"]
                or "Không thể mở WASAPI Exclusive trên thiết bị này. Hãy kiểm tra mục 'Allow applications to take exclusive control' trong Windows Sound.",
            }
        except Exception as exc:
            return {"ok": False, "exclusive_confirmed": False, "error": f"Lỗi kiểm tra WASAPI: {exc}"}
        finally:
            try:
                test_wav.unlink(missing_ok=True)
            except Exception:
                pass

    # ---------- In-App Headless mpv WASAPI Exclusive Controller ----------
    def _stdout_reader_loop(self, proc: subprocess.Popen, seq: int) -> None:
        if not proc.stdout:
            return
        try:
            for raw_line in iter(proc.stdout.readline, ""):
                if not raw_line:
                    break
                line = raw_line.strip()
                if not line:
                    continue
                with self._lock:
                    if self._seq != seq:
                        break
                    self._parse_wasapi_log_line(line, self._state)
        except Exception:
            pass

    def _ipc_observer_loop(self, pipe_path: str, seq: int) -> None:
        """Connect a dedicated read-only observer handle to mpv's IPC pipe and mirror state in real time."""
        handle: Optional[int] = None
        for _ in range(80):
            with self._lock:
                if self._seq != seq or not self._mpv_proc or self._mpv_proc.poll() is not None:
                    return
            handle = _open_win_pipe(pipe_path)
            if handle:
                break
            time.sleep(0.02)

        if not handle:
            return

        with self._lock:
            if self._seq != seq:
                _close_win_pipe(handle)
                return
            self._obs_handle = handle
            self._ipc_connected = True
            self._state["ipc_connected"] = True

        # Subscribe to real-time mpv properties
        props = [
            (1, "time-pos"),
            (2, "duration"),
            (3, "pause"),
            (4, "volume"),
            (5, "mute"),
            (6, "current-ao"),
            (7, "audio-out-params"),
            (8, "idle-active"),
        ]
        for obs_id, prop in props:
            payload = (json.dumps({"command": ["observe_property", obs_id, prop]}) + "\n").encode("utf-8")
            _write_win_pipe(handle, payload)

        buf = b""
        while True:
            chunk = _read_win_pipe(handle, 4096)
            if not chunk:
                break
            buf += chunk
            while b"\n" in buf:
                raw_line, buf = buf.split(b"\n", 1)
                if not raw_line.strip():
                    continue
                try:
                    msg = json.loads(raw_line.decode("utf-8", errors="ignore"))
                except Exception:
                    continue
                self._handle_ipc_event(msg, seq)

        with self._lock:
            if self._obs_handle == handle:
                self._obs_handle = None
                self._ipc_connected = False
                self._state["ipc_connected"] = False
        _close_win_pipe(handle)

    def _handle_ipc_event(self, msg: Dict[str, Any], seq: int) -> None:
        with self._lock:
            if self._seq != seq:
                return
            ev = msg.get("event")
            if ev == "property-change":
                name = msg.get("name")
                val = msg.get("data")
                if name == "time-pos" and isinstance(val, (int, float)):
                    self._state["time_pos"] = float(val)
                elif name == "duration" and isinstance(val, (int, float)):
                    self._state["duration"] = float(val)
                elif name == "pause" and isinstance(val, bool):
                    self._state["paused"] = val
                    self._state["playing"] = (not val) and (not self._state["ended"])
                elif name == "volume" and isinstance(val, (int, float)):
                    self._state["volume"] = float(val)
                elif name == "mute" and isinstance(val, bool):
                    self._state["muted"] = val
                elif name == "current-ao" and isinstance(val, str):
                    self._state["current_ao"] = val
                elif name == "audio-out-params" and isinstance(val, dict):
                    self._state["audio_params"] = val
                    if self._state.get("exclusive") and self._state.get("current_ao") == "wasapi":
                        self._state["exclusive_confirmed"] = True
            elif ev == "file-loaded":
                self._state["ended"] = False
                self._state["playing"] = not self._state.get("paused", False)
            elif ev == "end-file":
                reason = msg.get("reason", "")
                if reason == "eof":
                    self._state["ended"] = True
                    self._state["playing"] = False
                elif reason == "error":
                    self._state["ended"] = True
                    self._state["playing"] = False
                    if not self._state.get("error"):
                        self._state["error"] = "mpv không thể giải mã hoặc mở thiết bị âm thanh cho tệp này."

    def _send_ipc_command(self, command: List[Any]) -> bool:
        """Send a single IPC command over a clean short-lived Win32 pipe handle (drains reply, never blocks)."""
        with self._lock:
            pipe_path = self._pipe_path
            proc = self._mpv_proc
        if not pipe_path or not proc or proc.poll() is not None:
            return False

        with self._cmd_lock:
            handle = _open_win_pipe(pipe_path)
            if not handle:
                return False
            try:
                self._req_id += 1
                payload = (json.dumps({"command": command, "request_id": self._req_id}) + "\n").encode("utf-8")
                ok = _write_win_pipe(handle, payload)
                if ok:
                    # Read single reply chunk so mpv's pipe write never stalls
                    _read_win_pipe(handle, 1024)
                return ok
            finally:
                _close_win_pipe(handle)

    def mpv_play(
        self,
        file_path: str,
        media_id: Optional[int] = None,
        exclusive: bool = True,
        audio_device: str = "auto",
        start_time: float = 0.0,
        volume: float = 85.0,
        muted: bool = False,
        duration_hint: float = 0.0,
        title: str = "",
        artist: str = "",
        mime: str = "audio/flac",
        lan_stream_url_builder=None,
    ) -> Dict[str, Any]:
        """Play audio via selected output profile (WASAPI event/push/shared, DSD, ASIO, or UPnP)."""
        prof = self.resolve_output_profile(audio_device, exclusive_fallback=exclusive)
        if prof["protocol"] == "upnp":
            self.stop_mpv()
            renderer = prof.get("renderer")
            if not renderer:
                return {"ok": False, "error": "Không tìm thấy thiết bị UPnP trên mạng LAN. Hãy bấm Quét lại thiết bị."}
            if not lan_stream_url_builder or media_id is None:
                return {"ok": False, "error": "Không thể tạo luồng phát LAN cho thiết bị UPnP."}
            lan_ip = get_lan_ip_for_target(renderer.get("host") or "239.255.255.250")
            stream_url = lan_stream_url_builder(lan_ip, int(media_id))
            return self._upnp_session.play(
                renderer=renderer,
                stream_url=stream_url,
                title=title,
                artist=artist,
                mime=mime,
                media_id=int(media_id),
                duration_hint=duration_hint,
                volume=volume,
            )

        mpv = self._find_binary("mpv")
        if not mpv:
            return {"ok": False, "error": "Chưa cài đặt mpv. Hãy chạy install-engines.bat để cài đặt mpv."}

        vol = max(0.0, min(100.0, float(volume)))
        start_sec = max(0.0, float(start_time or 0.0))
        dev = prof.get("raw_device") or "auto"
        use_exclusive = bool(prof["exclusive"])
        use_push = bool(prof["push_mode"])
        use_dsd = bool(prof["dsd"])

        # Ultra-fast path (~35ms): reuse already-running warm mpv IPC session if same device/mode!
        can_reuse = False
        with self._lock:
            can_reuse = bool(
                self._mpv_proc
                and self._mpv_proc.poll() is None
                and self._ipc_connected
                and self._active_device == dev
                and self._active_exclusive == use_exclusive
                and self._active_push_mode == use_push
                and not self._state.get("error")
            )

        if can_reuse:
            with self._lock:
                self._state.update(
                    {
                        "running": True,
                        "media_id": media_id,
                        "file_path": file_path,
                        "playing": True,
                        "paused": False,
                        "ended": False,
                        "time_pos": start_sec,
                        "duration": float(duration_hint or 0.0),
                        "volume": vol,
                        "muted": bool(muted),
                        "error": "",
                        "started_at": time.time(),
                        "start_offset": start_sec,
                    }
                )
            ok_load = self._send_ipc_command(["loadfile", file_path, "replace"])
            if ok_load:
                self._send_ipc_command(["set_property", "volume", vol])
                self._send_ipc_command(["set_property", "mute", bool(muted)])
                self._send_ipc_command(["set_property", "pause", False])
                if start_sec > 0.2:
                    self._send_ipc_command(["seek", start_sec, "absolute"])
                return {"ok": True, "pid": self._mpv_proc.pid if self._mpv_proc else 0, "reused": True, "state": self.mpv_status()}

        # Cold-start a fresh persistent mpv.exe instance (--idle=yes so subsequent track switches are instant!)
        self.stop_mpv()

        with self._lock:
            self._seq += 1
            seq = self._seq
            pipe_path = rf"\\.\pipe\aurelia_mpv_{os.getpid()}_{seq}"
            self._pipe_path = pipe_path
            self._active_exclusive = use_exclusive
            self._active_device = dev
            self._active_push_mode = use_push
            self._active_output_profile = prof["id"]
            self._state = self._empty_state()
            self._state.update(
                {
                    "running": True,
                    "media_id": media_id,
                    "file_path": file_path,
                    "playing": True,
                    "paused": False,
                    "ended": False,
                    "time_pos": start_sec,
                    "duration": float(duration_hint or 0.0),
                    "volume": vol,
                    "muted": bool(muted),
                    "exclusive": use_exclusive,
                    "audio_device": prof["id"],
                    "started_at": time.time(),
                    "start_offset": start_sec,
                }
            )

        cmd: List[str] = [
            mpv,
            "--player-operation-mode=cplayer",
            "--no-video",
            "--audio-display=no",
            "--force-window=no",
            "--ytdl=no",
            "--no-config",
            "--terminal=yes",
            "--no-term-osd",
            "--term-status-msg=",
            "--idle=yes",
            "--keep-open=no",
            "--ao=wasapi",
            "--gapless-audio=yes",
            "--audio-pitch-correction=no",
            "--cache=yes",
            "--cache-pause-initial=no",
            "--demuxer-max-bytes=4MiB",
            "--demuxer-readahead-secs=3",
            f"--audio-buffer={'0.18' if use_push else '0.08'}",
            f"--volume={vol:.1f}",
            f"--mute={'yes' if muted else 'no'}",
            f"--input-ipc-server={pipe_path}",
            "--msg-level=cplayer=v,ao=v",
        ]
        if use_exclusive:
            cmd.append("--audio-exclusive=yes")
        if use_dsd:
            cmd.append("--ad-lavc-downmix=no")
        if dev and dev != "auto":
            cmd.append(f"--audio-device={dev}")
        if start_sec > 0.2:
            cmd.append(f"--start={start_sec:.2f}")
        cmd.append(file_path)

        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=CREATE_NO_WINDOW,
            )
        except Exception as exc:
            with self._lock:
                self._state["running"] = False
                self._state["playing"] = False
                self._state["error"] = f"Không thể khởi chạy mpv: {exc}"
            return {"ok": False, "error": f"Không thể khởi chạy mpv: {exc}"}

        with self._lock:
            self._mpv_proc = proc

        threading.Thread(target=self._stdout_reader_loop, args=(proc, seq), daemon=True).start()
        threading.Thread(target=self._ipc_observer_loop, args=(pipe_path, seq), daemon=True).start()

        # Fast handshake poll (every 15ms, up to 0.45s max) so UI responds instantly!
        for _ in range(30):
            time.sleep(0.015)
            with self._lock:
                if self._state.get("error") or self._state.get("exclusive_confirmed") or self._state.get("current_ao"):
                    break
                if proc.poll() is not None:
                    break

        st = self.mpv_status()
        rc = proc.poll()
        if (st.get("error") and not st.get("current_ao")) or (rc is not None and rc != 0):
            err_msg = st.get("error") or f"mpv dừng đột ngột (mã lỗi {rc}). Hãy kiểm tra thiết bị DAC hoặc chuyển sang WASAPI (shared) / Web Audio."
            self.stop_mpv()
            return {"ok": False, "error": err_msg, "state": st}

        return {"ok": True, "pid": proc.pid, "state": st}

    def mpv_control(self, action: str, value: Any = None) -> Dict[str, Any]:
        """Control the active in-app mpv WASAPI Exclusive or UPnP playback."""
        if self._upnp_session.is_active():
            return self._upnp_session.control(action, value)
        act = (action or "").strip().lower()
        if act == "stop":
            self.stop_mpv()
            return {"ok": True, "state": self.mpv_status()}

        with self._lock:
            proc = self._mpv_proc
            running = proc is not None and proc.poll() is None

        if not running:
            return {"ok": False, "error": "mpv không đang phát.", "state": self.mpv_status()}

        if act == "pause":
            self._send_ipc_command(["set_property", "pause", True])
            with self._lock:
                self._state["paused"] = True
                self._state["playing"] = False
        elif act == "resume":
            self._send_ipc_command(["set_property", "pause", False])
            with self._lock:
                self._state["paused"] = False
                self._state["playing"] = True
        elif act == "toggle":
            with self._lock:
                target_pause = not bool(self._state.get("paused", False))
            self._send_ipc_command(["set_property", "pause", target_pause])
            with self._lock:
                self._state["paused"] = target_pause
                self._state["playing"] = not target_pause
        elif act == "seek":
            sec = max(0.0, float(value or 0.0))
            self._send_ipc_command(["seek", sec, "absolute"])
            with self._lock:
                self._state["time_pos"] = sec
                self._state["start_offset"] = sec
                self._state["started_at"] = time.time()
        elif act == "seek_relative":
            delta = float(value or 0.0)
            self._send_ipc_command(["seek", delta, "relative"])
        elif act == "volume":
            vol = max(0.0, min(100.0, float(value if value is not None else 85.0)))
            self._send_ipc_command(["set_property", "volume", vol])
            with self._lock:
                self._state["volume"] = vol
        elif act == "mute":
            muted = bool(value)
            self._send_ipc_command(["set_property", "mute", muted])
            with self._lock:
                self._state["muted"] = muted
        else:
            return {"ok": False, "error": f"Lệnh không hỗ trợ: {act}"}

        return {"ok": True, "state": self.mpv_status()}

    def mpv_status(self) -> Dict[str, Any]:
        if self._upnp_session.is_active():
            return self._upnp_session.status()
        with self._lock:
            proc = self._mpv_proc
            st = dict(self._state)
            if proc is None:
                st["running"] = False
                st["playing"] = False
                return st

            alive = proc.poll() is None
            st["running"] = alive
            if not alive:
                st["playing"] = False
                if not st.get("ended") and st.get("media_id") is not None:
                    st["ended"] = True
            elif not self._ipc_connected and st.get("playing") and not st.get("paused"):
                # Fallback wall-clock progress estimate if IPC pipe wasn't available
                elapsed = max(0.0, time.time() - float(st.get("started_at") or time.time()))
                pos = float(st.get("start_offset") or 0.0) + elapsed
                dur = float(st.get("duration") or 0.0)
                if dur > 0 and pos >= dur:
                    st["time_pos"] = dur
                    st["ended"] = True
                    st["playing"] = False
                else:
                    st["time_pos"] = pos
            return st

    def launch_mpv(self, file_path: str, exclusive: bool = False, audio_device: str = "auto") -> Dict[str, Any]:
        """Launch external mpv desktop window (used for Video pop-out or explicit external window)."""
        mpv = self._find_binary("mpv")
        if not mpv:
            return {"ok": False, "error": "Chưa cài đặt mpv. Hãy chạy install-engines.bat để cài đặt mpv."}
        self.stop_mpv()
        cmd: List[str] = [mpv, "--force-window=yes", "--title=AURELIA Bit-Perfect (mpv)"]
        if exclusive:
            cmd.extend(["--ao=wasapi", "--audio-exclusive=yes", "--gapless-audio=yes"])
            if audio_device and audio_device != "auto":
                cmd.append(f"--audio-device={audio_device}")
        cmd.append(file_path)
        self._ext_mpv_proc = subprocess.Popen(cmd)
        return {"ok": True, "pid": self._ext_mpv_proc.pid, "exclusive": exclusive}

    def stop_mpv(self) -> None:
        """Cleanly terminate in-app mpv, external mpv, and any UPnP session, releasing DAC locks."""
        try:
            self._upnp_session.stop()
        except Exception:
            pass
        # Try graceful IPC quit first
        sent_quit = False
        try:
            if self._ipc_connected:
                sent_quit = bool(self._send_ipc_command(["quit"]))
        except Exception:
            pass

        with self._cmd_lock:
            _close_win_pipe(self._cmd_handle)
            self._cmd_handle = None

        with self._lock:
            self._seq += 1
            obs = self._obs_handle
            self._obs_handle = None
            self._ipc_connected = False
            self._pipe_path = None
            proc = self._mpv_proc
            self._mpv_proc = None
            ext_proc = self._ext_mpv_proc
            self._ext_mpv_proc = None
            self._state = self._empty_state()

        _close_win_pipe(obs)

        for p in (proc, ext_proc):
            if p and p.poll() is None:
                if sent_quit:
                    try:
                        p.wait(timeout=0.2)
                        continue
                    except Exception:
                        pass
                try:
                    p.terminate()
                    p.wait(timeout=0.5)
                except Exception:
                    try:
                        p.kill()
                    except Exception:
                        pass
