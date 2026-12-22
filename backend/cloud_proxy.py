"""Google Drive & Microsoft OneDrive (OAuth 2.0 + PKCE + Auto-Refresh Token) streaming proxy."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

from backend.database import AureliaDB
from backend.metadata import SUPPORTED_EXTENSIONS, VIDEO_EXTENSIONS

# Google OAuth 2.0 (OpenID Profile + Email + Read-only Drive — matches standard desktop Google Sign-In)
GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo"
GOOGLE_SCOPES = (
    "openid "
    "https://www.googleapis.com/auth/userinfo.profile "
    "https://www.googleapis.com/auth/userinfo.email "
    "https://www.googleapis.com/auth/drive.readonly"
)

# Microsoft OneDrive (Entra / Personal + Work via /common/)
MS_AUTH_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
MS_TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token"
MS_ME_URL = "https://graph.microsoft.com/v1.0/me"
MS_SCOPES = "Files.Read offline_access User.Read"

_oauth_lock = threading.Lock()
_refresh_lock = threading.Lock()
_pending_oauth: Dict[str, Dict[str, Any]] = {}
_last_oauth_result: Dict[str, Dict[str, Any]] = {
    "gdrive": {"status": "idle", "message": "", "email": "", "updated_at": 0.0},
    "onedrive": {"status": "idle", "message": "", "email": "", "updated_at": 0.0},
}


def _classify_cloud_file(name: str, mime: str) -> Tuple[str, str]:
    ext = os.path.splitext(name)[1].lower()
    if ext in SUPPORTED_EXTENSIONS:
        fmt = SUPPORTED_EXTENSIONS[ext]
        mtype = "video" if ext in VIDEO_EXTENSIONS else "audio"
        return mtype, fmt
    if mime.startswith("video/"):
        return "video", mime.split("/")[-1].upper()
    if mime.startswith("audio/"):
        return "audio", mime.split("/")[-1].upper()
    return "", ""


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _post_form_json(url: str, form_data: Dict[str, str], label: str) -> Dict[str, Any]:
    encoded = urllib.parse.urlencode(form_data).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=encoded,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="ignore")[:400]
        raise RuntimeError(f"{label} OAuth Token lỗi {e.code}: {detail}") from e


def _post_token_endpoint(form_data: Dict[str, str]) -> Dict[str, Any]:
    return _post_form_json(GOOGLE_TOKEN_URL, form_data, "Google")


def _post_ms_token_endpoint(form_data: Dict[str, str]) -> Dict[str, Any]:
    return _post_form_json(MS_TOKEN_URL, form_data, "Microsoft")


def _fetch_google_email(access_token: str) -> str:
    try:
        req = urllib.request.Request(GOOGLE_USERINFO_URL)
        req.add_header("Authorization", f"Bearer {access_token}")
        with urllib.request.urlopen(req, timeout=10) as resp:
            info = json.loads(resp.read().decode("utf-8"))
            return info.get("email", "")
    except Exception:
        return ""


def _fetch_ms_email(access_token: str) -> str:
    try:
        req = urllib.request.Request(MS_ME_URL)
        req.add_header("Authorization", f"Bearer {access_token}")
        with urllib.request.urlopen(req, timeout=10) as resp:
            info = json.loads(resp.read().decode("utf-8"))
            return info.get("mail") or info.get("userPrincipalName") or info.get("displayName") or ""
    except Exception:
        return ""


# ============================================================================
# GOOGLE DRIVE OAUTH 2.0 + PKCE + AUTO-REFRESH
# ============================================================================

def import_google_oauth_json(db: AureliaDB, raw_text: str) -> Dict[str, Any]:
    """Parse Google Cloud Console's downloaded client_secret_*.json (Desktop or Web) and save credentials."""
    try:
        data = json.loads(raw_text)
    except Exception as exc:
        raise ValueError(f"Tệp JSON không hợp lệ: {exc}") from exc

    block = data.get("installed") or data.get("web") or data
    cid = (block.get("client_id") or "").strip()
    csec = (block.get("client_secret") or "").strip()
    if not cid or ".apps.googleusercontent.com" not in cid:
        raise ValueError("Tệp JSON không chứa Google OAuth Client ID hợp lệ (client_secret_*.json).")

    db.save_cloud_config(
        provider="gdrive",
        account_label="My Google Drive",
        client_id=cid,
        client_secret=csec,
    )
    return {"ok": True, "client_id": cid, "has_client_secret": bool(csec)}


