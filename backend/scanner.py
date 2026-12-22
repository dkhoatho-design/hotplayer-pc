"""Local folder scanner, OneDrive local sync detector, and 24-bit Hi-Res WAV demo generator."""

from __future__ import annotations

import math
import os
import secrets
import struct
import threading
import time
import urllib.parse
import wave
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.cue_nrg import parse_cue_file, parse_nrg_file
from backend.database import AureliaDB
from backend.metadata import (
    SUPPORTED_EXTENSIONS,
    cache_folder_artwork,
    extract_metadata,
    find_folder_cover_file,
)

_scan_lock = threading.Lock()
_scan_jobs: Dict[str, Dict[str, Any]] = {}


def start_scan_job(
    db: AureliaDB,
    folder_path: str,
    art_dir: Path,
    label: str = "",
    source: str = "local",
) -> Dict[str, Any]:
    """Launch a background recursive scan with live progress reporting."""
    root = Path(folder_path).expanduser().resolve()
    if not root.exists() or not root.is_dir():
        raise FileNotFoundError(f"Thư mục không tồn tại: {folder_path}")

    job_id = secrets.token_hex(8)
    now = time.time()
    job: Dict[str, Any] = {
        "job_id": job_id,
        "status": "running",  # running | done | cancelled | error
        "folder": str(root),
        "label": label or root.name,
        "source": source or "local",
        "started_at": now,
        "finished_at": 0.0,
        "elapsed_sec": 0.0,
        "folders_visited": 0,
        "files_visited": 0,
        "scanned": 0,
        "audio": 0,
        "video": 0,
        "errors": 0,
        "formats": {},
        "current_folder": str(root),
        "current_file": "",
        "recent_found": [],
        "error_message": "",
        "cancel_requested": False,
    }

    with _scan_lock:
        # Keep only the 20 most recent jobs
        if len(_scan_jobs) > 20:
            oldest = sorted(_scan_jobs.keys(), key=lambda k: _scan_jobs[k]["started_at"])[: len(_scan_jobs) - 20]
            for k in oldest:
                _scan_jobs.pop(k, None)
        _scan_jobs[job_id] = job

    def worker() -> None:
        try:
            db.add_scan_folder(str(root), label or root.name)
            for dirpath, dirnames, filenames in os.walk(root):
                if job["cancel_requested"]:
                    break
                dirnames[:] = [
                    d
                    for d in dirnames
                    if not d.startswith(".")
                    and d.lower() not in ("node_modules", "$recycle.bin", "system volume information")
                ]
                with _scan_lock:
                    job["folders_visited"] += 1
                    job["current_folder"] = dirpath
                    job["elapsed_sec"] = round(time.time() - now, 1)

                is_cloud_mount = source in ("gdrive_local", "onedrive_local")
                cue_claimed: set[str] = set()

                def _record_scanned(meta: Dict[str, Any], fn_fallback: str) -> None:
                    meta["source"] = source or "local"
                    db.upsert_media(meta)
                    fmt = meta.get("format", "OTHER")
                    with _scan_lock:
                        job["scanned"] += 1
                        job["formats"][fmt] = job["formats"].get(fmt, 0) + 1
                        if meta["media_type"] == "video":
                            job["video"] += 1
                        else:
                            job["audio"] += 1
                        recent = job["recent_found"]
                        recent.insert(
                            0,
                            {
                                "title": meta.get("title", fn_fallback),
                                "format": fmt,
                                "media_type": meta.get("media_type", "audio"),
                            },
                        )
                        if len(recent) > 6:
                            recent.pop()

                # 1. Process .cue sheets & .nrg Audio CD images first (zero extraction!)
                for fn in filenames:
                    if job["cancel_requested"]:
                        break
                    ext = os.path.splitext(fn)[1].lower()
                    if ext not in (".cue", ".nrg"):
                        continue
                    with _scan_lock:
                        job["files_visited"] += 1
                        job["current_file"] = fn
                        job["elapsed_sec"] = round(time.time() - now, 1)
                    fpath = Path(dirpath) / fn
                    try:
                        if ext == ".cue":
                            cue_tracks, refs = parse_cue_file(fpath, art_dir, source=source or "local", fast_cloud_mode=is_cloud_mount)
                            cue_claimed.update(refs)
                            for tr in cue_tracks:
                                _record_scanned(tr, fn)
                        elif ext == ".nrg":
                            nrg_tracks = parse_nrg_file(fpath, art_dir, source=source or "local")
                            for tr in nrg_tracks:
                                _record_scanned(tr, fn)
                    except Exception:
                        with _scan_lock:
                            job["errors"] += 1

                # 2. Process standard audio & video files (skipping raw images already split by .cue)
                for fn in filenames:
                    if job["cancel_requested"]:
                        break
                    ext = os.path.splitext(fn)[1].lower()
                    if ext in (".cue", ".nrg"):
                        continue
                    with _scan_lock:
                        job["files_visited"] += 1
                        job["current_file"] = fn
                        job["elapsed_sec"] = round(time.time() - now, 1)

                    if ext not in SUPPORTED_EXTENSIONS:
                        continue
                    fpath = Path(dirpath) / fn
                    if os.path.normcase(str(fpath.resolve())) in cue_claimed:
                        continue
                    try:
                        meta = extract_metadata(fpath, art_dir, fast_cloud_mode=is_cloud_mount)
                        if meta:
                            _record_scanned(meta, fn)
                    except Exception:
                        with _scan_lock:
                            job["errors"] += 1

            with _scan_lock:
                job["finished_at"] = time.time()
                job["elapsed_sec"] = round(job["finished_at"] - now, 1)
                job["status"] = "cancelled" if job["cancel_requested"] else "done"
                job["current_file"] = ""
        except Exception as exc:
            with _scan_lock:
                job["finished_at"] = time.time()
                job["elapsed_sec"] = round(job["finished_at"] - now, 1)
                job["status"] = "error"
                job["error_message"] = str(exc)

    threading.Thread(target=worker, daemon=True).start()
    return get_scan_job(job_id) or job


