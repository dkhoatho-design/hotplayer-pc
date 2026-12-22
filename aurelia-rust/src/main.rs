//! AURELIA Hi-Fi Music & Media Center — Native Rust Edition (v3.0.0-rust)
//! Zero Python, zero runtime DLLs: pure Rust `axum` + `tokio` + Windows `winsqlite3.dll` + `lofty` + CoreAudio/mpv IPC.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod decoder;
mod drive_stream;
mod media_engine;
mod scanner;
mod services;
mod sqlite_ffi;
mod tray;

use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use db::{val_f64, val_i64, val_str, AureliaDb};
use media_engine::MediaEngine;
use rust_embed::RustEmbed;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::net::SocketAddr;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;

const APP_VERSION: &str = "3.8.0";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const PRELOAD_MAX_TOTAL_BYTES: usize = 256 * 1024 * 1024; // 256 MiB max RAM buffer on PC
const PRELOAD_MAX_FULL_FILE: u64 = 128 * 1024 * 1024;     // Read entire track into RAM up to 128 MiB
const PRELOAD_HEAD_BYTES: usize = 8 * 1024 * 1024;        // Pre-buffer first 8 MiB for >128 MiB / DSD tracks

#[derive(RustEmbed)]
#[folder = "../web/"]
struct EmbeddedWeb;

#[derive(Clone, Default)]
struct BgSyncState {
    running: bool,
    current_folder: String,
    new_tracks_added: usize,
    new_folders_found: usize,
    finished_at: f64,
    message: String,
}

impl BgSyncState {
    fn to_json(&self) -> Value {
        json!({
            "running": self.running,
            "current_folder": self.current_folder,
            "new_tracks_added": self.new_tracks_added,
            "new_folders_found": self.new_folders_found,
            "finished_at": self.finished_at,
            "message": self.message,
        })
    }
}

#[derive(Clone)]
struct PreloadEntry {
    media_id: i64,
    mime: &'static str,
    total_len: u64,
    full: bool,
    bytes: Arc<Vec<u8>>,
    last_used: u64,
}

#[derive(Default)]
struct PreloadCache {
    entries: Vec<PreloadEntry>,
    in_flight: HashSet<i64>,
    tick: u64,
}

impl PreloadCache {
    fn total_bytes(&self) -> usize {
        self.entries.iter().map(|e| e.bytes.len()).sum()
    }

    fn contains(&self, id: i64) -> bool {
        self.entries.iter().any(|e| e.media_id == id)
    }

    fn get_and_touch(&mut self, id: i64) -> Option<PreloadEntry> {
        self.tick = self.tick.saturating_add(1);
        let t = self.tick;
        for e in &mut self.entries {
            if e.media_id == id {
                e.last_used = t;
                return Some(e.clone());
            }
        }
        None
    }

    fn insert(&mut self, mut entry: PreloadEntry) {
        self.entries.retain(|e| e.media_id != entry.media_id);
        self.tick = self.tick.saturating_add(1);
        entry.last_used = self.tick;
        self.entries.push(entry);
        // Evict least-recently-used entries until within 256 MiB & max 4 tracks
        while self.entries.len() > 4 || (self.entries.len() > 1 && self.total_bytes() > PRELOAD_MAX_TOTAL_BYTES) {
            if let Some((min_idx, _)) = self
                .entries
                .iter()
                .enumerate()
                .min_by_key(|(_, e)| e.last_used)
            {
                self.entries.remove(min_idx);
            } else {
                break;
            }
        }
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.in_flight.clear();
    }

    fn to_status_json(&self) -> Value {
        let ids: Vec<i64> = self.entries.iter().map(|e| e.media_id).collect();
        json!({
            "ok": true,
            "count": self.entries.len(),
            "total_bytes": self.total_bytes(),
            "max_bytes": PRELOAD_MAX_TOTAL_BYTES,
            "media_ids": ids,
            "in_flight": self.in_flight.len(),
        })
    }
}

#[derive(Clone)]
struct AppState {
    db: Arc<AureliaDb>,
    engine: MediaEngine,
    art_dir: PathBuf,
    web_override: Option<PathBuf>,
    bg_sync: Arc<Mutex<BgSyncState>>,
    preload_cache: Arc<Mutex<PreloadCache>>,
    drive_streams: Arc<drive_stream::DriveStreamManager>,
    port: u16,
}

fn resolve_app_dirs() -> (PathBuf, PathBuf, PathBuf, Option<PathBuf>) {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    // Reuse existing `data/aurelia.db` whether launched from `dist\` or project root!
    let data_dir = if exe_dir.join("data").join("aurelia.db").is_file() {
        exe_dir.join("data")
    } else if exe_dir.parent().map(|p| p.join("dist").join("data").join("aurelia.db").is_file()).unwrap_or(false) {
        exe_dir.parent().unwrap().join("dist").join("data")
    } else if exe_dir.parent().map(|p| p.join("data").join("aurelia.db").is_file()).unwrap_or(false) {
        exe_dir.parent().unwrap().join("data")
    } else {
        exe_dir.join("data")
    };

    let _ = std::fs::create_dir_all(&data_dir);
    let art_dir = data_dir.join("artwork");
    let _ = std::fs::create_dir_all(&art_dir);

    let root_dir = if exe_dir.join("engines").is_dir() {
        exe_dir.clone()
    } else if exe_dir.parent().map(|p| p.join("engines").is_dir()).unwrap_or(false) {
        exe_dir.parent().unwrap().to_path_buf()
    } else {
        exe_dir.clone()
    };

    let web_override = if exe_dir.join("web").join("index.html").is_file() {
        Some(exe_dir.join("web"))
    } else {
        None
    };

    (root_dir, data_dir, art_dir, web_override)
}

fn start_bg_sync_task(st: AppState, only_folder_id: Option<i64>) {
    {
        let mut g = st.bg_sync.lock().unwrap();
        if g.running {
            return;
        }
        g.running = true;
        g.new_tracks_added = 0;
        g.new_folders_found = 0;
        g.message = "Đang đồng bộ thư viện nhạc mặc định...".into();
    }
    std::thread::spawn(move || {
        let folders = st.db.list_scan_folders();
        let mut total_added = 0usize;
        let mut synced_folders = 0usize;
        for f in folders {
            let fid = f.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            if let Some(target_id) = only_folder_id {
                if fid != target_id {
                    continue;
                }
            } else {
                let auto_sync = f.get("auto_sync").and_then(|v| v.as_bool()).unwrap_or(true);
                if !auto_sync {
                    continue;
                }
            }
            let fpath = f.get("folder_path").and_then(|v| v.as_str()).unwrap_or("");
            let inc_sub = f.get("include_subfolders").and_then(|v| v.as_bool()).unwrap_or(true);
            let p = Path::new(fpath);
            if !p.is_dir() {
                continue;
            }
            {
                let mut g = st.bg_sync.lock().unwrap();
                g.current_folder = fpath.to_string();
            }
            let (_, added) = scanner::scan_directory_sync(&st.db, p, &st.art_dir, "local", inc_sub, true);
            if added > 0 {
                total_added += added;
                synced_folders += 1;
            }
        }
        let mut g = st.bg_sync.lock().unwrap();
        g.running = false;
        g.current_folder.clear();
        g.new_tracks_added = total_added;
        g.new_folders_found = synced_folders;
        g.finished_at = db::now_ts();
        g.message = if total_added > 0 {
            format!("Đã tự động bổ sung {total_added} bài mới.")
        } else {
            "Thư viện đã cập nhật đầy đủ.".into()
        };
    });
}

// ---------------- HTTP Handlers ----------------

async fn api_health() -> Json<Value> {
    Json(json!({
        "ok": true,
        "app": "HotPlayer",
        "runtime": "rust",
        "version": APP_VERSION,
    }))
}

async fn api_window_state() -> Json<Value> {
    Json(json!({ "mini": tray::is_mini_mode() }))
}

async fn api_window_restore() -> Json<Value> {
    tray::restore_or_open_window();
    Json(json!({ "ok": true, "mini": false }))
}

async fn api_window_hide_tray() -> Json<Value> {
    tray::hide_to_tray_now();
    Json(json!({ "ok": true }))
}

async fn api_window_begin_drag() -> Json<Value> {
    tray::begin_window_drag();
    Json(json!({ "ok": true }))
}

async fn api_shutdown() -> Json<Value> {
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(80));
        tray::request_clean_exit();
    });
    Json(json!({ "ok": true }))
}

async fn api_bootstrap(State(st): State<AppState>) -> Json<Value> {
    let bg = st.bg_sync.lock().unwrap().to_json();
    Json(json!({
        "version": APP_VERSION,
        "runtime": "rust",
        "stats": st.db.get_stats(),
        "settings": st.db.get_settings(),
        "engine": st.engine.engine_status(),
        "folders": st.db.list_scan_folders(),
        "playlists": st.db.list_playlists(),
        "cloud": st.db.get_cloud_configs(),
        "detected_cloud_dirs": {},
        "bg_sync": bg,
    }))
}

async fn api_list_media(State(st): State<AppState>, Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let mt = q.get("type").map(|s| s.as_str());
    let src = q.get("source").map(|s| s.as_str());
    let search = q.get("search").map(|s| s.as_str());
    let album = q.get("album").map(|s| s.as_str());
    let artist = q.get("artist").map(|s| s.as_str());
    let genre = q.get("genre").map(|s| s.as_str());
    let folder = q.get("folder").map(|s| s.as_str());
    let fav = q.get("favorite").map(|s| s == "1" || s == "true").unwrap_or(false);
    let smart = q.get("smart").map(|s| s.as_str());
    let sort = q.get("sort").map(|s| s.as_str()).unwrap_or("added_desc");
    let limit = q.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(500).clamp(1, 5000);
    let offset = q.get("offset").and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);

    let (items, total) = st.db.list_media(mt, src, search, album, artist, genre, folder, fav, smart, sort, limit, offset);
    Json(json!({ "items": items, "total": total }))
}

async fn api_toggle_favorite(State(st): State<AppState>, AxumPath(id): AxumPath<i64>) -> impl IntoResponse {
    match st.db.toggle_favorite(id) {
        Some(item) => (StatusCode::OK, Json(json!({ "item": item }))),
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "Track not found" }))),
    }
}

async fn api_record_play(
    State(st): State<AppState>,
    AxumPath(id): AxumPath<i64>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let dur = body.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let db = st.db.clone();
    std::thread::spawn(move || db.record_play(id, dur));
    Json(json!({ "ok": true }))
}

async fn api_delete_media(State(st): State<AppState>, AxumPath(id): AxumPath<i64>) -> Json<Value> {
    st.db.delete_media(id);
    Json(json!({ "ok": true, "stats": st.db.get_stats() }))
}

async fn api_albums(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "albums": st.db.get_albums(&st.art_dir) }))
}

async fn api_folders(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "folders": st.db.get_folders(&st.art_dir) }))
}

async fn api_artists(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "artists": st.db.get_artists(&st.art_dir) }))
}

async fn api_folder_thumb(State(st): State<AppState>, Query(q): Query<HashMap<String, String>>) -> Response {
    let req_dir = q.get("path").map(|s| s.trim().trim_end_matches(&['\\', '/'][..])).unwrap_or("");
    let front_only = q.get("front_only").map(|s| s == "1" || s == "true").unwrap_or(false);
    if req_dir.is_empty() {
        return StatusCode::NOT_FOUND.into_response();
    }
    // Instant disk-cache fast-path for front_<md5>.* so Artists/Albums avoid slow network-drive read_dir
    let md = format!("{:x}", md5::compute(req_dir.to_lowercase().as_bytes()));
    for ext in ["jpg", "jpeg", "png", "webp"] {
        let cand = st.art_dir.join(format!("front_{}.{ext}", &md[..16]));
        if cand.is_file() {
            return serve_static_file(&cand);
        }
    }
    let dir = Path::new(req_dir);
    if !dir.is_dir() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (cached, is_front) = scanner::cache_folder_artwork(dir, &st.art_dir);
    if cached.is_empty() || (front_only && !is_front) {
        return StatusCode::NOT_FOUND.into_response();
    }
    serve_static_file(&st.art_dir.join(cached))
}

async fn api_playlists(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "playlists": st.db.list_playlists() }))
}