def autoload_google_oauth_json(db: AureliaDB, search_dirs: List[str]) -> bool:
    """Auto-load client_secret*.json or google_oauth.json from app/data folder if not yet configured."""
    existing = db.get_cloud_token("gdrive") or {}
    if existing.get("client_id"):
        return True
    for d in search_dirs:
        if not d or not os.path.isdir(d):
            continue
        try:
            for name in os.listdir(d):
                low = name.lower()
                if (low.startswith("client_secret") or low == "google_oauth.json") and low.endswith(".json"):
                    fpath = os.path.join(d, name)
                    with open(fpath, "r", encoding="utf-8") as f:
                        import_google_oauth_json(db, f.read())
                    return True
        except Exception:
            continue
    return False


def start_google_oauth(
    db: AureliaDB,
    client_id: str,
    client_secret: str,
    redirect_uri: str,
    account_label: str = "My Google Drive",
) -> Dict[str, Any]:
    existing = db.get_cloud_token("gdrive") or {}
    cid = (client_id or "").strip() or existing.get("client_id", "")
    csec = (client_secret or "").strip() or existing.get("client_secret", "")

    if not cid:
        raise ValueError(
            "Cần 1 lần duy nhất nạp tệp client_secret.json (hoặc Client ID từ Google Cloud Console) "
            "để Google chấp nhận mở màn hình Đăng nhập bằng Google giống Air Explorer."
        )

    db.save_cloud_config(
        provider="gdrive",
        account_label=account_label or existing.get("account_label") or "My Google Drive",
        client_id=cid,
        client_secret=csec,
    )

    state = secrets.token_urlsafe(24)
    code_verifier = secrets.token_urlsafe(64)
    code_challenge = _b64url(hashlib.sha256(code_verifier.encode("ascii")).digest())

    with _oauth_lock:
        now = time.time()
        for k in [k for k, v in _pending_oauth.items() if now - v["created_at"] > 900]:
            _pending_oauth.pop(k, None)
        _pending_oauth[state] = {
            "provider": "gdrive",
            "client_id": cid,
            "client_secret": csec,
            "redirect_uri": redirect_uri,
            "code_verifier": code_verifier,
            "created_at": now,
        }
        _last_oauth_result["gdrive"].update(
            {"status": "pending", "message": "Đang chờ xác nhận cấp quyền Google trên trình duyệt...", "updated_at": now}
        )

    params = {
        "client_id": cid,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": GOOGLE_SCOPES,
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "true",
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "state": state,
    }
    auth_url = GOOGLE_AUTH_URL + "?" + urllib.parse.urlencode(params)
    return {"auth_url": auth_url, "redirect_uri": redirect_uri, "state": state}


def get_google_oauth_status() -> Dict[str, Any]:
    with _oauth_lock:
        return dict(_last_oauth_result["gdrive"])


def finish_google_oauth(db: AureliaDB, code: str, state: str, error_param: str = "") -> Dict[str, Any]:
    if error_param:
        with _oauth_lock:
            _last_oauth_result["gdrive"].update(
                {"status": "error", "message": f"Google từ chối cấp quyền: {error_param}", "updated_at": time.time()}
            )
        return {"ok": False, "error": f"Google từ chối cấp quyền: {error_param}"}

    with _oauth_lock:
        session = _pending_oauth.pop(state, None)

    if not session or session.get("provider") != "gdrive":
        msg = "Phiên cấp quyền Google không hợp lệ hoặc đã hết hạn."
        with _oauth_lock:
            _last_oauth_result["gdrive"].update({"status": "error", "message": msg, "updated_at": time.time()})
        return {"ok": False, "error": msg}

    form = {
        "client_id": session["client_id"],
        "code": code,
        "code_verifier": session["code_verifier"],
        "grant_type": "authorization_code",
        "redirect_uri": session["redirect_uri"],
    }
    if session.get("client_secret"):
        form["client_secret"] = session["client_secret"]

    try:
        tok = _post_token_endpoint(form)
    except Exception as exc:
        with _oauth_lock:
            _last_oauth_result["gdrive"].update({"status": "error", "message": str(exc), "updated_at": time.time()})
        return {"ok": False, "error": str(exc)}

    access_token = tok.get("access_token", "")
    refresh_token = tok.get("refresh_token", "")
    expires_in = int(tok.get("expires_in") or 3600)
    expires_at = time.time() + max(60, expires_in - 60)
    email = _fetch_google_email(access_token) if access_token else ""

    db.save_cloud_config(
        provider="gdrive",
        account_label=email or "My Google Drive",
        account_email=email,
        access_token=access_token,
        refresh_token=refresh_token,
        token_expires_at=expires_at,
    )

    with _oauth_lock:
        _last_oauth_result["gdrive"].update(
            {
                "status": "success",
                "email": email,
                "has_refresh_token": bool(refresh_token),
                "message": f"Đã cấp quyền Google Drive thành công ({email or 'Google Drive'})!",
                "updated_at": time.time(),
            }
        )

    return {"ok": True, "email": email, "has_refresh_token": bool(refresh_token), "expires_in": expires_in}


