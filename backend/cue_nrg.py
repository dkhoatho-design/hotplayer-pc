"""Pure-Python zero-extraction Nero Audio CD (.nrg) and .CUE Sheet parser for AURELIA.

- .NRG (Nero v1 NERO / v2 NER5): reads IFF footer chunks (DAOX/DAOI/CUEX/CUES/ETN2/CDTX)
  in milliseconds and maps every Audio CD track to its exact raw 16-bit/44.1kHz PCM byte range.
- .CUE sheets: parses multi-track cuesheets referencing FLAC/WAV/APE/MP3/M4A/BIN images,
  computing exact cue_start/cue_end timestamps (plus exact PCM byte ranges for WAV/BIN!).
- Zero temp files, zero extraction: virtual WAV header synthesis allows instant HTTP 206 seeking!
"""

from __future__ import annotations

import os
import re
import struct
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from backend.metadata import AUDIO_EXTENSIONS, cache_folder_artwork, extract_metadata

CD_SECTOR_BYTES = 2352
CD_BYTES_PER_SEC = 44100 * 2 * 2  # 176,400 bytes/sec (16-bit stereo 44.1kHz)


def build_pcm_wav_header(
    pcm_byte_len: int,
    sample_rate: int = 44100,
    channels: int = 2,
    bit_depth: int = 16,
) -> bytes:
    """Synthesize a standard 44-byte RIFF/WAVE PCM header in memory."""
    pcm_len = max(0, min(0x7FFFFF00, int(pcm_byte_len)))
    block_align = channels * (bit_depth // 8)
    byte_rate = sample_rate * block_align
    riff_size = 36 + pcm_len
    return struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        riff_size,
        b"WAVE",
        b"fmt ",
        16,
        1,  # PCM
        channels,
        sample_rate,
        byte_rate,
        block_align,
        bit_depth,
        b"data",
        pcm_len,
    )


def _bcd_to_int(b: int) -> int:
    hi = (b >> 4) & 0x0F
    lo = b & 0x0F
    if hi <= 9 and lo <= 9:
        return hi * 10 + lo
    return b


def _parse_cdtext_packs(data: bytes) -> Tuple[Dict[int, str], Dict[int, str]]:
    """Decode Red Book CD-Text 18-byte packs (0x80 Title, 0x81 Performer) -> ({track: title}, {track: artist})."""
    titles_buf: Dict[int, bytearray] = {}
    artists_buf: Dict[int, bytearray] = {}
    n_packs = len(data) // 18
    for i in range(n_packs):
        pack = data[i * 18 : (i + 1) * 18]
        pack_type = pack[0]
        if pack_type not in (0x80, 0x81):
            continue
        track_no = pack[1] & 0x7F
        payload = pack[4:16]
        target = titles_buf if pack_type == 0x80 else artists_buf
        cur_track = track_no
        for byte_val in payload:
            if byte_val == 0:
                cur_track += 1
            else:
                target.setdefault(cur_track, bytearray()).append(byte_val)

    def _finish(src: Dict[int, bytearray]) -> Dict[int, str]:
        out: Dict[int, str] = {}
        for k, raw in src.items():
            try:
                txt = raw.decode("utf-8")
            except UnicodeDecodeError:
                txt = raw.decode("latin-1", errors="ignore")
            txt = txt.strip()
            if txt:
                out[k] = txt
        return out

    return _finish(titles_buf), _finish(artists_buf)


