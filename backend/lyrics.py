"""Lyrics resolver, LRC parser, and online search (LRCLIB + Lyrics.ovh fallback) for AURELIA."""

from __future__ import annotations

import html as html_lib
import json
import os
import re
import struct
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


def _read_text_safe(path: Path) -> str:
    try:
        raw = path.read_bytes()
    except OSError:
        return ""
    for enc in ("utf-8-sig", "utf-8", "utf-16", "cp1258", "cp1252", "latin-1"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", errors="ignore")


def _extract_embedded_lyrics(audio_path: Path) -> str:
    """Read embedded LYRICS (FLAC Vorbis comment) or USLT (ID3v2) tag if present."""
    ext = audio_path.suffix.lower()
    if ext == ".flac":
        try:
            with open(audio_path, "rb") as f:
                if f.read(4) != b"fLaC":
                    return ""
                while True:
                    hdr = f.read(4)
                    if len(hdr) < 4:
                        break
                    is_last = bool(hdr[0] & 0x80)
                    btype = hdr[0] & 0x7F
                    blen = (hdr[1] << 16) | (hdr[2] << 8) | hdr[3]
                    if btype == 4 and blen < 2 * 1024 * 1024:
                        block = f.read(blen)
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
                                    if k.strip().lower() in ("lyrics", "unsyncedlyrics", "syncedlyrics"):
                                        return v.strip()
                        break
                    else:
                        f.seek(blen, os.SEEK_CUR)
                    if is_last:
                        break
        except Exception:
            return ""
    elif ext == ".mp3":
        try:
            with open(audio_path, "rb") as f:
                head = f.read(512 * 1024)
            if len(head) < 10 or head[:3] != b"ID3":
                return ""
            ver = head[3]
            sz = ((head[6] & 0x7F) << 21) | ((head[7] & 0x7F) << 14) | ((head[8] & 0x7F) << 7) | (head[9] & 0x7F)
            pos = 10
            end = min(len(head), 10 + sz)
            while pos + 10 <= end:
                fid = head[pos : pos + 4]
                if fid == b"\x00\x00\x00\x00":
                    break
                sb = head[pos + 4 : pos + 8]
                fsize = (
                    ((sb[0] & 0x7F) << 21) | ((sb[1] & 0x7F) << 14) | ((sb[2] & 0x7F) << 7) | (sb[3] & 0x7F)
                    if ver == 4
                    else struct.unpack(">I", sb)[0]
                )
                if fsize <= 0 or pos + 10 + fsize > end:
                    break
                payload = head[pos + 10 : pos + 10 + fsize]
                pos += 10 + fsize
                if fid == b"USLT" and len(payload) > 5:
                    enc = payload[0]
                    rest = payload[4:]  # skip 3-byte language
                    if enc in (1, 2):
                        sep = rest.find(b"\x00\x00")
                        body = rest[sep + 2 :] if sep != -1 else rest
                        dec = "utf-16" if enc == 1 else "utf-16-be"
                    else:
                        sep = rest.find(b"\x00")
                        body = rest[sep + 1 :] if sep != -1 else rest
                        dec = "utf-8" if enc == 3 else "latin-1"
                    txt = body.decode(dec, errors="ignore").strip("\x00 ").strip()
                    if txt:
                        return txt
        except Exception:
            return ""
    return ""


def find_local_lyrics(track: Dict[str, Any]) -> Tuple[str, str]:
    """Check sidecar .lrc / .txt next to the track file, then embedded audio tags. Returns (text, source)."""
    fp_raw = (track.get("container_path") or track.get("file_path") or "").split("#track=")[0]
    if not fp_raw or fp_raw.startswith(("http://", "https://", "content://")):
        return "", ""
    p = Path(fp_raw)
    if not p.exists():
        return "", ""

    # 1. Exact stem .lrc / .txt
    for ext in (".lrc", ".txt"):
        cand = p.with_suffix(ext)
        if cand.is_file() and cand.stat().st_size < 512 * 1024:
            txt = _read_text_safe(cand).strip()
            if txt:
                return txt, f"file:{cand.name}"

    # 2. For CUE/NRG virtual tracks, also look for "<title>.lrc" or "01 - <title>.lrc" in same folder
    title = (track.get("title") or "").strip()
    if title and p.parent.is_dir():
        safe_title = re.sub(r'[<>:"/\\|?*]', "", title).lower()
        try:
            for de in p.parent.iterdir():
                if not de.is_file() or de.suffix.lower() not in (".lrc", ".txt"):
                    continue
                if safe_title and safe_title in de.stem.lower():
                    txt = _read_text_safe(de).strip()
                    if txt:
                        return txt, f"file:{de.name}"
        except OSError:
            pass

    # 3. Embedded audio tags (FLAC LYRICS / MP3 USLT)
    emb = _extract_embedded_lyrics(p)
    if emb:
        return emb, "embedded"

    return "", ""


def clean_query_from_filename(raw: str) -> str:
    """Clean up a filename or track title into a good lyrics search query."""
    s = os.path.splitext(str(raw or ""))[0]
    s = re.sub(r"^\d{1,3}[\s._-]+", "", s)
    s = re.sub(r"\([^)]*(24[- ]?bit|16[- ]?bit|khz|flac|wav|dsd|remaster|live|official|hd|hq|audio)[^)]*\)", "", s, flags=re.I)
    s = re.sub(r"\[[^\]]*\]", "", s)
    s = s.replace("_", " ")
    s = re.sub(r"\s+", " ", s).strip(" -–—")
    return s


def search_lyrics_online(query: str = "", title: str = "", artist: str = "") -> List[Dict[str, Any]]:
    """Search LRCLIB (free, synced LRC + plain lyrics, zero API key) with Lyrics.ovh fallback."""
    q = clean_query_from_filename(query)
    t = clean_query_from_filename(title)
    a = str(artist or "").strip()
    if a.lower() in ("unknown artist", "cd audio artist", "local library", "various artists"):
        a = ""

    results: List[Dict[str, Any]] = []
    headers = {"User-Agent": "AURELIA-HiFi-Player/2.9.0"}

    def _query_lrclib(params: Dict[str, str]) -> List[Dict[str, Any]]:
        url = "https://lrclib.net/api/search?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="ignore"))
        if not isinstance(data, list):
            return []
        items = []
        for row in data[:12]:
            synced = (row.get("syncedLyrics") or "").strip()
            plain = (row.get("plainLyrics") or "").strip()
            if not synced and not plain:
                continue
            items.append(
                {
                    "id": str(row.get("id") or ""),
                    "title": (row.get("trackName") or row.get("name") or "").strip(),
                    "artist": (row.get("artistName") or "").strip(),
                    "album": (row.get("albumName") or "").strip(),
                    "duration": float(row.get("duration") or 0),
                    "has_synced": bool(synced),
                    "lyrics": synced or plain,
                    "plain_lyrics": plain,
                    "source": "LRCLIB",
                }
            )
        return items

    try:
        if q:
            results = _query_lrclib({"q": q})
        elif t:
            params = {"track_name": t}
            if a:
                params["artist_name"] = a
            results = _query_lrclib(params)
            if not results and a:
                results = _query_lrclib({"q": f"{t} {a}"})
            if not results:
                results = _query_lrclib({"q": t})
    except Exception:
        results = []

    # Fallback: lyrics.ovh when both artist & title are known and LRCLIB returned nothing
    if not results and a and (t or q):
        try:
            t_use = t or q
            url = f"https://api.lyrics.ovh/v1/{urllib.parse.quote(a)}/{urllib.parse.quote(t_use)}"
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=6) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
            txt = (data.get("lyrics") or "").strip()
            if txt:
                results.append(
                    {
                        "id": "ovh",
                        "title": t_use,
                        "artist": a,
                        "album": "",
                        "duration": 0,
                        "has_synced": False,
                        "lyrics": txt,
                        "plain_lyrics": txt,
                        "source": "Lyrics.ovh",
                    }
                )
        except Exception:
            pass

    return results