def refresh_google_access_token(db: AureliaDB) -> Dict[str, Any]:
    with _refresh_lock:
        cfg = db.get_cloud_token("gdrive")
        if not cfg:
            raise RuntimeError("Chưa kết nối tài khoản Google Drive.")
        rtoken = cfg.get("refresh_token", "")
        cid = cfg.get("client_id", "")
        csec = cfg.get("client_secret", "")
        if not rtoken or not cid:
            raise RuntimeError("Chưa có Refresh Token Google Drive. Hãy cấp quyền lại trong Cài đặt.")

        form = {"client_id": cid, "refresh_token": rtoken, "grant_type": "refresh_token"}
        if csec:
            form["client_secret"] = csec

        tok = _post_token_endpoint(form)
        new_access = tok.get("access_token", "")
        if not new_access:
            raise RuntimeError("Google không trả về Access Token mới khi gia hạn.")
        expires_in = int(tok.get("expires_in") or 3600)
        expires_at = time.time() + max(60, expires_in - 60)

        db.save_cloud_config(provider="gdrive", access_token=new_access, token_expires_at=expires_at)
        return {"access_token": new_access, "expires_in": expires_in, "token_expires_at": expires_at}


def ensure_google_access_token(db: AureliaDB, force_refresh: bool = False) -> Tuple[str, str]:
    cfg = db.get_cloud_token("gdrive") or {}
    token = cfg.get("access_token", "")
    api_key = cfg.get("api_key", "")
    rtoken = cfg.get("refresh_token", "")
    exp = float(cfg.get("token_expires_at") or 0)

    needs_refresh = force_refresh or (rtoken and (not token or (exp > 0 and time.time() >= exp - 90)))
    if needs_refresh and rtoken and cfg.get("client_id"):
        refreshed = refresh_google_access_token(db)
        token = refreshed["access_token"]
    return token, api_key


# ============================================================================
# MICROSOFT ONEDRIVE OAUTH 2.0 + PKCE + AUTO-REFRESH
# ============================================================================

def start_onedrive_oauth(
    db: AureliaDB,
    client_id: str,
    client_secret: str,
    redirect_uri: str,
    account_label: str = "My OneDrive",
) -> Dict[str, Any]:
    existing = db.get_cloud_token("onedrive") or {}
    cid = (client_id or "").strip() or existing.get("client_id", "")
    csec = (client_secret or "").strip() or existing.get("client_secret", "")

    if not cid:
        raise ValueError("Vui lòng nhập Microsoft Application (Client) ID trong Cài đặt hệ thống.")

    db.save_cloud_config(
        provider="onedrive",
        account_label=account_label or existing.get("account_label") or "My OneDrive",
        client_id=cid,
        client_secret=csec,
    )

    state = secrets.token_urlsafe(24)
    code_verifier = secrets.token_urlsafe(64)
    code_challenge = _b64url(hashlib.sha256(code_verifier.encode("ascii")).digest())

    with _oauth_lock:
        now = time.time()
        for k in [k for k, v in _pending_oauth.items() if now - v["created_at"] > 900]:
            _pending_oauth.pop(k, None)
        _pending_oauth[state] = {
            "provider": "onedrive",
            "client_id": cid,
            "client_secret": csec,
            "redirect_uri": redirect_uri,
            "code_verifier": code_verifier,
            "created_at": now,
        }
        _last_oauth_result["onedrive"].update(
            {"status": "pending", "message": "Đang chờ xác nhận cấp quyền OneDrive trên trình duyệt...", "updated_at": now}
        )

    params = {
        "client_id": cid,
        "response_type": "code",
        "redirect_uri": redirect_uri,
        "response_mode": "query",
        "scope": MS_SCOPES,
        "prompt": "select_account",
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "state": state,
    }
    auth_url = MS_AUTH_URL + "?" + urllib.parse.urlencode(params)
    return {"auth_url": auth_url, "redirect_uri": redirect_uri, "state": state}


