"""AURELIA – Hi-Fi Music & Media Center (Desktop Server + Native App Launcher)."""

from __future__ import annotations

import argparse
import atexit
import json
import mimetypes
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

APP_VERSION = "3.0.9"

if getattr(sys, "frozen", False):
    BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
    APP_ROOT = Path(sys.executable).resolve().parent
else:
    BUNDLE_ROOT = Path(__file__).resolve().parent
    APP_ROOT = BUNDLE_ROOT

WEB_DIR = BUNDLE_ROOT / "web"
DATA_DIR = APP_ROOT / "data"
ART_DIR = DATA_DIR / "art"
DEMO_DIR = APP_ROOT / "demo_media"
DB_PATH = DATA_DIR / "aurelia.db"

sys.path.insert(0, str(BUNDLE_ROOT))

from backend.cloud_proxy import (
    autoload_google_oauth_json,
    finish_google_oauth,
    finish_onedrive_oauth,
    get_google_oauth_status,
    get_onedrive_oauth_status,
    import_google_oauth_json,
    list_google_drive_folders,
    list_onedrive_folders,
    open_cloud_stream,
    refresh_google_access_token,
    refresh_onedrive_access_token,
    scan_google_drive,
    scan_onedrive,
    start_google_oauth,
    start_onedrive_oauth,
)
from backend.cue_nrg import build_pcm_wav_header, parse_cue_file, parse_nrg_file
from backend.database import AureliaDB
from backend.lyrics import fetch_artist_bio_online, find_local_lyrics, search_lyrics_online
from backend.media_engine import MediaEngineManager
from backend.metadata import cache_folder_artwork, extract_metadata, find_folder_cover_file
from backend.scanner import (
    browse_local_cloud_dir,
    cancel_scan_job,
    detect_local_cloud_folders,
    generate_demo_album,
    get_bg_sync_status,
    get_scan_job,
    refresh_folder_artworks,
    scan_folder,
    start_background_incremental_sync,
    start_scan_job,
)
from backend.tray import AureliaTray
from backend.youtube_search import search_youtube

# Ensure accurate MIME types for Hi-Res audio & video formats
EXTRA_MIMES = {
    ".flac": "audio/flac",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".alac": "audio/mp4",
    ".aiff": "audio/aiff",
    ".dsf": "audio/dsd",
    ".dff": "audio/dsd",
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
    ".vtt": "text/vtt; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
}
for _ext, _mime in EXTRA_MIMES.items():
    mimetypes.add_type(_mime, _ext)


def _guess_mime(path_or_name: str) -> str:
    ext = os.path.splitext(path_or_name)[1].lower()
    if ext in EXTRA_MIMES:
        return EXTRA_MIMES[ext]
    mt, _ = mimetypes.guess_type(path_or_name)
    return mt or "application/octet-stream"


def _pick_folder_native(initial_dir: str = "") -> str:
    """Open a native Windows folder picker dialog using tkinter."""
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        kwargs: Dict[str, Any] = {"title": "Chọn thư mục chứa nhạc / video cho AURELIA"}
        if initial_dir and os.path.isdir(initial_dir):
            kwargs["initialdir"] = initial_dir
        folder = filedialog.askdirectory(**kwargs)
        root.destroy()
        return folder or ""
    except Exception:
        return ""


def _pick_files_native(initial_dir: str = "") -> list[str]:
    """Open a native Windows multi-file picker dialog using tkinter."""
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        kwargs: Dict[str, Any] = {
            "title": "Chọn file nhạc Hi-Res / Video để phát trong AURELIA",
            "filetypes": [
                (
                    "All Supported Media",
                    "*.dsf *.dff *.flac *.wav *.aiff *.alac *.ape *.mp3 *.aac *.m4a *.ogg *.opus *.wma *.nrg *.cue *.mp4 *.mkv *.mov *.avi *.webm *.wmv *.ts *.m4v",
                ),
                ("Hi-Res, Lossless, NRG & CUE", "*.dsf *.dff *.flac *.wav *.aiff *.alac *.ape *.nrg *.cue"),
                ("Audio Files", "*.mp3 *.aac *.m4a *.ogg *.opus *.wma"),
                ("Video Files", "*.mp4 *.mkv *.mov *.avi *.webm *.wmv *.ts *.m4v"),
                ("All Files", "*.*"),
            ],
        }
        if initial_dir and os.path.isdir(initial_dir):
            kwargs["initialdir"] = initial_dir
        files = filedialog.askopenfilenames(**kwargs)
        root.destroy()
        return list(files) if files else []
    except Exception:
        return []


def _pick_json_file_native() -> str:
    """Open a native Windows file picker for Google OAuth client_secret_*.json."""
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        fpath = filedialog.askopenfilename(
            title="Chọn tệp Google OAuth JSON (client_secret_*.json)",
            filetypes=[("Google OAuth JSON", "*.json"), ("All Files", "*.*")],
        )
        root.destroy()
        return fpath or ""
    except Exception:
        return ""


_lan_stream_lock = threading.Lock()
_lan_stream_server: Optional[ThreadingHTTPServer] = None
_lan_stream_port: int = 0


def _ensure_lan_stream_port(db: AureliaDB, engine: MediaEngineManager) -> int:
    """Start an on-demand 0.0.0.0 HTTP stream endpoint only when casting to a LAN UPnP renderer."""
    global _lan_stream_server, _lan_stream_port
    with _lan_stream_lock:
        if _lan_stream_server is not None and _lan_stream_port > 0:
            return _lan_stream_port
        srv = ThreadingHTTPServer(("0.0.0.0", 0), make_handler(db, engine))
        _lan_stream_server = srv
        _lan_stream_port = int(srv.server_address[1])
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        return _lan_stream_port


def _srt_to_vtt(raw_text: str) -> str:
    """Convert .srt subtitles to WebVTT on the fly for HTML5 <track>."""
    cleaned = raw_text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = re.sub(r"(\d{2}:\d{2}:\d{2}),(\d{3})", r"\1.\2", cleaned)
    return "WEBVTT\n\n" + cleaned.strip() + "\n"


def _oauth_result_html(ok: bool, title: str, subtitle: str) -> bytes:
    color = "#52d19b" if ok else "#ef6f6c"
    icon = "✓" if ok else "✕"
    html = f"""<!DOCTYPE html>
<html lang="vi"><head><meta charset="utf-8"><title>AURELIA — Google OAuth</title>
<style>
  body {{ margin:0; min-height:100vh; display:grid; place-items:center; background:#0b0d11; color:#f2f4f8; font-family:'Segoe UI Variable','Segoe UI',sans-serif; }}
  .card {{ max-width:460px; padding:32px; border-radius:18px; background:#151922; border:1px solid rgba(255,255,255,0.09); text-align:center; box-shadow:0 24px 60px rgba(0,0,0,0.55); }}
  .ico {{ width:54px; height:54px; margin:0 auto 14px; border-radius:50%; display:grid; place-items:center; font-size:26px; font-weight:700; color:{color}; background:rgba(255,255,255,0.05); border:1px solid {color}55; }}
  h1 {{ margin:0 0 8px; font-size:20px; }}
  p {{ margin:0 0 18px; color:#9aa3b5; font-size:14px; line-height:1.5; }}
  .hint {{ font-size:12px; color:#677085; }}
</style></head>
<body><div class="card"><div class="ico">{icon}</div><h1>{title}</h1><p>{subtitle}</p><div class="hint">Bạn có thể đóng tab trình duyệt này và quay lại cửa sổ AURELIA.</div></div>
<script>setTimeout(function(){{ try{{ window.close(); }}catch(e){{}} }}, 2600);</script>
</body></html>"""
    return html.encode("utf-8")