async fn api_create_playlist(State(st): State<AppState>, Json(body): Json<Value>) -> impl IntoResponse {
    let name = body.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    if name.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Tên playlist không được trống" })));
    }
    let desc = body.get("description").and_then(|v| v.as_str()).unwrap_or("");
    let color = body.get("cover_color").and_then(|v| v.as_str()).unwrap_or("#e2b76e");
    let pl = st.db.create_playlist(name, desc, color);
    (StatusCode::OK, Json(json!({ "playlist": pl })))
}

async fn api_delete_playlist(State(st): State<AppState>, AxumPath(id): AxumPath<i64>) -> Json<Value> {
    st.db.delete_playlist(id);
    Json(json!({ "ok": true }))
}

async fn api_playlist_tracks(State(st): State<AppState>, AxumPath(id): AxumPath<i64>) -> Json<Value> {
    Json(json!({ "items": st.db.get_playlist_tracks(id) }))
}

async fn api_playlist_add_item(
    State(st): State<AppState>,
    AxumPath(pid): AxumPath<i64>,
    Json(body): Json<Value>,
) -> Json<Value> {
    if let Some(mid) = body.get("media_id").and_then(|v| v.as_i64()) {
        st.db.add_to_playlist(pid, mid);
    }
    Json(json!({ "ok": true }))
}

async fn api_playlist_remove_item(
    State(st): State<AppState>,
    AxumPath((pid, mid)): AxumPath<(i64, i64)>,
) -> Json<Value> {
    st.db.remove_from_playlist(pid, mid);
    Json(json!({ "ok": true }))
}

// ---------------- Lyrics & Artist Bio ----------------

fn read_embedded_lyrics(file_path: &Path) -> Option<String> {
    use lofty::prelude::{ItemKey, TaggedFileExt};
    use lofty::probe::Probe;

    if !file_path.is_file() {
        return None;
    }
    let tagged = Probe::open(file_path).ok()?.read().ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    for key in [ItemKey::Lyrics, ItemKey::Unknown("UNSYNCEDLYRICS".into()), ItemKey::Unknown("LYRICS".into())] {
        if let Some(s) = tag.get_string(&key) {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

fn embed_lyrics_into_audio(file_path: &Path, lyrics_text: &str) -> Result<(), String> {
    use lofty::config::WriteOptions;
    use lofty::file::AudioFile;
    use lofty::prelude::{ItemKey, TaggedFileExt};
    use lofty::probe::Probe;

    if !file_path.is_file() {
        return Err("File không tồn tại".to_string());
    }
    let mut tagged = Probe::open(file_path)
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| e.to_string())?;
    let tag_type = tagged.primary_tag_type();
    if tagged.tag_mut(tag_type).is_none() {
        tagged.insert_tag(lofty::tag::Tag::new(tag_type));
    }
    if let Some(tag) = tagged.tag_mut(tag_type) {
        if lyrics_text.trim().is_empty() {
            tag.remove_key(&ItemKey::Lyrics);
        } else {
            tag.insert_text(ItemKey::Lyrics, lyrics_text.to_string());
        }
    }
    tagged
        .save_to_path(file_path, WriteOptions::default())
        .map_err(|e| e.to_string())?;
    Ok(())
}

async fn api_get_lyrics(State(st): State<AppState>, AxumPath(id): AxumPath<i64>) -> Json<Value> {
    if let Some(saved) = st.db.get_lyrics(id) {
        let txt = saved.get("lyrics_text").and_then(|v| v.as_str()).unwrap_or("");
        if !txt.trim().is_empty() {
            return Json(json!({
                "media_id": id,
                "lyrics": txt,
                "source": saved.get("source").and_then(|v| v.as_str()).unwrap_or("user"),
            }));
        }
    }
    if let Some(item) = st.db.get_media(id) {
        if let Some(obj) = item.as_object() {
            let fp = val_str(obj, "file_path");
            let cp = val_str(obj, "container_path");
            if let Some((txt, src)) = services::read_sidecar_lyrics(&fp, &cp) {
                return Json(json!({ "media_id": id, "lyrics": txt, "source": src }));
            }
            if !fp.is_empty() {
                if let Some(emb) = read_embedded_lyrics(Path::new(&fp)) {
                    return Json(json!({ "media_id": id, "lyrics": emb, "source": "metadata" }));
                }
            }
        }
    }
    Json(json!({ "media_id": id, "lyrics": "", "source": "none" }))
}

async fn api_save_lyrics(
    State(st): State<AppState>,
    AxumPath(id): AxumPath<i64>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let txt = body.get("lyrics").and_then(|v| v.as_str()).unwrap_or("");
    let src = body.get("source").and_then(|v| v.as_str()).unwrap_or("user");
    let embed = body.get("embed").and_then(|v| v.as_bool()).unwrap_or(true);
    let mut res = st.db.save_lyrics(id, txt, src);
    let mut embedded = false;
    let mut embed_error = String::new();
    if embed {
        if let Some(item) = st.db.get_media(id) {
            if let Some(fp) = item.get("file_path").and_then(|v| v.as_str()) {
                match embed_lyrics_into_audio(Path::new(fp), txt) {
                    Ok(()) => embedded = true,
                    Err(e) => embed_error = e,
                }
            }
        }
    }
    if let Value::Object(ref mut m) = res {
        m.insert("embedded".to_string(), Value::Bool(embedded));
        if !embed_error.is_empty() {
            m.insert("embed_error".to_string(), Value::String(embed_error));
        }
    }
    Json(res)
}

async fn api_search_lyrics(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let query = q.get("q").map(|s| s.as_str()).unwrap_or("");
    let title = q.get("title").map(|s| s.as_str()).unwrap_or("");
    let artist = q.get("artist").map(|s| s.as_str()).unwrap_or("");
    let results = services::search_lyrics_online(query, title, artist).await;
    Json(json!({ "results": results }))
}

async fn api_get_artist_bio(State(st): State<AppState>, Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let artist = q.get("artist").map(|s| s.trim()).unwrap_or("");
    let refresh = q.get("refresh").map(|s| s == "1" || s == "true").unwrap_or(false);
    if artist.is_empty() {
        return Json(json!({ "artist_name": "", "summary": "", "source": "none" }));
    }
    let stats = st.db.get_artist_library_stats(artist);

    if !refresh {
        if let Some(mut cached) = st.db.get_artist_bio(artist) {
            let has_sum = !cached.get("summary").and_then(|v| v.as_str()).unwrap_or("").trim().is_empty();
            let has_imgs = cached.get("images").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
            if has_sum || has_imgs {
                cached["library_stats"] = stats;
                return Json(cached);
            }
        }
    }

    let settings = st.db.get_settings();
    let fanart_key = settings.get("fanart_api_key").and_then(|v| v.as_str()).unwrap_or("").to_string();

    if let Some(mut online) = services::fetch_artist_bio_online(artist, &fanart_key).await {
        let aname = online.get("artist_name").and_then(|v| v.as_str()).unwrap_or(artist).to_string();
        let summary = online.get("summary").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let desc = online.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let thumb = online.get("thumbnail").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let wurl = online.get("wiki_url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let src = online.get("source").and_then(|v| v.as_str()).unwrap_or("MusicBrainz").to_string();
        let profile_json = serde_json::to_string(&online).unwrap_or_default();
        let saved = st.db.save_artist_profile(artist, &summary, &desc, &thumb, &wurl, &src, &profile_json);
        online["artist_name"] = Value::String(aname);
        online["updated_at"] = saved.get("updated_at").cloned().unwrap_or(json!(0));
        online["library_stats"] = stats;
        return Json(online);
    }

    Json(json!({
        "artist_name": artist,
        "summary": "",
        "description": "",
        "thumbnail": "",
        "backdrop": "",
        "images": [],
        "sources": [],
        "wiki_url": "",
        "source": "none",
        "library_stats": stats,
    }))
}

fn decode_base64_simple(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b' ' | b'\r' | b'\n' | b'\t' => continue,
            _ => return None,
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

fn parse_data_uri_image(data_uri: &str) -> Option<(Vec<u8>, &'static str, &'static str)> {
    let s = data_uri.trim();
    if !s.starts_with("data:image/") {
        return None;
    }
    let (meta, b64) = s.split_once(",")?;
    if !meta.contains(";base64") {
        return None;
    }
    let low = meta.to_lowercase();
    let (ext, mime) = if low.contains("png") {
        ("png", "image/png")
    } else if low.contains("webp") {
        ("webp", "image/webp")
    } else {
        ("jpg", "image/jpeg")
    };
    let bytes = decode_base64_simple(b64)?;
    if bytes.len() < 32 {
        return None;
    }
    Some((bytes, ext, mime))
}

fn embed_artist_picture_into_audio(file_path: &Path, img_bytes: &[u8], mime_str: &str) -> Result<(), String> {
    use lofty::config::WriteOptions;
    use lofty::file::AudioFile;
    use lofty::picture::{MimeType, Picture, PictureType};
    use lofty::prelude::TaggedFileExt;
    use lofty::probe::Probe;

    if !file_path.is_file() {
        return Err("File không tồn tại".to_string());
    }
    let mut tagged = Probe::open(file_path)
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| e.to_string())?;

    let mime = match mime_str {
        "image/png" => MimeType::Png,
        "image/webp" => MimeType::Unknown("image/webp".to_string()),
        _ => MimeType::Jpeg,
    };

    let pic = Picture::new_unchecked(
        PictureType::Artist,
        Some(mime),
        Some("Artist".to_string()),
        img_bytes.to_vec(),
    );

    let tag_type = tagged.primary_tag_type();
    if tagged.tag_mut(tag_type).is_none() {
        tagged.insert_tag(lofty::tag::Tag::new(tag_type));
    }
    if let Some(tag) = tagged.tag_mut(tag_type) {
        // Replace existing Artist portrait picture while preserving CoverFront!
        let mut keep = Vec::new();
        for existing in tag.pictures() {
            if existing.pic_type() != PictureType::Artist {
                keep.push(existing.clone());
            }
        }
        keep.push(pic);
        while !tag.pictures().is_empty() {
            tag.remove_picture(0);
        }
        for p in keep {
            tag.push_picture(p);
        }
    }
    tagged
        .save_to_path(file_path, WriteOptions::default())
        .map_err(|e| e.to_string())?;
    Ok(())
}

async fn api_artist_embed_image(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let artist = body.get("artist").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let media_id = body.get("media_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let scope = body.get("scope").and_then(|v| v.as_str()).unwrap_or("track").to_string();
    let embed = body.get("embed").and_then(|v| v.as_bool()).unwrap_or(true);
    let image_data = body.get("image_data").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();

    if artist.is_empty() && media_id <= 0 {
        return Json(json!({ "ok": false, "error": "Thiếu tên ca sĩ hoặc bài hát." }));
    }

    // 1. Decode image bytes from pasted data URI, existing /art/... file, or HTTP URL
    let (img_bytes, ext, mime_str): (Vec<u8>, String, String) = if let Some((b, e, m)) = parse_data_uri_image(&image_data) {
        (b, e.to_string(), m.to_string())
    } else if image_data.starts_with("/art/") {
        let name = image_data.trim_start_matches("/art/");
        let p = st.art_dir.join(name);
        match std::fs::read(&p) {
            Ok(b) => {
                let e = Path::new(name).extension().and_then(|x| x.to_str()).unwrap_or("jpg").to_lowercase();
                let m = if e == "png" { "image/png" } else if e == "webp" { "image/webp" } else { "image/jpeg" };
                (b, e, m.to_string())
            }
            Err(_) => return Json(json!({ "ok": false, "error": "Không đọc được file ảnh đã lưu." })),
        }
    } else if image_data.starts_with("http://") || image_data.starts_with("https://") {
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build().unwrap_or_else(|_| reqwest::Client::new());
        match client.get(&image_data).send().await {
            Ok(resp) => {
                let ct = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("image/jpeg").to_lowercase();
                let (e, m) = if ct.contains("png") { ("png", "image/png") } else if ct.contains("webp") { ("webp", "image/webp") } else { ("jpg", "image/jpeg") };
                match resp.bytes().await {
                    Ok(b) if b.len() >= 32 => (b.to_vec(), e.to_string(), m.to_string()),
                    _ => return Json(json!({ "ok": false, "error": "Không tải được dữ liệu ảnh." })),
                }
            }
            Err(e) => return Json(json!({ "ok": false, "error": format!("Lỗi tải ảnh: {e}") })),
        }
    } else {
        return Json(json!({ "ok": false, "error": "Dữ liệu ảnh không hợp lệ." }));
    };

    // 2. Save pasted/chosen image to local data/art cache for permanent offline display
    let digest = format!("{:x}", md5::compute(&img_bytes));
    let fname = format!("artist_{}.{}", &digest[..16], ext);
    let dest = st.art_dir.join(&fname);
    let _ = std::fs::create_dir_all(&st.art_dir);
    if let Err(e) = std::fs::write(&dest, &img_bytes) {
        return Json(json!({ "ok": false, "error": format!("Không lưu được ảnh: {e}") }));
    }
    let image_url = format!("/art/{fname}");

    // 3. Persist as artist portrait in SQLite artist_bios
    let mut saved_bio = json!({});
    if !artist.is_empty() {
        let mut merged = st.db.get_artist_bio(&artist).unwrap_or_else(|| json!({}));
        if let Value::Object(ref mut m) = merged {
            m.insert("artist_name".to_string(), Value::String(artist.clone()));
            m.insert("thumbnail".to_string(), Value::String(image_url.clone()));
            let mut imgs = m.get("images").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            if !imgs.iter().any(|x| x.get("url").and_then(|u| u.as_str()) == Some(image_url.as_str())) {
                imgs.insert(0, json!({
                    "url": image_url,
                    "kind": "portrait",
                    "source": "Người dùng dán",
                    "license": "Cá nhân",
                    "attribution": "User Pasted",
                }));
            }
            m.insert("images".to_string(), Value::Array(imgs));
        }
        let summary = merged.get("summary").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let desc = merged.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let wurl = merged.get("wiki_url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let src = merged.get("source").and_then(|v| v.as_str()).unwrap_or("user").to_string();
        let pjson = serde_json::to_string(&merged).unwrap_or_default();
        saved_bio = st.db.save_artist_profile(&artist, &summary, &desc, &image_url, &wurl, &src, &pjson);
        saved_bio["library_stats"] = st.db.get_artist_library_stats(&artist);
    }

    // 4. Optionally embed directly into audio file metadata using `lofty`
    let mut updated = 0usize;
    let mut failed = 0usize;
    let mut last_err = String::new();
    if embed {
        let mut target_paths: Vec<String> = Vec::new();
        if scope == "artist" && !artist.is_empty() {
            let (rows, _) = st.db.list_media(Some("audio"), None, None, None, Some(&artist), None, None, false, None, "title", 500, 0);
            for r in rows {
                if let Some(fp) = r.get("file_path").and_then(|v| v.as_str()) {
                    if !fp.is_empty() && !target_paths.contains(&fp.to_string()) {
                        target_paths.push(fp.to_string());
                    }
                }
            }
        } else if media_id > 0 {
            if let Some(item) = st.db.get_media(media_id) {
                if let Some(fp) = item.get("file_path").and_then(|v| v.as_str()) {
                    target_paths.push(fp.to_string());
                }
            }
        }

        for fp in target_paths {
            let p = Path::new(&fp);
            match embed_artist_picture_into_audio(p, &img_bytes, &mime_str) {
                Ok(()) => updated += 1,
                Err(e) => {
                    failed += 1;
                    last_err = e;
                }
            }
        }
    }

    Json(json!({
        "ok": true,
        "image_url": image_url,
        "embedded": embed,
        "updated": updated,
        "failed": failed,
        "error": if updated == 0 && failed > 0 { last_err } else { String::new() },
        "profile": saved_bio,
    }))
}

fn encode_base64_simple(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = if chunk.len() > 1 { chunk[1] as usize } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as usize } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) & 63] as char);
        out.push(TABLE[(n >> 12) & 63] as char);
        if chunk.len() > 1 { out.push(TABLE[(n >> 6) & 63] as char); } else { out.push('='); }
        if chunk.len() > 2 { out.push(TABLE[n & 63] as char); } else { out.push('='); }
    }
    out
}