_BIO_UA = "AURELIA-HiFi-Player/2.9.4 (https://aurelia.local; audiophile-media-center)"


def _norm_artist_cmp(s: str) -> str:
    s2 = str(s or "").replace("đ", "d").replace("Đ", "D")
    s2 = unicodedata.normalize("NFKD", s2)
    s2 = "".join(ch for ch in s2 if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", s2.lower()).strip()


def _http_get_text(url: str, headers: Optional[Dict[str, str]] = None, timeout: float = 7.0) -> str:
    hdrs = {"User-Agent": _BIO_UA, "Accept": "application/json, text/html;q=0.9, */*;q=0.8"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _clean_discogs_profile(raw_profile: str) -> str:
    """Clean Discogs BBCode markup ([a=...], [l=...], [url=...]...[/url], [b], [i]) into crisp prose."""
    s = str(raw_profile or "").replace("\r\n", "\n").replace("\r", "\n")
    # [url=https://...]Display Text[/url] -> Display Text
    s = re.sub(r"\[url=[^\]]+\](.*?)\[/url\]", r"\1", s, flags=re.I | re.S)
    s = re.sub(r"\[url\](.*?)\[/url\]", r"\1", s, flags=re.I | re.S)
    # [a=Artist Name], [l=Label Name] -> Name
    s = re.sub(r"\[(?:a|l)=([^\]]+)\]", r"\1", s, flags=re.I)
    # Numeric Discogs shorthand links like [a12345], [r9999], [m555], [l777]
    s = re.sub(r"\[(?:a|l|r|m|g)\d+\]", "", s, flags=re.I)
    # Formatting tags [b], [i], [u], [/b], etc.
    s = re.sub(r"\[/?(?:b|i|u|code|quote|list|\*)\]", "", s, flags=re.I)
    s = html_lib.unescape(s)
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(r"\n{3,}", "\n\n", s)
    return s.strip()


def _extract_allmusic_bio_from_html(html_text: str) -> Tuple[str, str, str]:
    """Extract (biography_text, short_description, og_image) from an AllMusic artist/biography HTML page."""
    if not html_text:
        return "", "", ""

    og_img = ""
    m_img = re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']', html_text, re.I)
    if not m_img:
        m_img = re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']', html_text, re.I)
    if m_img:
        og_img = html_lib.unescape(m_img.group(1)).strip()

    meta_desc = ""
    m_desc = re.search(r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)["\']', html_text, re.I)
    if not m_desc:
        m_desc = re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']description["\']', html_text, re.I)
    if m_desc:
        meta_desc = html_lib.unescape(m_desc.group(1)).strip()

    # 1. Dedicated AllMusic biography container (<section class="biography"> or <div id="biography">)
    bio_text = ""
    for pat in (
        r'<section[^>]+class=["\'][^"\']*biography[^"\']*["\'][^>]*>(.*?)</section>',
        r'<div[^>]+(?:class|id)=["\'][^"\']*biography[^"\']*["\'][^>]*>(.*?)</div>',
    ):
        m_bio = re.search(pat, html_text, re.I | re.S)
        if m_bio:
            block = m_bio.group(1)
            paras = re.findall(r"<p[^>]*>(.*?)</p>", block, re.I | re.S)
            cleaned_paras = []
            for p in paras:
                txt = re.sub(r"<[^>]+>", " ", p)
                txt = re.sub(r"\s+", " ", html_lib.unescape(txt)).strip()
                if len(txt) >= 25:
                    cleaned_paras.append(txt)
            if cleaned_paras:
                bio_text = "\n\n".join(cleaned_paras[:5])
                break

    # 2. JSON-LD MusicGroup / Person description
    if not bio_text:
        for jm in re.finditer(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', html_text, re.I | re.S):
            try:
                jdata = json.loads(jm.group(1).strip())
                objs = jdata if isinstance(jdata, list) else [jdata]
                for obj in objs:
                    if isinstance(obj, dict) and obj.get("description"):
                        cand = html_lib.unescape(str(obj["description"])).strip()
                        if len(cand) >= 40:
                            bio_text = cand
                            break
                if bio_text:
                    break
            except Exception:
                continue

    # 3. Fallback to non-boilerplate meta description
    if not bio_text and len(meta_desc) >= 45 and "explore" not in meta_desc.lower()[:20]:
        bio_text = meta_desc

    return bio_text.strip(), meta_desc[:180], og_img


def _lookup_musicbrainz_artist(primary: str) -> Optional[Dict[str, Any]]:
    """Query MusicBrainz WS/2 for artist metadata, verified Discogs/AllMusic links, genres & annotation."""
    try:
        q = urllib.parse.quote(f'artist:"{primary}"', safe="")
        search_url = f"https://musicbrainz.org/ws/2/artist/?query={q}&fmt=json&limit=5"
        data = json.loads(_http_get_text(search_url, headers={"Accept": "application/json"}, timeout=7.0))
        artists = data.get("artists") if isinstance(data, dict) else None
        if not artists:
            q2 = urllib.parse.quote(primary, safe="")
            data = json.loads(
                _http_get_text(
                    f"https://musicbrainz.org/ws/2/artist/?query={q2}&fmt=json&limit=5",
                    headers={"Accept": "application/json"},
                    timeout=7.0,
                )
            )
            artists = data.get("artists") if isinstance(data, dict) else None
        if not artists:
            return None

        target_norm = _norm_artist_cmp(primary)
        best = None
        best_rank = (-1, -1)
        for a in artists:
            name_n = _norm_artist_cmp(a.get("name", ""))
            score = int(a.get("score") or 0)
            exact = 2 if name_n == target_norm else (1 if target_norm in name_n or name_n in target_norm else 0)
            rank = (exact, score)
            if rank > best_rank and score >= 60:
                best_rank = rank
                best = a
        if not best or not best.get("id"):
            return None

        mbid = best["id"]
        detail_url = f"https://musicbrainz.org/ws/2/artist/{mbid}?inc=url-rels+tags+genres+aliases&fmt=json"
        detail = json.loads(_http_get_text(detail_url, headers={"Accept": "application/json"}, timeout=7.0))
        if not isinstance(detail, dict):
            detail = best

        discogs_id = ""
        discogs_url = ""
        allmusic_url = ""
        wiki_url = ""
        for rel in detail.get("relations") or []:
            rtype = str(rel.get("type") or "").lower()
            res_url = str((rel.get("url") or {}).get("resource") or "").strip()
            if not res_url:
                continue
            if "discogs.com/artist/" in res_url.lower() or rtype == "discogs":
                discogs_url = res_url
                m_id = re.search(r"/artist/(\d+)", res_url)
                if m_id:
                    discogs_id = m_id.group(1)
            elif "allmusic.com/artist/" in res_url.lower() or rtype == "allmusic":
                allmusic_url = res_url
            elif "wikipedia.org/wiki/" in res_url.lower():
                wiki_url = res_url

        # Optional MusicBrainz community annotation
        annotation = ""
        try:
            ann_data = json.loads(
                _http_get_text(
                    f"https://musicbrainz.org/ws/2/annotation/?query=entity:{mbid}&fmt=json&limit=1",
                    headers={"Accept": "application/json"},
                    timeout=5.0,
                )
            )
            anns = ann_data.get("annotations") if isinstance(ann_data, dict) else None
            if anns and isinstance(anns[0], dict):
                annotation = str(anns[0].get("text") or "").strip()
        except Exception:
            pass

        genres = [g.get("name") for g in (detail.get("genres") or []) if g.get("name")]
        if not genres:
            tags_sorted = sorted(detail.get("tags") or [], key=lambda x: int(x.get("count") or 0), reverse=True)
            genres = [t.get("name") for t in tags_sorted[:5] if t.get("name")]

        area_name = (detail.get("area") or {}).get("name") or ""
        begin_area = (detail.get("begin-area") or {}).get("name") or ""
        ls = detail.get("life-span") or {}
        b_date = (ls.get("begin") or "").strip()
        e_date = (ls.get("end") or "").strip()
        a_type = (detail.get("type") or "").strip()
        disamb = (detail.get("disambiguation") or "").strip()

        fact_lines = []
        if disamb:
            fact_lines.append(disamb[0].upper() + disamb[1:] + ".")
        if a_type:
            type_vn = {"Person": "Nghệ sĩ solo", "Group": "Ban nhạc / Nhóm nhạc", "Orchestra": "Dàn nhạc", "Choir": "Hợp xướng"}.get(a_type, a_type)
            origin = ", ".join([p for p in (begin_area, area_name) if p])
            fact_lines.append(f"Phân loại: {type_vn}" + (f" · Xuất xứ: {origin}" if origin else ""))
        elif area_name or begin_area:
            fact_lines.append("Xuất xứ: " + ", ".join([p for p in (begin_area, area_name) if p]))
        if b_date:
            span_txt = f"{b_date} – {e_date}" if e_date else (f"{b_date} – nay" if not ls.get("ended") else b_date)
            fact_lines.append(f"Giai đoạn / Năm sinh: {span_txt}")
        if genres:
            fact_lines.append("Thể loại: " + ", ".join(genres[:6]))

        aliases = [al.get("name") for al in (detail.get("aliases") or []) if al.get("name") and al.get("name") != detail.get("name")]
        if aliases:
            fact_lines.append("Tên gọi khác: " + ", ".join(dict.fromkeys(aliases[:5])))

        return {
            "mbid": mbid,
            "artist_name": (detail.get("name") or primary).strip(),
            "description": disamb or (", ".join(genres[:3]) if genres else (area_name or a_type)),
            "annotation": annotation,
            "facts_summary": "\n".join(fact_lines).strip(),
            "discogs_id": discogs_id,
            "discogs_url": discogs_url,
            "allmusic_url": allmusic_url,
            "wiki_url": wiki_url,
            "mb_url": f"https://musicbrainz.org/artist/{mbid}",
        }
    except Exception:
        return None


def _fetch_discogs_artist(discogs_id: str, primary: str) -> Optional[Dict[str, Any]]:
    """Fetch public artist profile from Discogs API (https://api.discogs.com/artists/<id>)."""
    if not discogs_id:
        return None
    try:
        url = f"https://api.discogs.com/artists/{discogs_id}"
        data = json.loads(_http_get_text(url, headers={"Accept": "application/json"}, timeout=7.0))
        if not isinstance(data, dict):
            return None
        profile = _clean_discogs_profile(data.get("profile") or "")
        realname = (data.get("realname") or "").strip()
        name = (data.get("name") or primary).strip()
        uri = (data.get("uri") or f"https://www.discogs.com/artist/{discogs_id}").strip()

        thumb = ""
        imgs = data.get("images")
        if isinstance(imgs, list) and imgs and isinstance(imgs[0], dict):
            thumb = (imgs[0].get("uri150") or imgs[0].get("uri") or "").strip()

        members = data.get("members")
        member_line = ""
        if isinstance(members, list) and members:
            m_names = [m.get("name") for m in members[:8] if isinstance(m, dict) and m.get("name")]
            if m_names:
                member_line = "Thành viên: " + ", ".join(m_names)

        parts = []
        if realname and realname.lower() != name.lower():
            parts.append(f"Tên thật: {realname}")
        if profile:
            parts.append(profile)
        if member_line:
            parts.append(member_line)

        summary = "\n\n".join(parts).strip()
        if len(summary) < 25:
            return None
        return {
            "artist_name": name,
            "summary": summary,
            "description": f"Tên thật: {realname}" if realname else "Hồ sơ nghệ sĩ Discogs",
            "thumbnail": thumb,
            "wiki_url": uri,
            "source": "Discogs",
        }
    except Exception:
        return None


def _fetch_allmusic_artist(allmusic_url: str, primary: str) -> Optional[Dict[str, Any]]:
    """Fetch artist biography from AllMusic (allmusic.com)."""
    if not allmusic_url:
        return None
    base_url = allmusic_url.rstrip("/")
    candidates = [base_url + "/biography", base_url]
    browser_hdrs = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,vi;q=0.8",
    }
    for u in candidates:
        try:
            page = _http_get_text(u, headers=browser_hdrs, timeout=7.0)
            bio_txt, desc, img = _extract_allmusic_bio_from_html(page)
            if len(bio_txt) >= 40:
                return {
                    "artist_name": primary,
                    "summary": bio_txt,
                    "description": desc or "AllMusic Artist Biography",
                    "thumbnail": img,
                    "wiki_url": u,
                    "source": "AllMusic",
                }
        except Exception:
            continue
    return None