def get_onedrive_oauth_status() -> Dict[str, Any]:
    with _oauth_lock:
        return dict(_last_oauth_result["onedrive"])


def finish_onedrive_oauth(db: AureliaDB, code: str, state: str, error_param: str = "") -> Dict[str, Any]:
    if error_param:
        with _oauth_lock:
            _last_oauth_result["onedrive"].update(
                {"status": "error", "message": f"Microsoft từ chối cấp quyền: {error_param}", "updated_at": time.time()}
            )
        return {"ok": False, "error": f"Microsoft từ chối cấp quyền: {error_param}"}

    with _oauth_lock:
        session = _pending_oauth.pop(state, None)

    if not session or session.get("provider") != "onedrive":
        msg = "Phiên cấp quyền OneDrive không hợp lệ hoặc đã hết hạn."
        with _oauth_lock:
            _last_oauth_result["onedrive"].update({"status": "error", "message": msg, "updated_at": time.time()})
        return {"ok": False, "error": msg}

    form = {
        "client_id": session["client_id"],
        "code": code,
        "code_verifier": session["code_verifier"],
        "grant_type": "authorization_code",
        "redirect_uri": session["redirect_uri"],
        "scope": MS_SCOPES,
    }
    if session.get("client_secret"):
        form["client_secret"] = session["client_secret"]

    try:
        tok = _post_ms_token_endpoint(form)
    except Exception as exc:
        with _oauth_lock:
            _last_oauth_result["onedrive"].update({"status": "error", "message": str(exc), "updated_at": time.time()})
        return {"ok": False, "error": str(exc)}

    access_token = tok.get("access_token", "")
    refresh_token = tok.get("refresh_token", "")
    expires_in = int(tok.get("expires_in") or 3600)
    expires_at = time.time() + max(60, expires_in - 60)
    email = _fetch_ms_email(access_token) if access_token else ""

    db.save_cloud_config(
        provider="onedrive",
        account_label=email or "My OneDrive",
        account_email=email,
        access_token=access_token,
        refresh_token=refresh_token,
        token_expires_at=expires_at,
    )

    with _oauth_lock:
        _last_oauth_result["onedrive"].update(
            {
                "status": "success",
                "email": email,
                "has_refresh_token": bool(refresh_token),
                "message": f"Đã cấp quyền Microsoft OneDrive thành công ({email or 'OneDrive'})!",
                "updated_at": time.time(),
            }
        )

    return {"ok": True, "email": email, "has_refresh_token": bool(refresh_token), "expires_in": expires_in}


def refresh_onedrive_access_token(db: AureliaDB) -> Dict[str, Any]:
    with _refresh_lock:
        cfg = db.get_cloud_token("onedrive")
        if not cfg:
            raise RuntimeError("Chưa kết nối tài khoản OneDrive.")
        rtoken = cfg.get("refresh_token", "")
        cid = cfg.get("client_id", "")
        csec = cfg.get("client_secret", "")
        if not rtoken or not cid:
            raise RuntimeError("Chưa có Refresh Token OneDrive. Hãy cấp quyền lại trong Cài đặt.")

        form = {
            "client_id": cid,
            "refresh_token": rtoken,
            "grant_type": "refresh_token",
            "scope": MS_SCOPES,
        }
        if csec:
            form["client_secret"] = csec

        tok = _post_ms_token_endpoint(form)
        new_access = tok.get("access_token", "")
        new_refresh = tok.get("refresh_token", "") or rtoken
        if not new_access:
            raise RuntimeError("Microsoft không trả về Access Token mới khi gia hạn.")
        expires_in = int(tok.get("expires_in") or 3600)
        expires_at = time.time() + max(60, expires_in - 60)

        db.save_cloud_config(
            provider="onedrive",
            access_token=new_access,
            refresh_token=new_refresh,
            token_expires_at=expires_at,
        )
        return {"access_token": new_access, "expires_in": expires_in, "token_expires_at": expires_at}