async fn api_shared_pack_export(State(st): State<AppState>) -> Json<Value> {
    let bios = st.db.export_all_artist_bios();
    let lyrics = st.db.export_all_lyrics_with_meta();
    let mut artist_images = serde_json::Map::new();

    for b in &bios {
        for key in ["thumbnail", "backdrop"] {
            if let Some(u) = b.get(key).and_then(|v| v.as_str()) {
                if u.starts_with("/art/") {
                    let fname = u.trim_start_matches("/art/");
                    if !artist_images.contains_key(fname) {
                        let p = st.art_dir.join(fname);
                        if let Ok(bytes) = std::fs::read(&p) {
                            if bytes.len() <= 6 * 1024 * 1024 {
                                let ext = Path::new(fname).extension().and_then(|e| e.to_str()).unwrap_or("jpg").to_lowercase();
                                let mime = if ext == "png" { "image/png" } else if ext == "webp" { "image/webp" } else { "image/jpeg" };
                                let uri = format!("data:{mime};base64,{}", encode_base64_simple(&bytes));
                                artist_images.insert(fname.to_string(), Value::String(uri));
                            }
                        }
                    }
                }
            }
        }
    }

    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    Json(json!({
        "format": "hotplayer-shared-pack",
        "version": 1,
        "exported_at": ts,
        "artist_bios_count": bios.len(),
        "artist_images_count": artist_images.len(),
        "lyrics_count": lyrics.len(),
        "artist_bios": bios,
        "artist_images": artist_images,
        "lyrics": lyrics,
    }))
}

async fn api_shared_pack_import(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let mut imgs_ok = 0usize;
    let mut bios_ok = 0usize;
    let mut lyr_ok = 0usize;
    let mut lyr_embedded = 0usize;
    let embed_lyrics = body.get("embed_lyrics").and_then(|v| v.as_bool()).unwrap_or(false);

    // 1. Restore bundled artist images to local data/art directory
    let _ = std::fs::create_dir_all(&st.art_dir);
    if let Some(imgs) = body.get("artist_images").and_then(|v| v.as_object()) {
        for (fname, val) in imgs {
            let safe_name = Path::new(fname).file_name().and_then(|n| n.to_str()).unwrap_or("");
            if safe_name.is_empty() { continue; }
            if let Some(uri) = val.as_str() {
                if let Some((bytes, _ext, _mime)) = parse_data_uri_image(uri) {
                    if std::fs::write(st.art_dir.join(safe_name), &bytes).is_ok() {
                        imgs_ok += 1;
                    }
                }
            }
        }
    }

    // 2. Restore artist profiles & bios
    if let Some(bios) = body.get("artist_bios").and_then(|v| v.as_array()) {
        for b in bios {
            let aname = b.get("artist_name").and_then(|v| v.as_str()).unwrap_or("").trim();
            if aname.is_empty() { continue; }
            let summary = b.get("summary").and_then(|v| v.as_str()).unwrap_or("");
            let desc = b.get("description").and_then(|v| v.as_str()).unwrap_or("");
            let thumb = b.get("thumbnail").and_then(|v| v.as_str()).unwrap_or("");
            let wurl = b.get("wiki_url").and_then(|v| v.as_str()).unwrap_or("");
            let src = b.get("source").and_then(|v| v.as_str()).unwrap_or("shared");
            let pjson = b.get("profile_json").and_then(|v| v.as_str()).unwrap_or("");
            st.db.save_artist_profile(aname, summary, desc, thumb, wurl, src, pjson);
            bios_ok += 1;
        }
    }

    // 3. Match & restore lyrics by (title + artist) or file_name
    if let Some(lyrs) = body.get("lyrics").and_then(|v| v.as_array()) {
        for l in lyrs {
            let text = l.get("lyrics_text").or_else(|| l.get("lyrics")).and_then(|v| v.as_str()).unwrap_or("");
            if text.trim().is_empty() { continue; }
            let src = l.get("source").and_then(|v| v.as_str()).unwrap_or("shared");
            let fn_ = l.get("file_name").and_then(|v| v.as_str()).unwrap_or("");
            let title = l.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let artist = l.get("artist").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(mid) = st.db.find_media_id_for_lyrics(fn_, title, artist) {
                st.db.save_lyrics(mid, text, src);
                lyr_ok += 1;
                if embed_lyrics {
                    if let Some(item) = st.db.get_media(mid) {
                        if let Some(fp) = item.get("file_path").and_then(|v| v.as_str()) {
                            if embed_lyrics_into_audio(Path::new(fp), text).is_ok() {
                                lyr_embedded += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    Json(json!({
        "ok": true,
        "artist_bios_imported": bios_ok,
        "artist_images_imported": imgs_ok,
        "lyrics_imported": lyr_ok,
        "lyrics_embedded": lyr_embedded,
    }))
}

async fn api_save_artist_bio(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let artist = body.get("artist").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let mut merged = st.db.get_artist_bio(&artist).unwrap_or_else(|| json!({}));
    if let Value::Object(ref mut m) = merged {
        if let Value::Object(ref b) = body {
            for (k, v) in b {
                if k != "artist" {
                    m.insert(k.clone(), v.clone());
                }
            }
        }
        m.insert("artist_name".to_string(), Value::String(artist.clone()));
    }
    let summary = merged.get("summary").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let desc = merged.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let thumb = merged.get("thumbnail").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let wurl = merged.get("wiki_url").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let src = body.get("source").and_then(|v| v.as_str()).unwrap_or("user").to_string();
    let profile_json = serde_json::to_string(&merged).unwrap_or_default();
    let mut saved = st.db.save_artist_profile(&artist, &summary, &desc, &thumb, &wurl, &src, &profile_json);
    saved["library_stats"] = st.db.get_artist_library_stats(&artist);
    Json(saved)
}

// ---------------- Audio Engine & mpv WASAPI ----------------

async fn api_engine_status(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "engine": st.engine.engine_status() }))
}

async fn api_engine_devices(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "devices": st.engine.list_audio_devices(), "engine": st.engine.engine_status() }))
}

async fn api_mpv_play(State(st): State<AppState>, Json(body): Json<Value>) -> impl IntoResponse {
    let media_id = body.get("media_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let Some(item_val) = st.db.get_media(media_id) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "Không tìm thấy bài hát." })));
    };
    let Some(item) = item_val.as_object() else {
        return (StatusCode::NOT_FOUND, Json(json!({ "ok": false, "error": "Dữ liệu bài hát không hợp lệ." })));
    };

    let fp = val_str(item, "file_path");
    let cp = val_str(item, "container_path");
    let bstart = val_i64(item, "byte_start");
    let bend = val_i64(item, "byte_end");
    let cue_start = val_f64(item, "cue_start");
    let dur = val_f64(item, "duration");

    let target_src = if bend > bstart && !cp.is_empty() {
        format!("http://127.0.0.1:{}/api/stream/{media_id}", st.port)
    } else if !cp.is_empty() && Path::new(&cp).is_file() {
        cp
    } else {
        fp
    };

    let exclusive = body.get("exclusive").and_then(|v| v.as_bool()).unwrap_or(true);
    let audio_dev = body.get("audio_device").and_then(|v| v.as_str()).unwrap_or("auto").to_string();
    let start_t = body.get("start_time").and_then(|v| v.as_f64()).unwrap_or(0.0) + if bend <= bstart { cue_start } else { 0.0 };
    let vol = body.get("volume").and_then(|v| v.as_f64()).unwrap_or(50.0);
    let muted = body.get("muted").and_then(|v| v.as_bool()).unwrap_or(false);

    let eng = st.engine.clone();
    let res = tokio::task::spawn_blocking(move || {
        eng.mpv_play(&target_src, Some(media_id), exclusive, &audio_dev, start_t, vol, muted, dur)
    })
    .await
    .unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }));

    let db = st.db.clone();
    std::thread::spawn(move || db.record_play(media_id, dur));

    let code = if res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        StatusCode::OK
    } else {
        StatusCode::BAD_REQUEST
    };
    (code, Json(res))
}

async fn api_mpv_control(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let act = body.get("action").and_then(|v| v.as_str()).unwrap_or("");
    let val = body.get("value").cloned();
    let eng = st.engine.clone();
    let act_owned = act.to_string();
    let res = tokio::task::spawn_blocking(move || eng.mpv_control(&act_owned, val.as_ref()))
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }));
    Json(res)
}