def _fetch_wikipedia_artist(primary: str) -> Optional[Dict[str, Any]]:
    """Fallback artist biography from Wikipedia (Vietnamese first, then English)."""
    def _wiki_summary(lang: str, page_title: str) -> Optional[Dict[str, Any]]:
        slug = urllib.parse.quote(page_title.replace(" ", "_"), safe="")
        url = f"https://{lang}.wikipedia.org/api/rest_v1/page/summary/{slug}"
        data = json.loads(_http_get_text(url, timeout=6.0))
        if not isinstance(data, dict) or data.get("type") == "disambiguation":
            return None
        extract = (data.get("extract") or "").strip()
        if not extract or len(extract) < 35:
            return None
        thumb = (data.get("thumbnail") or {}).get("source", "") if isinstance(data.get("thumbnail"), dict) else ""
        wiki_url = ""
        if isinstance(data.get("content_urls"), dict) and isinstance(data["content_urls"].get("desktop"), dict):
            wiki_url = (data["content_urls"]["desktop"].get("page") or "").strip()
        return {
            "artist_name": (data.get("title") or primary).strip(),
            "summary": extract,
            "description": (data.get("description") or "").strip(),
            "thumbnail": thumb,
            "wiki_url": wiki_url,
            "source": f"wikipedia-{lang}",
        }

    def _wiki_search_and_fetch(lang: str, queries: List[str]) -> Optional[Dict[str, Any]]:
        for q in queries:
            try:
                api_url = (
                    f"https://{lang}.wikipedia.org/w/api.php?"
                    + urllib.parse.urlencode(
                        {"action": "opensearch", "search": q, "limit": "4", "namespace": "0", "format": "json"}
                    )
                )
                arr = json.loads(_http_get_text(api_url, timeout=6.0))
                titles = arr[1] if isinstance(arr, list) and len(arr) > 1 and isinstance(arr[1], list) else []
                for t in titles:
                    try:
                        res = _wiki_summary(lang, str(t))
                        if res:
                            return res
                    except Exception:
                        continue
            except Exception:
                continue
        return None

    for lang, hints in (
        ("vi", [f"{primary} (ca sĩ)", f"{primary} ca sĩ", primary]),
        ("en", [f"{primary} (singer)", f"{primary} (musician)", f"{primary} (band)", primary]),
    ):
        try:
            direct = _wiki_summary(lang, primary)
            if direct:
                return direct
        except Exception:
            pass
        found = _wiki_search_and_fetch(lang, hints)
        if found:
            return found
    return None