def get_scan_job(job_id: str) -> Optional[Dict[str, Any]]:
    with _scan_lock:
        job = _scan_jobs.get(job_id)
        if not job:
            return None
        snap = dict(job)
        snap["formats"] = dict(job["formats"])
        snap["recent_found"] = list(job["recent_found"])
        if snap["status"] == "running":
            snap["elapsed_sec"] = round(time.time() - snap["started_at"], 1)
        return snap


def cancel_scan_job(job_id: str) -> Optional[Dict[str, Any]]:
    with _scan_lock:
        job = _scan_jobs.get(job_id)
        if not job:
            return None
        job["cancel_requested"] = True
        return dict(job)


def scan_folder(
    db: AureliaDB,
    folder_path: str,
    art_dir: Path,
    label: str = "",
    source: str = "local",
) -> Dict[str, Any]:
    root = Path(folder_path).expanduser().resolve()
    if not root.exists() or not root.is_dir():
        raise FileNotFoundError(f"Thư mục không tồn tại: {folder_path}")

    db.add_scan_folder(str(root), label or root.name)

    added = 0
    audio_found = 0
    video_found = 0
    errors = 0
    formats_count: Dict[str, int] = {}

    for dirpath, dirnames, filenames in os.walk(root):
        # Skip hidden / system folders
        dirnames[:] = [
            d
            for d in dirnames
            if not d.startswith(".")
            and d.lower() not in ("node_modules", "$recycle.bin", "system volume information")
        ]
        is_cloud_mount = source in ("gdrive_local", "onedrive_local")
        cue_claimed_sync: set[str] = set()
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext not in (".cue", ".nrg"):
                continue
            fpath = Path(dirpath) / fn
            try:
                if ext == ".cue":
                    cue_tracks, refs = parse_cue_file(fpath, art_dir, source=source or "local", fast_cloud_mode=is_cloud_mount)
                    cue_claimed_sync.update(refs)
                    for tr in cue_tracks:
                        db.upsert_media(tr)
                        added += 1
                        audio_found += 1
                        fmt = tr.get("format", "CUE")
                        formats_count[fmt] = formats_count.get(fmt, 0) + 1
                elif ext == ".nrg":
                    for tr in parse_nrg_file(fpath, art_dir, source=source or "local"):
                        db.upsert_media(tr)
                        added += 1
                        audio_found += 1
                        formats_count["NRG-CD"] = formats_count.get("NRG-CD", 0) + 1
            except Exception:
                errors += 1

        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext not in SUPPORTED_EXTENSIONS:
                continue
            fpath = Path(dirpath) / fn
            if os.path.normcase(str(fpath.resolve())) in cue_claimed_sync:
                continue
            try:
                meta = extract_metadata(fpath, art_dir, fast_cloud_mode=is_cloud_mount)
                if meta:
                    meta["source"] = source or "local"
                    db.upsert_media(meta)
                    added += 1
                    fmt = meta.get("format", "OTHER")
                    formats_count[fmt] = formats_count.get(fmt, 0) + 1
                    if meta["media_type"] == "video":
                        video_found += 1
                    else:
                        audio_found += 1
            except Exception:
                errors += 1

    return {
        "folder": str(root),
        "source": source or "local",
        "scanned": added,
        "audio": audio_found,
        "video": video_found,
        "errors": errors,
        "formats": formats_count,
    }