async fn api_mpv_status(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "state": st.engine.mpv_status() }))
}

async fn api_mpv_test(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let dev = body.get("audio_device").and_then(|v| v.as_str()).unwrap_or("auto");
    Json(st.engine.test_wasapi(dev))
}

// ---------------- Settings, Folders, Scan, Pickers ----------------

async fn api_update_settings(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let updated = if let Some(map) = body.as_object() {
        st.db.update_settings(map)
    } else {
        st.db.get_settings()
    };
    Json(json!({ "settings": updated }))
}

async fn api_get_default_folders(State(st): State<AppState>) -> Json<Value> {
    let bg = st.bg_sync.lock().unwrap().to_json();
    Json(json!({ "folders": st.db.list_scan_folders(), "sync": bg }))
}

async fn api_add_default_folder(State(st): State<AppState>, Json(body): Json<Value>) -> impl IntoResponse {
    let fpath = body.get("folder_path").and_then(|v| v.as_str()).unwrap_or("").trim();
    if fpath.is_empty() || !Path::new(fpath).is_dir() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Thư mục không tồn tại trên máy." })));
    }
    let label = body.get("label").and_then(|v| v.as_str()).unwrap_or("");
    let inc = body.get("include_subfolders").and_then(|v| v.as_bool()).unwrap_or(true);
    let auto_s = body.get("auto_sync").and_then(|v| v.as_bool()).unwrap_or(true);
    let scan_now = body.get("scan_now").and_then(|v| v.as_bool()).unwrap_or(true);
    let folder = st.db.add_scan_folder(fpath, label, inc, true, auto_s);
    if scan_now {
        start_bg_sync_task(st.clone(), folder.get("id").and_then(|v| v.as_i64()));
    }
    let bg = st.bg_sync.lock().unwrap().to_json();
    (StatusCode::OK, Json(json!({ "ok": true, "folder": folder, "folders": st.db.list_scan_folders(), "sync": bg })))
}

async fn api_update_default_folder(
    State(st): State<AppState>,
    AxumPath(id): AxumPath<i64>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let inc = body.get("include_subfolders").and_then(|v| v.as_bool());
    let au = body.get("auto_sync").and_then(|v| v.as_bool());
    let lbl = body.get("label").and_then(|v| v.as_str());
    st.db.update_scan_folder(id, inc, au, lbl);
    Json(json!({ "ok": true, "folders": st.db.list_scan_folders() }))
}

async fn api_delete_folder(State(st): State<AppState>, AxumPath(id): AxumPath<i64>) -> Json<Value> {
    st.db.delete_scan_folder(id);
    Json(json!({ "ok": true, "folders": st.db.list_scan_folders() }))
}

async fn api_sync_status(State(st): State<AppState>) -> Json<Value> {
    let bg = st.bg_sync.lock().unwrap().to_json();
    let running = bg.get("running").and_then(|v| v.as_bool()).unwrap_or(false);
    if !running {
        Json(json!({ "sync": bg, "stats": st.db.get_stats(), "folders": st.db.list_scan_folders() }))
    } else {
        Json(json!({ "sync": bg }))
    }
}

async fn api_sync_now(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let fid = body.get("folder_id").and_then(|v| v.as_i64());
    start_bg_sync_task(st.clone(), fid);
    let bg = st.bg_sync.lock().unwrap().to_json();
    Json(json!({ "ok": true, "sync": bg }))
}

async fn api_repair_metadata(State(st): State<AppState>) -> Json<Value> {
    let db = st.db.clone();
    let (checked, updated) = tokio::task::spawn_blocking(move || db.repair_bad_artists())
        .await
        .unwrap_or((0, 0));
    Json(json!({ "ok": true, "checked": checked, "updated": updated, "stats": st.db.get_stats() }))
}

async fn api_scan(State(st): State<AppState>, Json(body): Json<Value>) -> impl IntoResponse {
    let fpath = body.get("folder").or_else(|| body.get("path")).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if fpath.is_empty() || !Path::new(&fpath).is_dir() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Thư mục không hợp lệ." })));
    }
    let inc = body.get("include_subfolders").and_then(|v| v.as_bool()).unwrap_or(true);
    let source = body.get("source").and_then(|v| v.as_str()).unwrap_or("local").to_string();
    st.db.add_scan_folder(&fpath, "", inc, true, true);
    let db = st.db.clone();
    let art = st.art_dir.clone();
    let fclone = fpath.clone();
    let (scanned, added) = tokio::task::spawn_blocking(move || {
        scanner::scan_directory_sync(&db, Path::new(&fclone), &art, &source, inc, false)
    })
    .await
    .unwrap_or((0, 0));
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "folder": fpath,
            "scanned": scanned,
            "added": added,
            "stats": st.db.get_stats(),
            "folders": st.db.list_scan_folders(),
        })),
    )
}

async fn api_pick_folder(body: Option<Json<Value>>) -> Json<Value> {
    let initial_dir = body
        .and_then(|Json(v)| v.get("initial_dir").and_then(|x| x.as_str()).map(|s| s.to_string()))
        .unwrap_or_default();
    let picked = tokio::task::spawn_blocking(move || services::pick_folder_windows(&initial_dir))
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    let ok = !picked.trim().is_empty();
    Json(json!({
        "ok": ok,
        "folder": picked,
        "path": picked,
    }))
}

async fn api_pick_folders(body: Option<Json<Value>>) -> Json<Value> {
    let initial_dir = body
        .and_then(|Json(v)| v.get("initial_dir").and_then(|x| x.as_str()).map(|s| s.to_string()))
        .unwrap_or_default();
    let folders = tokio::task::spawn_blocking(move || services::pick_folders_windows(&initial_dir))
        .await
        .ok()
        .unwrap_or_default();
    let first = folders.first().cloned().unwrap_or_default();
    Json(json!({
        "ok": !folders.is_empty(),
        "folders": folders,
        "paths": folders,
        "folder": first,
        "path": first,
    }))
}

fn detect_cloud_roots(provider: &str) -> Vec<String> {
    let mut roots: Vec<String> = Vec::new();
    let mut push_if_exists = |p: String| {
        if !p.is_empty() && Path::new(&p).is_dir() && !roots.iter().any(|x| x.eq_ignore_ascii_case(&p)) {
            roots.push(p);
        }
    };
    if provider == "onedrive" {
        if let Ok(od) = std::env::var("OneDrive") {
            push_if_exists(od);
        }
        if let Ok(odc) = std::env::var("OneDriveConsumer") {
            push_if_exists(odc);
        }
        if let Ok(up) = std::env::var("USERPROFILE") {
            push_if_exists(format!("{up}\\OneDrive"));
        }
    } else {
        for letter in ['G', 'H', 'I', 'J', 'K', 'F', 'E', 'D'] {
            let my_drive = format!("{letter}:\\My Drive");
            if Path::new(&my_drive).is_dir() {
                push_if_exists(my_drive);
            }
            let shared = format!("{letter}:\\Shared drives");
            if Path::new(&shared).is_dir() {
                push_if_exists(shared);
            }
            let g_vn = format!("{letter}:\\Drive của tôi");
            if Path::new(&g_vn).is_dir() {
                push_if_exists(g_vn);
            }
        }
        if let Ok(up) = std::env::var("USERPROFILE") {
            push_if_exists(format!("{up}\\Google Drive"));
            push_if_exists(format!("{up}\\My Drive"));
        }
    }
    roots
}

async fn api_local_browse(
    State(st): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> Json<Value> {
    let provider = q.get("provider").map(|s| s.as_str()).unwrap_or("gdrive").to_string();
    let req_path = q.get("path").map(|s| s.trim().to_string()).unwrap_or_default();
    let roots = detect_cloud_roots(&provider);

    let chosen = if !req_path.is_empty() && Path::new(&req_path).is_dir() {
        req_path
    } else if let Some(first) = roots.first() {
        first.clone()
    } else {
        return Json(json!({
            "ok": false,
            "detected_roots": roots,
            "current_path": "",
            "parent_path": "",
            "current_thumb_url": "",
            "folders": [],
            "files": [],
        }));
    };

    let art_dir = st.art_dir.clone();
    let chosen_clone = chosen.clone();
    let result = tokio::task::spawn_blocking(move || {
        let dir = Path::new(&chosen_clone);
        let parent_path = dir
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .filter(|s| !s.is_empty() && s != &chosen_clone)
            .unwrap_or_default();

        let (cur_art, _cur_front) = scanner::cache_folder_artwork(dir, &art_dir);
        let current_thumb_url = if cur_art.is_empty() { String::new() } else { format!("/art/{cur_art}") };

        let mut folders: Vec<Value> = Vec::new();
        let mut files: Vec<Value> = Vec::new();

        if let Ok(entries) = std::fs::read_dir(dir) {
            for e in entries.flatten() {
                let p = e.path();
                let name = e.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || name.eq_ignore_ascii_case("desktop.ini") || name.eq_ignore_ascii_case("$RECYCLE.BIN") {
                    continue;
                }
                if p.is_dir() {
                    let (fa, is_front) = scanner::cache_folder_artwork(&p, &art_dir);
                    let thumb_url = if fa.is_empty() { String::new() } else { format!("/art/{fa}") };
                    folders.push(json!({
                        "name": name,
                        "path": p.to_string_lossy().to_string(),
                        "thumb_url": thumb_url,
                        "thumb_is_front": is_front,
                        "thumb_name": if is_front { "front.jpg" } else { "" },
                    }));
                } else if p.is_file() {
                    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
                    let is_audio = scanner::AUDIO_EXTS.contains(&ext.as_str());
                    let is_video = scanner::VIDEO_EXTS.contains(&ext.as_str());
                    if !is_audio && !is_video {
                        continue;
                    }
                    let size = e.metadata().map(|m| m.len() as i64).unwrap_or(0);
                    if size < db::MIN_MEDIA_FILE_SIZE {
                        continue;
                    }
                    let is_dsd = matches!(ext.as_str(), "dsf" | "dff" | "dsd");
                    files.push(json!({
                        "name": name,
                        "path": p.to_string_lossy().to_string(),
                        "format": ext.to_uppercase(),
                        "media_type": if is_video { "video" } else { "audio" },
                        "file_size": size,
                        "is_dsd": is_dsd,
                    }));
                }
            }
        }
        folders.sort_by(|a, b| {
            let an = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let bn = b.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            an.cmp(&bn)
        });
        files.sort_by(|a, b| {
            let an = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let bn = b.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            an.cmp(&bn)
        });
        (parent_path, current_thumb_url, folders, files)
    })
    .await
    .unwrap_or_else(|_| (String::new(), String::new(), Vec::new(), Vec::new()));

    Json(json!({
        "ok": true,
        "detected_roots": roots,
        "current_path": chosen,
        "parent_path": result.0,
        "current_thumb_url": result.1,
        "folders": result.2,
        "files": result.3,
    }))
}

async fn api_local_play(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let target = body.get("file_path").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let source = body.get("source").and_then(|v| v.as_str()).unwrap_or("gdrive_local").to_string();
    let siblings: Vec<String> = body
        .get("sibling_paths")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();

    let mut paths = if !siblings.is_empty() { siblings } else { vec![target.clone()] };
    if !target.is_empty() && !paths.iter().any(|p| p.eq_ignore_ascii_case(&target)) {
        paths.insert(0, target.clone());
    }

    let mut items: Vec<Value> = Vec::new();
    let mut start_index = 0usize;
    for fp in &paths {
        let p = Path::new(fp);
        if let Some(m) = scanner::probe_media_file(p, &st.art_dir, &source) {
            if let Some(saved) = st.db.upsert_media(&m) {
                if fp.eq_ignore_ascii_case(&target) {
                    start_index = items.len();
                }
                items.push(saved);
            }
        }
    }
    Json(json!({
        "ok": !items.is_empty(),
        "items": items,
        "start_index": start_index,
    }))
}

async fn api_pick_files(State(st): State<AppState>) -> Json<Value> {
    let paths = tokio::task::spawn_blocking(services::pick_files_windows)
        .await
        .unwrap_or_default();
    let mut items = Vec::new();
    for p in &paths {
        let path = Path::new(p);
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
        if ext == "nrg" {
            for tr in scanner::parse_nrg_tracks(path, &st.art_dir, "local") {
                if let Some(saved) = st.db.upsert_media(&tr) {
                    items.push(saved);
                }
            }
        } else if let Some(m) = scanner::probe_media_file(path, &st.art_dir, "local") {
            if let Some(saved) = st.db.upsert_media(&m) {
                items.push(saved);
            }
        }
    }
    Json(json!({ "paths": paths, "items": items, "stats": st.db.get_stats() }))
}

fn find_ffmpeg_exe() -> Option<String> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for cand in [dir.join("ffmpeg.exe"), dir.join("data").join("ffmpeg.exe"), dir.join("bin").join("ffmpeg.exe")] {
                if cand.is_file() {
                    return Some(cand.to_string_lossy().to_string());
                }
            }
        }
    }
    if let Ok(out) = std::process::Command::new("where")
        .arg("ffmpeg.exe")
        .output()
    {
        if out.status.success() {
            let line = String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").trim().to_string();
            if !line.is_empty() && Path::new(&line).is_file() {
                return Some(line);
            }
        }
    }
    None
}