def ensure_onedrive_access_token(db: AureliaDB, force_refresh: bool = False) -> str:
    cfg = db.get_cloud_token("onedrive") or {}
    token = cfg.get("access_token", "")
    rtoken = cfg.get("refresh_token", "")
    exp = float(cfg.get("token_expires_at") or 0)

    needs_refresh = force_refresh or (rtoken and (not token or (exp > 0 and time.time() >= exp - 90)))
    if needs_refresh and rtoken and cfg.get("client_id"):
        refreshed = refresh_onedrive_access_token(db)
        token = refreshed["access_token"]
    return token


# ============================================================================
# DRIVE API HELPERS & SCANNERS
# ============================================================================

def _gdrive_api_get_json(db: AureliaDB, url_without_key: str, override_token: str = "", override_key: str = "") -> Dict[str, Any]:
    token = override_token
    api_key = override_key
    if not token and not api_key:
        token, api_key = ensure_google_access_token(db)

    def do_call(tok: str, key: str) -> Dict[str, Any]:
        final_url = url_without_key
        if key and not tok:
            sep = "&" if "?" in final_url else "?"
            final_url += f"{sep}key={urllib.parse.quote(key)}"
        req = urllib.request.Request(final_url)
        if tok:
            req.add_header("Authorization", f"Bearer {tok}")
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))

    try:
        return do_call(token, api_key)
    except urllib.error.HTTPError as e:
        if e.code == 401 and not override_token:
            token, api_key = ensure_google_access_token(db, force_refresh=True)
            return do_call(token, api_key)
        detail = e.read().decode("utf-8", errors="ignore")[:300]
        raise RuntimeError(f"Google Drive API lỗi {e.code}: {detail}") from e


def _onedrive_api_get_json(db: AureliaDB, url: str, override_token: str = "") -> Dict[str, Any]:
    token = override_token or ensure_onedrive_access_token(db)

    def do_call(tok: str) -> Dict[str, Any]:
        req = urllib.request.Request(url)
        if tok:
            req.add_header("Authorization", f"Bearer {tok}")
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))

    try:
        return do_call(token)
    except urllib.error.HTTPError as e:
        if e.code == 401 and not override_token:
            token = ensure_onedrive_access_token(db, force_refresh=True)
            return do_call(token)
        detail = e.read().decode("utf-8", errors="ignore")[:300]
        raise RuntimeError(f"OneDrive Graph API lỗi {e.code}: {detail}") from e


def list_google_drive_folders(db: AureliaDB, parent_id: str = "root") -> List[Dict[str, Any]]:
    pid = (parent_id or "root").strip()
    q = f"'{pid}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
    params = {"q": q, "fields": "files(id,name)", "orderBy": "name", "pageSize": "100"}
    url = "https://www.googleapis.com/drive/v3/files?" + urllib.parse.urlencode(params)
    data = _gdrive_api_get_json(db, url)
    return data.get("files", [])


def list_onedrive_folders(db: AureliaDB, parent_id: str = "root") -> List[Dict[str, Any]]:
    pid = (parent_id or "root").strip()
    if pid == "root":
        url = "https://graph.microsoft.com/v1.0/me/drive/root/children?$top=100"
    elif pid.startswith("/"):
        clean = urllib.parse.quote(pid.strip("/"))
        url = f"https://graph.microsoft.com/v1.0/me/drive/root:/{clean}:/children?$top=100"
    else:
        url = f"https://graph.microsoft.com/v1.0/me/drive/items/{urllib.parse.quote(pid)}/children?$top=100"
    data = _onedrive_api_get_json(db, url)
    return [{"id": it["id"], "name": it["name"]} for it in data.get("value", []) if "folder" in it]


