"""Pure-Python Hi-Res & Video metadata and artwork extractor for AURELIA.

Supports zero-dependency binary header inspection for:
- DSD: .dsf (DSD64/128/256/512 + ID3v2 tags & artwork), .dff (DSDIFF)
- FLAC: STREAMINFO (exact sample rate, bit depth, channels, duration), VORBIS_COMMENT, PICTURE
- WAV: RIFF/WAVE fmt + data + LIST/INFO
- MP3: ID3v2 tags & APIC artwork + MPEG audio frame header
- AIFF / OGG / OPUS / M4A / ALAC / AAC / APE / WMA / Video containers
Also enriches metadata via ffprobe when available.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import unicodedata
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

AUDIO_EXTENSIONS = {
    ".dsf": "DSF",
    ".dff": "DFF",
    ".flac": "FLAC",
    ".wav": "WAV",
    ".aiff": "AIFF",
    ".aif": "AIFF",
    ".alac": "ALAC",
    ".ape": "APE",
    ".mp3": "MP3",
    ".aac": "AAC",
    ".m4a": "M4A",
    ".ogg": "OGG",
    ".opus": "OPUS",
    ".wma": "WMA",
}

VIDEO_EXTENSIONS = {
    ".mp4": "MP4",
    ".mkv": "MKV",
    ".mov": "MOV",
    ".avi": "AVI",
    ".webm": "WEBM",
    ".wmv": "WMV",
    ".mpeg": "MPEG",
    ".mpg": "MPG",
    ".ts": "TS",
    ".m4v": "M4V",
}

SUPPORTED_EXTENSIONS = {**AUDIO_EXTENSIONS, **VIDEO_EXTENSIONS}

IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp", ".bmp")

FRONT_COVER_NAMES = (
    "front.jpg",
    "front.jpeg",
    "front.png",
    "front.webp",
    "front.bmp",
)

COVER_NAMES = (
    "front.jpg",
    "front.jpeg",
    "front.png",
    "front.webp",
    "front.bmp",
    "cover.jpg",
    "cover.jpeg",
    "cover.png",
    "cover.webp",
    "folder.jpg",
    "folder.jpeg",
    "folder.png",
    "folder.webp",
    "album.jpg",
    "album.jpeg",
    "album.png",
    "artwork.jpg",
    "artwork.png",
    "booklet.jpg",
    "booklet.png",
)

_ART_SUBFOLDERS = ("artwork", "scans", "covers", "cover", "art", "booklet")
_FOLDER_ART_CACHE: Dict[str, Tuple[float, str, bool]] = {}


def _save_artwork_bytes(data: bytes, ext: str, art_dir: Path) -> str:
    if not data or len(data) < 64:
        return ""
    art_dir.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha1(data).hexdigest()[:16]
    clean_ext = ext.lower().lstrip(".")
    if clean_ext not in ("jpg", "jpeg", "png", "webp", "bmp"):
        clean_ext = "png" if data[:8].startswith(b"\x89PNG") else "jpg"
    target = art_dir / f"{digest}.{clean_ext}"
    if not target.exists():
        target.write_bytes(data)
    return target.name


def _pick_image_in_dir(directory: Path, allow_any_fallback: bool = True) -> Tuple[Optional[Path], bool]:
    """Find best cover image in a directory, strictly prioritizing `front.*` files."""
    entries: Dict[str, Path] = {}
    image_files: list[Tuple[str, Path]] = []
    try:
        with os.scandir(directory) as it:
            for de in it:
                try:
                    if not de.is_file(follow_symlinks=False):
                        continue
                except OSError:
                    continue
                low = de.name.lower()
                ext = os.path.splitext(low)[1]
                if ext in IMAGE_EXTENSIONS:
                    p = Path(de.path)
                    entries[low] = p
                    image_files.append((low, p))
    except OSError:
        return None, False

    if not image_files:
        return None, False

    # 1. Exact front.* match (highest priority)
    for cand in FRONT_COVER_NAMES:
        if cand in entries:
            return entries[cand], True

    # 2. Any image matching *front* (e.g. "*front.jpg", "Album_Front.jpg", "00 - front.png")
    front_like = [
        (low, p)
        for low, p in image_files
        if "front" in os.path.splitext(low)[0]
    ]
    if front_like:
        # Prioritize exact *front.<ext> suffix first, then shortest filename
        front_like.sort(
            key=lambda pair: (
                0 if os.path.splitext(pair[0])[0].endswith("front") else 1,
                len(pair[0]),
                pair[0],
            )
        )
        return front_like[0][1], True

    # 3. Standard cover/folder/album names
    for cand in COVER_NAMES:
        if cand in entries:
            return entries[cand], False

    # 4. Partial cover/folder match
    cover_like = [
        (low, p)
        for low, p in image_files
        if any(tok in os.path.splitext(low)[0] for tok in ("cover", "folder", "album", "artwork"))
        and "back" not in os.path.splitext(low)[0]
    ]
    if cover_like:
        cover_like.sort(key=lambda pair: (len(pair[0]), pair[0]))
        return cover_like[0][1], False

    # 5. Any non-back image in the folder as final fallback
    if allow_any_fallback:
        non_back = [
            (low, p)
            for low, p in image_files
            if not any(bad in os.path.splitext(low)[0] for bad in ("back", "tray", "inlay", "obi", "matrix"))
        ]
        pool = non_back or image_files
        pool.sort(key=lambda pair: pair[0])
        return pool[0][1], False

    return None, False


def find_folder_cover_file(folder: Path) -> Tuple[Optional[Path], bool]:
    """Locate folder thumbnail image (`front.*` first, then standard covers & art subfolders)."""
    img, is_front = _pick_image_in_dir(folder, allow_any_fallback=False)
    if img and is_front:
        return img, True

    # Check dedicated artwork subfolders for an explicit front.* before falling back
    sub_fallback: Optional[Path] = None
    try:
        with os.scandir(folder) as it:
            for de in it:
                try:
                    if not de.is_dir(follow_symlinks=False):
                        continue
                except OSError:
                    continue
                if de.name.lower() in _ART_SUBFOLDERS:
                    s_img, s_front = _pick_image_in_dir(Path(de.path), allow_any_fallback=False)
                    if s_img and s_front:
                        return s_img, True
                    if s_img and sub_fallback is None:
                        sub_fallback = s_img
    except OSError:
        pass

    if img:
        return img, False
    if sub_fallback:
        return sub_fallback, False

    return _pick_image_in_dir(folder, allow_any_fallback=True)


def cache_folder_artwork(folder: Path, art_dir: Path, max_bytes: int = 12 * 1024 * 1024) -> Tuple[str, bool]:
    """Read & cache folder cover image into art_dir. Returns (cached_filename, is_explicit_front)."""
    key = str(folder)
    img_path, is_front = find_folder_cover_file(folder)
    if not img_path:
        return "", False
    try:
        st = img_path.stat()
        if st.st_size <= 0 or st.st_size > max_bytes:
            return "", is_front
        cached = _FOLDER_ART_CACHE.get(key)
        if cached and cached[0] == st.st_mtime and (art_dir / cached[1]).exists():
            return cached[1], cached[2]
        raw = img_path.read_bytes()
        saved = _save_artwork_bytes(raw, img_path.suffix, art_dir)
        if saved:
            _FOLDER_ART_CACHE[key] = (st.st_mtime, saved, is_front)
        return saved, is_front
    except OSError:
        return "", is_front


def _find_folder_artwork(file_path: Path, art_dir: Path, max_bytes: int = 12 * 1024 * 1024) -> Tuple[str, bool]:
    return cache_folder_artwork(file_path.parent, art_dir, max_bytes=max_bytes)


def _find_subtitle(file_path: Path) -> str:
    stem = file_path.with_suffix("")
    for ext in (".vtt", ".srt", ".ass"):
        cand = Path(str(stem) + ext)
        if cand.exists():
            return str(cand)
    return ""


def _decode_syncsafe(b: bytes) -> int:
    return ((b[0] & 0x7F) << 21) | ((b[1] & 0x7F) << 14) | ((b[2] & 0x7F) << 7) | (b[3] & 0x7F)


def _decode_id3_text(raw: bytes) -> str:
    if not raw:
        return ""
    enc = raw[0]
    body = raw[1:]
    try:
        if enc == 0:
            return body.decode("latin-1", errors="ignore").strip("\x00 ").strip()
        if enc == 1:
            return body.decode("utf-16", errors="ignore").strip("\x00 ").strip()
        if enc == 2:
            return body.decode("utf-16-be", errors="ignore").strip("\x00 ").strip()
        return body.decode("utf-8", errors="ignore").strip("\x00 ").strip()
    except Exception:
        return body.decode("utf-8", errors="ignore").strip("\x00 ").strip()


def _parse_id3v2(data: bytes, art_dir: Path) -> Tuple[Dict[str, str], str]:
    tags: Dict[str, str] = {}
    artwork = ""
    if len(data) < 10 or data[:3] != b"ID3":
        return tags, artwork
    ver_major = data[3]
    total_size = _decode_syncsafe(data[6:10])
    pos = 10
    end = min(len(data), 10 + total_size)

    frame_map = {
        "TIT2": "title",
        "TPE1": "artist",
        "TPE2": "album_artist",
        "TALB": "album",
        "TCON": "genre",
        "TYER": "year",
        "TDRC": "year",
        "TRCK": "track_number",
    }

    while pos + 10 <= end:
        fid_bytes = data[pos : pos + 4]
        if fid_bytes == b"\x00\x00\x00\x00":
            break
        try:
            fid = fid_bytes.decode("ascii")
        except Exception:
            break
        size_bytes = data[pos + 4 : pos + 8]
        fsize = _decode_syncsafe(size_bytes) if ver_major == 4 else struct.unpack(">I", size_bytes)[0]
        if fsize <= 0 or pos + 10 + fsize > end:
            break
        payload = data[pos + 10 : pos + 10 + fsize]
        pos += 10 + fsize

        if fid in frame_map:
            val = _decode_id3_text(payload)
            if val:
                tags[frame_map[fid]] = val
        elif fid == "APIC" and not artwork and len(payload) > 16:
            enc = payload[0]
            mime_end = payload.find(b"\x00", 1)
            if mime_end != -1:
                mime = payload[1:mime_end].decode("ascii", errors="ignore").lower()
                # Skip picture type (1 byte) + description (null terminated)
                desc_start = mime_end + 2
                if enc in (1, 2):
                    desc_end = payload.find(b"\x00\x00", desc_start)
                    img_start = (desc_end + 2) if desc_end != -1 else desc_start
                else:
                    desc_end = payload.find(b"\x00", desc_start)
                    img_start = (desc_end + 1) if desc_end != -1 else desc_start
                img_data = payload[img_start:]
                ext = "png" if "png" in mime else "jpg"
                artwork = _save_artwork_bytes(img_data, ext, art_dir)

    return tags, artwork


def _parse_flac(file_path: Path, art_dir: Path) -> Dict[str, Any]:
    info: Dict[str, Any] = {}
    with open(file_path, "rb") as f:
        if f.read(4) != b"fLaC":
            return info
        while True:
            hdr = f.read(4)
            if len(hdr) < 4:
                break
            is_last = bool(hdr[0] & 0x80)
            block_type = hdr[0] & 0x7F
            length = (hdr[1] << 16) | (hdr[2] << 8) | hdr[3]
            block = f.read(length)
            if len(block) < length:
                break

            if block_type == 0 and len(block) >= 18:  # STREAMINFO
                val = struct.unpack(">Q", block[10:18])[0]
                sample_rate = (val >> 44) & 0xFFFFF
                channels = ((val >> 41) & 0x7) + 1
                bit_depth = ((val >> 36) & 0x1F) + 1
                total_samples = val & 0xFFFFFFFFF
                info["sample_rate"] = sample_rate
                info["channels"] = channels
                info["bit_depth"] = bit_depth
                if sample_rate > 0 and total_samples > 0:
                    info["duration"] = total_samples / sample_rate
            elif block_type == 4 and len(block) >= 8:  # VORBIS_COMMENT
                pos = 0
                vlen = struct.unpack("<I", block[pos : pos + 4])[0]
                pos += 4 + vlen
                if pos + 4 <= len(block):
                    count = struct.unpack("<I", block[pos : pos + 4])[0]
                    pos += 4
                    for _ in range(count):
                        if pos + 4 > len(block):
                            break
                        clen = struct.unpack("<I", block[pos : pos + 4])[0]
                        pos += 4
                        comment = block[pos : pos + clen].decode("utf-8", errors="ignore")
                        pos += clen
                        if "=" in comment:
                            k, v = comment.split("=", 1)
                            kl = k.strip().lower()
                            v = v.strip()
                            if kl == "title":
                                info["title"] = v
                            elif kl == "artist":
                                info["artist"] = v
                            elif kl in ("albumartist", "album_artist", "performer"):
                                info.setdefault("album_artist", v)
                            elif kl == "album":
                                info["album"] = v
                            elif kl == "genre":
                                info["genre"] = v
                            elif kl in ("date", "year"):
                                info["year"] = v[:4]
                            elif kl == "tracknumber":
                                info["track_number"] = _parse_track_no(v)
            elif block_type == 6 and not info.get("artwork_path") and len(block) > 32:  # PICTURE
                pos = 4
                mime_len = struct.unpack(">I", block[pos : pos + 4])[0]
                pos += 4
                mime = block[pos : pos + mime_len].decode("ascii", errors="ignore").lower()
                pos += mime_len
                desc_len = struct.unpack(">I", block[pos : pos + 4])[0]
                pos += 4 + desc_len + 16
                if pos + 4 <= len(block):
                    pic_len = struct.unpack(">I", block[pos : pos + 4])[0]
                    pos += 4
                    pic = block[pos : pos + pic_len]
                    ext = "png" if "png" in mime else "jpg"
                    info["artwork_path"] = _save_artwork_bytes(pic, ext, art_dir)

            if is_last:
                break
    return info


def _parse_wav(file_path: Path, art_dir: Optional[Path] = None) -> Dict[str, Any]:
    info: Dict[str, Any] = {}
    with open(file_path, "rb") as f:
        header = f.read(12)
        if len(header) < 12 or header[:4] != b"RIFF" or header[8:12] != b"WAVE":
            return info
        byte_rate = 0
        data_size = 0
        while True:
            chdr = f.read(8)
            if len(chdr) < 8:
                break
            cid = chdr[:4]
            csize = struct.unpack("<I", chdr[4:8])[0]
            if cid == b"fmt " and csize >= 16:
                fmt = f.read(csize)
                _, channels, sample_rate, byte_rate, _, bit_depth = struct.unpack("<HHIIHH", fmt[:16])
                info["channels"] = channels
                info["sample_rate"] = sample_rate
                info["bit_depth"] = bit_depth
                info["bitrate"] = int((byte_rate * 8) / 1000) if byte_rate else 0
                if csize & 1:
                    f.seek(1, os.SEEK_CUR)
            elif cid == b"data":
                data_size = csize
                f.seek(csize + (csize & 1), os.SEEK_CUR)
            elif cid == b"LIST" and csize < 262144:
                ldata = f.read(csize)
                if ldata[:4] == b"INFO":
                    pos = 4
                    while pos + 8 <= len(ldata):
                        sid = ldata[pos : pos + 4]
                        slen = struct.unpack("<I", ldata[pos + 4 : pos + 8])[0]
                        raw_v = ldata[pos + 8 : pos + 8 + slen]
                        try:
                            val = raw_v.decode("utf-8").strip("\x00 ")
                        except UnicodeDecodeError:
                            val = raw_v.decode("cp1258", errors="ignore").strip("\x00 ")
                        pos += 8 + slen + (slen & 1)
                        if sid == b"INAM" and val:
                            info["title"] = val
                        elif sid == b"IART" and val:
                            info["artist"] = val
                        elif sid == b"IPRD" and val:
                            info["album"] = val
                        elif sid == b"IGNR" and val:
                            info["genre"] = val
                        elif sid == b"ICRD" and val:
                            info["year"] = val[:4]
                        elif sid in (b"ITRK", b"TRCK") and val:
                            info["track_number"] = _parse_track_no(val)
                if csize & 1:
                    f.seek(1, os.SEEK_CUR)
            elif cid in (b"id3 ", b"ID3 ") and csize < 2 * 1024 * 1024 and art_dir is not None:
                id3_raw = f.read(csize)
                tags, art = _parse_id3v2(id3_raw, art_dir)
                for k, v in tags.items():
                    if v and not info.get(k):
                        info[k] = v
                if art and not info.get("artwork_path"):
                    info["artwork_path"] = art
                if csize & 1:
                    f.seek(1, os.SEEK_CUR)
            else:
                f.seek(csize + (csize & 1), os.SEEK_CUR)
        if byte_rate > 0 and data_size > 0:
            info["duration"] = data_size / byte_rate
    return info


def _parse_dsf(file_path: Path, art_dir: Path) -> Dict[str, Any]:
    info: Dict[str, Any] = {"is_dsd": True, "is_hires": True, "bit_depth": 1}
    with open(file_path, "rb") as f:
        dsd_chunk = f.read(28)
        if len(dsd_chunk) < 28 or dsd_chunk[:4] != b"DSD ":
            return info
        _, _, metadata_offset = struct.unpack("<QQQ", dsd_chunk[4:28])
        fmt_chunk = f.read(52)
        if len(fmt_chunk) >= 52 and fmt_chunk[:4] == b"fmt ":
            # channels @ 24, sample_rate @ 28, bits_per_sample @ 32, sample_count @ 36
            channels, sample_rate, bits_per_sample, sample_count = struct.unpack("<IIIQ", fmt_chunk[24:44])
            info["channels"] = channels
            info["sample_rate"] = sample_rate
            info["bit_depth"] = bits_per_sample or 1
            if sample_rate > 0 and sample_count > 0:
                info["duration"] = sample_count / sample_rate
                info["bitrate"] = int((sample_rate * channels) / 1000)
        if metadata_offset and metadata_offset > 0:
            try:
                f.seek(metadata_offset)
                id3_raw = f.read(2 * 1024 * 1024)
                tags, art = _parse_id3v2(id3_raw, art_dir)
                info.update(tags)
                if art:
                    info["artwork_path"] = art
            except OSError:
                pass
    return info


def _parse_dff(file_path: Path) -> Dict[str, Any]:
    info: Dict[str, Any] = {"is_dsd": True, "is_hires": True, "bit_depth": 1}
    with open(file_path, "rb") as f:
        hdr = f.read(16)
        if len(hdr) < 16 or hdr[:4] != b"FRM8" or hdr[12:16] != b"DSD ":
            return info
        pos = 16
        fsize = file_path.stat().st_size
        while pos + 12 < min(fsize, 4096):
            f.seek(pos)
            chdr = f.read(12)
            if len(chdr) < 12:
                break
            cid = chdr[:4]
            csize = struct.unpack(">Q", chdr[4:12])[0]
            if cid == b"PROP":
                prop_type = f.read(4)
                if prop_type == b"SND ":
                    end = pos + 12 + csize
                    sub = pos + 16
                    while sub + 12 < min(end, fsize):
                        f.seek(sub)
                        sh = f.read(12)
                        sid = sh[:4]
                        ssize = struct.unpack(">Q", sh[4:12])[0]
                        if sid == b"FS  " and ssize >= 4:
                            info["sample_rate"] = struct.unpack(">I", f.read(4))[0]
                        elif sid == b"CHNL" and ssize >= 2:
                            info["channels"] = struct.unpack(">H", f.read(2))[0]
                        sub += 12 + ssize + (ssize & 1)
            elif cid == b"DSD ":
                if info.get("sample_rate") and info.get("channels"):
                    bits = csize * 8
                    info["duration"] = bits / (info["sample_rate"] * info["channels"])
                    info["bitrate"] = int((info["sample_rate"] * info["channels"]) / 1000)
                break
            pos += 12 + csize + (csize & 1)
    return info


def _parse_mp3(file_path: Path, art_dir: Path) -> Dict[str, Any]:
    info: Dict[str, Any] = {}
    with open(file_path, "rb") as f:
        head = f.read(min(file_path.stat().st_size, 1024 * 1024))
    tags, art = _parse_id3v2(head, art_dir)
    info.update(tags)
    if art:
        info["artwork_path"] = art

    # Locate MPEG frame sync
    start = 0
    if head[:3] == b"ID3" and len(head) >= 10:
        start = 10 + _decode_syncsafe(head[6:10])
    bitrates_l3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
    sr_v1 = [44100, 48000, 32000, 0]
    for i in range(start, min(len(head) - 4, start + 16384)):
        if head[i] == 0xFF and (head[i + 1] & 0xE0) == 0xE0:
            b1, b2 = head[i + 1], head[i + 2]
            ver = (b1 >> 3) & 0x3
            layer = (b1 >> 1) & 0x3
            br_idx = (b2 >> 4) & 0xF
            sr_idx = (b2 >> 2) & 0x3
            if ver == 3 and layer == 1 and 0 < br_idx < 15 and sr_idx < 3:
                br = bitrates_l3[br_idx]
                sr = sr_v1[sr_idx]
                info["bitrate"] = br
                info["sample_rate"] = sr
                audio_bytes = max(0, file_path.stat().st_size - start)
                if br > 0:
                    info["duration"] = (audio_bytes * 8) / (br * 1000)
                break
    return info


def _parse_track_no(val: Any) -> int:
    s = str(val or "").strip()
    m = re.match(r"(\d+)", s)
    return int(m.group(1)) if m else 0


def _probe_with_ffprobe(file_path: Path) -> Dict[str, Any]:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return {}
    try:
        res = subprocess.run(
            [
                ffprobe,
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                str(file_path),
            ],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode != 0:
            return {}
        data = json.loads(res.stdout)
        out: Dict[str, Any] = {}
        fmt = data.get("format", {})
        tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
        if tags.get("title"):
            out["title"] = tags["title"]
        if tags.get("artist"):
            out["artist"] = tags["artist"]
        if tags.get("album"):
            out["album"] = tags["album"]
        if tags.get("genre"):
            out["genre"] = tags["genre"]
        if tags.get("date"):
            out["year"] = str(tags["date"])[:4]
        if fmt.get("duration"):
            out["duration"] = float(fmt["duration"])
        if fmt.get("bit_rate"):
            out["bitrate"] = int(int(fmt["bit_rate"]) / 1000)
        for st in data.get("streams", []):
            if st.get("codec_type") == "audio":
                if st.get("sample_rate"):
                    out["sample_rate"] = int(st["sample_rate"])
                if st.get("channels"):
                    out["channels"] = int(st["channels"])
                braw = st.get("bits_per_raw_sample") or st.get("bits_per_sample")
                if braw and int(braw) > 0:
                    out["bit_depth"] = int(braw)
                break
        return out
    except Exception:
        return {}


_GENERIC_FOLDER_EXACT = {
    "",
    "music",
    "nhac",
    "nhac viet",
    "nhac vang",
    "nhac tre",
    "nhac xua",
    "nhac tru tinh",
    "nhac phap",
    "nhac hoa",
    "nhac ngoai",
    "nhac khong loi",
    "nhac tuyen chon",
    "nhac chon loc",
    "nhac pre75",
    "nhac truoc 75",
    "nhac do",
    "nhac que huong",
    "nhac giang sinh",
    "nhac xuan",
    "media",
    "audio",
    "sound",
    "songs",
    "tracks",
    "lossless",
    "hires",
    "hi-res",
    "hi res",
    "hires - remastered",
    "hi-res - remastered",
    "remastered",
    "dsd",
    "flac",
    "wav",
    "mp3",
    "alac",
    "ape",
    "cd",
    "cds",
    "cd audio",
    "tape",
    "tape & reel",
    "tape and reel",
    "reel",
    "reel to reel",
    "bang coi",
    "cassette",
    "vinyl",
    "lp",
    "album",
    "albums",
    "downloads",
    "download",
    "desktop",
    "documents",
    "users",
    "user",
    "my drive",
    "drive cua toi",
    "google drive",
    "onedrive",
    "dropbox",
    "demo_media",
    "new folder",
    "misc",
    "other",
    "others",
    "various",
    "various artists",
    "unknown",
    "unknown artist",
    "local library",
    "tuyen tap",
    "chon loc",
    "bo suu tap",
    "tinh hoa nhac viet",
    "tieng hat va ky niem",
    "giang sinh",
    "noel",
    "hoa tau",
    "bolero",
    "shotguns",
    "son ca",
    "nha ca",
    "song ngoc",
    "nghe thuat",
}

_GENERIC_FOLDER_TOKENS = (
    "my drive",
    "google drive",
    "drive cua toi",
    "onedrive",
    "lossless",
    "hi-res",
    "hires",
    "tape & reel",
    "reel to reel",
    "nhac viet",
    "nhac vang",
    "nhac tre",
    "nhac xua",
    "nhac phap",
    "nhac hoa",
    "nhac tru tinh",
    "nhac khong loi",
    "nhac tuyen",
    "nhac chon",
    "remastered",
    "tinh hoa nhac",
    "tieng hat va ky niem",
    "bo suu tap",
    "tuyen tap",
    "song ca dac biet",
)

_NON_ARTIST_PARENS = (
    "remaster",
    "live",
    "acoustic",
    "remix",
    "instrumental",
    "karaoke",
    "beat",
    "stereo",
    "mono",
    "original",
    "demo",
    "version",
    "ver",
    "edit",
    "mix",
    "24bit",
    "24-bit",
    "16bit",
    "16-bit",
    "khz",
    "flac",
    "wav",
    "dsd",
    "hi-res",
    "hires",
    "hq",
    "hd",
    "official",
    "audio",
    "video",
    "master",
    "bonus",
    "feat",
)


def strip_vn_accents(text: str) -> str:
    s = str(text or "").replace("đ", "d").replace("Đ", "D")
    nfkd = unicodedata.normalize("NFKD", s)
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch))


def is_generic_category_folder(name: str) -> bool:
    raw = str(name or "").strip()
    if not raw:
        return True
    if raw.startswith("_") or "@" in raw:
        return True
    if re.match(r"^[A-Za-z]:\\?$", raw) or raw in ("/", "\\", "."):
        return True
    norm = re.sub(r"\s+", " ", strip_vn_accents(raw).lower()).strip(" -_.")
    if norm in _GENERIC_FOLDER_EXACT:
        return True
    if re.match(r"^(cd|disc|disk|vol|volume|side|part|tap|phan|anna)\s*\d+$", norm):
        return True
    if re.match(r"^\d{4}$", norm):
        return True
    if any(tok in norm for tok in _GENERIC_FOLDER_TOKENS):
        return True
    return False


def is_bad_artist_value(artist: str) -> bool:
    raw = str(artist or "").strip()
    if not raw or len(raw) < 2:
        return True
    if "@" in raw or raw.startswith("_"):
        return True
    if is_generic_category_folder(raw):
        return True
    norm = strip_vn_accents(raw).lower().strip()
    if re.match(r"^(track|bai|song|audio|cd|disc|anna)\s*\d*$", norm):
        return True
    return False


def _clean_artist_token(raw: str) -> str:
    s = str(raw or "").strip()
    # Strip trailing format/quality tags like @HI-RES, [FLAC], (WAV-CUE), (1986)
    s = re.sub(r"@[\w-]+$", "", s).strip()
    s = re.sub(r"\[[^\]]*\]", "", s).strip()
    s = re.sub(r"\([^)]*(remaster|flac|wav|dsd|cue|hi-res|hires|24[- ]?bit|16[- ]?bit|\d{4})[^)]*\)", "", s, flags=re.I).strip()
    # Strip leading year or catalog code like "1983-", "1986 - ", "CD01 - ", "KHCD009 "
    s = re.sub(r"^(?:19|20)\d{2}[\s._-]+", "", s).strip()
    s = re.sub(r"^\d{1,3}[\s._-]+", "", s).strip()
    # Strip trailing year like "ABBA 1980"
    s = re.sub(r"\s+(?:19|20)\d{2}$", "", s).strip()
    s = s.strip(" -–—._")
    return s


def _extract_artist_from_album_name(album_name: str) -> str:
    """Extract artist from album/folder names like 'Ngoc Lan - Nhung tinh khuc (Remastered)@HI-RES' or 'Khanh Ly-Tieng Hat...'."""
    s = str(album_name or "").strip()
    if not s or s.startswith("_"):
        return ""
    # Strip trailing quality tags like @HI-RES / [FLAC] / [WAV-CUE] before splitting
    s = re.sub(r"@[\w-]+$", "", s).strip()
    # Strip leading year like "1983-Boney M. - ..." or "1986- Boney M – ..."
    s_no_yr = re.sub(r"^(?:19|20)\d{2}\s*[-–—._]\s*", "", s).strip()

    # 1. Explicit spaced separator: "Artist - Album" or "Artist – Album"
    m = re.split(r"\s+[-–—]\s+", s_no_yr, maxsplit=1)
    if len(m) == 2:
        cand = _clean_artist_token(m[0])
        if cand and len(cand) <= 45 and not is_bad_artist_value(cand):
            # Reject catalog prefixes like "Anna 11", "Album CD06", "Vol 2", "Tape 1"
            c_norm = strip_vn_accents(cand).lower()
            if not re.match(r"^(album|cd|vol|volume|tape|disc|disk|anna|shotgun|son ca|nha ca|song ngoc|tuyen tap|lien khuc|top)\b", c_norm):
                return cand

    # 2. Compact hyphen: "Khanh Ly-Tieng Hat Va Ky Niem", "ABBA-Gold [WAV]", "Anh Tu-Vinh Biet Nguoi Tinh"
    if "-" in s_no_yr:
        parts = s_no_yr.split("-", 1)
        left = _clean_artist_token(parts[0])
        right = parts[1].strip()
        if left and right and 2 <= len(left) <= 36 and not is_bad_artist_value(left):
            l_norm = strip_vn_accents(left).lower()
            if not re.match(r"^(album|cd|vol|volume|tape|disc|disk|anna|hi|pre|non|best|top|all|\d)", l_norm):
                return left

    return ""


def infer_artist_title_from_names(
    file_name: str,
    parent_name: str = "",
    grandparent_name: str = "",
    current_album: str = "",
) -> Tuple[str, str, int]:
    """Infer clean (artist, title, track_num) from filename + parent/grandparent folders without falling for category dirs."""
    stem = os.path.splitext(str(file_name or ""))[0]
    track_num = 0
    m_tr = re.match(r"^(?:[ABab])?(\d{1,3})[\s._-]+(.+)$", stem)
    if m_tr:
        try:
            track_num = int(m_tr.group(1))
        except ValueError:
            track_num = 0
        cleaned_stem = m_tr.group(2).strip()
    else:
        cleaned_stem = stem.strip() or stem

    album_hint = (current_album or parent_name or "").strip()
    folder_artist = _extract_artist_from_album_name(album_hint)
    if not folder_artist and parent_name and parent_name != album_hint:
        folder_artist = _extract_artist_from_album_name(parent_name)

    title = cleaned_stem
    artist = ""

    # 1. Check filename with " - " separators
    if " - " in cleaned_stem:
        segs = [p.strip() for p in cleaned_stem.split(" - ") if p.strip()]
        if len(segs) >= 3:
            # e.g. "01 - Artist - Title" (or "Album - Artist - Title")
            a_cand = _clean_artist_token(segs[0])
            if not is_bad_artist_value(a_cand):
                artist = a_cand
                title = " - ".join(segs[1:])
        elif len(segs) == 2:
            left, right = segs[0], segs[1]
            l_clean = _clean_artist_token(left)
            r_clean = _clean_artist_token(right)
            if folder_artist:
                fa_norm = strip_vn_accents(folder_artist).lower()
                if fa_norm in strip_vn_accents(l_clean).lower():
                    artist = l_clean
                    title = right
                elif fa_norm in strip_vn_accents(r_clean).lower():
                    title = left
                    artist = r_clean
                else:
                    # Inside an album folder, "01. Title - Singer" is overwhelmingly standard for Vietnamese compilations
                    title = left
                    artist = r_clean if not is_bad_artist_value(r_clean) else folder_artist
            else:
                # If filename had an explicit track number prefix ("01. Title - Singer", "A1. Title - Singer"),
                # Vietnamese/CD rips almost always use "TrackNo. Song Title - Singer Name"!
                if m_tr:
                    if not is_bad_artist_value(r_clean) and len(r_clean) <= 45:
                        title = left
                        artist = r_clean
                    elif not is_bad_artist_value(l_clean):
                        artist = l_clean
                        title = right
                else:
                    # No track number: "Artist - Title"
                    if not is_bad_artist_value(l_clean):
                        artist = l_clean
                        title = right

    # 2. Check trailing parenthetical singer name: "Lệ Đá (Ngọc Lan)"
    if not artist:
        m_par = re.match(r"^(.+?)\s*\(([^()]{2,40})\)\s*$", title)
        if m_par:
            inside = m_par.group(2).strip()
            in_norm = strip_vn_accents(inside).lower()
            if not any(tok in in_norm for tok in _NON_ARTIST_PARENS) and not is_bad_artist_value(inside):
                artist = _clean_artist_token(inside)
                title = m_par.group(1).strip()

    # 3. Use artist extracted from "Artist - Album" folder/album name (e.g. "Ngoc Lan - Nhung tinh khuc...")
    if not artist and folder_artist:
        artist = folder_artist

    # 4. If grandparent is a generic category (e.g. "D:\Nhac\Ngọc Lan\01.flac"), parent folder IS the artist!
    if not artist and parent_name and not is_generic_category_folder(parent_name):
        if is_generic_category_folder(grandparent_name):
            p_clean = _clean_artist_token(parent_name)
            p_norm = strip_vn_accents(p_clean).lower()
            if p_clean and not is_bad_artist_value(p_clean) and not re.match(r"^(album|cd|vol|volume|disc|disk|tape|anna|song ca|lien khuc|tuyen tap)\b", p_norm):
                artist = p_clean

    # 5. Last resort: grandparent folder ONLY if it is genuinely NOT a generic/category folder!
    if not artist and grandparent_name and not is_generic_category_folder(grandparent_name):
        gp_clean = _clean_artist_token(grandparent_name)
        if gp_clean and not is_bad_artist_value(gp_clean):
            artist = gp_clean

    return (artist or "Unknown Artist"), (title or cleaned_stem or stem), track_num


def extract_metadata(file_path: Path, art_dir: Path, fast_cloud_mode: bool = False) -> Optional[Dict[str, Any]]:
    ext = file_path.suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        return None

    is_video = ext in VIDEO_EXTENSIONS
    fmt = SUPPORTED_EXTENSIONS[ext]
    try:
        stat = file_path.stat()
    except OSError:
        return None

    parent_name = file_path.parent.name or ""
    grandparent_name = file_path.parent.parent.name if file_path.parent.parent != file_path.parent else ""
    fallback_album = parent_name or "Local Library"
    fallback_artist, fallback_title, fallback_track_no = infer_artist_title_from_names(
        file_path.name, parent_name, grandparent_name, current_album=fallback_album
    )

    parsed: Dict[str, Any] = {}
    artwork_path = ""

    # In fast_cloud_mode (Google Drive / OneDrive virtual mounts), DO NOT read file contents or invoke ffprobe
    # during scanning — otherwise DriveFS / OneDrive downloads the entire audio/video file into local cache!
    if not fast_cloud_mode:
        try:
            if ext == ".flac":
                parsed = _parse_flac(file_path, art_dir)
            elif ext == ".wav":
                parsed = _parse_wav(file_path, art_dir)
            elif ext == ".dsf":
                parsed = _parse_dsf(file_path, art_dir)
            elif ext == ".dff":
                parsed = _parse_dff(file_path)
            elif ext == ".mp3":
                parsed = _parse_mp3(file_path, art_dir)
        except Exception:
            parsed = {}

        if not parsed.get("duration") or (not is_video and not parsed.get("sample_rate")):
            probed = _probe_with_ffprobe(file_path)
            for k, v in probed.items():
                if not parsed.get(k) and v:
                    parsed[k] = v

        folder_art, is_explicit_front = _find_folder_artwork(file_path, art_dir)
        if folder_art and is_explicit_front:
            # Explicit front.* in folder takes priority as folder/album/track thumbnail
            artwork_path = folder_art
        else:
            artwork_path = parsed.get("artwork_path") or folder_art
    else:
        # Cloud virtual mount (Google Drive / OneDrive): still cache small folder front/cover image once per folder
        folder_art, _ = _find_folder_artwork(file_path, art_dir, max_bytes=3 * 1024 * 1024)
        artwork_path = folder_art

    subtitle_path = _find_subtitle(file_path) if is_video else ""

    sr = int(parsed.get("sample_rate") or 0)
    bd = int(parsed.get("bit_depth") or 0)
    dur = float(parsed.get("duration") or 0)
    br = int(parsed.get("bitrate") or 0)
    if br == 0 and dur > 0 and stat.st_size > 0:
        br = int((stat.st_size * 8) / (dur * 1000))

    name_low = f"{file_path.name} {fallback_album}".lower()
    is_dsd = bool(parsed.get("is_dsd")) or fmt in ("DSF", "DFF")
    is_hires = (
        is_dsd
        or (bd >= 24)
        or (sr >= 88200)
        or (fast_cloud_mode and any(tok in name_low for tok in ("24bit", "24-bit", "96khz", "192khz", "hi-res", "hires", "dsd")))
    )

    # Prefer real embedded ARTIST / ALBUMARTIST tag, falling back to smart inferred artist (never generic category folder!)
    tag_artist = (parsed.get("artist") or parsed.get("album_artist") or "").strip()
    final_artist = tag_artist if (tag_artist and not is_bad_artist_value(tag_artist)) else fallback_artist
    final_title = (parsed.get("title") or "").strip() or fallback_title
    final_album = (parsed.get("album") or "").strip() or ("Video Collection" if is_video else fallback_album)
    final_track_no = _parse_track_no(parsed.get("track_number", 0)) or fallback_track_no

    return {
        "source": "local",
        "file_path": str(file_path.resolve()),
        "file_name": file_path.name,
        "media_type": "video" if is_video else "audio",
        "format": fmt,
        "title": final_title,
        "artist": final_artist,
        "album": final_album,
        "genre": parsed.get("genre") or ("Video" if is_video else "Hi-Fi Audio"),
        "year": str(parsed.get("year") or ""),
        "track_number": final_track_no,
        "duration": round(dur, 2),
        "sample_rate": sr,
        "bit_depth": bd,
        "bitrate": br,
        "channels": int(parsed.get("channels") or 2),
        "file_size": stat.st_size,
        "is_hires": is_hires,
        "is_dsd": is_dsd,
        "artwork_path": artwork_path,
        "cloud_file_id": "",
        "subtitle_path": subtitle_path,
    }