def _get_windows_volume_label(drive_root: str) -> str:
    if os.name != "nt":
        return ""
    try:
        import ctypes

        buf = ctypes.create_unicode_buffer(261)
        ok = ctypes.windll.kernel32.GetVolumeInformationW(
            ctypes.c_wchar_p(drive_root),
            buf,
            len(buf),
            None,
            None,
            None,
            None,
            0,
        )
        return buf.value.strip() if ok else ""
    except Exception:
        return ""


def detect_local_cloud_folders() -> Dict[str, List[str]]:
    """Detect mounted Google Drive for Desktop (Stream files) and OneDrive folders across all drives."""
    home = Path.home()
    found: Dict[str, List[str]] = {"onedrive": [], "gdrive": []}

    for env_key in ("OneDrive", "OneDriveConsumer", "OneDriveCommercial"):
        val = os.environ.get(env_key)
        if val and os.path.isdir(val) and val not in found["onedrive"]:
            found["onedrive"].append(val)

    for candidate in (home / "OneDrive", home / "OneDrive - Personal"):
        if candidate.is_dir() and str(candidate) not in found["onedrive"]:
            found["onedrive"].append(str(candidate))

    # Scan all drive letters D:..Z: for Google Drive for Desktop virtual mounts
    gdrive_candidates: List[Path] = [home / "Google Drive", home / "My Drive"]
    for code in range(ord("D"), ord("Z") + 1):
        letter = chr(code)
        root_str = f"{letter}:\\"
        if not os.path.exists(root_str):
            continue
        vol_label = _get_windows_volume_label(root_str).lower()
        sub_found = False
        for sub in ("My Drive", "Drive của tôi", "Shared drives", "Bộ nhớ dùng chung"):
            cand = Path(f"{letter}:/{sub}")
            try:
                if cand.is_dir():
                    gdrive_candidates.append(cand)
                    sub_found = True
            except OSError:
                continue
        if not sub_found and ("google" in vol_label or "drive" in vol_label or letter == "G"):
            try:
                if os.path.isdir(root_str):
                    gdrive_candidates.append(Path(root_str))
            except OSError:
                pass

    for candidate in gdrive_candidates:
        try:
            if candidate.is_dir():
                s = str(candidate)
                if s not in found["gdrive"]:
                    found["gdrive"].append(s)
        except OSError:
            continue

    return found


