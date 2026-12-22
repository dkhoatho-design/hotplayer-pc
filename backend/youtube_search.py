"""Pure-Python YouTube Search (Innertube JSON API + HTML fallback, zero API key required) for AURELIA."""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List


YT_INNERTUBE_SEARCH_URL = "https://www.youtube.com/youtubei/v1/search?prettyPrint=false"
YT_SEARCH_URL = "https://www.youtube.com/results"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def _extract_text(node: Any) -> str:
    if not node:
        return ""
    if isinstance(node, str):
        return node.strip()
    if isinstance(node, dict):
        if isinstance(node.get("simpleText"), str):
            return node["simpleText"].strip()
        runs = node.get("runs")
        if isinstance(runs, list):
            return "".join(str(r.get("text", "")) for r in runs if isinstance(r, dict)).strip()
    return ""


def _extract_yt_initial_data(html_text: str) -> Dict[str, Any]:
    markers = (
        "var ytInitialData = ",
        'window["ytInitialData"] = ',
        "ytInitialData = ",
    )
    decoder = json.JSONDecoder()
    for marker in markers:
        idx = html_text.find(marker)
        if idx == -1:
            continue
        start = html_text.find("{", idx + len(marker) - 1)
        if start == -1:
            continue
        try:
            obj, _end = decoder.raw_decode(html_text, start)
            if isinstance(obj, dict):
                return obj
        except Exception:
            continue
    return {}


def parse_youtube_search_data(data: Dict[str, Any], limit: int = 16) -> List[Dict[str, Any]]:
    """Walk Innertube / ytInitialData JSON and extract deduplicated videoRenderer results."""
    results: List[Dict[str, Any]] = []
    seen = set()

    def walk(node: Any) -> None:
        if len(results) >= limit:
            return
        if isinstance(node, dict):
            vr = node.get("videoRenderer")
            if isinstance(vr, dict):
                vid = str(vr.get("videoId") or "").strip()
                if len(vid) == 11 and vid not in seen:
                    title = _extract_text(vr.get("title"))
                    if title:
                        seen.add(vid)
                        channel = (
                            _extract_text(vr.get("ownerText"))
                            or _extract_text(vr.get("longBylineText"))
                            or _extract_text(vr.get("shortBylineText"))
                            or "YouTube"
                        )
                        duration = _extract_text(vr.get("lengthText")) or "LIVE"
                        views = _extract_text(vr.get("shortViewCountText")) or _extract_text(vr.get("viewCountText"))
                        published = _extract_text(vr.get("publishedTimeText"))
                        thumb = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
                        results.append(
                            {
                                "video_id": vid,
                                "title": title,
                                "channel": channel,
                                "duration": duration,
                                "views": views,
                                "published": published,
                                "thumbnail": thumb,
                            }
                        )
                        if len(results) >= limit:
                            return
            for v in node.values():
                if isinstance(v, (dict, list)):
                    walk(v)
                    if len(results) >= limit:
                        return
        elif isinstance(node, list):
            for item in node:
                if isinstance(item, (dict, list)):
                    walk(item)
                    if len(results) >= limit:
                        return

    walk(data)
    return results


def _search_via_innertube(query: str, limit: int) -> List[Dict[str, Any]]:
    payload = json.dumps(
        {
            "context": {
                "client": {
                    "clientName": "WEB",
                    "clientVersion": "2.20250101.00.00",
                    "hl": "vi",
                    "gl": "VN",
                }
            },
            "query": query,
            "params": "EgIQAQ%3D%3D",  # Filter: Videos only
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        YT_INNERTUBE_SEARCH_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
            "Origin": "https://www.youtube.com",
            "Referer": "https://www.youtube.com/",
            "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="ignore"))
    return parse_youtube_search_data(data, limit=limit)


def _search_via_html(query: str, limit: int) -> List[Dict[str, Any]]:
    params = urllib.parse.urlencode({"search_query": query, "sp": "EgIQAQ%3D%3D"}, safe="%")
    url = f"{YT_SEARCH_URL}?{params}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
            "Cookie": "CONSENT=YES+cb; SOCS=CAI",
        },
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        html_text = resp.read().decode("utf-8", errors="ignore")
    data = _extract_yt_initial_data(html_text)
    return parse_youtube_search_data(data, limit=limit)


def search_youtube(query: str, limit: int = 16) -> List[Dict[str, Any]]:
    """Search YouTube videos reliably via Innertube JSON API with HTML fallback."""
    q = (query or "").strip()
    if not q:
        return []
    safe_limit = max(1, min(30, int(limit or 16)))

    last_err: Exception | None = None
    for fn in (_search_via_innertube, _search_via_html):
        try:
            items = fn(q, safe_limit)
            if items:
                return items
        except Exception as exc:
            last_err = exc
            continue

    if last_err:
        raise RuntimeError(f"Không thể tìm kiếm YouTube: {last_err}") from last_err
    return []
