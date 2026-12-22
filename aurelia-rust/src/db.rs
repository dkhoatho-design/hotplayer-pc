//! AURELIA Native Rust SQLite Database Layer (100% schema-compatible with `data/aurelia.db`)

#![allow(dead_code)]

use crate::sqlite_ffi::{SqlVal, SqliteConn};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Minimum media file size kept in library & search results (1 MiB = 1,048,576 bytes).
pub const MIN_MEDIA_FILE_SIZE: i64 = 1_048_576;
const VALID_MEDIA_SIZE_SQL: &str = "(file_size >= 1048576 OR (container_path != '' AND file_size = 0 AND duration >= 15))";

pub fn now_ts() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

pub fn val_str(row: &Map<String, Value>, k: &str) -> String {
    row.get(k)
        .and_then(|v| match v {
            Value::String(s) => Some(s.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        })
        .unwrap_or_default()
}

pub fn val_i64(row: &Map<String, Value>, k: &str) -> i64 {
    row.get(k)
        .and_then(|v| match v {
            Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
            Value::String(s) => s.parse::<i64>().ok(),
            Value::Bool(b) => Some(if *b { 1 } else { 0 }),
            _ => None,
        })
        .unwrap_or(0)
}

pub fn val_f64(row: &Map<String, Value>, k: &str) -> f64 {
    row.get(k)
        .and_then(|v| match v {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.parse::<f64>().ok(),
            _ => None,
        })
        .unwrap_or(0.0)
}

pub fn normalize_media_row(mut row: Map<String, Value>) -> Value {
    let is_hires = val_i64(&row, "is_hires") != 0;
    let is_dsd = val_i64(&row, "is_dsd") != 0;
    let is_fav = val_i64(&row, "is_favorite") != 0;
    row.insert("is_hires".into(), Value::Bool(is_hires));
    row.insert("is_dsd".into(), Value::Bool(is_dsd));
    row.insert("is_favorite".into(), Value::Bool(is_fav));
    Value::Object(row)
}

pub struct AureliaDb {
    conn: SqliteConn,
    pub db_path: PathBuf,
}

impl AureliaDb {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        let conn = SqliteConn::open(db_path)?;
        let db = Self {
            conn,
            db_path: db_path.to_path_buf(),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        self.conn.exec_batch(
            r#"
            CREATE TABLE IF NOT EXISTS media_files (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_path TEXT UNIQUE NOT NULL,
                file_name TEXT NOT NULL,
                media_type TEXT NOT NULL DEFAULT 'audio',
                source TEXT NOT NULL DEFAULT 'local',
                cloud_file_id TEXT,
                title TEXT NOT NULL,
                artist TEXT NOT NULL DEFAULT 'Unknown Artist',
                album TEXT NOT NULL DEFAULT 'Unknown Album',
                genre TEXT NOT NULL DEFAULT 'Audiophile',
                year TEXT DEFAULT '',
                track_number INTEGER DEFAULT 0,
                duration REAL DEFAULT 0,
                file_size INTEGER DEFAULT 0,
                format TEXT NOT NULL DEFAULT 'AUDIO',
                sample_rate INTEGER DEFAULT 44100,
                bit_depth INTEGER DEFAULT 16,
                bitrate INTEGER DEFAULT 0,
                channels INTEGER DEFAULT 2,
                is_hires INTEGER DEFAULT 0,
                is_dsd INTEGER DEFAULT 0,
                artwork_path TEXT DEFAULT '',
                subtitle_path TEXT DEFAULT '',
                is_favorite INTEGER DEFAULT 0,
                rating INTEGER DEFAULT 0,
                play_count INTEGER DEFAULT 0,
                last_played REAL DEFAULT 0,
                added_at REAL NOT NULL,
                container_path TEXT DEFAULT '',
                cue_start REAL DEFAULT 0,
                cue_end REAL DEFAULT 0,
                byte_start INTEGER DEFAULT 0,
                byte_end INTEGER DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_media_type ON media_files(media_type);
            CREATE INDEX IF NOT EXISTS idx_media_album ON media_files(album);
            CREATE INDEX IF NOT EXISTS idx_media_artist ON media_files(artist);

            CREATE TABLE IF NOT EXISTS playlists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                cover_color TEXT DEFAULT '#e2b76e',
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS playlist_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                playlist_id INTEGER NOT NULL,
                media_id INTEGER NOT NULL,
                position INTEGER DEFAULT 0,
                added_at REAL NOT NULL,
                UNIQUE(playlist_id, media_id),
                FOREIGN KEY(playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
                FOREIGN KEY(media_id) REFERENCES media_files(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS scan_folders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                folder_path TEXT UNIQUE NOT NULL,
                label TEXT DEFAULT '',
                added_at REAL NOT NULL,
                last_scanned REAL DEFAULT 0,
                include_subfolders INTEGER DEFAULT 1,
                is_default INTEGER DEFAULT 1,
                auto_sync INTEGER DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS youtube_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                video_id TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                channel TEXT DEFAULT 'YouTube',
                category TEXT DEFAULT 'Music Video',
                thumbnail TEXT DEFAULT '',
                added_at REAL NOT NULL,
                last_watched REAL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS cloud_configs (
                provider TEXT PRIMARY KEY,
                account_label TEXT DEFAULT '',
                account_email TEXT DEFAULT '',
                folder_id TEXT DEFAULT 'root',
                folder_name TEXT DEFAULT 'Root',
                client_id TEXT DEFAULT '',
                client_secret TEXT DEFAULT '',
                access_token TEXT DEFAULT '',
                refresh_token TEXT DEFAULT '',
                token_expires_at REAL DEFAULT 0,
                api_key TEXT DEFAULT '',
                updated_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS lyrics (
                media_id INTEGER PRIMARY KEY,
                lyrics_text TEXT NOT NULL DEFAULT '',
                source TEXT DEFAULT 'user',
                updated_at REAL NOT NULL,
                FOREIGN KEY(media_id) REFERENCES media_files(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS artist_bios (
                artist_key TEXT PRIMARY KEY,
                artist_name TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                description TEXT DEFAULT '',
                thumbnail TEXT DEFAULT '',
                wiki_url TEXT DEFAULT '',
                source TEXT DEFAULT 'MusicBrainz',
                profile_json TEXT DEFAULT '',
                updated_at REAL NOT NULL
            );
            "#,
        )?;

        // Backwards-compatible migration for existing aurelia.db libraries
        let _ = self.conn.execute("ALTER TABLE artist_bios ADD COLUMN profile_json TEXT DEFAULT ''", &[]);

        // Ensure default settings exist (Reel-to-Reel startup + 50% volume)
        let defaults = [
            ("player_mode", "reel"),
            ("volume", "0.5"),
            ("fanart_api_key", ""),
            ("hw_decode_enabled", "true"),
            ("hw_decode_gpu", "auto"),
            ("vinyl_crackle", "false"),
            ("cassette_theme", "denon"),
            ("engine_preference", "auto"),
            ("mpv_exclusive", "false"),
            ("audio_device", "auto"),
            ("output_profile", "webaudio"),
            ("accent_color", "#e2b76e"),
            ("eq_enabled", "false"),
            ("eq_gains", "[0,0,0,0,0,0,0,0,0,0]"),
        ];
        for (k, v) in defaults {
            let _ = self.conn.execute(
                "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                &[k.into(), v.into()],
            );
        }

        // Ensure youtube_items columns exist on both old Python-created DBs and new Rust DBs
        let yt_cols = self.table_columns("youtube_items");
        for (col, def) in [
            ("playlist_name", "TEXT DEFAULT 'Saved Videos'"),
            ("category", "TEXT DEFAULT 'Music Videos'"),
            ("last_played_at", "REAL DEFAULT 0"),
            ("last_watched", "REAL DEFAULT 0"),
        ] {
            if !yt_cols.contains(col) {
                let _ = self.conn.exec_batch(&format!("ALTER TABLE youtube_items ADD COLUMN {col} {def};"));
            }
        }

        // Seamless migrations for older databases
        let media_cols = self.table_columns("media_files");
        for (col, def) in [
            ("container_path", "TEXT DEFAULT ''"),
            ("cue_start", "REAL DEFAULT 0"),
            ("cue_end", "REAL DEFAULT 0"),
            ("byte_start", "INTEGER DEFAULT 0"),
            ("byte_end", "INTEGER DEFAULT 0"),
        ] {
            if !media_cols.contains(col) {
                let _ = self.conn.exec_batch(&format!("ALTER TABLE media_files ADD COLUMN {col} {def};"));
            }
        }
        let sf_cols = self.table_columns("scan_folders");
        for (col, def) in [
            ("include_subfolders", "INTEGER DEFAULT 1"),
            ("is_default", "INTEGER DEFAULT 1"),
            ("auto_sync", "INTEGER DEFAULT 1"),
        ] {
            if !sf_cols.contains(col) {
                let _ = self.conn.exec_batch(&format!("ALTER TABLE scan_folders ADD COLUMN {col} {def};"));
            }
        }

        // Auto-purge media files smaller than 1 MB (< 1,048,576 bytes) from library on startup
        self.purge_small_media_files();
        Ok(())
    }

    pub fn purge_small_media_files(&self) -> usize {
        let (_, deleted) = self
            .conn
            .execute(
                "DELETE FROM media_files WHERE NOT (file_size >= 1048576 OR (container_path != '' AND file_size = 0 AND duration >= 15))",
                &[],
            )
            .unwrap_or((0, 0));
        if deleted > 0 {
            let _ = self.conn.execute(
                "DELETE FROM playlist_items WHERE media_id NOT IN (SELECT id FROM media_files)",
                &[],
            );
            let _ = self.conn.execute(
                "DELETE FROM lyrics WHERE media_id NOT IN (SELECT id FROM media_files)",
                &[],
            );
        }
        deleted.max(0) as usize
    }

    fn table_columns(&self, table: &str) -> HashSet<String> {
        let mut set = HashSet::new();
        if let Ok(rows) = self.conn.query_json(&format!("PRAGMA table_info({table})"), &[]) {
            for r in rows {
                let name = val_str(&r, "name");
                if !name.is_empty() {
                    set.insert(name);
                }
            }
        }
        set
    }

    // ---------- Settings ----------
    pub fn get_settings(&self) -> Value {
        let mut out = Map::new();
        if let Ok(rows) = self.conn.query_json("SELECT key, value FROM settings", &[]) {
            for r in rows {
                let k = val_str(&r, "key");
                let v = val_str(&r, "value");
                if v == "true" {
                    out.insert(k, Value::Bool(true));
                } else if v == "false" {
                    out.insert(k, Value::Bool(false));
                } else if let Ok(parsed) = serde_json::from_str::<Value>(&v) {
                    out.insert(k, parsed);
                } else {
                    out.insert(k, Value::String(v));
                }
            }
        }
        Value::Object(out)
    }

    pub fn update_settings(&self, updates: &Map<String, Value>) -> Value {
        for (k, v) in updates {
            let sv = match v {
                Value::Bool(b) => if *b { "true".to_string() } else { "false".to_string() },
                Value::String(s) => s.clone(),
                Value::Null => continue,
                other => other.to_string(),
            };
            let _ = self.conn.execute(
                "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                &[k.into(), sv.into()],
            );
        }
        self.get_settings()
    }

    // ---------- Scan Folders / Default Library Folders ----------
    pub fn add_scan_folder(
        &self,
        folder_path: &str,
        label: &str,
        include_subfolders: bool,
        is_default: bool,
        auto_sync: bool,
    ) -> Value {
        let norm = folder_path.trim().trim_end_matches(&['\\', '/'][..]).to_string();
        let lbl = if label.trim().is_empty() {
            Path::new(&norm)
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| norm.clone())
        } else {
            label.trim().to_string()
        };
        let now = now_ts();
        let _ = self.conn.execute(
            r#"
            INSERT INTO scan_folders(folder_path, label, added_at, last_scanned, include_subfolders, is_default, auto_sync)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(folder_path) DO UPDATE SET
                label = CASE WHEN excluded.label != '' THEN excluded.label ELSE scan_folders.label END,
                include_subfolders = excluded.include_subfolders,
                is_default = excluded.is_default,
                auto_sync = excluded.auto_sync
            "#,
            &[
                norm.clone().into(),
                lbl.into(),
                now.into(),
                0.0f64.into(),
                include_subfolders.into(),
                is_default.into(),
                auto_sync.into(),
            ],
        );
        self.conn
            .query_one("SELECT * FROM scan_folders WHERE folder_path = ?", &[norm.into()])
            .ok()
            .flatten()
            .map(Value::Object)
            .unwrap_or(json!({}))
    }

    pub fn update_scan_folder(
        &self,
        folder_id: i64,
        include_subfolders: Option<bool>,
        auto_sync: Option<bool>,
        label: Option<&str>,
    ) -> Option<Value> {
        let mut sets = Vec::new();
        let mut params: Vec<SqlVal> = Vec::new();
        if let Some(inc) = include_subfolders {
            sets.push("include_subfolders = ?");
            params.push(inc.into());
        }
        if let Some(au) = auto_sync {
            sets.push("auto_sync = ?");
            params.push(au.into());
        }
        if let Some(lb) = label {
            sets.push("label = ?");
            params.push(lb.trim().into());
        }
        if !sets.is_empty() {
            params.push(folder_id.into());
            let sql = format!("UPDATE scan_folders SET {} WHERE id = ?", sets.join(", "));
            let _ = self.conn.execute(&sql, &params);
        }
        self.conn
            .query_one("SELECT * FROM scan_folders WHERE id = ?", &[folder_id.into()])
            .ok()
            .flatten()
            .map(Value::Object)
    }

    pub fn mark_folder_scanned(&self, folder_path: &str) {
        let norm = folder_path.trim().trim_end_matches(&['\\', '/'][..]).to_string();
        let _ = self.conn.execute(
            "UPDATE scan_folders SET last_scanned = ? WHERE folder_path = ?",
            &[now_ts().into(), norm.into()],
        );
    }

    pub fn list_scan_folders(&self) -> Vec<Value> {
        let mut out = Vec::new();
        if let Ok(rows) = self
            .conn
            .query_json("SELECT * FROM scan_folders ORDER BY is_default DESC, added_at DESC", &[])
        {
            for mut r in rows {
                let inc = val_i64(&r, "include_subfolders") != 0;
                let def = val_i64(&r, "is_default") != 0;
                let au = val_i64(&r, "auto_sync") != 0;
                r.insert("include_subfolders".into(), Value::Bool(inc));
                r.insert("is_default".into(), Value::Bool(def));
                r.insert("auto_sync".into(), Value::Bool(au));
                out.push(Value::Object(r));
            }
        }
        out
    }

    pub fn delete_scan_folder(&self, folder_id: i64) {
        let _ = self
            .conn
            .execute("DELETE FROM scan_folders WHERE id = ?", &[folder_id.into()]);
    }

    // ---------- Media CRUD ----------
    pub fn upsert_media(&self, item: &Map<String, Value>) -> Option<Value> {
        let fp = val_str(item, "file_path");
        if fp.is_empty() {
            return None;
        }
        let fsize = val_i64(item, "file_size");
        let cp = val_str(item, "container_path");
        let dur = val_f64(item, "duration");
        let valid_size = fsize >= MIN_MEDIA_FILE_SIZE || (!cp.is_empty() && fsize == 0 && dur >= 15.0);
        if !valid_size {
            return None;
        }
        let now = now_ts();
        let _ = self.conn.execute(
            r#"
            INSERT INTO media_files (
                file_path, file_name, media_type, source, cloud_file_id,
                title, artist, album, genre, year, track_number,
                duration, file_size, format, sample_rate, bit_depth,
                bitrate, channels, is_hires, is_dsd, artwork_path,
                subtitle_path, added_at, container_path, cue_start, cue_end,
                byte_start, byte_end
            ) VALUES (
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?,
                ?, ?
            )
            ON CONFLICT(file_path) DO UPDATE SET
                file_name = excluded.file_name,
                media_type = excluded.media_type,
                source = excluded.source,
                cloud_file_id = COALESCE(excluded.cloud_file_id, media_files.cloud_file_id),
                title = excluded.title,
                artist = excluded.artist,
                album = excluded.album,
                genre = excluded.genre,
                year = excluded.year,
                track_number = excluded.track_number,
                duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE media_files.duration END,
                file_size = CASE WHEN excluded.file_size > 0 THEN excluded.file_size ELSE media_files.file_size END,
                format = excluded.format,
                sample_rate = excluded.sample_rate,
                bit_depth = excluded.bit_depth,
                bitrate = excluded.bitrate,
                channels = excluded.channels,
                is_hires = excluded.is_hires,
                is_dsd = excluded.is_dsd,
                artwork_path = CASE WHEN excluded.artwork_path != '' THEN excluded.artwork_path ELSE media_files.artwork_path END,
                subtitle_path = CASE WHEN excluded.subtitle_path != '' THEN excluded.subtitle_path ELSE media_files.subtitle_path END,
                container_path = excluded.container_path,
                cue_start = excluded.cue_start,
                cue_end = excluded.cue_end,
                byte_start = excluded.byte_start,
                byte_end = excluded.byte_end
            "#,
            &[
                fp.clone().into(),
                val_str(item, "file_name").into(),
                val_str(item, "media_type").into(),
                val_str(item, "source").into(),
                val_str(item, "cloud_file_id").into(),
                val_str(item, "title").into(),
                val_str(item, "artist").into(),
                val_str(item, "album").into(),
                val_str(item, "genre").into(),
                val_str(item, "year").into(),
                val_i64(item, "track_number").into(),
                val_f64(item, "duration").into(),
                val_i64(item, "file_size").into(),
                val_str(item, "format").into(),
                val_i64(item, "sample_rate").into(),
                val_i64(item, "bit_depth").into(),
                val_i64(item, "bitrate").into(),
                val_i64(item, "channels").into(),
                val_i64(item, "is_hires").into(),
                val_i64(item, "is_dsd").into(),
                val_str(item, "artwork_path").into(),
                val_str(item, "subtitle_path").into(),
                now.into(),
                val_str(item, "container_path").into(),
                val_f64(item, "cue_start").into(),
                val_f64(item, "cue_end").into(),
                val_i64(item, "byte_start").into(),
                val_i64(item, "byte_end").into(),
            ],
        );
        self.conn
            .query_one("SELECT * FROM media_files WHERE file_path = ?", &[fp.into()])
            .ok()
            .flatten()
            .map(normalize_media_row)
    }

    pub fn get_known_paths_under(&self, root_dir: &str) -> HashSet<String> {
        let mut known = HashSet::new();
        let norm = root_dir.trim().trim_end_matches(&['\\', '/'][..]).to_lowercase();
        let like_pat = format!("{norm}%");
        if let Ok(rows) = self.conn.query_json(
            "SELECT file_path, container_path FROM media_files WHERE LOWER(file_path) LIKE ? OR LOWER(container_path) LIKE ?",
            &[like_pat.clone().into(), like_pat.into()],
        ) {
            for r in rows {
                let fp = val_str(&r, "file_path");
                if !fp.is_empty() {
                    known.insert(fp.to_lowercase());
                }
                let cp = val_str(&r, "container_path");
                if !cp.is_empty() {
                    known.insert(cp.to_lowercase());
                }
            }
        }
        known
    }

    pub fn get_media(&self, media_id: i64) -> Option<Value> {
        self.conn
            .query_one("SELECT * FROM media_files WHERE id = ?", &[media_id.into()])
            .ok()
            .flatten()
            .map(normalize_media_row)
    }

    pub fn list_media(
        &self,
        media_type: Option<&str>,
        source: Option<&str>,
        search: Option<&str>,
        album: Option<&str>,
        artist: Option<&str>,
        genre: Option<&str>,
        folder: Option<&str>,
        favorite: bool,
        smart: Option<&str>,
        sort: &str,
        limit: usize,
        offset: usize,
    ) -> (Vec<Value>, i64) {
        let mut conds: Vec<String> = vec![VALID_MEDIA_SIZE_SQL.to_string()];
        let mut params: Vec<SqlVal> = Vec::new();

        if let Some(mt) = media_type {
            if !mt.is_empty() && mt != "all" {
                conds.push("media_type = ?".into());
                params.push(mt.into());
            }
        }
        if let Some(src) = source {
            if !src.is_empty() && src != "all" {
                if src == "gdrive" {
                    conds.push("source IN ('gdrive', 'gdrive_local')".into());
                } else if src == "onedrive" {
                    conds.push("source IN ('onedrive', 'onedrive_local')".into());
                } else {
                    conds.push("source = ?".into());
                    params.push(src.into());
                }
            }
        }
        if let Some(alb) = album {
            if !alb.is_empty() {
                conds.push("album = ?".into());
                params.push(alb.into());
            }
        }
        if let Some(art) = artist {
            if !art.is_empty() {
                conds.push("artist = ?".into());
                params.push(art.into());
            }
        }
        if let Some(g) = genre {
            if !g.is_empty() {
                conds.push("genre = ?".into());
                params.push(g.into());
            }
        }
        if favorite {
            conds.push("is_favorite = 1".into());
        }
        if let Some(q) = search {
            let qt = q.trim();
            if !qt.is_empty() {
                let pat = format!("%{qt}%");
                conds.push("(title LIKE ? OR artist LIKE ? OR album LIKE ? OR genre LIKE ? OR format LIKE ? OR file_name LIKE ?)".into());
                for _ in 0..6 {
                    params.push(pat.clone().into());
                }
            }
        }
        if let Some(sm) = smart {
            match sm {
                "dsd" => conds.push("(is_dsd = 1 OR UPPER(format) IN ('DSF','DFF','DSD'))".into()),
                "hires" => conds.push("(is_hires = 1 OR bit_depth >= 24 OR sample_rate >= 88200)".into()),
                "lossless" => conds.push("UPPER(format) IN ('FLAC','WAV','DSF','DFF','DSD','AIFF','ALAC','APE')".into()),
                "classical" => conds.push("(LOWER(genre) LIKE '%class%' OR LOWER(genre) LIKE '%jazz%' OR LOWER(genre) LIKE '%acoustic%')".into()),
                "audiophile" => conds.push("(is_dsd = 1 OR is_hires = 1 OR LOWER(genre) LIKE '%audiophile%' OR LOWER(album) LIKE '%audiophile%')".into()),
                "vinyl" => conds.push("(is_favorite = 1 OR play_count >= 1)".into()),
                "recent" => conds.push("last_played > 0".into()),
                "video" => conds.push("media_type = 'video'".into()),
                _ => {}
            }
        }

        let order_sql = match sort {
            "title_asc" => "title COLLATE NOCASE ASC",
            "artist_asc" => "artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC, track_number ASC",
            "album_asc" => "album COLLATE NOCASE ASC, track_number ASC, title COLLATE NOCASE ASC",
            "quality_desc" => "is_dsd DESC, is_hires DESC, sample_rate DESC, bit_depth DESC, title COLLATE NOCASE ASC",
            "played_desc" => "last_played DESC, play_count DESC, added_at DESC",
            _ => "added_at DESC, id DESC",
        };
        let where_sql = if conds.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conds.join(" AND "))
        };

        // Folder filter needs exact parent-dir matching (handles CUE/NRG container_path cleanly!)
        if let Some(fdir) = folder {
            if !fdir.trim().is_empty() {
                let target_norm = fdir.trim().trim_end_matches(&['\\', '/'][..]).to_lowercase();
                let sql = format!("SELECT * FROM media_files {where_sql} ORDER BY track_number ASC, title COLLATE NOCASE ASC");
                let rows = self.conn.query_json(&sql, &params).unwrap_or_default();
                let mut matched = Vec::new();
                for r in rows {
                    let cp = val_str(&r, "container_path");
                    let fp = if !cp.is_empty() { cp } else { val_str(&r, "file_path") };
                    let parent = Path::new(&fp)
                        .parent()
                        .map(|p| p.to_string_lossy().trim_end_matches(&['\\', '/'][..]).to_lowercase())
                        .unwrap_or_default();
                    if parent == target_norm {
                        matched.push(normalize_media_row(r));
                    }
                }
                let total = matched.len() as i64;
                let sliced = matched.into_iter().skip(offset).take(limit).collect();
                return (sliced, total);
            }
        }

        let count_sql = format!("SELECT COUNT(*) AS c FROM media_files {where_sql}");
        let total = self
            .conn
            .query_one(&count_sql, &params)
            .ok()
            .flatten()
            .map(|r| val_i64(&r, "c"))
            .unwrap_or(0);

        let mut qparams = params;
        qparams.push((limit as i64).into());
        qparams.push((offset as i64).into());
        let sql = format!("SELECT * FROM media_files {where_sql} ORDER BY {order_sql} LIMIT ? OFFSET ?");
        let items = self
            .conn
            .query_json(&sql, &qparams)
            .unwrap_or_default()
            .into_iter()
            .map(normalize_media_row)
            .collect();
        (items, total)
    }

    pub fn toggle_favorite(&self, media_id: i64) -> Option<Value> {
        let cur = self.get_media(media_id)?;
        let next = if cur.get("is_favorite").and_then(|v| v.as_bool()).unwrap_or(false) { 0 } else { 1 };
        let _ = self.conn.execute(
            "UPDATE media_files SET is_favorite = ? WHERE id = ?",
            &[next.into(), media_id.into()],
        );
        self.get_media(media_id)
    }

    pub fn record_play(&self, media_id: i64, duration: f64) {
        let now = now_ts();
        if duration > 0.0 {
            let _ = self.conn.execute(
                "UPDATE media_files SET play_count = play_count + 1, last_played = ?, duration = CASE WHEN duration <= 0 THEN ? ELSE duration END WHERE id = ?",
                &[now.into(), duration.into(), media_id.into()],
            );
        } else {
            let _ = self.conn.execute(
                "UPDATE media_files SET play_count = play_count + 1, last_played = ? WHERE id = ?",
                &[now.into(), media_id.into()],
            );
        }
    }

    pub fn delete_media(&self, media_id: i64) {
        let _ = self.conn.execute("DELETE FROM media_files WHERE id = ?", &[media_id.into()]);
    }

    pub fn get_albums(&self, art_dir: &Path) -> Vec<Value> {
        let rows = self
            .conn
            .query_json(
                r#"
                SELECT album,
                       MAX(artist) AS artist,
                       COUNT(*) AS track_count,
                       SUM(duration) AS total_duration,
                       MAX(artwork_path) AS artwork_path,
                       MAX(is_hires) AS is_hires,
                       MAX(is_dsd) AS is_dsd,
                       MAX(sample_rate) AS max_sample_rate,
                       MAX(bit_depth) AS max_bit_depth,
                       MAX(format) AS format,
                       MAX(year) AS year
                FROM media_files
                WHERE media_type = 'audio' AND (file_size >= 1048576 OR (container_path != '' AND file_size = 0 AND duration >= 15))
                GROUP BY album
                ORDER BY album COLLATE NOCASE ASC
                "#,
                &[],
            )
            .unwrap_or_default();

        // Dominant folder per album (folder containing the most tracks of that album)
        let mut album_folder_counts: HashMap<String, HashMap<String, usize>> = HashMap::new();
        if let Ok(frows) = self.conn.query_json(
            "SELECT album, file_path, container_path FROM media_files WHERE media_type = 'audio' AND (file_size >= 1048576 OR (container_path != '' AND file_size = 0 AND duration >= 15))",
            &[],
        ) {
            for r in frows {
                let alb = val_str(&r, "album");
                let cp = val_str(&r, "container_path");
                let fp = if !cp.is_empty() { cp } else { val_str(&r, "file_path") };
                if let Some(p) = Path::new(&fp).parent() {
                    let dir = p.to_string_lossy().to_string();
                    if !dir.is_empty() {
                        *album_folder_counts.entry(alb).or_default().entry(dir).or_insert(0) += 1;
                    }
                }
            }
        }

        let mut out = Vec::with_capacity(rows.len());
        for mut r in rows {
            let alb = val_str(&r, "album");
            let dom_dir = album_folder_counts
                .get(&alb)
                .and_then(|m| m.iter().max_by_key(|(_, c)| *c).map(|(k, _)| k.clone()))
                .unwrap_or_default();

            let mut thumb_url = String::new();
            let mut thumb_is_front = false;
            if !dom_dir.is_empty() {
                let md = format!("{:x}", md5::compute(dom_dir.to_lowercase().as_bytes()));
                let front_name = format!("front_{}.jpg", &md[..16]);
                if art_dir.join(&front_name).is_file() {
                    thumb_url = format!("/art/{front_name}");
                    thumb_is_front = true;
                } else {
                    thumb_url = format!("/api/folder-thumb?path={}", urlencoding::encode(&dom_dir));
                }
            }
            let art_p = val_str(&r, "artwork_path");
            if thumb_url.is_empty() && !art_p.is_empty() {
                thumb_url = format!("/art/{art_p}");
            }

            let is_hires = val_i64(&r, "is_hires") != 0;
            let is_dsd = val_i64(&r, "is_dsd") != 0;
            r.insert("is_hires".into(), Value::Bool(is_hires));
            r.insert("is_dsd".into(), Value::Bool(is_dsd));
            r.insert("top_format".into(), Value::String(val_str(&r, "format")));
            r.insert("folder_path".into(), Value::String(dom_dir));
            r.insert("thumb_url".into(), Value::String(thumb_url));
            r.insert("thumb_is_front".into(), Value::Bool(thumb_is_front));
            out.push(Value::Object(r));
        }
        out
    }

    pub fn get_folders(&self, art_dir: &Path) -> Vec<Value> {
        let rows = self
            .conn
            .query_json(
                "SELECT file_path, container_path, artist, album, format, duration, sample_rate, bit_depth, is_hires, is_dsd, artwork_path, source FROM media_files WHERE media_type = 'audio' AND (file_size >= 1048576 OR (container_path != '' AND file_size = 0 AND duration >= 15))",
                &[],
            )
            .unwrap_or_default();

        struct Agg {
            folder_path: String,
            folder_name: String,
            parent_name: String,
            artist: String,
            albums: HashSet<String>,
            track_count: i64,
            total_duration: f64,
            artwork_path: String,
            top_format: String,
            max_sr: i64,
            max_bd: i64,
            is_hires: bool,
            is_dsd: bool,
            source: String,
        }

        let mut map: HashMap<String, Agg> = HashMap::new();
        for r in rows {
            let cp = val_str(&r, "container_path");
            let fp = if !cp.is_empty() { cp } else { val_str(&r, "file_path") };
            let p = Path::new(&fp);
            let dir = p
                .parent()
                .map(|d| d.to_string_lossy().trim_end_matches(&['\\', '/'][..]).to_string())
                .unwrap_or_else(|| "Music".into());
            let key = dir.to_lowercase();
            let entry = map.entry(key).or_insert_with(|| {
                let dp = Path::new(&dir);
                let fname = dp.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| dir.clone());
                let pname = dp.parent().and_then(|x| x.file_name()).map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                Agg {
                    folder_path: dir.clone(),
                    folder_name: fname,
                    parent_name: pname,
                    artist: val_str(&r, "artist"),
                    albums: HashSet::new(),
                    track_count: 0,
                    total_duration: 0.0,
                    artwork_path: String::new(),
                    top_format: val_str(&r, "format"),
                    max_sr: 0,
                    max_bd: 0,
                    is_hires: false,
                    is_dsd: false,
                    source: val_str(&r, "source"),
                }
            });
            entry.track_count += 1;
            entry.total_duration += val_f64(&r, "duration");
            let alb = val_str(&r, "album");
            if !alb.is_empty() {
                entry.albums.insert(alb);
            }
            let art_p = val_str(&r, "artwork_path");
            if entry.artwork_path.is_empty() && !art_p.is_empty() {
                entry.artwork_path = art_p;
            }
            let sr = val_i64(&r, "sample_rate");
            let bd = val_i64(&r, "bit_depth");
            if sr > entry.max_sr {
                entry.max_sr = sr;
                entry.top_format = val_str(&r, "format");
            }
            if bd > entry.max_bd {
                entry.max_bd = bd;
            }
            if val_i64(&r, "is_hires") != 0 { entry.is_hires = true; }
            if val_i64(&r, "is_dsd") != 0 { entry.is_dsd = true; }
        }

        let mut list: Vec<Value> = map
            .into_values()
            .map(|a| {
                let md = format!("{:x}", md5::compute(a.folder_path.to_lowercase().as_bytes()));
                let front_name = format!("front_{}.jpg", &md[..16]);
                let (thumb_url, thumb_is_front) = if art_dir.join(&front_name).is_file() {
                    (format!("/art/{front_name}"), true)
                } else if !a.folder_path.is_empty() {
                    (format!("/api/folder-thumb?path={}", urlencoding::encode(&a.folder_path)), false)
                } else if !a.artwork_path.is_empty() {
                    (format!("/art/{}", a.artwork_path), false)
                } else {
                    (String::new(), false)
                };
                json!({
                    "folder_path": a.folder_path,
                    "folder_name": a.folder_name,
                    "parent_name": a.parent_name,
                    "artist": a.artist,
                    "track_count": a.track_count,
                    "album_count": a.albums.len(),
                    "total_duration": a.total_duration,
                    "artwork_path": a.artwork_path,
                    "thumb_url": thumb_url,
                    "thumb_is_front": thumb_is_front,
                    "top_format": a.top_format,
                    "max_sample_rate": a.max_sr,
                    "max_bit_depth": a.max_bd,
                    "is_hires": a.is_hires,
                    "is_dsd": a.is_dsd,
                    "source": a.source,
                })
            })
            .collect();
        list.sort_by(|a, b| {
            let na = a.get("folder_name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let nb = b.get("folder_name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            na.cmp(&nb)
        });
        list
    }

    pub fn get_artists(&self, art_dir: &Path) -> Vec<Value> {
        let rows = self
            .conn
            .query_json(
                r#"
                SELECT m.artist, COUNT(*) AS track_count, COUNT(DISTINCT m.album) AS album_count,
                       MAX(m.artwork_path) AS artwork_path,
                       MAX(COALESCE(ab.thumbnail, '')) AS artist_photo
                FROM media_files m
                LEFT JOIN artist_bios ab ON ab.artist_key = LOWER(TRIM(m.artist))
                WHERE m.media_type = 'audio' AND (m.file_size >= 1048576 OR (m.container_path != '' AND m.file_size = 0 AND m.duration >= 15))
                GROUP BY m.artist
                ORDER BY m.artist COLLATE NOCASE ASC
                "#,
                &[],
            )
            .unwrap_or_default();

        // Compute dominant folder per artist so each artist card uses front.jpg from their folder!
        let mut artist_folder_counts: HashMap<String, HashMap<String, usize>> = HashMap::new();
        if let Ok(path_rows) = self.conn.query_json(
            "SELECT artist, file_path, container_path FROM media_files WHERE media_type = 'audio' AND (file_size >= 1048576 OR (container_path != '' AND file_size = 0 AND duration >= 15))",
            &[],
        ) {
            for pr in path_rows {
                let ar = val_str(&pr, "artist");
                let cp = val_str(&pr, "container_path");
                let fp = if !cp.is_empty() { cp } else { val_str(&pr, "file_path") };
                if let Some(p) = Path::new(&fp).parent() {
                    let dir = p.to_string_lossy().trim_end_matches(&['\\', '/'][..]).to_string();
                    if !dir.is_empty() {
                        *artist_folder_counts.entry(ar).or_default().entry(dir).or_insert(0) += 1;
                    }
                }
            }
        }

        let mut out = Vec::with_capacity(rows.len());
        for mut r in rows {
            let ar = val_str(&r, "artist");
            let dom_dir = artist_folder_counts
                .get(&ar)
                .and_then(|m| m.iter().max_by_key(|(_, c)| *c).map(|(k, _)| k.clone()))
                .unwrap_or_default();

            let mut thumb_url = String::new();
            let mut thumb_is_front = false;
            if !dom_dir.is_empty() {
                let md = format!("{:x}", md5::compute(dom_dir.to_lowercase().as_bytes()));
                let front_name = format!("front_{}.jpg", &md[..16]);
                if art_dir.join(&front_name).is_file() {
                    thumb_url = format!("/art/{front_name}");
                    thumb_is_front = true;
                } else {
                    thumb_url = format!("/api/folder-thumb?path={}&front_only=1", urlencoding::encode(&dom_dir));
                }
            }
            let art_p = val_str(&r, "artwork_path");
            if thumb_url.is_empty() && !art_p.is_empty() {
                thumb_url = format!("/art/{art_p}");
            }
            r.insert("folder_path".into(), Value::String(dom_dir));
            r.insert("thumb_url".into(), Value::String(thumb_url));
            r.insert("thumb_is_front".into(), Value::Bool(thumb_is_front));
            out.push(Value::Object(r));
        }
        out
    }

    pub fn get_stats(&self) -> Value {
        let mut stats = self
            .conn
            .query_one(
                r#"
                SELECT
                    COUNT(*) AS total_files,
                    COALESCE(SUM(CASE WHEN media_type = 'audio' THEN 1 ELSE 0 END), 0) AS audio_count,
                    COALESCE(SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END), 0) AS video_count,
                    COALESCE(SUM(CASE WHEN is_dsd = 1 THEN 1 ELSE 0 END), 0) AS dsd_count,
                    COALESCE(SUM(CASE WHEN is_hires = 1 THEN 1 ELSE 0 END), 0) AS hires_count,
                    COALESCE(SUM(CASE WHEN UPPER(format) IN ('FLAC','WAV','DSF','DFF','DSD','AIFF','ALAC','APE') THEN 1 ELSE 0 END), 0) AS lossless_count,
                    COALESCE(SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END), 0) AS favorites_count,
                    COUNT(DISTINCT album) AS album_count,
                    COUNT(DISTINCT artist) AS artist_count,
                    COALESCE(SUM(file_size), 0) AS total_size
                FROM media_files
                WHERE file_size >= 1048576 OR (container_path != '' AND file_size = 0 AND duration >= 15)
                "#,
                &[],
            )
            .ok()
            .flatten()
            .unwrap_or_default();

        let pl_cnt = self
            .conn
            .query_one("SELECT COUNT(*) AS c FROM playlists", &[])
            .ok()
            .flatten()
            .map(|r| val_i64(&r, "c"))
            .unwrap_or(0);
        let yt_cnt = self
            .conn
            .query_one("SELECT COUNT(*) AS c FROM youtube_items", &[])
            .ok()
            .flatten()
            .map(|r| val_i64(&r, "c"))
            .unwrap_or(0);
        stats.insert("playlists_count".into(), Value::from(pl_cnt));
        stats.insert("youtube_count".into(), Value::from(yt_cnt));
        Value::Object(stats)
    }

    // ---------- Playlists ----------
    pub fn list_playlists(&self) -> Vec<Value> {
        self.conn
            .query_json(
                r#"
                SELECT p.*, COUNT(pi.id) AS item_count
                FROM playlists p
                LEFT JOIN playlist_items pi ON p.id = pi.playlist_id
                GROUP BY p.id
                ORDER BY p.created_at DESC
                "#,
                &[],
            )
            .unwrap_or_default()
            .into_iter()
            .map(Value::Object)
            .collect()
    }

    pub fn create_playlist(&self, name: &str, description: &str, cover_color: &str) -> Value {
        let now = now_ts();
        let color = if cover_color.is_empty() { "#e2b76e" } else { cover_color };
        let (pid, _) = self
            .conn
            .execute(
                "INSERT INTO playlists(name, description, cover_color, created_at) VALUES (?, ?, ?, ?)",
                &[name.trim().into(), description.trim().into(), color.into(), now.into()],
            )
            .unwrap_or((0, 0));
        let mut row = self
            .conn
            .query_one("SELECT * FROM playlists WHERE id = ?", &[pid.into()])
            .ok()
            .flatten()
            .unwrap_or_default();
        row.insert("item_count".into(), Value::from(0));
        Value::Object(row)
    }

    pub fn delete_playlist(&self, pid: i64) {
        let _ = self.conn.execute("DELETE FROM playlists WHERE id = ?", &[pid.into()]);
    }

    pub fn add_to_playlist(&self, pid: i64, media_id: i64) {
        let pos = self
            .conn
            .query_one(
                "SELECT COALESCE(MAX(position), 0) + 1 AS p FROM playlist_items WHERE playlist_id = ?",
                &[pid.into()],
            )
            .ok()
            .flatten()
            .map(|r| val_i64(&r, "p"))
            .unwrap_or(1);
        let _ = self.conn.execute(
            "INSERT OR IGNORE INTO playlist_items(playlist_id, media_id, position, added_at) VALUES (?, ?, ?, ?)",
            &[pid.into(), media_id.into(), pos.into(), now_ts().into()],
        );
    }

    pub fn remove_from_playlist(&self, pid: i64, media_id: i64) {
        let _ = self.conn.execute(
            "DELETE FROM playlist_items WHERE playlist_id = ? AND media_id = ?",
            &[pid.into(), media_id.into()],
        );
    }

    pub fn get_playlist_tracks(&self, pid: i64) -> Vec<Value> {
        self.conn
            .query_json(
                r#"
                SELECT m.* FROM media_files m
                JOIN playlist_items pi ON m.id = pi.media_id
                WHERE pi.playlist_id = ?
                ORDER BY pi.position ASC, pi.id ASC
                "#,
                &[pid.into()],
            )
            .unwrap_or_default()
            .into_iter()
            .map(normalize_media_row)
            .collect()
    }

    // ---------- Lyrics ----------
    pub fn get_lyrics(&self, media_id: i64) -> Option<Value> {
        self.conn
            .query_one(
                "SELECT media_id, lyrics_text, source, updated_at FROM lyrics WHERE media_id = ?",
                &[media_id.into()],
            )
            .ok()
            .flatten()
            .map(Value::Object)
    }

    pub fn save_lyrics(&self, media_id: i64, text: &str, source: &str) -> Value {
        let now = now_ts();
        let src = if source.trim().is_empty() { "user" } else { source.trim() };
        let _ = self.conn.execute(
            r#"
            INSERT INTO lyrics(media_id, lyrics_text, source, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(media_id) DO UPDATE SET
                lyrics_text = excluded.lyrics_text,
                source = excluded.source,
                updated_at = excluded.updated_at
            "#,
            &[media_id.into(), text.into(), src.into(), now.into()],
        );
        json!({ "media_id": media_id, "lyrics": text, "source": src, "updated_at": now })
    }

    pub fn export_all_artist_bios(&self) -> Vec<Value> {
        self.conn
            .query_json(
                "SELECT artist_key, artist_name, summary, description, thumbnail, wiki_url, source, profile_json, updated_at FROM artist_bios ORDER BY artist_name COLLATE NOCASE",
                &[],
            )
            .unwrap_or_default()
            .into_iter()
            .map(Value::Object)
            .collect()
    }

    pub fn export_all_lyrics_with_meta(&self) -> Vec<Value> {
        self.conn
            .query_json(
                r#"
                SELECT l.media_id, l.lyrics_text, l.source, l.updated_at,
                       m.file_name, m.title, m.artist, m.album
                FROM lyrics l
                LEFT JOIN media_files m ON m.id = l.media_id
                WHERE TRIM(l.lyrics_text) != ''
                ORDER BY l.updated_at DESC
                "#,
                &[],
            )
            .unwrap_or_default()
            .into_iter()
            .map(Value::Object)
            .collect()
    }

    pub fn find_media_id_for_lyrics(&self, file_name: &str, title: &str, artist: &str) -> Option<i64> {
        let fn_clean = file_name.trim();
        let t_clean = title.trim();
        let a_clean = artist.trim();
        if !t_clean.is_empty() && !a_clean.is_empty() {
            if let Ok(Some(row)) = self.conn.query_one(
                "SELECT id FROM media_files WHERE LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?) LIMIT 1",
                &[t_clean.into(), a_clean.into()],
            ) {
                if let Some(id) = row.get("id").and_then(|v| v.as_i64()) {
                    return Some(id);
                }
            }
        }
        if !fn_clean.is_empty() {
            if let Ok(Some(row)) = self.conn.query_one(
                "SELECT id FROM media_files WHERE LOWER(file_name) = LOWER(?) LIMIT 1",
                &[fn_clean.into()],
            ) {
                if let Some(id) = row.get("id").and_then(|v| v.as_i64()) {
                    return Some(id);
                }
            }
        }
        None
    }

    // ---------- Artist Bios & Rich Offline Artist Profiles ----------
    pub fn get_artist_bio(&self, artist_name: &str) -> Option<Value> {
        let key = artist_name.trim().to_lowercase();
        if key.is_empty() {
            return None;
        }
        let mut map = self
            .conn
            .query_one("SELECT * FROM artist_bios WHERE artist_key = ?", &[key.into()])
            .ok()
            .flatten()?;
        if let Some(pstr) = map.get("profile_json").and_then(|v| v.as_str()).map(|s| s.to_string()) {
            if !pstr.trim().is_empty() {
                if let Ok(Value::Object(prof)) = serde_json::from_str::<Value>(&pstr) {
                    for (k, v) in prof {
                        if !map.contains_key(&k) || matches!(k.as_str(), "mbid" | "wikidata_id" | "real_name" | "aliases" | "birth_date" | "birth_place" | "nationality" | "career_start" | "genres" | "awards" | "backdrop" | "logo" | "images" | "links" | "sources") {
                            map.insert(k, v);
                        }
                    }
                }
            }
        }
        Some(Value::Object(map))
    }

    pub fn save_artist_bio(
        &self,
        artist_name: &str,
        summary: &str,
        description: &str,
        thumbnail: &str,
        wiki_url: &str,
        source: &str,
    ) -> Value {
        self.save_artist_profile(artist_name, summary, description, thumbnail, wiki_url, source, "")
    }

    pub fn save_artist_profile(
        &self,
        artist_name: &str,
        summary: &str,
        description: &str,
        thumbnail: &str,
        wiki_url: &str,
        source: &str,
        profile_json: &str,
    ) -> Value {
        let clean = artist_name.trim();
        let key = clean.to_lowercase();
        let now = now_ts();
        let src = if source.trim().is_empty() { "user" } else { source.trim() };
        let _ = self.conn.execute(
            r#"
            INSERT INTO artist_bios(artist_key, artist_name, summary, description, thumbnail, wiki_url, source, profile_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(artist_key) DO UPDATE SET
                artist_name = excluded.artist_name,
                summary = excluded.summary,
                description = CASE WHEN excluded.description != '' THEN excluded.description ELSE artist_bios.description END,
                thumbnail = CASE WHEN excluded.thumbnail != '' THEN excluded.thumbnail ELSE artist_bios.thumbnail END,
                wiki_url = CASE WHEN excluded.wiki_url != '' THEN excluded.wiki_url ELSE artist_bios.wiki_url END,
                source = excluded.source,
                profile_json = CASE WHEN excluded.profile_json != '' THEN excluded.profile_json ELSE artist_bios.profile_json END,
                updated_at = excluded.updated_at
            "#,
            &[
                key.into(),
                clean.into(),
                summary.into(),
                description.into(),
                thumbnail.into(),
                wiki_url.into(),
                src.into(),
                profile_json.into(),
                now.into(),
            ],
        );
        self.get_artist_bio(clean).unwrap_or_else(|| {
            json!({
                "artist_name": clean,
                "summary": summary,
                "description": description,
                "thumbnail": thumbnail,
                "wiki_url": wiki_url,
                "source": src,
                "updated_at": now,
            })
        })
    }

    pub fn get_artist_library_stats(&self, artist_name: &str) -> Value {
        let clean = artist_name.trim();
        if clean.is_empty() {
            return json!({ "track_count": 0, "album_count": 0, "albums": [] });
        }
        let row = self
            .conn
            .query_one(
                "SELECT COUNT(*) AS track_count, COUNT(DISTINCT album) AS album_count FROM media_files WHERE media_type = 'audio' AND LOWER(artist) = LOWER(?)",
                &[clean.into()],
            )
            .ok()
            .flatten()
            .unwrap_or_default();
        json!({
            "track_count": val_i64(&row, "track_count"),
            "album_count": val_i64(&row, "album_count"),
            "albums": []
        })
    }

    // ---------- YouTube & Cloud ----------
    pub fn list_youtube(&self) -> Vec<Value> {
        let mut rows = self
            .conn
            .query_json("SELECT * FROM youtube_items ORDER BY added_at DESC", &[])
            .unwrap_or_default();
        for r in &mut rows {
            let vid = val_str(r, "video_id");
            let pl = val_str(r, "playlist_name");
            let cat = val_str(r, "category");
            if pl.is_empty() && !cat.is_empty() {
                r.insert("playlist_name".into(), Value::String(cat));
            }
            if val_str(r, "thumbnail").is_empty() && !vid.is_empty() {
                r.insert("thumbnail".into(), Value::String(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")));
            }
        }
        rows.into_iter().map(Value::Object).collect()
    }

    pub fn save_youtube(&self, video_id: &str, title: &str, channel: &str, playlist_name: &str, thumb: &str) -> Value {
        let vid = video_id.trim();
        if vid.is_empty() {
            return json!({});
        }
        let now = now_ts();
        let final_title = if title.trim().is_empty() {
            format!("YouTube ({vid})")
        } else {
            title.trim().to_string()
        };
        let final_channel = if channel.trim().is_empty() { "YouTube" } else { channel.trim() };
        let final_pl = if playlist_name.trim().is_empty() { "Saved Videos" } else { playlist_name.trim() };
        let final_thumb = if thumb.trim().is_empty() {
            format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")
        } else {
            thumb.trim().to_string()
        };

        // Check existing row explicitly instead of ON CONFLICT(video_id) so legacy DBs without UNIQUE index work 100%!
        let existing_id = self
            .conn
            .query_one("SELECT id FROM youtube_items WHERE video_id = ? LIMIT 1", &[vid.into()])
            .ok()
            .flatten()
            .map(|m| val_i64(&m, "id"))
            .unwrap_or(0);

        if existing_id > 0 {
            let _ = self.conn.execute(
                "UPDATE youtube_items SET title = ?, channel = ?, playlist_name = ?, thumbnail = ?, added_at = ?, last_played_at = ? WHERE id = ?",
                &[
                    final_title.into(),
                    final_channel.into(),
                    final_pl.into(),
                    final_thumb.into(),
                    now.into(),
                    now.into(),
                    existing_id.into(),
                ],
            );
        } else {
            let _ = self.conn.execute(
                "INSERT INTO youtube_items(video_id, title, channel, thumbnail, playlist_name, added_at, last_played_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                &[
                    vid.into(),
                    final_title.into(),
                    final_channel.into(),
                    final_thumb.into(),
                    final_pl.into(),
                    now.into(),
                    now.into(),
                ],
            );
        }

        self.conn
            .query_one("SELECT * FROM youtube_items WHERE video_id = ? LIMIT 1", &[vid.into()])
            .ok()
            .flatten()
            .map(Value::Object)
            .unwrap_or(json!({}))
    }

    pub fn delete_youtube(&self, id: i64) {
        let _ = self.conn.execute("DELETE FROM youtube_items WHERE id = ?", &[id.into()]);
    }

    pub fn get_cloud_configs(&self) -> Value {
        let mut out = Map::new();
        if let Ok(rows) = self.conn.query_json("SELECT * FROM cloud_configs", &[]) {
            for mut r in rows {
                let prov = val_str(&r, "provider");
                let has_tok = !val_str(&r, "access_token").is_empty();
                r.remove("access_token");
                r.remove("refresh_token");
                r.remove("client_secret");
                r.insert("connected".into(), Value::Bool(has_tok));
                out.insert(prov, Value::Object(r));
            }
        }
        Value::Object(out)
    }

    pub fn repair_bad_artists(&self) -> (usize, usize) {
        let rows = self
            .conn
            .query_json(
                "SELECT id, file_path, container_path, file_name, title, artist, album FROM media_files WHERE media_type = 'audio'",
                &[],
            )
            .unwrap_or_default();
        let checked = rows.len();
        let mut updated = 0usize;
        for r in rows {
            let id = val_i64(&r, "id");
            let cur_artist = val_str(&r, "artist");
            if !crate::scanner::is_bad_artist_name(&cur_artist) {
                continue;
            }
            let cp = val_str(&r, "container_path");
            let fp = if !cp.is_empty() { cp } else { val_str(&r, "file_path") };
            let alb = val_str(&r, "album");
            let fname = val_str(&r, "file_name");
            if let Some(better) = crate::scanner::infer_artist_from_context(&fp, &alb, &fname) {
                if !crate::scanner::is_bad_artist_name(&better) && better != cur_artist {
                    let _ = self.conn.execute(
                        "UPDATE media_files SET artist = ? WHERE id = ?",
                        &[better.into(), id.into()],
                    );
                    updated += 1;
                }
            }
        }
        (checked, updated)
    }
}