fn detect_windows_gpus() -> Vec<String> {
    let mut gpus: Vec<String> = Vec::new();
    use winreg::enums::*;
    use winreg::RegKey;
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    if let Ok(cls) = hklm.open_subkey(r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}") {
        for name in cls.enum_keys().flatten() {
            if let Ok(sub) = cls.open_subkey(&name) {
                if let Ok(desc) = sub.get_value::<String, _>("DriverDesc") {
                    let d = desc.trim().to_string();
                    if !d.is_empty() && !gpus.contains(&d) {
                        gpus.push(d);
                    }
                }
            }
        }
    }
    gpus
}

async fn api_video_gpu_info() -> Json<Value> {
    let ffmpeg = find_ffmpeg_exe();
    let gpus = detect_windows_gpus();
    Json(json!({
        "ok": true,
        "ffmpeg_available": ffmpeg.is_some(),
        "ffmpeg_path": ffmpeg.unwrap_or_default(),
        "gpus": gpus,
        "options": [
            { "id": "auto", "label": "Tự động chọn GPU tốt nhất" },
            { "id": "nvdec", "label": "NVIDIA GeForce / RTX / GTX (NVDEC / CUDA)" },
            { "id": "qsv", "label": "Intel Iris Xe / UHD / Arc (QuickSync QSV)" },
            { "id": "amf", "label": "AMD Radeon RX / Vega (AMF / D3D11VA)" },
            { "id": "d3d11va", "label": "Windows Direct3D 11 VA (Universal GPU)" },
            { "id": "dxva2", "label": "Windows DXVA2 (GPU đời cũ)" },
            { "id": "off", "label": "Tắt GPU (giải mã CPU phần mềm)" },
        ]
    }))
}

async fn api_video_remux(
    State(st): State<AppState>,
    AxumPath(id): AxumPath<i64>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let Some(item) = st.db.get_media(id) else {
        return (StatusCode::NOT_FOUND, "Video not found").into_response();
    };
    let fp = item.get("file_path").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let src_type = item.get("source_type").and_then(|v| v.as_str()).unwrap_or("local");
    let is_gdrive = drive_stream::is_google_drive_item(src_type, &fp);
    if !is_gdrive && (fp.is_empty() || !Path::new(&fp).is_file()) {
        return (StatusCode::NOT_FOUND, "Video file missing").into_response();
    }
    let input_for_ffmpeg = if is_gdrive {
        format!("http://127.0.0.1:{}/api/stream/{id}", st.port)
    } else {
        fp.clone()
    };
    let Some(ffmpeg) = find_ffmpeg_exe() else {
        return (StatusCode::SERVICE_UNAVAILABLE, "ffmpeg not found").into_response();
    };

    let settings = st.db.get_settings();
    let hw_enabled = q
        .get("hw")
        .map(|s| s != "0" && s != "false" && s != "off")
        .unwrap_or_else(|| settings.get("hw_decode_enabled").and_then(|v| v.as_bool()).unwrap_or(true));
    let gpu_pref = q
        .get("gpu")
        .map(|s| s.to_lowercase())
        .unwrap_or_else(|| settings.get("hw_decode_gpu").and_then(|v| v.as_str()).unwrap_or("auto").to_lowercase());
    let force_transcode = q.get("transcode").map(|s| s == "1" || s == "true").unwrap_or(false);

    let gpus_low = detect_windows_gpus().join(" ").to_lowercase();
    let effective_gpu = if !hw_enabled || gpu_pref == "off" {
        "off"
    } else if gpu_pref == "auto" {
        if gpus_low.contains("nvidia") || gpus_low.contains("rtx") || gpus_low.contains("gtx") {
            "nvdec"
        } else if gpus_low.contains("intel") {
            "qsv"
        } else if gpus_low.contains("amd") || gpus_low.contains("radeon") {
            "d3d11va"
        } else {
            "d3d11va"
        }
    } else {
        gpu_pref.as_str()
    };

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(), "error".into(),
        "-analyzeduration".into(), "2000000".into(),
        "-probesize".into(), "2000000".into(),
    ];

    if force_transcode {
        match effective_gpu {
            "nvdec" => { args.extend(["-hwaccel".into(), "cuda".into()]); }
            "qsv" => { args.extend(["-hwaccel".into(), "qsv".into()]); }
            "amf" | "d3d11va" => { args.extend(["-hwaccel".into(), "d3d11va".into()]); }
            "dxva2" => { args.extend(["-hwaccel".into(), "dxva2".into()]); }
            _ => {}
        }
    }

    args.extend(["-i".into(), input_for_ffmpeg]);
    args.extend(["-map".into(), "0:v:0?".into(), "-map".into(), "0:a:0?".into()]);

    if force_transcode {
        match effective_gpu {
            "nvdec" => args.extend(["-c:v".into(), "h264_nvenc".into(), "-preset".into(), "p2".into(), "-cq".into(), "22".into()]),
            "qsv" => args.extend(["-c:v".into(), "h264_qsv".into(), "-global_quality".into(), "23".into()]),
            "amf" => args.extend(["-c:v".into(), "h264_amf".into(), "-quality".into(), "speed".into()]),
            _ => args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), "veryfast".into(), "-crf".into(), "22".into(), "-pix_fmt".into(), "yuv420p".into()]),
        }
    } else {
        // Ultra-fast lossless video remux (0% GPU/CPU video overhead for H.264 M2TS/MTS/MKV!)
        args.extend(["-c:v".into(), "copy".into()]);
    }

    // Transcode Blu-ray/surround audio (AC3, DTS, TrueHD, LPCM) to universal stereo AAC for in-app playback
    args.extend([
        "-c:a".into(), "aac".into(),
        "-ac".into(), "2".into(),
        "-b:a".into(), "256k".into(),
        "-sn".into(),
        "-f".into(), "mp4".into(),
        "-movflags".into(), "frag_keyframe+empty_moov+default_base_moof".into(),
        "pipe:1".into(),
    ]);

    let Ok(mut child) = std::process::Command::new(&ffmpeg)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .args(&args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
    else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Failed to start ffmpeg").into_response();
    };

    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        return (StatusCode::INTERNAL_SERVER_ERROR, "Failed to capture video stream").into_response();
    };

    let (tx, rx) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(16);
    std::thread::spawn(move || {
        use std::io::Read;
        let mut buf = vec![0u8; 65536];
        loop {
            match stdout.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.blocking_send(Ok(axum::body::Bytes::copy_from_slice(&buf[..n]))).is_err() {
                        break; // Video modal closed -> kill ffmpeg immediately!
                    }
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    });

    struct MpscBody(tokio::sync::mpsc::Receiver<Result<axum::body::Bytes, std::io::Error>>);
    impl http_body::Body for MpscBody {
        type Data = axum::body::Bytes;
        type Error = std::io::Error;
        fn poll_frame(
            mut self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Result<http_body::Frame<Self::Data>, Self::Error>>> {
            self.0.poll_recv(cx).map(|opt| opt.map(|r| r.map(http_body::Frame::data)))
        }
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "video/mp4")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-HotPlayer-HWAccel", effective_gpu)
        .header("X-HotPlayer-Remux", if force_transcode { "transcode" } else { "copy" })
        .body(Body::new(MpscBody(rx)))
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Stream error").into_response())
}

async fn api_video_play_native(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let media_id = body.get("media_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let Some(item) = st.db.get_media(media_id) else {
        return Json(json!({ "ok": false, "error": "Không tìm thấy file video." }));
    };
    let fp = item.get("file_path").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let src_type = item.get("source").and_then(|v| v.as_str()).unwrap_or("local");
    let is_gdrive = drive_stream::is_google_drive_item(src_type, &fp);

    if !is_gdrive && (fp.is_empty() || !Path::new(&fp).is_file()) {
        return Json(json!({ "ok": false, "error": "File video không tồn tại trên máy." }));
    }

    // For Google Drive streams, feed the player directly through our Smart 8 MiB HTTP 206 Range Cache
    // (RAM LRU 192 MB + SSD LRU 4 GB -> instant seek to any minute of an 80 GB Blu-ray M2TS, zero FFmpeg wait!)
    let target = if is_gdrive {
        let fmt = item.get("format").and_then(|v| v.as_str()).unwrap_or("MP4").to_string();
        let sz = item.get("file_size").and_then(|v| v.as_u64()).unwrap_or(0);
        let dur = item.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let br = item.get("bitrate").and_then(|v| v.as_u64()).unwrap_or(0);
        let _ = st.drive_streams.get_or_start(
            media_id,
            fp.clone(),
            "video/mp2t".into(),
            fmt,
            true,
            sz,
            dur,
            br,
        );
        format!("http://127.0.0.1:{}/api/stream/{media_id}", st.port)
    } else {
        fp.clone()
    };

    // 1. Prefer bundled / installed VLC (LibVLC 64-bit HW D3D11VA + Blu-ray M2TS + TrueHD/DTS-HD passthrough)
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_default();
    let bundled_vlc = exe_dir.join("engines").join("vlc").join("vlc.exe");
    let vlc_candidates: Vec<String> = vec![
        bundled_vlc.to_string_lossy().to_string(),
        r"C:\Program Files\VideoLAN\VLC\vlc.exe".into(),
        r"C:\Program Files (x86)\VideoLAN\VLC\vlc.exe".into(),
    ];
    for vlc in vlc_candidates {
        if Path::new(&vlc).is_file() {
            if std::process::Command::new(&vlc)
                .args([
                    "--avcodec-hw=d3d11va",
                    "--network-caching=2500",
                    "--file-caching=1500",
                    "--drop-late-frames",
                    "--skip-frames",
                    "--play-and-exit",
                    &target,
                ])
                .spawn()
                .is_ok()
            {
                return Json(json!({ "ok": true, "player": "vlc", "stream_url": target }));
            }
        }
    }

    // 2. High-performance MPV native player (D3D11VA/DXVA2 GPU + 256 MB RAM cache + TrueHD/DTS-HD/Atmos + Resume Position!)
    let mut mpv_candidates: Vec<String> = vec!["mpv".into(), "mpv.exe".into()];
    if let Some(p) = st.engine.engine_status().get("mpv_path").and_then(|v| v.as_str()) {
        if !p.is_empty() {
            mpv_candidates.insert(0, p.to_string());
        }
    }
    for cand in mpv_candidates {
        if std::process::Command::new(&cand)
            .args([
                "--force-window=yes",
                "--keep-open=no",
                "--hwdec=auto-safe",
                "--cache=yes",
                "--demuxer-max-bytes=256MiB",
                "--demuxer-max-back-bytes=128MiB",
                "--audio-spdif=ac3,eac3,dts-hd,truehd",
                "--save-position-on-quit",
                &target,
            ])
            .spawn()
            .is_ok()
        {
            return Json(json!({ "ok": true, "player": "mpv", "stream_url": target }));
        }
    }

    // 3. Fallback: Windows default player
    if !is_gdrive
        && std::process::Command::new("cmd")
            .args(["/C", "start", "", &fp])
            .spawn()
            .is_ok()
    {
        return Json(json!({ "ok": true, "player": "system" }));
    }

    Json(json!({ "ok": false, "error": "Không tìm thấy VLC hoặc MPV. Hãy cài VLC 64-bit hoặc mpv để phát trực tiếp Blu-ray M2TS/4K không qua FFmpeg." }))
}

async fn api_open_files(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let paths: Vec<String> = body
        .get("paths")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    let mut items = Vec::new();
    for p in paths {
        let path = Path::new(&p);
        if let Some(m) = scanner::probe_media_file(path, &st.art_dir, "local") {
            if let Some(saved) = st.db.upsert_media(&m) {
                items.push(saved);
            }
        }
    }
    Json(json!({ "items": items, "stats": st.db.get_stats() }))
}

// ---------------- YouTube ----------------

async fn api_list_youtube(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "items": st.db.list_youtube() }))
}