def make_handler(db: AureliaDB, engine: MediaEngineManager):
    album_cover_mem: Dict[str, Tuple[float, str, bool]] = {}

    class AureliaHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Keep terminal output tidy
            return

        def _send_json(self, payload: Any, status: int = 200) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> Dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        def _serve_file_with_range(self, fpath: Path, content_type: Optional[str] = None) -> None:
            if not fpath.exists() or not fpath.is_file():
                self.send_error(HTTPStatus.NOT_FOUND, "File not found")
                return

            file_size = fpath.stat().st_size
            ctype = content_type or _guess_mime(str(fpath))
            range_hdr = self.headers.get("Range")

            start = 0
            end = file_size - 1
            status = HTTPStatus.OK

            if range_hdr and range_hdr.startswith("bytes="):
                spec = range_hdr.replace("bytes=", "").split(",")[0].strip()
                parts = spec.split("-")
                try:
                    if parts[0]:
                        start = int(parts[0])
                    if len(parts) > 1 and parts[1]:
                        end = int(parts[1])
                    elif parts[0] == "" and len(parts) > 1 and parts[1]:
                        suffix = int(parts[1])
                        start = max(0, file_size - suffix)
                except ValueError:
                    start, end = 0, file_size - 1
                end = min(end, file_size - 1)
                if start > end or start >= file_size:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{file_size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = HTTPStatus.PARTIAL_CONTENT

            chunk_total = (end - start) + 1
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(chunk_total))
            self.send_header("Connection", "close")
            if fpath.suffix.lower() in (".html", ".css", ".js"):
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                self.send_header("Pragma", "no-cache")
            elif fpath.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".bmp"):
                self.send_header("Cache-Control", "public, max-age=604800, immutable")
            if status == HTTPStatus.PARTIAL_CONTENT:
                self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
            self.end_headers()

            try:
                with open(fpath, "rb") as f:
                    f.seek(start)
                    remaining = chunk_total
                    buf_size = 64 * 1024
                    while remaining > 0:
                        data = f.read(min(buf_size, remaining))
                        if not data:
                            break
                        self.wfile.write(data)
                        remaining -= len(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def _serve_virtual_pcm_wav(
            self,
            container: Path,
            byte_start: int,
            byte_end: int,
            sample_rate: int = 44100,
            channels: int = 2,
            bit_depth: int = 16,
        ) -> None:
            """Zero-extraction direct HTTP 206 PCM WAV streaming straight from .NRG or WAV/BIN .CUE image!"""
            if not container.exists() or byte_end <= byte_start:
                self.send_error(HTTPStatus.NOT_FOUND, "Container image missing")
                return
            pcm_len = byte_end - byte_start
            header = build_pcm_wav_header(pcm_len, sample_rate=sample_rate or 44100, channels=channels or 2, bit_depth=bit_depth or 16)
            total_size = len(header) + pcm_len
            range_hdr = self.headers.get("Range")

            start = 0
            end = total_size - 1
            status = HTTPStatus.OK
            if range_hdr and range_hdr.startswith("bytes="):
                spec = range_hdr.replace("bytes=", "").split(",")[0].strip()
                parts = spec.split("-")
                try:
                    if parts[0]:
                        start = int(parts[0])
                    if len(parts) > 1 and parts[1]:
                        end = int(parts[1])
                    elif parts[0] == "" and len(parts) > 1 and parts[1]:
                        start = max(0, total_size - int(parts[1]))
                except ValueError:
                    start, end = 0, total_size - 1
                end = min(end, total_size - 1)
                if start > end or start >= total_size:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{total_size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = HTTPStatus.PARTIAL_CONTENT

            chunk_total = (end - start) + 1
            self.send_response(status)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(chunk_total))
            self.send_header("Connection", "close")
            if status == HTTPStatus.PARTIAL_CONTENT:
                self.send_header("Content-Range", f"bytes {start}-{end}/{total_size}")
            self.end_headers()

            try:
                pos = start
                remaining = chunk_total
                if pos < len(header):
                    take = min(remaining, len(header) - pos)
                    self.wfile.write(header[pos : pos + take])
                    pos += take
                    remaining -= take
                if remaining > 0:
                    pcm_off = pos - len(header)
                    with open(container, "rb") as f:
                        f.seek(byte_start + pcm_off)
                        buf_size = 64 * 1024
                        while remaining > 0:
                            data = f.read(min(buf_size, remaining))
                            if not data:
                                break
                            self.wfile.write(data)
                            remaining -= len(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def _stream_media(self, media_id: int) -> None:
            item = db.get_media(media_id)
            if not item:
                self.send_error(HTTPStatus.NOT_FOUND, "Media not found")
                return

            # Cloud stream proxy (Google Drive / OneDrive)
            if item["source"] in ("gdrive", "onedrive"):
                try:
                    upstream = open_cloud_stream(
                        db,
                        item["source"],
                        item["cloud_file_id"],
                        range_header=self.headers.get("Range"),
                    )
                except Exception as exc:
                    self._send_json({"error": str(exc)}, status=502)
                    return
                with upstream:
                    self.send_response(upstream.status)
                    for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                        val = upstream.headers.get(h)
                        if val:
                            self.send_header(h, val)
                    if not upstream.headers.get("Content-Type"):
                        self.send_header("Content-Type", _guess_mime(item["file_name"]))
                    self.end_headers()
                    try:
                        while True:
                            chunk = upstream.read(64 * 1024)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                        pass
                return

            # Zero-extraction direct virtual WAV PCM streaming for .NRG Audio CD & WAV/BIN .CUE tracks!
            b_start = int(item.get("byte_start") or 0)
            b_end = int(item.get("byte_end") or 0)
            c_path = (item.get("container_path") or "").strip()
            if b_end > b_start and c_path:
                self._serve_virtual_pcm_wav(
                    Path(c_path),
                    b_start,
                    b_end,
                    sample_rate=int(item.get("sample_rate") or 44100),
                    channels=int(item.get("channels") or 2),
                    bit_depth=int(item.get("bit_depth") or 16),
                )
                return

            fpath = Path(c_path) if c_path else Path(item["file_path"].split("#track=")[0])
            if not fpath.exists():
                self.send_error(HTTPStatus.NOT_FOUND, "Local file missing")
                return

            # Auto-transcode DSD / APE / MKV / AVI / WMA via FFmpeg if available
            if engine.needs_transcode(item["format"]):
                proc = (
                    engine.spawn_ffmpeg_video_stream(str(fpath))
                    if item["media_type"] == "video"
                    else engine.spawn_ffmpeg_audio_stream(str(fpath), int(item.get("sample_rate") or 96000))
                )
                if proc and proc.stdout:
                    ctype = "video/mp4" if item["media_type"] == "video" else "audio/flac"
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    try:
                        while True:
                            chunk = proc.stdout.read(32 * 1024)
                            if not chunk:
                                break
                            self.wfile.write(f"{len(chunk):X}\r\n".encode("ascii") + chunk + b"\r\n")
                        self.wfile.write(b"0\r\n\r\n")
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                        pass
                    finally:
                        proc.terminate()
                    return
                else:
                    self._send_json(
                        {
                            "error": f"Định dạng {item['format']} cần FFmpeg hoặc mpv để giải mã. Hãy chạy install-engines.bat trong thư mục AURELIA để kích hoạt phát DSD/MKV/APE."
                        },
                        status=415,
                    )
                    return

            self._serve_file_with_range(fpath)

        def do_HEAD(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            m = re.match(r"^/api/stream/(\d+)$", parsed.path)
            if not m:
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            item = db.get_media(int(m.group(1)))
            if not item:
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            fpath = Path(item["file_path"])
            ctype = _guess_mime(item.get("file_name") or str(fpath))
            size = fpath.stat().st_size if (item["source"] not in ("gdrive", "onedrive") and fpath.exists()) else int(item.get("file_size") or 0)
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            if size > 0:
                self.send_header("Content-Length", str(size))
            self.send_header("Connection", "close")
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = urllib.parse.parse_qs(parsed.query)

            # ---- API Routes ----
            if path == "/api/health":
                self._send_json({"ok": True, "app": "AURELIA", "version": APP_VERSION})
                return

            if path == "/api/bootstrap":
                self._send_json(
                    {
                        "stats": db.get_stats(),
                        "settings": db.get_settings(),
                        "engine": engine.get_status(),
                        "folders": db.list_scan_folders(),
                        "playlists": db.list_playlists(),
                        "cloud": db.get_cloud_configs(),
                        "detected_cloud_dirs": detect_local_cloud_folders(),
                        "bg_sync": get_bg_sync_status(),
                    }
                )
                return

            if path == "/api/library/default-folders":
                self._send_json({"folders": db.list_scan_folders(), "sync": get_bg_sync_status()})
                return

            if path == "/api/library/sync-status":
                st = get_bg_sync_status()
                payload: Dict[str, Any] = {"sync": st}
                if not st.get("running"):
                    payload["stats"] = db.get_stats()
                    payload["folders"] = db.list_scan_folders()
                self._send_json(payload)
                return

            if path == "/api/engine/status":
                refresh = qs.get("refresh", ["0"])[0] in ("1", "true", "yes")
                inc_upnp = qs.get("upnp", ["0"])[0] in ("1", "true", "yes") or refresh
                self._send_json({"engine": engine.get_status(refresh=refresh, include_upnp=inc_upnp)})
                return

            if path == "/api/engine/devices":
                refresh = qs.get("refresh", ["0"])[0] in ("1", "true", "yes")
                inc_upnp = qs.get("upnp", ["0"])[0] in ("1", "true", "yes") or refresh
                self._send_json({"devices": engine.list_audio_devices(force_refresh=refresh, include_upnp=inc_upnp)})
                return

            if path == "/api/mpv/status":
                self._send_json({"ok": True, "state": engine.mpv_status()})
                return

            if path == "/api/media":
                try:
                    lim = int(qs.get("limit", ["0"])[0] or 0)
                except ValueError:
                    lim = 0
                items = db.list_media(
                    media_type=qs.get("type", [None])[0],
                    source=qs.get("source", [None])[0],
                    fmt=qs.get("format", [None])[0],
                    smart=qs.get("smart", [None])[0],
                    search=qs.get("q", [None])[0],
                    album=qs.get("album", [None])[0],
                    artist=qs.get("artist", [None])[0],
                    folder=qs.get("folder", [None])[0],
                    sort=qs.get("sort", ["added_desc"])[0],
                    limit=lim,
                )
                self._send_json({"items": items})
                return

            if path == "/api/albums":
                albums = db.get_albums()
                now_ts = time.time()
                try:
                    existing_art = set(os.listdir(ART_DIR)) if ART_DIR.is_dir() else set()
                except OSError:
                    existing_art = set()

                # ZERO blocking network/G: drive I/O! Instant return using SQLite/SSD cache + lazy /api/folder-thumb
                for al in albums:
                    fdir = (al.get("folder_path") or "").strip()
                    art = (al.get("artwork_path") or "").strip()
                    thumb_url = ""
                    is_front = False

                    if fdir:
                        fkey = os.path.normcase(fdir)
                        cached_entry = album_cover_mem.get(fkey)
                        if cached_entry and (now_ts - cached_entry[0] < 600.0):
                            c_name, c_front = cached_entry[1], cached_entry[2]
                            if c_name and c_name in existing_art:
                                thumb_url = "/art/" + urllib.parse.quote(c_name, safe="")
                                is_front = c_front
                        elif art and art in existing_art:
                            thumb_url = "/art/" + urllib.parse.quote(art, safe="")
                            is_front = True
                        else:
                            # Lazy on-demand resolution (only fetched by browser for visible cards!)
                            thumb_url = "/api/folder-thumb?path=" + urllib.parse.quote(fdir, safe="")
                            is_front = False
                    elif art and art in existing_art:
                        thumb_url = "/art/" + urllib.parse.quote(art, safe="")
                        is_front = False

                    al["thumb_url"] = thumb_url
                    al["thumb_is_front"] = is_front
                self._send_json({"albums": albums})
                return

            if path == "/api/folders":
                folders = db.get_folders()
                now_ts = time.time()
                try:
                    existing_art = set(os.listdir(ART_DIR)) if ART_DIR.is_dir() else set()
                except OSError:
                    existing_art = set()

                # ZERO blocking disk I/O! Serve cached /art/<hash> immediately, lazy /api/folder-thumb otherwise
                for fl in folders:
                    fdir = (fl.get("folder_path") or "").strip()
                    art = (fl.get("artwork_path") or "").strip()
                    thumb_url = ""
                    is_front = False

                    if art and art in existing_art:
                        thumb_url = "/art/" + urllib.parse.quote(art, safe="")
                        is_front = True
                    elif fdir and not fdir.lower().startswith(("http://", "https://", "content://", "gdrive://", "onedrive://")):
                        fkey = os.path.normcase(fdir)
                        cached_entry = album_cover_mem.get(fkey)
                        if cached_entry and (now_ts - cached_entry[0] < 600.0):
                            if cached_entry[1] and cached_entry[1] in existing_art:
                                thumb_url = "/art/" + urllib.parse.quote(cached_entry[1], safe="")
                                is_front = cached_entry[2]
                        else:
                            thumb_url = "/api/folder-thumb?path=" + urllib.parse.quote(fdir, safe="")
                            is_front = False

                    fl["thumb_url"] = thumb_url
                    fl["thumb_is_front"] = is_front
                    fl["thumb_name"] = "front" if is_front else ""
                self._send_json({"folders": folders})
                return

            if path == "/api/lyrics/search":
                q = (qs.get("q", [""])[0] or "").strip()
                title = (qs.get("title", [""])[0] or "").strip()
                artist = (qs.get("artist", [""])[0] or "").strip()
                results = search_lyrics_online(query=q, title=title, artist=artist)
                self._send_json({"results": results})
                return

            if path == "/api/artist/bio":
                artist = (qs.get("artist", [""])[0] or "").strip()
                force_refresh = qs.get("refresh", ["0"])[0] in ("1", "true", "yes")
                if not artist:
                    self._send_json({"artist_name": "", "summary": "", "source": "none", "library_stats": {}})
                    return
                lib_stats = db.get_artist_library_stats(artist)
                saved = None if force_refresh else db.get_artist_bio(artist)
                if saved and (saved.get("summary") or "").strip():
                    saved["saved"] = True
                    saved["library_stats"] = lib_stats
                    self._send_json(saved)
                    return
                fetched = fetch_artist_bio_online(artist)
                if (fetched.get("summary") or "").strip():
                    db.save_artist_bio(
                        artist_name=artist,
                        summary=fetched["summary"],
                        description=fetched.get("description", ""),
                        thumbnail=fetched.get("thumbnail", ""),
                        wiki_url=fetched.get("wiki_url", ""),
                        source=fetched.get("source", "wikipedia"),
                    )
                    fetched["saved"] = True
                else:
                    fetched["saved"] = False
                fetched["library_stats"] = lib_stats
                self._send_json(fetched)
                return

            m = re.match(r"^/api/lyrics/(\d+)$", path)
            if m:
                mid = int(m.group(1))
                item = db.get_media(mid)
                if not item:
                    self._send_json({"error": "Media not found"}, status=404)
                    return
                saved = db.get_lyrics(mid)
                if saved and (saved.get("lyrics_text") or "").strip():
                    self._send_json(
                        {
                            "media_id": mid,
                            "lyrics": saved["lyrics_text"],
                            "source": saved.get("source") or "saved",
                            "saved": True,
                        }
                    )
                    return
                local_txt, local_src = find_local_lyrics(item)
                self._send_json(
                    {
                        "media_id": mid,
                        "lyrics": local_txt,
                        "source": local_src or "none",
                        "saved": False,
                    }
                )
                return

            if path == "/api/folder-thumb":
                req_dir = (qs.get("path", [""])[0] or "").strip().rstrip("\\/")
                front_only = (qs.get("front_only", [""])[0] or "").strip().lower() in ("1", "true")
                if not req_dir or req_dir.lower().startswith(("http://", "https://", "content://", "gdrive://", "onedrive://")):
                    self.send_error(HTTPStatus.NOT_FOUND, "Folder not found")
                    return
                fkey = os.path.normcase(req_dir)
                cached_entry = album_cover_mem.get(fkey)
                if cached_entry and (time.time() - cached_entry[0] < 600.0):
                    if cached_entry[1] and (ART_DIR / cached_entry[1]).is_file() and (not front_only or cached_entry[2]):
                        self._serve_file_with_range(ART_DIR / cached_entry[1])
                        return
                    self.send_error(HTTPStatus.NOT_FOUND, "Folder thumbnail not found")
                    return
                if not os.path.isdir(req_dir):
                    album_cover_mem[fkey] = (time.time(), "", False)
                    self.send_error(HTTPStatus.NOT_FOUND, "Folder not found")
                    return
                cached_name, is_front = cache_folder_artwork(Path(req_dir), ART_DIR)
                album_cover_mem[fkey] = (time.time(), cached_name, is_front)
                if front_only and not is_front:
                    self.send_error(HTTPStatus.NOT_FOUND, "Front cover not found")
                    return
                if cached_name and (ART_DIR / cached_name).exists():
                    self._serve_file_with_range(ART_DIR / cached_name)
                    return
                img_p, img_is_front = find_folder_cover_file(Path(req_dir))
                if img_p and img_p.exists() and (not front_only or img_is_front):
                    self._serve_file_with_range(img_p)
                    return
                self.send_error(HTTPStatus.NOT_FOUND, "Folder thumbnail not found")
                return

            if path == "/api/artists":
                artists = db.get_artists()
                try:
                    import hashlib as _hl

                    all_rows = db.list_media(media_type="audio", limit=200000)
                    ar_folders: Dict[str, Dict[str, int]] = {}
                    for tr in all_rows:
                        ar_name = tr.get("artist") or ""
                        fp = tr.get("container_path") or tr.get("file_path") or ""
                        fdir = os.path.dirname(fp).rstrip("\\/") if fp else ""
                        if ar_name and fdir:
                            ar_folders.setdefault(ar_name, {})
                            ar_folders[ar_name][fdir] = ar_folders[ar_name].get(fdir, 0) + 1
                    for ar in artists:
                        fmap = ar_folders.get(ar.get("artist") or "", {})
                        dom_dir = max(fmap.items(), key=lambda kv: kv[1])[0] if fmap else ""
                        thumb_url = ""
                        thumb_is_front = False
                        if dom_dir:
                            md = _hl.md5(dom_dir.lower().encode("utf-8", errors="ignore")).hexdigest()[:16]
                            for ext in ("jpg", "jpeg", "png", "webp"):
                                cand = f"front_{md}.{ext}"
                                if (ART_DIR / cand).is_file():
                                    thumb_url = f"/art/{cand}"
                                    thumb_is_front = True
                                    break
                            if not thumb_url:
                                thumb_url = "/api/folder-thumb?path=" + urllib.parse.quote(dom_dir) + "&front_only=1"
                        if not thumb_url and ar.get("artwork_path"):
                            thumb_url = "/art/" + urllib.parse.quote(ar["artwork_path"])
                        ar["folder_path"] = dom_dir
                        ar["thumb_url"] = thumb_url
                        ar["thumb_is_front"] = thumb_is_front
                except Exception:
                    pass
                self._send_json({"artists": artists})
                return

            if path == "/api/playlists":
                self._send_json({"playlists": db.list_playlists()})
                return

            m = re.match(r"^/api/playlists/(\d+)/tracks$", path)
            if m:
                self._send_json({"items": db.get_playlist_tracks(int(m.group(1)))})
                return

            m = re.match(r"^/api/scan/progress/([a-f0-9]+)$", path)
            if m:
                job = get_scan_job(m.group(1))
                if not job:
                    self._send_json({"error": "Không tìm thấy tiến trình quét."}, status=404)
                    return
                if job["status"] in ("done", "cancelled"):
                    job["stats"] = db.get_stats()
                    job["folders"] = db.list_scan_folders()
                self._send_json(job)
                return

            if path == "/api/local-browse":
                req_path = (qs.get("path", [""])[0] or "").strip()
                provider = (qs.get("provider", ["gdrive"])[0] or "gdrive").strip()
                self._send_json(browse_local_cloud_dir(req_path, provider=provider))
                return

            if path == "/api/youtube":
                self._send_json({"items": db.list_youtube()})
                return

            if path == "/api/youtube/search":
                q = (qs.get("q", [""])[0] or "").strip()
                limit = int(qs.get("limit", ["16"])[0] or 16)
                if not q:
                    self._send_json({"query": "", "results": []})
                    return
                try:
                    results = search_youtube(q, limit=limit)
                    self._send_json({"query": q, "results": results})
                except Exception as exc:
                    self._send_json({"error": str(exc)}, status=502)
                return

            if path == "/api/oauth/gdrive/status":
                self._send_json(
                    {
                        "oauth": get_google_oauth_status(),
                        "cloud": db.get_cloud_configs(),
                    }
                )
                return

            if path == "/api/oauth/gdrive/callback":
                code = qs.get("code", [""])[0]
                state_param = qs.get("state", [""])[0]
                err_param = qs.get("error", [""])[0]
                res = finish_google_oauth(db, code=code, state=state_param, error_param=err_param)
                if res.get("ok"):
                    who = res.get("email") or "Google Drive"
                    extra = " Đã kích hoạt tự động gia hạn Refresh Token." if res.get("has_refresh_token") else ""
                    body = _oauth_result_html(True, "Đăng nhập Google thành công!", f"Tài khoản {who} đã kết nối với AURELIA.{extra}")
                else:
                    body = _oauth_result_html(False, "Đăng nhập Google chưa thành công", res.get("error", "Đã xảy ra lỗi."))
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if path == "/api/cloud/gdrive/folders":
                parent = qs.get("parent", ["root"])[0]
                try:
                    folders = list_google_drive_folders(db, parent_id=parent)
                    self._send_json({"parent": parent, "folders": folders})
                except Exception as exc:
                    self._send_json({"error": str(exc)}, status=400)
                return

            if path == "/api/oauth/onedrive/status":
                self._send_json(
                    {
                        "oauth": get_onedrive_oauth_status(),
                        "cloud": db.get_cloud_configs(),
                    }
                )
                return

            if path == "/api/oauth/onedrive/callback":
                code = qs.get("code", [""])[0]
                state_param = qs.get("state", [""])[0]
                err_param = qs.get("error", [""])[0] or qs.get("error_description", [""])[0]
                res = finish_onedrive_oauth(db, code=code, state=state_param, error_param=err_param)
                if res.get("ok"):
                    who = res.get("email") or "OneDrive"
                    extra = " Đã kích hoạt tự động gia hạn Refresh Token." if res.get("has_refresh_token") else ""
                    body = _oauth_result_html(True, "Cấp quyền OneDrive thành công!", f"Tài khoản {who} đã kết nối với AURELIA.{extra}")
                else:
                    body = _oauth_result_html(False, "Cấp quyền OneDrive chưa thành công", res.get("error", "Đã xảy ra lỗi."))
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if path == "/api/cloud/onedrive/folders":
                parent = qs.get("parent", ["root"])[0]
                try:
                    folders = list_onedrive_folders(db, parent_id=parent)
                    self._send_json({"parent": parent, "folders": folders})
                except Exception as exc:
                    self._send_json({"error": str(exc)}, status=400)
                return

            m = re.match(r"^/api/stream/(\d+)$", path)
            if m:
                self._stream_media(int(m.group(1)))
                return

            m = re.match(r"^/api/subtitle/(\d+)$", path)
            if m:
                item = db.get_media(int(m.group(1)))
                if not item or not item.get("subtitle_path"):
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                sub_p = Path(item["subtitle_path"])
                if not sub_p.exists():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                raw = sub_p.read_text(encoding="utf-8", errors="ignore")
                body = (_srt_to_vtt(raw) if sub_p.suffix.lower() == ".srt" else raw).encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/vtt; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if path.startswith("/art/"):
                art_name = os.path.basename(path[5:])
                art_file = ART_DIR / art_name
                if art_file.exists():
                    self._serve_file_with_range(art_file)
                else:
                    self.send_error(HTTPStatus.NOT_FOUND)
                return

            # ---- Static Frontend Files ----
            rel = "index.html" if path in ("/", "") else path.lstrip("/")
            target = (WEB_DIR / rel).resolve()
            if not str(target).startswith(str(WEB_DIR.resolve())) or not target.exists():
                target = WEB_DIR / "index.html"
            self._serve_file_with_range(target)

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path

            try:
                body = self._read_json()
            except Exception:
                body = {}

            try:
                if path == "/api/shutdown":
                    self._send_json({"ok": True})
                    threading.Thread(target=self.server.shutdown, daemon=True).start()
                    return

                if path == "/api/artwork/refresh":
                    album_cover_mem.clear()
                    res = refresh_folder_artworks(db, ART_DIR)
                    self._send_json(res)
                    return

                if path == "/api/library/default-folders":
                    fpath = (body.get("folder_path") or "").strip()
                    if not fpath or not os.path.isdir(fpath):
                        self._send_json({"error": f"Thư mục không tồn tại: {fpath}"}, status=400)
                        return
                    inc_sub = bool(body.get("include_subfolders", True))
                    auto_sync = bool(body.get("auto_sync", True))
                    lbl = (body.get("label") or os.path.basename(os.path.normpath(fpath)) or fpath).strip()
                    saved = db.add_scan_folder(
                        fpath,
                        label=lbl,
                        include_subfolders=inc_sub,
                        is_default=True,
                        auto_sync=auto_sync,
                    )
                    sync_st = get_bg_sync_status()
                    if body.get("scan_now", True):
                        sync_st = start_background_incremental_sync(db, ART_DIR, only_folder_id=saved["id"])
                    self._send_json(
                        {
                            "ok": True,
                            "folder": saved,
                            "folders": db.list_scan_folders(),
                            "sync": sync_st,
                        }
                    )
                    return

                m_df = re.match(r"^/api/library/default-folders/(\d+)$", path)
                if m_df:
                    fid = int(m_df.group(1))
                    updated = db.update_scan_folder(
                        fid,
                        include_subfolders=body["include_subfolders"] if "include_subfolders" in body else None,
                        auto_sync=body["auto_sync"] if "auto_sync" in body else None,
                        is_default=body["is_default"] if "is_default" in body else None,
                    )
                    self._send_json({"ok": True, "folder": updated, "folders": db.list_scan_folders()})
                    return

                if path == "/api/library/sync-now":
                    fid = body.get("folder_id")
                    sync_st = start_background_incremental_sync(
                        db,
                        ART_DIR,
                        only_folder_id=int(fid) if fid is not None else None,
                    )
                    self._send_json({"ok": True, "sync": sync_st})
                    return

                if path == "/api/library/repair-metadata":
                    album_cover_mem.clear()
                    res = db.repair_bad_artists_fast()
                    res["ok"] = True
                    res["stats"] = db.get_stats()
                    self._send_json(res)
                    return

                if path == "/api/artist/bio":
                    artist = str(body.get("artist") or "").strip()
                    if not artist:
                        self._send_json({"error": "Thiếu tên ca sĩ / nghệ sĩ."}, status=400)
                        return
                    summary = str(body.get("summary") or "").strip()
                    desc = str(body.get("description") or "").strip()
                    thumb = str(body.get("thumbnail") or "").strip()
                    wiki = str(body.get("wiki_url") or "").strip()
                    src = str(body.get("source") or "user").strip()
                    saved = db.save_artist_bio(
                        artist_name=artist,
                        summary=summary,
                        description=desc,
                        thumbnail=thumb,
                        wiki_url=wiki,
                        source=src,
                    )
                    saved["ok"] = True
                    saved["saved"] = True
                    saved["library_stats"] = db.get_artist_library_stats(artist)
                    self._send_json(saved)
                    return

                m = re.match(r"^/api/lyrics/(\d+)$", path)
                if m:
                    mid = int(m.group(1))
                    item = db.get_media(mid)
                    if not item:
                        self._send_json({"error": "Media not found"}, status=404)
                        return
                    text = str(body.get("lyrics") or "").strip()
                    src = str(body.get("source") or "user").strip()
                    saved = db.save_lyrics(mid, text, source=src)
                    self._send_json({"ok": True, "media_id": mid, "lyrics": saved["lyrics_text"], "source": saved["source"]})
                    return

                if path == "/api/pick-folder":
                    init_dir = (body.get("initial_dir") or "").strip()
                    folder = _pick_folder_native(initial_dir=init_dir)
                    self._send_json({"folder": folder})
                    return

                if path == "/api/pick-files":
                    init_dir = (body.get("initial_dir") or "").strip()
                    source = (body.get("source") or "local").strip()
                    is_cloud = source in ("gdrive_local", "onedrive_local")
                    files = _pick_files_native(initial_dir=init_dir)
                    added = 0
                    picked_items = []
                    for fp in files:
                        p = Path(fp)
                        ext = p.suffix.lower()
                        if ext == ".nrg":
                            for tr in parse_nrg_file(p, ART_DIR, source=source):
                                mid = db.upsert_media(tr)
                                row = db.get_media(mid)
                                if row:
                                    picked_items.append(row)
                                added += 1
                        elif ext == ".cue":
                            cue_tracks, _ = parse_cue_file(p, ART_DIR, source=source, fast_cloud_mode=is_cloud)
                            for tr in cue_tracks:
                                mid = db.upsert_media(tr)
                                row = db.get_media(mid)
                                if row:
                                    picked_items.append(row)
                                added += 1
                        else:
                            meta = extract_metadata(p, ART_DIR, fast_cloud_mode=is_cloud)
                            if meta:
                                meta["source"] = source
                                mid = db.upsert_media(meta)
                                row = db.get_media(mid)
                                if row:
                                    picked_items.append(row)
                                added += 1
                    self._send_json(
                        {
                            "picked": len(files),
                            "added": added,
                            "items": picked_items,
                            "stats": db.get_stats(),
                        }
                    )
                    return

                if path == "/api/local-play":
                    file_path = (body.get("file_path") or "").strip()
                    sibling_paths = body.get("sibling_paths") or []
                    source = (body.get("source") or "gdrive_local").strip()
                    is_cloud = source in ("gdrive_local", "onedrive_local")
                    if not file_path:
                        self._send_json({"error": "Thiếu đường dẫn file."}, status=400)
                        return
                    paths_to_load = sibling_paths if (isinstance(sibling_paths, list) and sibling_paths) else [file_path]
                    if file_path not in paths_to_load:
                        paths_to_load = [file_path] + list(paths_to_load)
                    loaded_items = []
                    start_idx = 0
                    for p_str in paths_to_load:
                        meta = extract_metadata(Path(p_str), ART_DIR, fast_cloud_mode=is_cloud)
                        if meta:
                            meta["source"] = source
                            mid = db.upsert_media(meta)
                            row = db.get_media(mid)
                            if row:
                                if os.path.normcase(p_str) == os.path.normcase(file_path):
                                    start_idx = len(loaded_items)
                                loaded_items.append(row)
                    self._send_json({"items": loaded_items, "start_index": start_idx, "stats": db.get_stats()})
                    return

                if path == "/api/scan/start":
                    folder = (body.get("folder") or "").strip()
                    label = (body.get("label") or "").strip()
                    source = (body.get("source") or "local").strip()
                    if source not in ("local", "gdrive_local", "onedrive_local"):
                        source = "local"
                    if not folder:
                        self._send_json({"error": "Vui lòng chọn hoặc nhập đường dẫn thư mục."}, status=400)
                        return
                    job = start_scan_job(db, folder, ART_DIR, label=label, source=source)
                    self._send_json(job)
                    return

                m = re.match(r"^/api/scan/cancel/([a-f0-9]+)$", path)
                if m:
                    job = cancel_scan_job(m.group(1))
                    self._send_json(job or {"ok": False})
                    return

                if path == "/api/scan":
                    folder = (body.get("folder") or "").strip()
                    label = (body.get("label") or "").strip()
                    source = (body.get("source") or "local").strip()
                    if source not in ("local", "gdrive_local", "onedrive_local"):
                        source = "local"
                    if not folder:
                        self._send_json({"error": "Vui lòng chọn hoặc nhập đường dẫn thư mục."}, status=400)
                        return
                    result = scan_folder(db, folder, ART_DIR, label=label, source=source)
                    result["stats"] = db.get_stats()
                    result["folders"] = db.list_scan_folders()
                    self._send_json(result)
                    return

                if path == "/api/demo":
                    result = generate_demo_album(db, DEMO_DIR, ART_DIR)
                    result["stats"] = db.get_stats()
                    result["folders"] = db.list_scan_folders()
                    self._send_json(result)
                    return

                if path == "/api/settings":
                    updated = db.update_settings(body)
                    self._send_json({"settings": updated})
                    return

                if path == "/api/playlists":
                    name = (body.get("name") or "").strip()
                    if not name:
                        self._send_json({"error": "Tên bộ sưu tập không được trống."}, status=400)
                        return
                    pl = db.create_playlist(name, body.get("description", ""), body.get("cover_color", "#e2b76e"))
                    self._send_json({"playlist": pl, "playlists": db.list_playlists()})
                    return

                m = re.match(r"^/api/playlists/(\d+)/items$", path)
                if m:
                    db.add_to_playlist(int(m.group(1)), int(body["media_id"]))
                    self._send_json({"ok": True, "playlists": db.list_playlists()})
                    return

                m = re.match(r"^/api/media/(\d+)/favorite$", path)
                if m:
                    updated = db.toggle_favorite(int(m.group(1)))
                    self._send_json({"item": updated, "stats": db.get_stats()})
                    return

                m = re.match(r"^/api/media/(\d+)/play$", path)
                if m:
                    mid = int(m.group(1))
                    db.record_play(mid)
                    if body.get("duration"):
                        db.update_media_duration(mid, float(body["duration"]))
                    self._send_json({"ok": True})
                    return

                m = re.match(r"^/api/media/(\d+)/mpv$", path)
                if m:
                    item = db.get_media(int(m.group(1)))
                    if not item:
                        self._send_json({"error": "Không tìm thấy file."}, status=404)
                        return
                    settings = db.get_settings()
                    audio_dev = (body.get("audio_device") or settings.get("audio_device") or "auto")
                    res = engine.launch_mpv(
                        item["file_path"],
                        exclusive=bool(body.get("exclusive")),
                        audio_device=str(audio_dev),
                    )
                    self._send_json(res, status=200 if res.get("ok") else 400)
                    return

                if path == "/api/mpv/play":
                    media_id = body.get("media_id")
                    if media_id is None:
                        self._send_json({"error": "Thiếu media_id."}, status=400)
                        return
                    item = db.get_media(int(media_id))
                    if not item:
                        self._send_json({"error": "Không tìm thấy bài hát."}, status=404)
                        return
                    settings = db.get_settings()
                    exclusive = bool(body.get("exclusive", settings.get("mpv_exclusive", True)))
                    audio_dev = str(body.get("audio_device") or settings.get("audio_device") or "auto")
                    start_time = float(body.get("start_time") or 0.0)
                    volume = float(body.get("volume", 50.0))
                    muted = bool(body.get("muted", False))

                    host = self.headers.get("Host") or f"127.0.0.1:{self.server.server_address[1]}"
                    has_virtual_slice = int(item.get("byte_end") or 0) > int(item.get("byte_start") or 0)
                    if item["source"] in ("gdrive", "onedrive") or has_virtual_slice:
                        # Cloud API stream proxy OR zero-extraction virtual WAV PCM stream (.NRG / WAV+CUE)!
                        play_target = f"http://{host}/api/stream/{item['id']}"
                    else:
                        real_fp = (item.get("container_path") or item["file_path"] or "").split("#track=")[0]
                        fpath = Path(real_fp)
                        if not fpath.exists():
                            self._send_json({"error": "Không tìm thấy tệp âm thanh trên ổ đĩa."}, status=404)
                            return
                        play_target = str(fpath)
                        cue_s = float(item.get("cue_start") or 0.0)
                        if cue_s > 0 and item.get("container_path"):
                            start_time = cue_s + start_time

                    res = engine.mpv_play(
                        play_target,
                        media_id=int(item["id"]),
                        exclusive=exclusive,
                        audio_device=audio_dev,
                        start_time=start_time,
                        volume=volume,
                        muted=muted,
                        duration_hint=float(item.get("duration") or 0.0),
                        title=str(item.get("title") or ""),
                        artist=str(item.get("artist") or ""),
                        mime=_guess_mime(str(item.get("file_name") or play_target)),
                        lan_stream_url_builder=lambda lan_ip, mid: f"http://{lan_ip}:{_ensure_lan_stream_port(db, engine)}/api/stream/{mid}",
                    )
                    if res.get("ok"):
                        threading.Thread(target=db.record_play, args=(int(item["id"]),), daemon=True).start()
                    self._send_json(res, status=200 if res.get("ok") else 400)
                    return

                if path == "/api/mpv/control":
                    res = engine.mpv_control(str(body.get("action") or ""), body.get("value"))
                    self._send_json(res, status=200 if res.get("ok") else 400)
                    return

                if path == "/api/mpv/test":
                    settings = db.get_settings()
                    audio_dev = str(body.get("audio_device") or settings.get("audio_device") or "auto")
                    res = engine.test_wasapi_exclusive(audio_device=audio_dev)
                    self._send_json(res, status=200 if res.get("ok") else 400)
                    return

                if path == "/api/youtube":
                    vid = (body.get("video_id") or "").strip()
                    if not vid:
                        self._send_json({"error": "Thiếu Video ID."}, status=400)
                        return
                    item = db.save_youtube(
                        vid,
                        body.get("title", ""),
                        body.get("channel", "YouTube"),
                        body.get("playlist_name", "Saved Videos"),
                    )
                    self._send_json({"item": item, "items": db.list_youtube()})
                    return

                if path == "/api/oauth/gdrive/import-json":
                    raw_json = (body.get("json_text") or "").strip()
                    if not raw_json:
                        picked = _pick_json_file_native()
                        if not picked:
                            self._send_json({"cancelled": True})
                            return
                        raw_json = Path(picked).read_text(encoding="utf-8")
                    imp = import_google_oauth_json(db, raw_json)
                    if body.get("start_oauth", True):
                        host = self.headers.get("Host") or f"127.0.0.1:{self.server.server_address[1]}"
                        redirect_uri = f"http://{host}/api/oauth/gdrive/callback"
                        oauth_res = start_google_oauth(db, "", "", redirect_uri)
                        if body.get("open_browser", True):
                            webbrowser.open(oauth_res["auth_url"])
                        imp.update(oauth_res)
                    imp["cloud"] = db.get_cloud_configs()
                    self._send_json(imp)
                    return

                if path == "/api/oauth/gdrive/start":
                    autoload_google_oauth_json(db, [str(DATA_DIR), str(APP_ROOT)])
                    host = self.headers.get("Host") or f"127.0.0.1:{self.server.server_address[1]}"
                    redirect_uri = f"http://{host}/api/oauth/gdrive/callback"
                    res = start_google_oauth(
                        db,
                        client_id=(body.get("client_id") or "").strip(),
                        client_secret=(body.get("client_secret") or "").strip(),
                        redirect_uri=redirect_uri,
                        account_label=(body.get("account_label") or "My Google Drive").strip(),
                    )
                    if body.get("open_browser", True):
                        webbrowser.open(res["auth_url"])
                    res["cloud"] = db.get_cloud_configs()
                    self._send_json(res)
                    return

                if path == "/api/oauth/gdrive/refresh":
                    res = refresh_google_access_token(db)
                    self._send_json(
                        {
                            "ok": True,
                            "expires_in": res["expires_in"],
                            "cloud": db.get_cloud_configs(),
                        }
                    )
                    return

                if path == "/api/cloud/gdrive/scan":
                    res = scan_google_drive(
                        db,
                        access_token=(body.get("access_token") or "").strip(),
                        api_key=(body.get("api_key") or "").strip(),
                        folder_id=(body.get("folder_id") or "root").strip(),
                        folder_name=(body.get("folder_name") or "Google Drive").strip(),
                        account_label=(body.get("account_label") or "").strip(),
                        recursive=bool(body.get("recursive", True)),
                    )
                    res["stats"] = db.get_stats()
                    res["cloud"] = db.get_cloud_configs()
                    self._send_json(res)
                    return

                if path == "/api/oauth/onedrive/start":
                    host = self.headers.get("Host") or f"127.0.0.1:{self.server.server_address[1]}"
                    redirect_uri = f"http://{host}/api/oauth/onedrive/callback"
                    res = start_onedrive_oauth(
                        db,
                        client_id=(body.get("client_id") or "").strip(),
                        client_secret=(body.get("client_secret") or "").strip(),
                        redirect_uri=redirect_uri,
                        account_label=(body.get("account_label") or "My OneDrive").strip(),
                    )
                    if body.get("open_browser", True):
                        webbrowser.open(res["auth_url"])
                    res["cloud"] = db.get_cloud_configs()
                    self._send_json(res)
                    return

                if path == "/api/oauth/onedrive/refresh":
                    res = refresh_onedrive_access_token(db)
                    self._send_json(
                        {
                            "ok": True,
                            "expires_in": res["expires_in"],
                            "cloud": db.get_cloud_configs(),
                        }
                    )
                    return

                if path == "/api/cloud/onedrive/scan":
                    res = scan_onedrive(
                        db,
                        access_token=(body.get("access_token") or "").strip(),
                        folder_id=(body.get("folder_id") or "root").strip(),
                        folder_name=(body.get("folder_name") or "OneDrive").strip(),
                        account_label=(body.get("account_label") or "").strip(),
                        recursive=bool(body.get("recursive", True)),
                    )
                    res["stats"] = db.get_stats()
                    res["cloud"] = db.get_cloud_configs()
                    self._send_json(res)
                    return

                self._send_json({"error": "Not found"}, status=404)
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=400)

        def do_DELETE(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path

            m = re.match(r"^/api/folders/(\d+)$", path)
            if m:
                db.remove_scan_folder(int(m.group(1)))
                self._send_json({"ok": True, "folders": db.list_scan_folders(), "stats": db.get_stats()})
                return

            m = re.match(r"^/api/playlists/(\d+)$", path)
            if m:
                db.delete_playlist(int(m.group(1)))
                self._send_json({"ok": True, "playlists": db.list_playlists()})
                return

            m = re.match(r"^/api/playlists/(\d+)/items/(\d+)$", path)
            if m:
                db.remove_from_playlist(int(m.group(1)), int(m.group(2)))
                self._send_json({"ok": True, "playlists": db.list_playlists()})
                return

            m = re.match(r"^/api/youtube/(\d+)$", path)
            if m:
                db.delete_youtube(int(m.group(1)))
                self._send_json({"ok": True, "items": db.list_youtube()})
                return

            m = re.match(r"^/api/cloud/(gdrive|onedrive)$", path)
            if m:
                db.clear_cloud_source(m.group(1))
                self._send_json({"ok": True, "cloud": db.get_cloud_configs(), "stats": db.get_stats()})
                return

            m = re.match(r"^/api/media/(\d+)$", path)
            if m:
                db.delete_media(int(m.group(1)))
                self._send_json({"ok": True, "stats": db.get_stats()})
                return

            self._send_json({"error": "Not found"}, status=404)

    return AureliaHandler


def _check_running_version(port: int) -> Optional[str]:
    import urllib.request

    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=0.6) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                return str(data.get("version") or "1.0.0")
    except Exception:
        return None
    return None


def _try_shutdown_port(port: int) -> None:
    import urllib.request

    try:
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/shutdown", data=b"{}", method="POST")
        with urllib.request.urlopen(req, timeout=0.8):
            pass
        time.sleep(0.35)
    except Exception:
        pass


def _find_free_port(preferred: int = 5179) -> int:
    for port in (preferred, preferred + 1, preferred + 2, preferred + 3, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue
    return preferred


def _launch_desktop_window(url: str) -> None:
    """Open AURELIA in a sleek native-style Chromium/Edge app window (no browser toolbar)."""
    profile_dir = DATA_DIR / "app_profile"
    profile_dir.mkdir(parents=True, exist_ok=True)
    candidates = [
        Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"),
        Path("C:/Program Files/Microsoft/Edge/Application/msedge.exe"),
        Path("C:/Program Files/Google/Chrome/Application/chrome.exe"),
        Path("C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"),
    ]
    for browser in candidates:
        if browser.exists():
            subprocess.Popen(
                [
                    str(browser),
                    f"--app={url}",
                    "--window-size=1380,880",
                    "--enable-accelerated-2d-canvas",
                    "--ignore-gpu-blocklist",
                    f"--user-data-dir={profile_dir}",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return
    webbrowser.open(url)


def _is_already_running(port: int) -> bool:
    import urllib.request

    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=0.6) as resp:
            return resp.status == 200
    except Exception:
        return False


def _acquire_windows_single_instance():
    """Strictly prevent running 2 copies of AURELIA on Windows (shared mutex with Rust & Launcher)."""
    if os.name != "nt":
        return None, True
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32
        user32 = ctypes.windll.user32
        handle = kernel32.CreateMutexW(None, True, "Local\\AURELIA_HiFi_SingleInstance_Mutex")
        err = kernel32.GetLastError()
        if handle and err == 183:  # ERROR_ALREADY_EXISTS
            kernel32.CloseHandle(handle)
            # Wake existing Rust tray or visible AURELIA window
            tray_hwnd = user32.FindWindowW("AureliaRustTrayClass", "AureliaTrayHidden")
            if tray_hwnd:
                user32.PostMessageW(tray_hwnd, 0x0400 + 43, 0, 0)
            else:
                EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
                found = [0]

                def _cb(hwnd, _lp):
                    if user32.IsWindowVisible(hwnd):
                        buf = ctypes.create_unicode_buffer(256)
                        if user32.GetWindowTextW(hwnd, buf, 256) > 0:
                            t = buf.value
                            if "AURELIA" in t and "AureliaTrayHidden" not in t:
                                found[0] = hwnd
                                return False
                    return True

                user32.EnumWindows(EnumWindowsProc(_cb), 0)
                if found[0]:
                    user32.ShowWindow(found[0], 5)
                    user32.ShowWindow(found[0], 9)
                    user32.SetForegroundWindow(found[0])
            return None, False
        return handle, True
    except Exception:
        return None, True


def main() -> None:
    parser = argparse.ArgumentParser(description="AURELIA – Hi-Fi Music & Media Center")
    parser.add_argument("--port", type=int, default=5179, help="Port for local AURELIA server")
    parser.add_argument("--headless", action="store_true", help="Start server without opening desktop window")
    parser.add_argument("--allow-multi", action="store_true", help="Allow multiple instances (dev/test only)")
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ART_DIR.mkdir(parents=True, exist_ok=True)

    _single_mutex = None
    if not args.headless and not args.allow_multi:
        _single_mutex, acquired = _acquire_windows_single_instance()
        if not acquired:
            return

    db = AureliaDB(DB_PATH)
    engine = MediaEngineManager(APP_ROOT)
    atexit.register(engine.stop_mpv)

    # Instant startup from saved SQLite library, then silently scan default folders in background for NEW subfolders/files!
    if not args.headless:
        threading.Timer(2.5, start_background_incremental_sync, args=(db, ART_DIR)).start()

    port = _find_free_port(args.port)
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(db, engine))
    url = f"http://127.0.0.1:{port}"
    print(f"AURELIA Hi-Fi Media Center v{APP_VERSION} running at {url}", flush=True)

    tray: Optional[AureliaTray] = None
    if not args.headless:
        icon_cand = BUNDLE_ROOT / "assets" / "aurelia.ico"
        if not icon_cand.exists():
            icon_cand = APP_ROOT / "assets" / "aurelia.ico"

        def _exit_from_tray() -> None:
            threading.Thread(target=server.shutdown, daemon=True).start()

        tray = AureliaTray(
            icon_path=icon_cand,
            app_root=APP_ROOT,
            on_open_window=lambda: _launch_desktop_window(url),
            on_exit=_exit_from_tray,
        )
        tray.start()
        threading.Timer(0.45, _launch_desktop_window, args=(url,)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if tray:
            tray.stop()
        engine.stop_mpv()
        server.server_close()


if __name__ == "__main__":
    main()