def scan_google_drive(
    db: AureliaDB,
    access_token: str = "",
    api_key: str = "",
    folder_id: str = "root",
    folder_name: str = "Google Drive",
    account_label: str = "",
    recursive: bool = True,
    max_depth: int = 3,
) -> Dict[str, Any]:
    db.save_cloud_config(
        provider="gdrive",
        account_label=account_label or None,
        folder_id=folder_id or "root",
        folder_name=folder_name or "Google Drive",
        access_token=access_token or None,
        api_key=api_key or None,
    )

    tok, key = (access_token, api_key) if (access_token or api_key) else ensure_google_access_token(db)
    if not tok and not key:
        raise ValueError("Chưa được cấp quyền Google Drive. Hãy cấp quyền OAuth trong Cài đặt hoặc bấm Quét lại.")

    cfg = db.get_cloud_token("gdrive") or {}
    artist_fallback = account_label or cfg.get("account_email") or cfg.get("account_label") or "Google Drive"

    added = 0
    total_seen = 0
    folders_scanned = 0
    formats_count: Dict[str, int] = {}
    queue: List[Tuple[str, str, int]] = [(folder_id or "root", folder_name or "Google Drive", 0)]
    visited = set()

    while queue:
        cur_fid, cur_fname, depth = queue.pop(0)
        if cur_fid in visited:
            continue
        visited.add(cur_fid)
        folders_scanned += 1

        q_parts = ["trashed = false"]
        if cur_fid and cur_fid != "all":
            q_parts.append(f"'{cur_fid}' in parents")

        page_token = ""
        while True:
            params = {
                "q": " and ".join(q_parts),
                "fields": "nextPageToken,files(id,name,mimeType,size)",
                "pageSize": "200",
            }
            if page_token:
                params["pageToken"] = page_token
            url = "https://www.googleapis.com/drive/v3/files?" + urllib.parse.urlencode(params)
            data = _gdrive_api_get_json(db, url, override_token=access_token, override_key=api_key)

            files = data.get("files", [])
            total_seen += len(files)
            for f in files:
                name = f.get("name", "")
                mime = f.get("mimeType", "")
                fid = f["id"]
                if mime == "application/vnd.google-apps.folder":
                    if recursive and depth < max_depth and cur_fid != "all":
                        queue.append((fid, name, depth + 1))
                    continue

                mtype, fmt = _classify_cloud_file(name, mime)
                if not mtype:
                    continue
                size = int(f.get("size") or 0)
                stem = os.path.splitext(name)[0]
                db.upsert_media(
                    {
                        "source": "gdrive",
                        "file_path": f"gdrive://{fid}",
                        "file_name": name,
                        "media_type": mtype,
                        "format": fmt,
                        "title": stem,
                        "artist": artist_fallback,
                        "album": cur_fname or "Google Drive",
                        "genre": "Cloud Stream",
                        "file_size": size,
                        "is_dsd": fmt in ("DSF", "DFF"),
                        "is_hires": fmt in ("DSF", "DFF", "FLAC", "WAV"),
                        "cloud_file_id": fid,
                    }
                )
                added += 1
                formats_count[fmt] = formats_count.get(fmt, 0) + 1

            page_token = data.get("nextPageToken", "")
            if not page_token:
                break

    return {
        "provider": "gdrive",
        "scanned": added,
        "folders_scanned": folders_scanned,
        "total_in_folder": total_seen,
        "formats": formats_count,
    }