fn extract_youtube_id(raw: &str) -> String {
    let s = raw.trim();
    if s.len() == 11 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return s.to_string();
    }
    for marker in ["v=", "youtu.be/", "/embed/", "/shorts/", "/live/"] {
        if let Some(idx) = s.find(marker) {
            let rest = &s[idx + marker.len()..];
            let cand: String = rest
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if cand.len() == 11 {
                return cand;
            }
        }
    }
    String::new()
}

async fn api_save_youtube(State(st): State<AppState>, Json(body): Json<Value>) -> impl IntoResponse {
    let raw_vid = body
        .get("video_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| body.get("url").and_then(|v| v.as_str()))
        .unwrap_or("");
    let vid = extract_youtube_id(raw_vid);
    if vid.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Đường dẫn hoặc mã video YouTube không hợp lệ." })),
        );
    }
    let title = body.get("title").and_then(|v| v.as_str()).unwrap_or("");
    let ch = body.get("channel").and_then(|v| v.as_str()).unwrap_or("YouTube");
    let pl = body
        .get("playlist_name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| body.get("category").and_then(|v| v.as_str()))
        .unwrap_or("Saved Videos");
    let th = body.get("thumbnail").and_then(|v| v.as_str()).unwrap_or("");
    let item = st.db.save_youtube(&vid, title, ch, pl, th);
    (StatusCode::OK, Json(json!({ "ok": true, "item": item, "items": st.db.list_youtube() })))
}

async fn api_delete_youtube(State(st): State<AppState>, AxumPath(id): AxumPath<i64>) -> Json<Value> {
    st.db.delete_youtube(id);
    Json(json!({ "ok": true }))
}

async fn api_search_youtube(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let query = q.get("q").map(|s| s.as_str()).unwrap_or("");
    let limit = q.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(16);
    let results = services::search_youtube_online(query, limit).await;
    Json(json!({ "query": query, "results": results }))
}

// ---------------- Zero-Copy HTTP Range Streaming (Local + NRG + CUE + FFmpeg Transcode) ----------------

fn parse_raw_range(hdr: Option<&str>) -> (Option<u64>, Option<u64>, bool) {
    let Some(h) = hdr.map(|s| s.trim()) else {
        return (None, None, false);
    };
    let Some(rest) = h.strip_prefix("bytes=") else {
        return (None, None, false);
    };
    let Some((s_str, e_str)) = rest.split_once('-') else {
        return (None, None, false);
    };
    let s = s_str.trim().parse::<u64>().ok();
    let e = e_str.trim().parse::<u64>().ok();
    (s, e, true)
}

fn wav_slice_response(sl: decoder::DecodedWavSlice) -> Response {
    let status = if sl.is_partial {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    let mut resp = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "audio/wav")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, sl.bytes.len().to_string());
    if status == StatusCode::PARTIAL_CONTENT {
        resp = resp.header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{}", sl.start, sl.end, sl.total_len),
        );
    }
    resp.body(Body::from(sl.bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn parse_range_header(hdr: Option<&str>, total_len: u64) -> Option<(u64, u64)> {
    let h = hdr?.trim();
    let rest = h.strip_prefix("bytes=")?;
    let (s_str, e_str) = rest.split_once('-')?;
    if total_len == 0 {
        return None;
    }
    if s_str.is_empty() {
        let suffix = e_str.parse::<u64>().ok()?;
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start = s_str.parse::<u64>().ok()?;
    let end = if e_str.is_empty() {
        total_len - 1
    } else {
        e_str.parse::<u64>().ok()?.min(total_len - 1)
    };
    if start > end || start >= total_len {
        return None;
    }
    Some((start, end))
}

fn preload_one_track_blocking(st: &AppState, id: i64) {
    {
        let mut g = st.preload_cache.lock().unwrap();
        if g.contains(id) || g.in_flight.contains(&id) {
            return;
        }
        g.in_flight.insert(id);
    }

    let result: Option<PreloadEntry> = (|| {
        let item_val = st.db.get_media(id)?;
        let item = item_val.as_object()?;
        if val_str(item, "media_type") == "video" {
            return None;
        }
        let fp = val_str(item, "file_path");
        let cp = val_str(item, "container_path");
        let fmt = val_str(item, "format").to_uppercase();
        let bstart = val_i64(item, "byte_start").max(0) as u64;
        let bend = val_i64(item, "byte_end").max(0) as u64;
        let sr = val_i64(item, "sample_rate").max(44100) as u32;
        let ch = val_i64(item, "channels").clamp(1, 8) as u16;
        let bd = val_i64(item, "bit_depth").clamp(8, 32) as u16;

        // 1. Virtual NRG / WAV+CUE byte-slice
        if bend > bstart && !cp.is_empty() && Path::new(&cp).is_file() {
            let pcm_len = bend - bstart;
            let total_len = 44 + pcm_len;
            let full = total_len <= PRELOAD_MAX_FULL_FILE;
            let to_read_pcm = if full {
                pcm_len as usize
            } else {
                (PRELOAD_HEAD_BYTES.saturating_sub(44)).min(pcm_len as usize)
            };
            let mut f = std::fs::File::open(&cp).ok()?;
            f.seek(SeekFrom::Start(bstart)).ok()?;
            let mut out = Vec::with_capacity(44 + to_read_pcm);
            out.extend_from_slice(&scanner::build_wav_header(pcm_len, sr, ch, bd));
            let mut pcm = vec![0u8; to_read_pcm];
            let mut filled = 0usize;
            while filled < pcm.len() {
                match f.read(&mut pcm[filled..]) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => filled += n,
                }
            }
            pcm.truncate(filled);
            out.extend_from_slice(&pcm);
            return Some(PreloadEntry {
                media_id: id,
                mime: "audio/wav",
                total_len,
                full: full && (out.len() as u64 == total_len),
                bytes: Arc::new(out),
                last_used: 0,
            });
        }

        let real_path = if !cp.is_empty() && Path::new(&cp).is_file() { cp } else { fp };
        let path_ref = Path::new(&real_path);
        if !path_ref.is_file() {
            return None;
        }

        // 2. Built-in DSD (DSF/DFF) -> pre-decode head into RAM WAV buffer
        if matches!(fmt.as_str(), "DSF" | "DFF" | "DSD") {
            let sl = decoder::decode_dsd_wav_range(path_ref, Some(0), Some(PRELOAD_HEAD_BYTES as u64 - 1), true)?;
            let full = sl.bytes.len() as u64 == sl.total_len;
            return Some(PreloadEntry {
                media_id: id,
                mime: "audio/wav",
                total_len: sl.total_len,
                full,
                bytes: Arc::new(sl.bytes),
                last_used: 0,
            });
        }

        // 3. Built-in AIFF -> pre-decode head/full into RAM WAV buffer
        if matches!(fmt.as_str(), "AIFF" | "AIF" | "AIFC") {
            let sl = decoder::decode_aiff_wav_range(path_ref, Some(0), Some(PRELOAD_HEAD_BYTES as u64 - 1), true)?;
            let full = sl.bytes.len() as u64 == sl.total_len;
            return Some(PreloadEntry {
                media_id: id,
                mime: "audio/wav",
                total_len: sl.total_len,
                full,
                bytes: Arc::new(sl.bytes),
                last_used: 0,
            });
        }

        // 4. Built-in Windows Media Foundation (WMA / ALAC) -> pre-decode full track into RAM
        if fmt == "WMA" || fmt == "ALAC" || (fmt == "M4A" && decoder::is_alac_mp4_file(path_ref)) {
            let wav_arc = decoder::decode_via_windows_mf_cached(id, path_ref)?;
            let total_len = wav_arc.len() as u64;
            return Some(PreloadEntry {
                media_id: id,
                mime: "audio/wav",
                total_len,
                full: true,
                bytes: wav_arc,
                last_used: 0,
            });
        }

        // 5. WAV normalizer (if 32-bit float / 0xFFFE extensible)
        if fmt == "WAV" {
            if let Some(sl) = decoder::decode_normalized_wav_range(path_ref, Some(0), Some(PRELOAD_HEAD_BYTES as u64 - 1), true) {
                let full = sl.bytes.len() as u64 == sl.total_len;
                return Some(PreloadEntry {
                    media_id: id,
                    mime: "audio/wav",
                    total_len: sl.total_len,
                    full,
                    bytes: Arc::new(sl.bytes),
                    last_used: 0,
                });
            }
        }

        // 6. Standard local audio files (FLAC / WAV / MP3 / OGG / OPUS / AAC / M4A) -> full RAM read up to 128 MiB!
        let meta = std::fs::metadata(path_ref).ok()?;
        let total_len = meta.len();
        if total_len == 0 {
            return None;
        }
        let full = total_len <= PRELOAD_MAX_FULL_FILE;
        let to_read = if full { total_len as usize } else { PRELOAD_HEAD_BYTES.min(total_len as usize) };
        let mut f = std::fs::File::open(path_ref).ok()?;
        let mut buf = vec![0u8; to_read];
        let mut filled = 0usize;
        while filled < buf.len() {
            match f.read(&mut buf[filled..]) {
                Ok(0) | Err(_) => break,
                Ok(n) => filled += n,
            }
        }
        buf.truncate(filled);
        if buf.is_empty() {
            return None;
        }
        let mime = scanner::guess_mime(&real_path, &fmt);
        Some(PreloadEntry {
            media_id: id,
            mime,
            total_len,
            full: full && (buf.len() as u64 == total_len),
            bytes: Arc::new(buf),
            last_used: 0,
        })
    })();

    let mut g = st.preload_cache.lock().unwrap();
    g.in_flight.remove(&id);
    if let Some(entry) = result {
        g.insert(entry);
    }
}

async fn api_preload(State(st): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let ids: Vec<i64> = body
        .get("media_ids")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_i64())
                .filter(|&id| id > 0)
                .take(3)
                .collect()
        })
        .unwrap_or_default();

    let mut queued = Vec::new();
    for id in ids {
        let need = {
            let g = st.preload_cache.lock().unwrap();
            !g.contains(id) && !g.in_flight.contains(&id)
        };
        if need {
            queued.push(id);
            let st_c = st.clone();
            tokio::task::spawn_blocking(move || preload_one_track_blocking(&st_c, id));
        }
    }
    let cache = st.preload_cache.lock().unwrap().to_status_json();
    Json(json!({ "ok": true, "queued": queued, "cache": cache }))
}

async fn api_preload_status(State(st): State<AppState>) -> Json<Value> {
    let cache = st.preload_cache.lock().unwrap().to_status_json();
    Json(cache)
}

async fn api_preload_clear(State(st): State<AppState>) -> Json<Value> {
    let mut g = st.preload_cache.lock().unwrap();
    g.clear();
    Json(g.to_status_json())
}

async fn api_stream_prepare(
    State(st): State<AppState>,
    AxumPath(id): AxumPath<i64>,
) -> Json<Value> {
    let Some(item_val) = st.db.get_media(id) else {
        return Json(json!({ "ok": false, "error": "Track not found" }));
    };
    let Some(item) = item_val.as_object() else {
        return Json(json!({ "ok": false, "error": "Track not found" }));
    };
    let src = val_str(item, "source");
    let fp = val_str(item, "file_path");
    let cp = val_str(item, "container_path");
    let real_path = if !cp.is_empty() && Path::new(&cp).is_file() { cp } else { fp };

    if !drive_stream::is_google_drive_item(&src, &real_path) || !Path::new(&real_path).is_file() {
        return Json(json!({
            "ok": true,
            "is_gdrive": false,
            "ready_to_play": true,
            "ready_pct": 100,
            "total_pct": 100,
            "finished": true,
        }));
    }

    let fmt = val_str(item, "format").to_uppercase();
    let mime = scanner::guess_mime(&real_path, &fmt).to_string();
    let is_video = val_str(item, "media_type") == "video";
    let file_size = val_i64(item, "file_size").max(0) as u64;
    let dur = val_f64(item, "duration").max(0.0);
    let bitrate = val_i64(item, "bitrate").max(0) as u64;

    let sess = st.drive_streams.get_or_start(
        id, real_path, mime, fmt, is_video, file_size, dur, bitrate,
    );
    Json(sess.to_status_json())
}