def parse_nrg_file(nrg_path: Path, art_dir: Path, source: str = "local") -> List[Dict[str, Any]]:
    """Parse a Nero Audio CD .nrg image into direct-streamable virtual tracks (zero extraction)."""
    nrg_abs = nrg_path.resolve()
    try:
        file_size = nrg_abs.stat().st_size
    except OSError:
        return []
    if file_size < 4096:
        return []

    footer_offset: Optional[int] = None
    is_v2 = False
    footer_len = 0

    try:
        with open(nrg_abs, "rb") as f:
            f.seek(file_size - 12)
            tail = f.read(12)
            if tail[:4] == b"NER5":
                footer_offset = struct.unpack(">Q", tail[4:12])[0]
                is_v2 = True
                footer_len = 12
            elif tail[4:8] == b"NERO":
                footer_offset = struct.unpack(">I", tail[8:12])[0]
                is_v2 = False
                footer_len = 8

            chunks: Dict[bytes, bytes] = {}
            if footer_offset is not None and 0 < footer_offset < file_size - footer_len:
                f.seek(footer_offset)
                end_pos = file_size - footer_len
                while f.tell() + 8 <= end_pos:
                    ch_hdr = f.read(8)
                    if len(ch_hdr) < 8:
                        break
                    cid = ch_hdr[:4]
                    csize = struct.unpack(">I", ch_hdr[4:8])[0]
                    if cid == b"END!" or csize > (end_pos - f.tell()):
                        break
                    chunks[cid] = f.read(csize)
    except OSError:
        return []

    cd_titles: Dict[int, str] = {}
    cd_artists: Dict[int, str] = {}
    if b"CDTX" in chunks:
        cd_titles, cd_artists = _parse_cdtext_packs(chunks[b"CDTX"])

    # Extract track byte ranges from DAOX / DAOI / ETN2 / ETNF / CUEX / CUES
    raw_tracks: List[Tuple[int, int, int]] = []  # (track_num, byte_start, byte_end)

    if b"DAOX" in chunks and len(chunks[b"DAOX"]) >= 22 + 42:
        data = chunks[b"DAOX"]
        first_trk = data[20]
        last_trk = data[21]
        pos = 22
        idx = first_trk
        while pos + 42 <= len(data) and idx <= last_trk:
            sector_size = struct.unpack(">H", data[pos + 12 : pos + 14])[0]
            mode = data[pos + 14]
            # Mode 0x07 or sector_size 2352 = Red Book CD-DA Audio track!
            start_off = struct.unpack(">Q", data[pos + 26 : pos + 34])[0]
            end_off = struct.unpack(">Q", data[pos + 34 : pos + 42])[0]
            if (sector_size == 2352 or mode == 0x07) and end_off > start_off and end_off <= file_size:
                raw_tracks.append((idx, start_off, end_off))
            pos += 42
            idx += 1

    elif b"DAOI" in chunks and len(chunks[b"DAOI"]) >= 22 + 30:
        data = chunks[b"DAOI"]
        first_trk = data[20]
        last_trk = data[21]
        pos = 22
        idx = first_trk
        while pos + 30 <= len(data) and idx <= last_trk:
            sector_size = struct.unpack(">H", data[pos + 12 : pos + 14])[0]
            mode = data[pos + 14]
            start_off = struct.unpack(">I", data[pos + 22 : pos + 26])[0]
            end_off = struct.unpack(">I", data[pos + 26 : pos + 30])[0]
            if (sector_size == 2352 or mode == 0x07) and end_off > start_off and end_off <= file_size:
                raw_tracks.append((idx, start_off, end_off))
            pos += 30
            idx += 1

    elif b"ETN2" in chunks and len(chunks[b"ETN2"]) >= 32:
        data = chunks[b"ETN2"]
        pos = 0
        tnum = 1
        while pos + 32 <= len(data):
            off, sz, mode = struct.unpack(">QQI", data[pos : pos + 20])
            if mode == 0x07 and sz > 0 and off + sz <= file_size:
                raw_tracks.append((tnum, off, off + sz))
                tnum += 1
            pos += 32

    elif b"ETNF" in chunks and len(chunks[b"ETNF"]) >= 20:
        data = chunks[b"ETNF"]
        pos = 0
        tnum = 1
        while pos + 20 <= len(data):
            off, sz, mode = struct.unpack(">III", data[pos : pos + 12])
            if mode == 0x07 and sz > 0 and off + sz <= file_size:
                raw_tracks.append((tnum, off, off + sz))
                tnum += 1
            pos += 20

    elif b"CUEX" in chunks or b"CUES" in chunks:
        cue_blob = chunks.get(b"CUEX") or chunks.get(b"CUES") or b""
        starts: List[Tuple[int, int]] = []
        leadout_lba = 0
        for pos in range(0, len(cue_blob) - 7, 8):
            ctrl = cue_blob[pos]
            trk_bcd = cue_blob[pos + 1]
            idx_bcd = cue_blob[pos + 2]
            lba = struct.unpack(">i", cue_blob[pos + 4 : pos + 8])[0]
            is_audio = (ctrl & 0x40) == 0
            if trk_bcd == 0xAA:
                leadout_lba = max(leadout_lba, lba)
            elif is_audio and idx_bcd == 0x01 and trk_bcd != 0x00:
                starts.append((_bcd_to_int(trk_bcd), max(0, lba)))
        for i, (tnum, lba_s) in enumerate(starts):
            lba_e = starts[i + 1][1] if i + 1 < len(starts) else leadout_lba
            bs = lba_s * CD_SECTOR_BYTES
            be = min(footer_offset or file_size, lba_e * CD_SECTOR_BYTES) if lba_e > lba_s else (footer_offset or file_size)
            if be > bs:
                raw_tracks.append((tnum, bs, be))

    # Fallback for raw headerless audio NRG images
    if not raw_tracks and footer_offset and footer_offset > CD_BYTES_PER_SEC:
        pcm_end = footer_offset - (footer_offset % 4)
        raw_tracks.append((1, 0, pcm_end))

    if not raw_tracks:
        return []

    album_name = cd_titles.get(0) or nrg_abs.stem
    album_artist = cd_artists.get(0) or (nrg_abs.parent.name if nrg_abs.parent.name.lower() not in ("music", "downloads") else "CD Audio Artist")
    folder_art, _ = cache_folder_artwork(nrg_abs.parent, art_dir)

    out: List[Dict[str, Any]] = []
    for tnum, b_start, b_end in raw_tracks:
        pcm_bytes = max(0, (b_end - b_start) - ((b_end - b_start) % 4))
        if pcm_bytes < 44100:  # Ignore tiny <0.25s lead-in artifacts
            continue
        dur = round(pcm_bytes / CD_BYTES_PER_SEC, 2)
        title = cd_titles.get(tnum) or f"Track {tnum:02d} — {album_name}"
        artist = cd_artists.get(tnum) or album_artist
        out.append(
            {
                "source": source,
                "file_path": f"{nrg_abs}#track={tnum:02d}",
                "container_path": str(nrg_abs),
                "file_name": f"{tnum:02d} - {title}.nrg",
                "media_type": "audio",
                "format": "NRG-CD",
                "title": title,
                "artist": artist,
                "album": album_name,
                "genre": "CD Audio Master",
                "year": "",
                "track_number": tnum,
                "duration": dur,
                "sample_rate": 44100,
                "bit_depth": 16,
                "bitrate": 1411,
                "channels": 2,
                "file_size": pcm_bytes + 44,
                "is_hires": False,
                "is_dsd": False,
                "artwork_path": folder_art,
                "cloud_file_id": "",
                "subtitle_path": "",
                "cue_start": 0.0,
                "cue_end": dur,
                "byte_start": b_start,
                "byte_end": b_start + pcm_bytes,
            }
        )
    return out