def browse_local_cloud_dir(path_str: str = "", provider: str = "gdrive") -> Dict[str, Any]:
    """Zero-download directory listing for mounted Google Drive / OneDrive folders (os.scandir only)."""
    detected = detect_local_cloud_folders()
    roots = detected.get("onedrive" if provider == "onedrive" else "gdrive", [])

    target_str = (path_str or "").strip()
    if not target_str and roots:
        target_str = roots[0]

    if not target_str:
        return {
            "ok": False,
            "detected_roots": roots,
            "current_path": "",
            "parent_path": "",
            "folders": [],
            "files": [],
            "error": "Chưa tìm thấy ổ đĩa Google Drive đã đồng bộ trên máy tính.",
        }

    target = Path(target_str)
    if not target.exists() or not target.is_dir():
        return {
            "ok": False,
            "detected_roots": roots,
            "current_path": target_str,
            "parent_path": "",
            "folders": [],
            "files": [],
            "error": f"Không thể truy cập thư mục: {target_str}",
        }

    folders: List[Dict[str, Any]] = []
    files: List[Dict[str, Any]] = []
    skip_names = {".tmp.drivedownload", "$recycle.bin", "system volume information", "desktop.ini"}

    try:
        with os.scandir(target) as it:
            for entry in it:
                name_low = entry.name.lower()
                if entry.name.startswith(".") or name_low in skip_names:
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False):
                        f_thumb, is_front = find_folder_cover_file(Path(entry.path))
                        folders.append(
                            {
                                "name": entry.name,
                                "path": entry.path,
                                "has_thumb": bool(f_thumb),
                                "thumb_is_front": bool(is_front),
                                "thumb_name": f_thumb.name if f_thumb else "",
                                "thumb_url": (
                                    "/api/folder-thumb?path=" + urllib.parse.quote(entry.path, safe="")
                                    if f_thumb
                                    else ""
                                ),
                            }
                        )
                    elif entry.is_file(follow_symlinks=False):
                        ext = os.path.splitext(entry.name)[1].lower()
                        if ext in SUPPORTED_EXTENSIONS:
                            fmt = SUPPORTED_EXTENSIONS[ext]
                            is_vid = ext in (".mp4", ".mkv", ".mov", ".avi", ".webm", ".wmv", ".mpeg", ".mpg", ".ts", ".m4v")
                            try:
                                fsize = entry.stat(follow_symlinks=False).st_size
                            except OSError:
                                fsize = 0
                            is_dsd = fmt in ("DSF", "DFF")
                            is_hires = is_dsd or fmt in ("FLAC", "WAV", "APE", "AIFF", "ALAC")
                            files.append(
                                {
                                    "name": entry.name,
                                    "path": entry.path,
                                    "format": fmt,
                                    "media_type": "video" if is_vid else "audio",
                                    "file_size": fsize,
                                    "is_dsd": is_dsd,
                                    "is_hires": is_hires,
                                }
                            )
                except OSError:
                    continue
    except OSError as exc:
        return {
            "ok": False,
            "detected_roots": roots,
            "current_path": str(target),
            "parent_path": str(target.parent) if target.parent != target else "",
            "folders": [],
            "files": [],
            "error": f"Không đọc được thư mục: {exc}",
        }

    folders.sort(key=lambda x: x["name"].lower())
    files.sort(key=lambda x: x["name"].lower())
    parent_path = str(target.parent) if target.parent != target else ""
    cur_thumb, cur_is_front = find_folder_cover_file(target)

    return {
        "ok": True,
        "detected_roots": roots,
        "current_path": str(target),
        "parent_path": parent_path,
        "current_thumb_url": (
            "/api/folder-thumb?path=" + urllib.parse.quote(str(target), safe="")
            if cur_thumb
            else ""
        ),
        "current_thumb_is_front": bool(cur_is_front),
        "folders": folders,
        "files": files,
    }