def fetch_artist_bio_online(artist_name: str) -> Dict[str, Any]:
    """Fetch artist biography strictly prioritized by:
       1. Discogs (discogs.com)
       2. MusicBrainz (musicbrainz.org)
       3. AllMusic (allmusic.com)
       4. Wikipedia (vi -> en fallback only when 1-3 have no bio)
    """
    raw = (artist_name or "").strip()
    if not raw or raw.lower() in ("unknown artist", "various artists", "cd audio artist", "local library"):
        return {"artist_name": raw, "summary": "", "description": "", "thumbnail": "", "wiki_url": "", "source": "none"}

    primary = re.split(r"\s+(?:ft\.?|feat\.?|featuring|&|x|,)\s+", raw, maxsplit=1, flags=re.I)[0].strip() or raw

    # Step A: Resolve MusicBrainz record (gives us verified Discogs ID, AllMusic URL, Genres, Life-span & Annotation!)
    mb = _lookup_musicbrainz_artist(primary)

    # 1. PRIORITY 1: DISCOGS (discogs.com)
    if mb and mb.get("discogs_id"):
        dg = _fetch_discogs_artist(mb["discogs_id"], mb.get("artist_name") or primary)
        if dg:
            if mb.get("facts_summary"):
                dg["summary"] = dg["summary"] + "\n\n" + mb["facts_summary"]
            if not dg.get("description") and mb.get("description"):
                dg["description"] = mb["description"]
            if not dg.get("thumbnail"):
                wp_thumb = _fetch_wikipedia_artist(primary)
                if wp_thumb and wp_thumb.get("thumbnail"):
                    dg["thumbnail"] = wp_thumb["thumbnail"]
            return dg

    # 2. PRIORITY 2: MUSICBRAINZ (musicbrainz.org — rich annotation or full structured MusicBrainz profile)
    if mb and len(mb.get("annotation") or "") >= 35:
        mb_summary = mb["annotation"]
        if mb.get("facts_summary"):
            mb_summary = mb_summary + "\n\n" + mb["facts_summary"]
        thumb = ""
        wp_thumb = _fetch_wikipedia_artist(primary)
        if wp_thumb and wp_thumb.get("thumbnail"):
            thumb = wp_thumb["thumbnail"]
        return {
            "artist_name": mb["artist_name"],
            "summary": mb_summary,
            "description": mb.get("description") or "Hồ sơ nghệ sĩ MusicBrainz",
            "thumbnail": thumb,
            "wiki_url": mb["mb_url"],
            "source": "MusicBrainz",
        }

    # 3. PRIORITY 3: ALLMUSIC (allmusic.com)
    if mb and mb.get("allmusic_url"):
        am = _fetch_allmusic_artist(mb["allmusic_url"], mb.get("artist_name") or primary)
        if am:
            if mb.get("facts_summary"):
                am["summary"] = am["summary"] + "\n\n" + mb["facts_summary"]
            return am

    # 2b. If MusicBrainz had structured facts (birth/active span, origin, genres, disambiguation), return MusicBrainz!
    if mb and len(mb.get("facts_summary") or "") >= 28:
        thumb = ""
        wp_thumb = _fetch_wikipedia_artist(primary)
        if wp_thumb and wp_thumb.get("thumbnail"):
            thumb = wp_thumb["thumbnail"]
        return {
            "artist_name": mb["artist_name"],
            "summary": mb["facts_summary"],
            "description": mb.get("description") or "Hồ sơ nghệ sĩ MusicBrainz",
            "thumbnail": thumb,
            "wiki_url": mb["mb_url"],
            "source": "MusicBrainz",
        }

    # 4. PRIORITY 4 (FALLBACK ONLY): WIKIPEDIA (vi -> en)
    wp = _fetch_wikipedia_artist(primary)
    if wp:
        return wp

    return {"artist_name": primary, "summary": "", "description": "", "thumbnail": "", "wiki_url": "", "source": "none"}