def _read_text_multicodec(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "utf-16", "cp1258", "cp1252", "shift_jis", "latin-1"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", errors="ignore")


def _parse_cue_timestamp(ts: str) -> float:
    m = re.match(r"^\s*(\d+):(\d+):(\d+)\s*$", ts or "")
    if not m:
        return 0.0
    mins, secs, frames = int(m.group(1)), int(m.group(2)), int(m.group(3))
    return mins * 60.0 + secs + (frames / 75.0)


def _find_wav_data_chunk(wav_path: Path) -> Optional[Tuple[int, int, int, int, int]]:
    """Locate PCM data chunk offset & audio format in a WAV file: (data_offset, data_size, sr, ch, bd)."""
    try:
        with open(wav_path, "rb") as f:
            hdr = f.read(12)
            if len(hdr) < 12 or hdr[:4] != b"RIFF" or hdr[8:12] != b"WAVE":
                return None
            sr, ch, bd = 44100, 2, 16
            while True:
                chdr = f.read(8)
                if len(chdr) < 8:
                    break
                cid = chdr[:4]
                csize = struct.unpack("<I", chdr[4:8])[0]
                if cid == b"fmt " and csize >= 16:
                    fmt = f.read(csize)
                    audio_fmt, ch, sr, _, _, bd = struct.unpack("<HHIIHH", fmt[:16])
                    if audio_fmt != 1:  # Only raw PCM
                        return None
                    if csize & 1:
                        f.seek(1, os.SEEK_CUR)
                elif cid == b"data":
                    return (f.tell(), csize, sr, ch, bd)
                else:
                    f.seek(csize + (csize & 1), os.SEEK_CUR)
    except OSError:
        return None
    return None


def _resolve_cue_audio_file(cue_dir: Path, ref_name: str, cue_stem: str) -> Optional[Path]:
    """Find the audio file referenced by a CUE FILE directive (handles renamed extensions like .wav -> .flac/.ape)."""
    if ref_name:
        direct = cue_dir / ref_name
        if direct.is_file():
            return direct
        # Case-insensitive exact match
        low = ref_name.lower()
        try:
            entries = {p.name.lower(): p for p in cue_dir.iterdir() if p.is_file()}
        except OSError:
            return None
        if low in entries:
            return entries[low]
        # Same stem with different lossless/audio extension (very common when WAV was compressed to FLAC/APE!)
        ref_stem = os.path.splitext(low)[0]
        for ext in (".flac", ".wav", ".ape", ".alac", ".aiff", ".mp3", ".m4a", ".ogg", ".bin", ".img"):
            cand = ref_stem + ext
            if cand in entries:
                return entries[cand]
        for ext in (".flac", ".wav", ".ape", ".alac", ".aiff", ".mp3", ".m4a", ".ogg", ".bin", ".img"):
            cand = cue_stem.lower() + ext
            if cand in entries:
                return entries[cand]
    return None


def parse_cue_file(
    cue_path: Path,
    art_dir: Path,
    source: str = "local",
    fast_cloud_mode: bool = False,
) -> Tuple[List[Dict[str, Any]], Set[str]]:
    """Parse a .CUE sheet into playable track items + set of normalized referenced audio paths."""
    cue_abs = cue_path.resolve()
    try:
        text = _read_text_multicodec(cue_abs)
    except OSError:
        return [], set()

    album_title = cue_abs.stem
    album_artist = "Unknown Artist"
    album_year = ""
    album_genre = "Hi-Fi Audio"
    current_file: Optional[Path] = None
    tracks_raw: List[Dict[str, Any]] = []
    cur_track: Optional[Dict[str, Any]] = None

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        upper = line.upper()

        if upper.startswith("REM "):
            m_date = re.match(r'^REM\s+DATE\s+"?(\d{4})"?', line, re.I)
            if m_date:
                album_year = m_date.group(1)
            m_gen = re.match(r'^REM\s+GENRE\s+"?([^"]+)"?', line, re.I)
            if m_gen:
                album_genre = m_gen.group(1).strip()
            continue

        if upper.startswith("FILE "):
            m_f = re.match(r'^FILE\s+"([^"]+)"', line, re.I) or re.match(r"^FILE\s+(\S+)", line, re.I)
            if m_f:
                current_file = _resolve_cue_audio_file(cue_abs.parent, m_f.group(1).strip(), cue_abs.stem)
            continue

        if upper.startswith("TRACK "):
            m_t = re.match(r"^TRACK\s+(\d+)\s+(\S+)", line, re.I)
            if m_t and m_t.group(2).upper() == "AUDIO":
                cur_track = {
                    "track_number": int(m_t.group(1)),
                    "title": "",
                    "artist": "",
                    "file": current_file,
                    "start": None,
                }
                tracks_raw.append(cur_track)
            else:
                cur_track = None
            continue

        if upper.startswith("TITLE "):
            m_v = re.match(r'^TITLE\s+"([^"]*)"', line, re.I) or re.match(r"^TITLE\s+(.+)$", line, re.I)
            val = m_v.group(1).strip() if m_v else ""
            if cur_track is None:
                if val:
                    album_title = val
            elif val:
                cur_track["title"] = val
            continue

        if upper.startswith("PERFORMER "):
            m_v = re.match(r'^PERFORMER\s+"([^"]*)"', line, re.I) or re.match(r"^PERFORMER\s+(.+)$", line, re.I)
            val = m_v.group(1).strip() if m_v else ""
            if cur_track is None:
                if val:
                    album_artist = val
            elif val:
                cur_track["artist"] = val
            continue

        if upper.startswith("INDEX "):
            m_i = re.match(r"^INDEX\s+(\d+)\s+(\d+:\d+:\d+)", line, re.I)
            if m_i and cur_track is not None:
                idx_no = int(m_i.group(1))
                sec = _parse_cue_timestamp(m_i.group(2))
                if idx_no == 1 or (idx_no == 0 and cur_track["start"] is None):
                    cur_track["start"] = sec

    # Keep only tracks whose audio container exists
    tracks_raw = [t for t in tracks_raw if t.get("file") and t["file"].is_file()]
    if not tracks_raw:
        return [], set()

    # Group tracks by container audio file to compute exact durations & byte ranges
    by_file: Dict[Path, List[Dict[str, Any]]] = {}
    referenced_paths: Set[str] = set()
    for t in tracks_raw:
        fp = t["file"].resolve()
        by_file.setdefault(fp, []).append(t)
        referenced_paths.add(os.path.normcase(str(fp)))

    folder_art, is_front = cache_folder_artwork(cue_abs.parent, art_dir)
    out: List[Dict[str, Any]] = []

    for audio_fp, ftracks in by_file.items():
        ext = audio_fp.suffix.lower()
        is_bin = ext in (".bin", ".img")
        base_meta: Dict[str, Any] = {}
        if not is_bin and ext in AUDIO_EXTENSIONS:
            base_meta = extract_metadata(audio_fp, art_dir, fast_cloud_mode=fast_cloud_mode) or {}

        sr = int(base_meta.get("sample_rate") or 44100)
        bd = int(base_meta.get("bit_depth") or 16)
        ch = int(base_meta.get("channels") or 2)
        br = int(base_meta.get("bitrate") or 1411)
        total_dur = float(base_meta.get("duration") or 0.0)
        fmt = "CUE-CD" if is_bin else (base_meta.get("format") or ext.lstrip(".").upper())
        art = folder_art if (folder_art and is_front) else (base_meta.get("artwork_path") or folder_art)

        wav_info = _find_wav_data_chunk(audio_fp) if (ext == ".wav" and not fast_cloud_mode) else None
        if is_bin:
            bin_size = audio_fp.stat().st_size
            total_dur = bin_size / CD_BYTES_PER_SEC
        elif wav_info and total_dur <= 0:
            _, dsz, wsr, wch, wbd = wav_info
            sr, ch, bd = wsr, wch, wbd
            bps = sr * ch * (bd // 8)
            total_dur = dsz / bps if bps > 0 else 0.0

        for i, tr in enumerate(ftracks):
            tnum = tr["track_number"]
            t_start = float(tr["start"] or 0.0)
            if i + 1 < len(ftracks):
                t_end = float(ftracks[i + 1]["start"] or t_start)
            else:
                t_end = total_dur if total_dur > t_start else 0.0
            dur = round(max(0.0, t_end - t_start), 2) if t_end > t_start else 0.0

            b_start = 0
            b_end = 0
            if is_bin:
                b_start = int(round(t_start * 75)) * CD_SECTOR_BYTES
                b_end = int(round(t_end * 75)) * CD_SECTOR_BYTES if t_end > t_start else audio_fp.stat().st_size
                b_end = min(b_end, audio_fp.stat().st_size)
            elif wav_info:
                d_off, d_sz, wsr, wch, wbd = wav_info
                block_align = wch * (wbd // 8)
                bps = wsr * block_align
                rel_s = int(t_start * bps)
                rel_s -= rel_s % block_align
                rel_e = int(t_end * bps) if t_end > t_start else d_sz
                rel_e = min(d_sz, rel_e - (rel_e % block_align))
                if rel_e > rel_s:
                    b_start = d_off + rel_s
                    b_end = d_off + rel_e

            title = tr["title"] or f"Track {tnum:02d}"
            artist = tr["artist"] or album_artist
            fsize = (b_end - b_start + 44) if b_end > b_start else int((audio_fp.stat().st_size * (dur / total_dur)) if total_dur > 0 and dur > 0 else audio_fp.stat().st_size)
            out.append(
                {
                    "source": source,
                    "file_path": f"{cue_abs}#track={tnum:02d}",
                    "container_path": str(audio_fp),
                    "file_name": f"{tnum:02d} - {title}.cue",
                    "media_type": "audio",
                    "format": fmt,
                    "title": title,
                    "artist": artist,
                    "album": album_title,
                    "genre": album_genre,
                    "year": album_year,
                    "track_number": tnum,
                    "duration": dur,
                    "sample_rate": sr,
                    "bit_depth": bd,
                    "bitrate": br,
                    "channels": ch,
                    "file_size": fsize,
                    "is_hires": bool(base_meta.get("is_hires")) or bd >= 24 or sr >= 88200,
                    "is_dsd": bool(base_meta.get("is_dsd")),
                    "artwork_path": art,
                    "cloud_file_id": "",
                    "subtitle_path": "",
                    "cue_start": round(t_start, 3),
                    "cue_end": round(t_end, 3),
                    "byte_start": b_start,
                    "byte_end": b_end,
                }
            )

    return out, referenced_paths