async fn api_stream_buffer_status(
    State(st): State<AppState>,
    AxumPath(id): AxumPath<i64>,
) -> Json<Value> {
    if let Some(sess) = st.drive_streams.get_session(id) {
        return Json(sess.to_status_json());
    }
    Json(json!({
        "ok": true,
        "active": false,
        "ready_to_play": true,
        "ready_pct": 100,
        "total_pct": 100,
    }))
}

async fn api_stream(
    State(st): State<AppState>,
    AxumPath(id): AxumPath<i64>,
    headers: HeaderMap,
) -> Response {
    let range_hdr = headers.get(header::RANGE).and_then(|v| v.to_str().ok());

    // 0. Instant Zero-I/O RAM Preload Cache Fast-Path!
    if let Some(entry) = st.preload_cache.lock().unwrap().get_and_touch(id) {
        let total_len = entry.total_len;
        let cached_len = entry.bytes.len() as u64;
        if total_len > 0 && cached_len > 0 {
            let (start, req_end, is_partial) = match parse_range_header(range_hdr, total_len) {
                Some((s, e)) => (s, e, true),
                None => (0, total_len - 1, false),
            };
            // Serve directly from RAM if full file is cached OR requested start lies well inside head buffer
            if entry.full || (start < cached_len && (is_partial || cached_len == total_len)) {
                let avail_end = req_end.min(cached_len - 1);
                let capped_end = if is_partial {
                    avail_end.min(start + 4 * 1024 * 1024 - 1)
                } else {
                    avail_end
                };
                if start <= capped_end {
                    let slice = entry.bytes[start as usize..=capped_end as usize].to_vec();
                    let actual_end = start + slice.len() as u64 - 1;
                    let status = if is_partial || actual_end < total_len - 1 {
                        StatusCode::PARTIAL_CONTENT
                    } else {
                        StatusCode::OK
                    };
                    let mut resp = Response::builder()
                        .status(status)
                        .header(header::CONTENT_TYPE, entry.mime)
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(header::CONTENT_LENGTH, slice.len().to_string())
                        .header("X-HotPlayer-Buffer", "RAM-HIT");
                    if status == StatusCode::PARTIAL_CONTENT {
                        resp = resp.header(
                            header::CONTENT_RANGE,
                            format!("bytes {start}-{actual_end}/{total_len}"),
                        );
                    }
                    return resp
                        .body(Body::from(slice))
                        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
                }
            }
        }
    }

    let Some(item_val) = st.db.get_media(id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(item) = item_val.as_object() else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let fp = val_str(item, "file_path");
    let cp = val_str(item, "container_path");
    let fmt = val_str(item, "format").to_uppercase();
    let bstart = val_i64(item, "byte_start").max(0) as u64;
    let bend = val_i64(item, "byte_end").max(0) as u64;
    let sr = val_i64(item, "sample_rate").max(44100) as u32;
    let ch = val_i64(item, "channels").clamp(1, 8) as u16;
    let bd = val_i64(item, "bit_depth").clamp(8, 32) as u16;

    // 1. Virtual byte-sliced stream (.NRG CD image or WAV+CUE slice) with synthetic 44-byte WAV header!
    if bend > bstart && !cp.is_empty() && Path::new(&cp).is_file() {
        let pcm_len = bend - bstart;
        let total_len = 44 + pcm_len;
        let wav_hdr = scanner::build_wav_header(pcm_len, sr, ch, bd);

        let (start, end, is_partial) = match parse_range_header(range_hdr, total_len) {
            Some((s, e)) => (s, e, true),
            None => (0, total_len - 1, false),
        };
        let to_send = (end - start + 1) as usize;
        // Cap single response slice to 4 MiB for instant seek/buffering
        let chunk_len = to_send.min(4 * 1024 * 1024);
        let actual_end = start + chunk_len as u64 - 1;

        let mut out = Vec::with_capacity(chunk_len);
        let mut cursor = start;
        if cursor < 44 {
            let hdr_end = (actual_end + 1).min(44) as usize;
            out.extend_from_slice(&wav_hdr[cursor as usize..hdr_end]);
            cursor = hdr_end as u64;
        }
        let rem = (actual_end + 1).saturating_sub(cursor) as usize;
        if rem > 0 {
            if let Ok(mut f) = std::fs::File::open(&cp) {
                let file_off = bstart + (cursor - 44);
                if f.seek(SeekFrom::Start(file_off)).is_ok() {
                    let mut buf = vec![0u8; rem];
                    if let Ok(n) = f.read(&mut buf) {
                        buf.truncate(n);
                        out.extend_from_slice(&buf);
                    }
                }
            }
        }
        let status = if is_partial || actual_end < total_len - 1 {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        };
        let mut resp = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "audio/wav")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, out.len().to_string());
        if status == StatusCode::PARTIAL_CONTENT {
            resp = resp.header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{}/{total_len}", start + out.len() as u64 - 1),
            );
        }
        return resp.body(Body::from(out)).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let real_path = if !cp.is_empty() && Path::new(&cp).is_file() { cp } else { fp };
    let path_ref = Path::new(&real_path);
    if !path_ref.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }

    // 1.5. Progressive 2-Minute Google Drive Stream Buffer on PC (streams sequentially to local temp disk
    // while playback starts immediately once ~2 minutes of audio/video is cached!)
    let src_tag = val_str(item, "source");
    let is_plain_streamable = !matches!(fmt.as_str(), "DSF" | "DFF" | "DSD" | "AIFF" | "AIF" | "AIFC" | "WMA" | "ALAC" | "APE" | "WV" | "MPC")
        && !(fmt == "M4A" && decoder::is_alac_mp4_file(path_ref));
    if is_plain_streamable && drive_stream::is_google_drive_item(&src_tag, &real_path) {
        let mime = scanner::guess_mime(&real_path, &fmt).to_string();
        let is_video = val_str(item, "media_type") == "video";
        let file_size = val_i64(item, "file_size").max(0) as u64;
        let dur = val_f64(item, "duration").max(0.0);
        let bitrate = val_i64(item, "bitrate").max(0) as u64;
        let sess = st.drive_streams.get_or_start(
            id, real_path.clone(), mime.clone(), fmt.clone(), is_video, file_size, dur, bitrate,
        );
        let sess_wait = Arc::clone(&sess);
        let range_owned = range_hdr.map(|s| s.to_string());
        if let Ok((status, content_range, bytes)) = tokio::task::spawn_blocking(move || {
            let mut total_len = sess_wait.total_bytes.load(std::sync::atomic::Ordering::Acquire);
            if total_len == 0 {
                // Probe block 0 once so exact 64-bit file size is populated for HTTP 206 seeking
                let _ = sess_wait.read_range(0, 4096, std::time::Duration::from_secs(12));
                total_len = sess_wait.total_bytes.load(std::sync::atomic::Ordering::Acquire);
            }
            let (start, end, is_partial) = if total_len > 0 {
                match parse_range_header(range_owned.as_deref(), total_len) {
                    Some((s, e)) => (s, e, true),
                    None => (0, total_len.saturating_sub(1), false),
                }
            } else {
                (0, drive_stream::CHUNK_SIZE - 1, false)
            };
            let req_len = if total_len == 0 {
                drive_stream::CHUNK_SIZE as usize
            } else {
                ((end - start + 1) as usize).min(drive_stream::CHUNK_SIZE as usize)
            };
            let data = sess_wait.read_range(start, req_len, std::time::Duration::from_secs(15));
            let n = data.len();
            let actual_end = if n > 0 { start + n as u64 - 1 } else { start };
            let st_code = if is_partial || (total_len > 0 && actual_end < total_len - 1) {
                StatusCode::PARTIAL_CONTENT
            } else {
                StatusCode::OK
            };
            let cr = if st_code == StatusCode::PARTIAL_CONTENT && total_len > 0 {
                Some(format!("bytes {start}-{actual_end}/{total_len}"))
            } else {
                None
            };
            (st_code, cr, data)
        })
        .await
        {
            let mut resp = Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, mime)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, bytes.len().to_string())
                .header("X-HotPlayer-DriveBuffer", "progressive-2min");
            if let Some(cr) = content_range {
                resp = resp.header(header::CONTENT_RANGE, cr);
            }
            return resp
                .body(Body::from(bytes))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
        }
    }

    let (raw_s, raw_e, is_partial_req) = parse_raw_range(range_hdr);

    // 2A. Built-in Pure-Rust Native DSD (DSF / DFF) -> 24-bit/88.2kHz Seekable PCM WAV (ZERO external downloads!)
    if matches!(fmt.as_str(), "DSF" | "DFF" | "DSD") {
        let p_owned = PathBuf::from(&real_path);
        if let Ok(Some(sl)) = tokio::task::spawn_blocking(move || {
            decoder::decode_dsd_wav_range(&p_owned, raw_s, raw_e, is_partial_req)
        })
        .await
        {
            return wav_slice_response(sl);
        }
    }

    // 2B. Built-in Pure-Rust Native AIFF / AIF / AIFC -> Seekable PCM WAV (ZERO external downloads!)
    if matches!(fmt.as_str(), "AIFF" | "AIF" | "AIFC") {
        let p_owned = PathBuf::from(&real_path);
        if let Ok(Some(sl)) = tokio::task::spawn_blocking(move || {
            decoder::decode_aiff_wav_range(&p_owned, raw_s, raw_e, is_partial_req)
        })
        .await
        {
            return wav_slice_response(sl);
        }
    }

    // 2C. Built-in Pure-Rust WAV Normalizer (WAVE_FORMAT_EXTENSIBLE 0xFFFE / 32-bit Float / 32-bit PCM -> 24-bit PCM WAV)
    if fmt == "WAV" {
        let p_owned = PathBuf::from(&real_path);
        if let Ok(Some(sl)) = tokio::task::spawn_blocking(move || {
            decoder::decode_normalized_wav_range(&p_owned, raw_s, raw_e, is_partial_req)
        })
        .await
        {
            return wav_slice_response(sl);
        }
    }

    // 2D. Built-in Windows OS Media Foundation Decoder (WMA & ALAC .m4a -> Seekable PCM WAV, ZERO external downloads!)
    let needs_win_mf = fmt == "WMA"
        || fmt == "ALAC"
        || (fmt == "M4A" && decoder::is_alac_mp4_file(path_ref));
    if needs_win_mf {
        let p_owned = PathBuf::from(&real_path);
        if let Ok(Some(wav_arc)) = tokio::task::spawn_blocking(move || {
            decoder::decode_via_windows_mf_cached(id, &p_owned)
        })
        .await
        {
            if let Some(sl) = decoder::slice_wav_bytes(&wav_arc, raw_s, raw_e, is_partial_req) {
                return wav_slice_response(sl);
            }
        }
    }

    // 2E. Optional FFmpeg fallback for exotic formats (APE, WV, DST-compressed DFF, etc.) if installed on system
    let needs_ffmpeg = matches!(fmt.as_str(), "DSF" | "DFF" | "DSD" | "APE" | "AIFF" | "AIF" | "WMA" | "ALAC" | "WV" | "MPC");
    if needs_ffmpeg {
        if let Some(ff) = st.engine.find_binary("ffmpeg") {
            let mut cmd = Command::new(ff);
            cmd.creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .stdout(Stdio::piped())
                .args(["-v", "error", "-i", &real_path, "-vn", "-f", "flac", "-"]);
            if let Ok(mut child) = cmd.spawn() {
                if let Some(mut stdout) = child.stdout.take() {
                    let mut buf = Vec::new();
                    let _ = stdout.read_to_end(&mut buf);
                    let _ = child.wait();
                    if !buf.is_empty() {
                        return Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, "audio/flac")
                            .header(header::CONTENT_LENGTH, buf.len().to_string())
                            .body(Body::from(buf))
                            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
                    }
                }
            }
        }
    }

    // 3. Direct native local file streaming with instant HTTP 206 Range support!
    let mime = scanner::guess_mime(&real_path, &fmt);
    let Ok(meta) = std::fs::metadata(&real_path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let total_len = meta.len();
    let (start, end, is_partial) = match parse_range_header(range_hdr, total_len) {
        Some((s, e)) => (s, e, true),
        None => (0, total_len.saturating_sub(1), false),
    };
    let req_len = if total_len == 0 { 0 } else { (end - start + 1) as usize };
    // Stream up to 4 MiB per Range response for instantaneous seek & zero memory bloat
    let send_len = if is_partial { req_len.min(4 * 1024 * 1024) } else { req_len.min(8 * 1024 * 1024) };

    let mut data = vec![0u8; send_len];
    let n_read = if send_len > 0 {
        match std::fs::File::open(&real_path) {
            Ok(mut f) => {
                if f.seek(SeekFrom::Start(start)).is_ok() {
                    f.read(&mut data).unwrap_or(0)
                } else {
                    0
                }
            }
            Err(_) => return StatusCode::NOT_FOUND.into_response(),
        }
    } else {
        0
    };
    data.truncate(n_read);

    let actual_end = if n_read > 0 { start + n_read as u64 - 1 } else { start };
    let status = if is_partial || (total_len > 0 && actual_end < total_len - 1) {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    let mut resp = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, n_read.to_string());
    if status == StatusCode::PARTIAL_CONTENT {
        resp = resp.header(header::CONTENT_RANGE, format!("bytes {start}-{actual_end}/{total_len}"));
    }
    resp.body(Body::from(data)).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

// ---------------- Static Web UI & Artwork ----------------

fn serve_static_file(path: &Path) -> Response {
    match std::fs::read(path) {
        Ok(bytes) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime.as_ref())
                .header(header::CACHE_CONTROL, "public, max-age=3600")
                .body(Body::from(bytes))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn api_oauth_gdrive_import_json(
    State(st): State<AppState>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let raw_json = if let Some(s) = body.get("json_text").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
        s.to_string()
    } else {
        let picked = tokio::task::spawn_blocking(services::pick_json_file_windows)
            .await
            .ok()
            .flatten();
        let Some(path) = picked else {
            return Json(json!({ "ok": true, "cancelled": true }));
        };
        match std::fs::read_to_string(&path) {
            Ok(txt) => txt,
            Err(e) => return Json(json!({ "ok": false, "error": format!("Không đọc được file JSON: {e}") })),
        }
    };

    let Ok(parsed) = serde_json::from_str::<Value>(&raw_json) else {
        return Json(json!({ "ok": false, "error": "Nội dung file client_secret.json không hợp lệ." }));
    };
    let inner = parsed
        .get("installed")
        .or_else(|| parsed.get("web"))
        .unwrap_or(&parsed);
    let client_id = inner.get("client_id").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let client_secret = inner.get("client_secret").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if client_id.is_empty() {
        return Json(json!({ "ok": false, "error": "Không tìm thấy client_id trong file client_secret.json." }));
    }

    let mut updates = serde_json::Map::new();
    updates.insert("gdrive_client_id".into(), json!(client_id));
    updates.insert("gdrive_client_secret".into(), json!(client_secret));
    st.db.update_settings(&updates);

    let auth_url = format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent",
        urlencoding::encode(&client_id),
        urlencoding::encode(&format!("http://127.0.0.1:{}/api/oauth/gdrive/callback", st.port)),
        urlencoding::encode("https://www.googleapis.com/auth/drive.readonly")
    );
    if body.get("open_browser").and_then(|v| v.as_bool()).unwrap_or(false) {
        let _ = std::process::Command::new("cmd")
            .creation_flags(0x0800_0000)
            .args(["/C", "start", "", &auth_url])
            .spawn();
    }
    Json(json!({
        "ok": true,
        "client_id": client_id,
        "auth_url": auth_url,
    }))
}