def refresh_folder_artworks(db: AureliaDB, art_dir: Path) -> Dict[str, Any]:
    """Refresh library thumbnails from `front.*` (and fallback cover) files in each music folder."""
    rows = db.list_local_media_paths_for_art_sync()
    by_dir: Dict[str, List[Dict[str, Any]]] = {}
    for r in rows:
        fp = r.get("file_path") or ""
        if not fp or fp.startswith(("http://", "https://", "content://")):
            continue
        fdir = os.path.normpath(os.path.dirname(fp))
        by_dir.setdefault(fdir, []).append(r)

    folders_checked = 0
    front_found = 0
    cover_found = 0
    updates: List[tuple] = []

    for fdir, items in by_dir.items():
        folders_checked += 1
        dpath = Path(fdir)
        if not dpath.is_dir():
            continue
        art_name, is_front = cache_folder_artwork(dpath, art_dir)
        if not art_name:
            continue
        if is_front:
            front_found += 1
        else:
            cover_found += 1
        for it in items:
            cur = (it.get("artwork_path") or "").strip()
            # Always apply explicit `front.*` to the folder's tracks; otherwise fill missing artwork
            if (is_front and cur != art_name) or (not cur):
                updates.append((art_name, int(it["id"])))

    updated_count = db.update_media_artwork_batch(updates)
    return {
        "ok": True,
        "folders_checked": folders_checked,
        "front_found": front_found,
        "cover_found": cover_found,
        "tracks_updated": updated_count,
    }