def scan_onedrive(
    db: AureliaDB,
    access_token: str = "",
    folder_id: str = "root",
    folder_name: str = "OneDrive",
    account_label: str = "",
    recursive: bool = True,
    max_depth: int = 3,
) -> Dict[str, Any]:
    db.save_cloud_config(
        provider="onedrive",
        account_label=account_label or None,
        folder_id=folder_id or "root",
        folder_name=folder_name or "OneDrive",
        access_token=access_token or None,
    )

    tok = access_token or ensure_onedrive_access_token(db)
    if not tok:
        raise ValueError("Chưa được cấp quyền Microsoft OneDrive. Hãy cấp quyền OAuth trong Cài đặt.")

    cfg = db.get_cloud_token("onedrive") or {}
    artist_fallback = account_label or cfg.get("account_email") or cfg.get("account_label") or "OneDrive"

    added = 0
    total_seen = 0
    folders_scanned = 0
    formats_count: Dict[str, int] = {}
    queue: List[Tuple[str, str, int]] = [(folder_id or "root", folder_name or "OneDrive", 0)]
    visited = set()

    while queue:
        cur_fid, cur_fname, depth = queue.pop(0)
        if cur_fid in visited:
            continue
        visited.add(cur_fid)
        folders_scanned += 1

        if not cur_fid or cur_fid == "root":
            next_url = "https://graph.microsoft.com/v1.0/me/drive/root/children?$top=200"
        elif cur_fid.startswith("/"):
            clean = urllib.parse.quote(cur_fid.strip("/"))
            next_url = f"https://graph.microsoft.com/v1.0/me/drive/root:/{clean}:/children?$top=200"
        else:
            next_url = f"https://graph.microsoft.com/v1.0/me/drive/items/{urllib.parse.quote(cur_fid)}/children?$top=200"

        while next_url:
            data = _onedrive_api_get_json(db, next_url, override_token=access_token)
            items = data.get("value", [])
            total_seen += len(items)
            for it in items:
                fid = it["id"]
                name = it.get("name", "")
                if "folder" in it:
                    if recursive and depth < max_depth:
                        queue.append((fid, name, depth + 1))
                    continue
                if "file" not in it:
                    continue
                mime = (it.get("file") or {}).get("mimeType", "")
                mtype, fmt = _classify_cloud_file(name, mime)
                if not mtype:
                    continue
                size = int(it.get("size") or 0)
                stem = os.path.splitext(name)[0]
                db.upsert_media(
                    {
                        "source": "onedrive",
                        "file_path": f"onedrive://{fid}",
                        "file_name": name,
                        "media_type": mtype,
                        "format": fmt,
                        "title": stem,
                        "artist": artist_fallback,
                        "album": cur_fname or "OneDrive",
                        "genre": "Cloud Stream",
                        "file_size": size,
                        "is_dsd": fmt in ("DSF", "DFF"),
                        "is_hires": fmt in ("DSF", "DFF", "FLAC", "WAV"),
                        "cloud_file_id": fid,
                    }
                )
                added += 1
                formats_count[fmt] = formats_count.get(fmt, 0) + 1
            next_url = data.get("@odata.nextLink", "")

    return {
        "provider": "onedrive",
        "scanned": added,
        "folders_scanned": folders_scanned,
        "total_in_folder": total_seen,
        "formats": formats_count,
    }


def open_cloud_stream(
    db: AureliaDB, provider: str, cloud_file_id: str, range_header: Optional[str] = None
):
    if provider == "gdrive":
        token, api_key = ensure_google_access_token(db)

        def open_gd(tok: str, key: str):
            url = f"https://www.googleapis.com/drive/v3/files/{urllib.parse.quote(cloud_file_id)}?alt=media"
            if key and not tok:
                url += f"&key={urllib.parse.quote(key)}"
            req = urllib.request.Request(url)
            if tok:
                req.add_header("Authorization", f"Bearer {tok}")
            if range_header:
                req.add_header("Range", range_header)
            return urllib.request.urlopen(req, timeout=30)

        try:
            return open_gd(token, api_key)
        except urllib.error.HTTPError as e:
            if e.code == 401:
                token, api_key = ensure_google_access_token(db, force_refresh=True)
                return open_gd(token, api_key)
            raise

    elif provider == "onedrive":
        token = ensure_onedrive_access_token(db)

        def open_od(tok: str):
            url = f"https://graph.microsoft.com/v1.0/me/drive/items/{urllib.parse.quote(cloud_file_id)}/content"
            req = urllib.request.Request(url)
            if tok:
                req.add_header("Authorization", f"Bearer {tok}")
            if range_header:
                req.add_header("Range", range_header)
            return urllib.request.urlopen(req, timeout=30)

        try:
            return open_od(token)
        except urllib.error.HTTPError as e:
            if e.code == 401:
                token = ensure_onedrive_access_token(db, force_refresh=True)
                return open_od(token)
            raise

    raise ValueError(f"Unsupported provider: {provider}")