async fn api_oauth_gdrive_status(State(st): State<AppState>) -> Json<Value> {
    let settings = st.db.get_settings();
    let has_cid = !settings.get("gdrive_client_id").and_then(|v| v.as_str()).unwrap_or("").trim().is_empty();
    Json(json!({
        "ok": true,
        "oauth": { "status": "idle", "message": "" },
        "has_client_id": has_cid
    }))
}

async fn serve_art(State(st): State<AppState>, AxumPath(rel): AxumPath<String>) -> Response {
    let clean = rel.trim_start_matches('/');
    if clean.contains("..") {
        return StatusCode::FORBIDDEN.into_response();
    }
    serve_static_file(&st.art_dir.join(clean))
}

async fn serve_web_root(State(st): State<AppState>) -> Response {
    serve_web_asset(&st, "index.html")
}

async fn serve_web_path(State(st): State<AppState>, AxumPath(rel): AxumPath<String>) -> Response {
    let clean = rel.trim_start_matches('/');
    if clean.is_empty() {
        return serve_web_asset(&st, "index.html");
    }
    serve_web_asset(&st, clean)
}

fn serve_web_asset(st: &AppState, rel: &str) -> Response {
    if rel.contains("..") {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(ref ov) = st.web_override {
        let p = ov.join(rel);
        if p.is_file() {
            return serve_static_file(&p);
        }
    }
    if let Some(file) = EmbeddedWeb::get(rel) {
        let mime = mime_guess::from_path(rel).first_or_octet_stream();
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime.as_ref())
            .header(header::CACHE_CONTROL, "no-cache")
            .body(Body::from(file.data.into_owned()))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    StatusCode::NOT_FOUND.into_response()
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let no_browser = args.iter().any(|a| a == "--no-browser");
    let allow_multi = args.iter().any(|a| a == "--allow-multi");
    let cli_port: Option<u16> = args
        .windows(2)
        .find(|w| w[0] == "--port")
        .and_then(|w| w[1].parse::<u16>().ok());

    // Strict Single-Instance Lock (with smart HTTP wake & automatic older-version upgrade!)
    let _single_instance_guard = if !allow_multi {
        match tray::acquire_single_instance(APP_VERSION) {
            Some(g) => Some(g),
            None => return,
        }
    } else {
        None
    };

    let (root_dir, data_dir, art_dir, web_override) = resolve_app_dirs();
    let db = Arc::new(AureliaDb::open(&data_dir.join("aurelia.db")).expect("Failed to open SQLite aurelia.db"));
    let engine = MediaEngine::new(root_dir.clone());

    // Pick port (default 5179..5199)
    let mut bound: Option<(TcpListener, u16)> = None;
    let ports: Vec<u16> = if let Some(p) = cli_port { vec![p] } else { (5179..=5199).collect() };
    for p in ports {
        let addr = SocketAddr::from(([127, 0, 0, 1], p));
        if let Ok(listener) = TcpListener::bind(addr).await {
            bound = Some((listener, p));
            break;
        }
    }
    let (listener, port) = bound.expect("Cannot bind local HTTP port");

    let engine_for_tray = engine.clone();
    let state = AppState {
        db,
        engine,
        art_dir,
        web_override,
        bg_sync: Arc::new(Mutex::new(BgSyncState::default())),
        preload_cache: Arc::new(Mutex::new(PreloadCache::default())),
        drive_streams: Arc::new(drive_stream::DriveStreamManager::new()),
        port,
    };

    // Instant startup from SQLite cache, then gently sync default folders in background after 3s!
    {
        let st_bg = state.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            start_bg_sync_task(st_bg, None);
        });
    }

    let app = Router::new()
        .route("/api/health", get(api_health))
        .route("/api/window/state", get(api_window_state))
        .route("/api/window/restore", post(api_window_restore))
        .route("/api/window/hide-tray", post(api_window_hide_tray))
        .route("/api/window/begin-drag", post(api_window_begin_drag))
        .route("/api/shutdown", post(api_shutdown))
        .route("/api/bootstrap", get(api_bootstrap))
        .route("/api/media", get(api_list_media))
        .route("/api/media/:id/favorite", post(api_toggle_favorite))
        .route("/api/media/:id/play", post(api_record_play))
        .route("/api/media/:id", delete(api_delete_media))
        .route("/api/stream/prepare/:id", post(api_stream_prepare).get(api_stream_prepare))
        .route("/api/stream/buffer-status/:id", get(api_stream_buffer_status))
        .route("/api/stream/:id", get(api_stream))
        .route("/api/preload", post(api_preload))
        .route("/api/preload/status", get(api_preload_status))
        .route("/api/preload/clear", post(api_preload_clear))
        .route("/api/albums", get(api_albums))
        .route("/api/folders", get(api_folders))
        .route("/api/folders/:id", delete(api_delete_folder))
        .route("/api/folder-thumb", get(api_folder_thumb))
        .route("/api/artists", get(api_artists))
        .route("/api/playlists", get(api_playlists).post(api_create_playlist))
        .route("/api/playlists/:id", delete(api_delete_playlist))
        .route("/api/playlists/:id/tracks", get(api_playlist_tracks))
        .route("/api/playlists/:id/items", post(api_playlist_add_item))
        .route("/api/playlists/:id/items/:mid", delete(api_playlist_remove_item))
        .route("/api/lyrics/search", get(api_search_lyrics))
        .route("/api/lyrics/:id", get(api_get_lyrics).post(api_save_lyrics))
        .route("/api/artist-bio", get(api_get_artist_bio).post(api_save_artist_bio))
        .route("/api/artist/bio", get(api_get_artist_bio).post(api_save_artist_bio))
        .route("/api/artist/embed-image", post(api_artist_embed_image))
        .route("/api/shared-pack/export", get(api_shared_pack_export))
        .route("/api/shared-pack/import", post(api_shared_pack_import))
        .route("/api/engine/status", get(api_engine_status))
        .route("/api/engine/devices", get(api_engine_devices))
        .route("/api/mpv/play", post(api_mpv_play))
        .route("/api/mpv/control", post(api_mpv_control))
        .route("/api/mpv/status", get(api_mpv_status))
        .route("/api/mpv/test", post(api_mpv_test))
        .route("/api/settings", post(api_update_settings))
        .route("/api/library/default-folders", get(api_get_default_folders).post(api_add_default_folder))
        .route("/api/library/default-folders/:id", post(api_update_default_folder))
        .route("/api/library/sync-status", get(api_sync_status))
        .route("/api/library/sync-now", post(api_sync_now))
        .route("/api/library/repair-metadata", post(api_repair_metadata))
        .route("/api/scan", post(api_scan))
        .route("/api/pick-folder", post(api_pick_folder))
        .route("/api/pick-folders", post(api_pick_folders))
        .route("/api/pick-files", post(api_pick_files))
        .route("/api/local-browse", get(api_local_browse))
        .route("/api/local-play", post(api_local_play))
        .route("/api/video/play-native", post(api_video_play_native))
        .route("/api/video/gpu-info", get(api_video_gpu_info))
        .route("/api/video/remux/:id", get(api_video_remux))
        .route("/api/open-files", post(api_open_files))
        .route("/api/youtube", get(api_list_youtube).post(api_save_youtube))
        .route("/api/youtube/:id", delete(api_delete_youtube))
        .route("/api/youtube/search", get(api_search_youtube))
        .route("/api/oauth/gdrive/import-json", post(api_oauth_gdrive_import_json))
        .route("/api/oauth/gdrive/status", get(api_oauth_gdrive_status))
        .route("/art/*path", get(serve_art))
        .route("/", get(serve_web_root))
        .route("/*path", get(serve_web_path))
        .with_state(state);

    let url = format!("http://127.0.0.1:{port}");
    let _ = std::fs::write(
        data_dir.join("hotplayer_startup.log"),
        format!("version={APP_VERSION}\nport={port}\nurl={url}\nno_browser={no_browser}\n"),
    );
    if !no_browser {
        tray::start_system_tray(url.clone(), &data_dir, engine_for_tray);
        let url_open = url.clone();
        let data_open = data_dir.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            tray::open_app_window(&url_open, &data_open);
        });
    }

    axum::serve(listener, app).await.expect("Server failed");
}