def _write_24bit_wav(path: Path, sample_rate: int, duration_sec: float, synth_fn, title: str, artist: str, album: str) -> None:
    """Synthesize a genuine 24-bit stereo Hi-Res WAV file with RIFF LIST/INFO tags."""
    path.parent.mkdir(parents=True, exist_ok=True)
    n_frames = int(sample_rate * duration_sec)
    raw = bytearray(n_frames * 6)  # 2 channels * 3 bytes (24-bit signed little-endian)

    idx = 0
    for i in range(n_frames):
        t = i / sample_rate
        # Smooth fade in/out to avoid clicks
        env = 1.0
        if t < 0.6:
            env = t / 0.6
        elif t > duration_sec - 1.2:
            env = max(0.0, (duration_sec - t) / 1.2)
        left, right = synth_fn(t)
        l_val = max(-8388607, min(8388607, int(left * env * 6200000)))
        r_val = max(-8388607, min(8388607, int(right * env * 6200000)))
        raw[idx : idx + 3] = int(l_val).to_bytes(3, "little", signed=True)
        raw[idx + 3 : idx + 6] = int(r_val).to_bytes(3, "little", signed=True)
        idx += 6

    # Build LIST/INFO metadata chunk
    def info_sub(tag: bytes, text: str) -> bytes:
        b = text.encode("utf-8") + b"\x00"
        pad = b"\x00" if (len(b) & 1) else b""
        return tag + struct.pack("<I", len(b)) + b + pad

    info_body = (
        b"INFO"
        + info_sub(b"INAM", title)
        + info_sub(b"IART", artist)
        + info_sub(b"IPRD", album)
        + info_sub(b"IGNR", "Audiophile Reference")
        + info_sub(b"ICRD", "2026")
    )
    list_chunk = b"LIST" + struct.pack("<I", len(info_body)) + info_body
    fmt_chunk = b"fmt " + struct.pack("<IHHIIHH", 16, 1, 2, sample_rate, sample_rate * 6, 6, 24)
    data_chunk = b"data" + struct.pack("<I", len(raw)) + bytes(raw)
    riff_size = 4 + len(fmt_chunk) + len(list_chunk) + len(data_chunk)

    with open(path, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", riff_size) + b"WAVE")
        f.write(fmt_chunk)
        f.write(list_chunk)
        f.write(data_chunk)


def generate_demo_album(db: AureliaDB, demo_dir: Path, art_dir: Path) -> Dict[str, Any]:
    """Create 3 genuine 24-bit/48kHz stereo WAV reference tracks so AURELIA works out of the box."""
    demo_dir.mkdir(parents=True, exist_ok=True)
    sr = 48000

    # Track 1: Warm Midnight Rhodes (Lush chord progression in Dmaj9 -> Bm9 -> Gmaj7 -> A13)
    chords_1 = [
        (146.83, 220.00, 277.18, 329.63, 369.99),  # Dmaj9
        (123.47, 185.00, 220.00, 277.18, 293.66),  # Bm9
        (98.00, 196.00, 246.94, 293.66, 369.99),   # Gmaj7
        (110.00, 196.00, 277.18, 329.63, 369.99),  # A13
    ]

    def synth_rhodes(t: float):
        bar = int(t // 3.5) % len(chords_1)
        local_t = t % 3.5
        decay = math.exp(-local_t * 0.55)
        trem_l = 0.85 + 0.15 * math.sin(2 * math.pi * 2.4 * t)
        trem_r = 0.85 + 0.15 * math.cos(2 * math.pi * 2.4 * t)
        s_l = 0.0
        s_r = 0.0
        for idx, f in enumerate(chords_1[bar]):
            tone = (
                0.68 * math.sin(2 * math.pi * f * t)
                + 0.20 * math.sin(2 * math.pi * f * 2 * t) * math.exp(-local_t * 1.6)
                + 0.08 * math.sin(2 * math.pi * f * 3 * t) * math.exp(-local_t * 3.0)
            )
            pan = 0.32 + 0.36 * (idx / max(1, len(chords_1[bar]) - 1))
            s_l += tone * (1.0 - pan)
            s_r += tone * pan
        bass = 0.22 * math.sin(2 * math.pi * (chords_1[bar][0] * 0.5) * t) * decay
        return (s_l * 0.26 * decay * trem_l + bass, s_r * 0.26 * decay * trem_r + bass)

    # Track 2: Analog Tape Horizon (Warm ambient pad + slow arpeggio)
    arp_notes = [261.63, 329.63, 392.00, 493.88, 587.33, 493.88, 392.00, 329.63]

    def synth_tape(t: float):
        pad_l = (
            0.22 * math.sin(2 * math.pi * 130.81 * t + 0.3 * math.sin(0.4 * t))
            + 0.18 * math.sin(2 * math.pi * 196.00 * t)
            + 0.14 * math.sin(2 * math.pi * 246.94 * t)
        )
        pad_r = (
            0.22 * math.sin(2 * math.pi * 131.05 * t)
            + 0.18 * math.sin(2 * math.pi * 195.80 * t + 0.25 * math.cos(0.35 * t))
            + 0.14 * math.sin(2 * math.pi * 293.66 * t)
        )
        step = int(t / 0.5)
        st = t % 0.5
        f = arp_notes[step % len(arp_notes)]
        pluck = 0.24 * math.sin(2 * math.pi * f * t) * math.exp(-st * 4.5)
        pan_l = 0.5 + 0.35 * math.sin(t * 0.7)
        return (pad_l * 0.45 + pluck * pan_l, pad_r * 0.45 + pluck * (1.0 - pan_l))

    # Track 3: Hi-Fi Acoustic Calibration (Stereo imaging & dynamic pulse)
    def synth_acoustic(t: float):
        beat = t % 0.75
        kick = 0.35 * math.sin(2 * math.pi * (55.0 + 70.0 * math.exp(-beat * 28.0)) * beat) * math.exp(-beat * 7.5)
        bell_f = 523.25 if int(t // 1.5) % 2 == 0 else 659.25
        bell_t = t % 1.5
        bell = 0.22 * math.sin(2 * math.pi * bell_f * t) * math.exp(-bell_t * 2.2)
        warm = 0.18 * math.sin(2 * math.pi * 174.61 * t) * (0.6 + 0.4 * math.sin(t * 1.2))
        l_ch = kick + warm + bell * (0.85 if int(t // 1.5) % 2 == 0 else 0.25)
        r_ch = kick + warm + bell * (0.25 if int(t // 1.5) % 2 == 0 else 0.85)
        return (l_ch * 0.65, r_ch * 0.65)

    specs = [
        ("01 - Midnight Rhodes (24-bit).wav", synth_rhodes, "Midnight Rhodes", "AURELIA Reference", "Hi-Res Reference Sessions", 7.0),
        ("02 - Analog Tape Horizon (24-bit).wav", synth_tape, "Analog Tape Horizon", "AURELIA Reference", "Hi-Res Reference Sessions", 7.0),
        ("03 - Stereo Soundstage Check (24-bit).wav", synth_acoustic, "Stereo Soundstage Check", "AURELIA Reference", "Hi-Res Reference Sessions", 6.0),
    ]

    for fname, fn, title, artist, album, dur in specs:
        target = demo_dir / fname
        if not target.exists():
            _write_24bit_wav(target, sr, dur, fn, title, artist, album)

    return scan_folder(db, str(demo_dir), art_dir, label="AURELIA Reference Demo")


# ---------- Silent Background Incremental Sync for Default Library Folders ----------
_bg_sync_lock = threading.Lock()
_bg_sync_state: Dict[str, Any] = {
    "running": False,
    "folders_total": 0,
    "folders_done": 0,
    "current_folder": "",
    "new_folders_found": 0,
    "new_tracks_added": 0,
    "skipped_existing": 0,
    "started_at": 0.0,
    "finished_at": 0.0,
    "message": "",
}


def _is_cloud_mount_path(folder_str: str) -> bool:
    low = str(folder_str or "").lower()
    return any(tok in low for tok in ("my drive", "google drive", "drive của tôi", "onedrive"))


def get_bg_sync_status() -> Dict[str, Any]:
    with _bg_sync_lock:
        return dict(_bg_sync_state)


def start_background_incremental_sync(
    db: AureliaDB,
    art_dir: Path,
    only_folder_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Silently scan configured default library folders in background, adding ONLY new subfolders/files."""
    with _bg_sync_lock:
        if _bg_sync_state["running"]:
            return dict(_bg_sync_state)
        folders = [
            f
            for f in db.list_scan_folders()
            if (only_folder_id is not None and int(f["id"]) == int(only_folder_id))
            or (only_folder_id is None and f.get("is_default", True) and f.get("auto_sync", True))
        ]
        if not folders:
            return dict(_bg_sync_state)
        _bg_sync_state.update(
            {
                "running": True,
                "folders_total": len(folders),
                "folders_done": 0,
                "current_folder": folders[0].get("label") or folders[0].get("folder_path", ""),
                "new_folders_found": 0,
                "new_tracks_added": 0,
                "skipped_existing": 0,
                "started_at": time.time(),
                "finished_at": 0.0,
                "message": "Đang kiểm tra thư mục mới trong thư viện...",
            }
        )

    def _worker() -> None:
        try:
            existing = db.get_existing_media_paths()
            new_dirs_seen: set[str] = set()

            for idx, fl in enumerate(folders):
                fpath_str = (fl.get("folder_path") or "").strip()
                inc_sub = bool(fl.get("include_subfolders", True))
                fid = int(fl["id"])
                with _bg_sync_lock:
                    _bg_sync_state["current_folder"] = fl.get("label") or fpath_str
                if not fpath_str:
                    with _bg_sync_lock:
                        _bg_sync_state["folders_done"] = idx + 1
                    continue
                root = Path(fpath_str)
                if not root.exists() or not root.is_dir():
                    with _bg_sync_lock:
                        _bg_sync_state["folders_done"] = idx + 1
                    continue

                is_cloud = _is_cloud_mount_path(fpath_str)
                src = "gdrive_local" if ("my drive" in fpath_str.lower() or "google drive" in fpath_str.lower()) else ("onedrive_local" if "onedrive" in fpath_str.lower() else "local")

                def _iter_dirs():
                    if inc_sub:
                        for dp, dnames, fnames in os.walk(root):
                            dnames[:] = [
                                d for d in dnames
                                if not d.startswith(".")
                                and d.lower() not in ("node_modules", "$recycle.bin", "system volume information")
                            ]
                            yield dp, fnames
                    else:
                        try:
                            fnames = [e.name for e in os.scandir(root) if e.is_file()]
                        except OSError:
                            fnames = []
                        yield str(root), fnames

                for dirpath, filenames in _iter_dirs():
                    cue_claimed: set[str] = set()
                    # 1. Check .cue / .nrg containers first
                    for fn in filenames:
                        ext = os.path.splitext(fn)[1].lower()
                        if ext not in (".cue", ".nrg"):
                            continue
                        fp = Path(dirpath) / fn
                        norm_p = os.path.normcase(os.path.normpath(str(fp.resolve())))
                        if norm_p in existing:
                            with _bg_sync_lock:
                                _bg_sync_state["skipped_existing"] += 1
                            continue
                        try:
                            if ext == ".cue":
                                cue_tracks, refs = parse_cue_file(fp, art_dir, source=src, fast_cloud_mode=is_cloud)
                                cue_claimed.update(refs)
                                for tr in cue_tracks:
                                    db.upsert_media(tr)
                                    existing.add(os.path.normcase(os.path.normpath(tr["file_path"])))
                                    new_dirs_seen.add(os.path.normcase(dirpath))
                                    with _bg_sync_lock:
                                        _bg_sync_state["new_tracks_added"] += 1
                                        _bg_sync_state["new_folders_found"] = len(new_dirs_seen)
                                existing.add(norm_p)
                            elif ext == ".nrg":
                                nrg_tracks = parse_nrg_file(fp, art_dir, source=src)
                                for tr in nrg_tracks:
                                    db.upsert_media(tr)
                                    existing.add(os.path.normcase(os.path.normpath(tr["file_path"])))
                                    new_dirs_seen.add(os.path.normcase(dirpath))
                                    with _bg_sync_lock:
                                        _bg_sync_state["new_tracks_added"] += 1
                                        _bg_sync_state["new_folders_found"] = len(new_dirs_seen)
                                existing.add(norm_p)
                        except Exception:
                            pass

                    # 2. Check regular audio & video files (skipping existing DB entries in O(1)!)
                    for fn in filenames:
                        ext = os.path.splitext(fn)[1].lower()
                        if ext not in SUPPORTED_EXTENSIONS or ext in (".cue", ".nrg"):
                            continue
                        fp = Path(dirpath) / fn
                        norm_p = os.path.normcase(os.path.normpath(str(fp)))
                        if norm_p in existing or norm_p in cue_claimed:
                            with _bg_sync_lock:
                                _bg_sync_state["skipped_existing"] += 1
                            continue
                        try:
                            norm_res = os.path.normcase(os.path.normpath(str(fp.resolve())))
                            if norm_res in existing or norm_res in cue_claimed:
                                with _bg_sync_lock:
                                    _bg_sync_state["skipped_existing"] += 1
                                continue
                            meta = extract_metadata(fp, art_dir, fast_cloud_mode=is_cloud)
                            if meta:
                                meta["source"] = src
                                db.upsert_media(meta)
                                existing.add(norm_p)
                                existing.add(norm_res)
                                new_dirs_seen.add(os.path.normcase(dirpath))
                                with _bg_sync_lock:
                                    _bg_sync_state["new_tracks_added"] += 1
                                    _bg_sync_state["new_folders_found"] = len(new_dirs_seen)
                        except Exception:
                            pass

                try:
                    db.touch_scan_folder(fid)
                except Exception:
                    pass
                with _bg_sync_lock:
                    _bg_sync_state["folders_done"] = idx + 1

            with _bg_sync_lock:
                added = _bg_sync_state["new_tracks_added"]
                n_dirs = _bg_sync_state["new_folders_found"]
                _bg_sync_state["finished_at"] = time.time()
                _bg_sync_state["current_folder"] = ""
                _bg_sync_state["message"] = (
                    f"Đã bổ sung {added} bài mới từ {n_dirs} thư mục mới."
                    if added > 0
                    else "Thư viện đã cập nhật đầy đủ (không có thư mục/bài mới)."
                )
        finally:
            with _bg_sync_lock:
                _bg_sync_state["running"] = False

    threading.Thread(target=_worker, daemon=True).start()
    return get_bg_sync_status()
