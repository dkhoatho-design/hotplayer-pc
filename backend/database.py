"""SQLite database layer for AURELIA Hi-Fi Music & Media Center."""

from __future__ import annotations

import json
import os
import sqlite3
import time
from pathlib import Path
from typing import Any, Dict, List, Optional


class AureliaDB:
    """Manages SQLite persistence for media files, playlists, cloud items, YouTube, and settings."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS media_files (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source TEXT NOT NULL DEFAULT 'local', -- local, gdrive, onedrive
                    file_path TEXT NOT NULL UNIQUE,
                    file_name TEXT NOT NULL,
                    media_type TEXT NOT NULL DEFAULT 'audio', -- audio, video
                    format TEXT NOT NULL DEFAULT 'UNKNOWN',
                    title TEXT NOT NULL,
                    artist TEXT NOT NULL DEFAULT 'Unknown Artist',
                    album TEXT NOT NULL DEFAULT 'Unknown Album',
                    genre TEXT NOT NULL DEFAULT 'Unknown',
                    year TEXT DEFAULT '',
                    track_number INTEGER DEFAULT 0,
                    duration REAL DEFAULT 0,
                    sample_rate INTEGER DEFAULT 0,
                    bit_depth INTEGER DEFAULT 0,
                    bitrate INTEGER DEFAULT 0,
                    channels INTEGER DEFAULT 2,
                    file_size INTEGER DEFAULT 0,
                    is_hires INTEGER DEFAULT 0,
                    is_dsd INTEGER DEFAULT 0,
                    is_favorite INTEGER DEFAULT 0,
                    rating INTEGER DEFAULT 0,
                    artwork_path TEXT DEFAULT '',
                    cloud_file_id TEXT DEFAULT '',
                    cloud_account_id INTEGER DEFAULT NULL,
                    subtitle_path TEXT DEFAULT '',
                    added_at REAL NOT NULL,
                    last_played_at REAL DEFAULT 0,
                    play_count INTEGER DEFAULT 0
                );

                CREATE INDEX IF NOT EXISTS idx_media_type ON media_files(media_type);
                CREATE INDEX IF NOT EXISTS idx_media_album ON media_files(album);
                CREATE INDEX IF NOT EXISTS idx_media_artist ON media_files(artist);
                CREATE INDEX IF NOT EXISTS idx_media_format ON media_files(format);
                CREATE INDEX IF NOT EXISTS idx_media_source ON media_files(source);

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
                    position INTEGER NOT NULL DEFAULT 0,
                    added_at REAL NOT NULL,
                    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
                    FOREIGN KEY (media_id) REFERENCES media_files(id) ON DELETE CASCADE,
                    UNIQUE(playlist_id, media_id)
                );

                CREATE TABLE IF NOT EXISTS scan_folders (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    folder_path TEXT NOT NULL UNIQUE,
                    label TEXT DEFAULT '',
                    added_at REAL NOT NULL,
                    last_scanned_at REAL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS playback_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    media_id INTEGER NOT NULL,
                    played_at REAL NOT NULL,
                    FOREIGN KEY (media_id) REFERENCES media_files(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS youtube_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    video_id TEXT NOT NULL UNIQUE,
                    title TEXT NOT NULL,
                    channel TEXT DEFAULT 'YouTube',
                    thumbnail TEXT DEFAULT '',
                    playlist_name TEXT DEFAULT 'Saved Videos',
                    added_at REAL NOT NULL,
                    last_played_at REAL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS cloud_configs (
                    provider TEXT PRIMARY KEY, -- gdrive, onedrive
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
                    FOREIGN KEY (media_id) REFERENCES media_files(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS artist_bios (
                    artist_key TEXT PRIMARY KEY,
                    artist_name TEXT NOT NULL,
                    summary TEXT NOT NULL DEFAULT '',
                    description TEXT DEFAULT '',
                    thumbnail TEXT DEFAULT '',
                    wiki_url TEXT DEFAULT '',
                    source TEXT DEFAULT 'wikipedia',
                    updated_at REAL NOT NULL
                );
                """
            )
            defaults = {
                "player_mode": "vinyl",
                "volume": "0.5",
                "vinyl_crackle": "false",
                "cassette_theme": "silver",
                "engine_preference": "auto",
                "mpv_exclusive": "false",
                "audio_device": "auto",
                "output_profile": "webaudio",
                "accent_color": "#e2b76e",
                "eq_enabled": "false",
                "eq_gains": json.dumps([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
            }
            for k, v in defaults.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                    (k, v),
                )
            # One-time migration: update legacy 85% default volume to 50% default
            migrated = conn.execute(
                "SELECT value FROM settings WHERE key = 'default_vol_50_migrated'"
            ).fetchone()
            if not migrated:
                conn.execute(
                    "UPDATE settings SET value = '0.5' WHERE key = 'volume' AND value IN ('0.85', '0.850', '85')"
                )
                conn.execute(
                    "INSERT OR REPLACE INTO settings(key, value) VALUES ('default_vol_50_migrated', 'true')"
                )
            # Seamless schema migration for existing aurelia.db databases
            existing_cols = {
                r["name"] for r in conn.execute("PRAGMA table_info(cloud_configs)").fetchall()
            }
            migrations = {
                "account_email": "TEXT DEFAULT ''",
                "client_id": "TEXT DEFAULT ''",
                "client_secret": "TEXT DEFAULT ''",
                "refresh_token": "TEXT DEFAULT ''",
                "token_expires_at": "REAL DEFAULT 0",
            }
            for col, col_def in migrations.items():
                if col not in existing_cols:
                    conn.execute(f"ALTER TABLE cloud_configs ADD COLUMN {col} {col_def}")

            media_cols = {
                r["name"] for r in conn.execute("PRAGMA table_info(media_files)").fetchall()
            }
            media_migrations = {
                "container_path": "TEXT DEFAULT ''",
                "cue_start": "REAL DEFAULT 0",
                "cue_end": "REAL DEFAULT 0",
                "byte_start": "INTEGER DEFAULT 0",
                "byte_end": "INTEGER DEFAULT 0",
            }
            for col, col_def in media_migrations.items():
                if col not in media_cols:
                    conn.execute(f"ALTER TABLE media_files ADD COLUMN {col} {col_def}")

            sf_cols = {
                r["name"] for r in conn.execute("PRAGMA table_info(scan_folders)").fetchall()
            }
            sf_migrations = {
                "include_subfolders": "INTEGER DEFAULT 1",
                "is_default": "INTEGER DEFAULT 1",
                "auto_sync": "INTEGER DEFAULT 1",
            }
            for col, col_def in sf_migrations.items():
                if col not in sf_cols:
                    conn.execute(f"ALTER TABLE scan_folders ADD COLUMN {col} {col_def}")

        # One-time fast zero-disk-I/O artist metadata repair for legacy misread category-folder artists
        with self._connect() as conn:
            done_rep = conn.execute(
                "SELECT value FROM settings WHERE key = 'artist_metadata_repair_v293'"
            ).fetchone()
        if not done_rep:
            try:
                self.repair_bad_artists_fast()
            except Exception:
                pass
            with self._connect() as conn:
                conn.execute(
                    "INSERT OR REPLACE INTO settings(key, value) VALUES ('artist_metadata_repair_v293', 'true')"
                )

        # One-time clear of legacy Wikipedia-only artist bio cache so Discogs/MusicBrainz/AllMusic take priority (keeps user-edited bios!)
        with self._connect() as conn:
            done_bio = conn.execute(
                "SELECT value FROM settings WHERE key = 'artist_bio_source_prio_v294'"
            ).fetchone()
            if not done_bio:
                conn.execute("DELETE FROM artist_bios WHERE source != 'user'")
                conn.execute(
                    "INSERT OR REPLACE INTO settings(key, value) VALUES ('artist_bio_source_prio_v294', 'true')"
                )

    # ---------- Settings ----------
    def get_settings(self) -> Dict[str, Any]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            out: Dict[str, Any] = {}
            for r in rows:
                val = r["value"]
                if val in ("true", "false"):
                    out[r["key"]] = val == "true"
                else:
                    try:
                        out[r["key"]] = json.loads(val)
                    except Exception:
                        out[r["key"]] = val
            return out

    def update_settings(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        with self._connect() as conn:
            for k, v in updates.items():
                if isinstance(v, bool):
                    sv = "true" if v else "false"
                elif isinstance(v, (dict, list)):
                    sv = json.dumps(v)
                else:
                    sv = str(v)
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (k, sv),
                )
        return self.get_settings()

    # ---------- Scan Folders / Default Music Library Folders ----------
    def add_scan_folder(
        self,
        folder_path: str,
        label: str = "",
        include_subfolders: bool = True,
        is_default: bool = True,
        auto_sync: bool = True,
    ) -> Dict[str, Any]:
        norm = os.path.normpath(folder_path)
        now = time.time()
        inc_i = 1 if include_subfolders else 0
        def_i = 1 if is_default else 0
        sync_i = 1 if auto_sync else 0
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO scan_folders(folder_path, label, added_at, last_scanned_at, include_subfolders, is_default, auto_sync)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(folder_path) DO UPDATE SET
                    label = CASE WHEN excluded.label != '' THEN excluded.label ELSE scan_folders.label END,
                    include_subfolders = excluded.include_subfolders,
                    is_default = excluded.is_default,
                    auto_sync = excluded.auto_sync,
                    last_scanned_at = excluded.last_scanned_at
                """,
                (norm, label or os.path.basename(norm) or norm, now, now, inc_i, def_i, sync_i),
            )
            row = conn.execute(
                "SELECT * FROM scan_folders WHERE folder_path = ?", (norm,)
            ).fetchone()
            return self._fmt_scan_folder(row)

    @staticmethod
    def _fmt_scan_folder(row: Any) -> Dict[str, Any]:
        d = dict(row)
        d["include_subfolders"] = bool(d.get("include_subfolders", 1))
        d["is_default"] = bool(d.get("is_default", 1))
        d["auto_sync"] = bool(d.get("auto_sync", 1))
        return d

    def update_scan_folder(
        self,
        folder_id: int,
        include_subfolders: Optional[bool] = None,
        auto_sync: Optional[bool] = None,
        is_default: Optional[bool] = None,
    ) -> Optional[Dict[str, Any]]:
        sets = []
        vals: List[Any] = []
        if include_subfolders is not None:
            sets.append("include_subfolders = ?")
            vals.append(1 if include_subfolders else 0)
        if auto_sync is not None:
            sets.append("auto_sync = ?")
            vals.append(1 if auto_sync else 0)
        if is_default is not None:
            sets.append("is_default = ?")
            vals.append(1 if is_default else 0)
        if not sets:
            return None
        vals.append(folder_id)
        with self._connect() as conn:
            conn.execute(f"UPDATE scan_folders SET {', '.join(sets)} WHERE id = ?", vals)
            row = conn.execute("SELECT * FROM scan_folders WHERE id = ?", (folder_id,)).fetchone()
            return self._fmt_scan_folder(row) if row else None

    def touch_scan_folder(self, folder_id: int) -> None:
        with self._connect() as conn:
            conn.execute("UPDATE scan_folders SET last_scanned_at = ? WHERE id = ?", (time.time(), folder_id))

    def list_scan_folders(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM scan_folders ORDER BY is_default DESC, added_at DESC"
            ).fetchall()
            return [self._fmt_scan_folder(r) for r in rows]

    def remove_scan_folder(self, folder_id: int, remove_tracks: bool = True) -> None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT folder_path FROM scan_folders WHERE id = ?", (folder_id,)
            ).fetchone()
            if row:
                if remove_tracks:
                    prefix = row["folder_path"]
                    conn.execute(
                        "DELETE FROM media_files WHERE source IN ('local', 'gdrive_local', 'onedrive_local') AND (file_path LIKE ? OR container_path LIKE ?)",
                        (prefix + "%", prefix + "%"),
                    )
                conn.execute("DELETE FROM scan_folders WHERE id = ?", (folder_id,))

    def get_existing_media_paths(self) -> set[str]:
        """Return set of normalized file_path & container_path already stored in SQLite (for ultra-fast incremental sync)."""
        out: set[str] = set()
        with self._connect() as conn:
            rows = conn.execute("SELECT file_path, container_path FROM media_files").fetchall()
        for r in rows:
            fp = (r["file_path"] or "").strip()
            cp = (r["container_path"] or "").strip()
            if fp:
                out.add(os.path.normcase(os.path.normpath(fp)))
                if "#track=" in fp:
                    out.add(os.path.normcase(os.path.normpath(fp.split("#track=")[0])))
            if cp:
                out.add(os.path.normcase(os.path.normpath(cp)))
        return out

    def repair_bad_artists_fast(self) -> Dict[str, int]:
        """Fast zero-disk-I/O metadata repair: fix tracks whose artist was misread as a category folder (e.g. 'Nhac', 'Hires - remastered', '_NHAC...')."""
        from backend.metadata import infer_artist_title_from_names, is_bad_artist_value

        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, file_path, container_path, file_name, title, artist, album FROM media_files"
            ).fetchall()

        updates: List[tuple] = []
        non_local_prefixes = ("http://", "https://", "content://", "gdrive://", "onedrive://")
        for r in rows:
            cur_artist = (r["artist"] or "").strip()
            if not is_bad_artist_value(cur_artist):
                continue
            fp = (r["container_path"] or r["file_path"] or "").split("#track=")[0].strip()
            fname = (r["file_name"] or "").strip()
            alb = (r["album"] or "").strip()
            parent_name = ""
            gp_name = ""
            if fp and not fp.lower().startswith(non_local_prefixes):
                p = Path(fp)
                parent_name = p.parent.name if p.parent else ""
                gp_name = p.parent.parent.name if (p.parent and p.parent.parent != p.parent) else ""
                if not fname:
                    fname = p.name
            new_artist, new_title, _ = infer_artist_title_from_names(
                fname or r["title"] or "", parent_name, gp_name, current_album=alb
            )
            # Only clean title if current title was raw filename or unchanged; always update misread artist!
            cur_title = (r["title"] or "").strip()
            final_title = cur_title
            if not final_title or (" - " in final_title and new_artist != "Unknown Artist" and new_artist.lower() in final_title.lower()):
                final_title = new_title or cur_title
            if new_artist != cur_artist or final_title != cur_title:
                updates.append((new_artist, final_title, r["id"]))

        if updates:
            with self._connect() as conn:
                conn.executemany(
                    "UPDATE media_files SET artist = ?, title = ? WHERE id = ?",
                    updates,
                )
        return {"checked": len(rows), "updated": len(updates)}

    # ---------- Media Files ----------
    def upsert_media(self, item: Dict[str, Any]) -> int:
        now = time.time()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO media_files (
                    source, file_path, file_name, media_type, format,
                    title, artist, album, genre, year, track_number,
                    duration, sample_rate, bit_depth, bitrate, channels,
                    file_size, is_hires, is_dsd, artwork_path,
                    cloud_file_id, subtitle_path, added_at,
                    container_path, cue_start, cue_end, byte_start, byte_end
                ) VALUES (
                    :source, :file_path, :file_name, :media_type, :format,
                    :title, :artist, :album, :genre, :year, :track_number,
                    :duration, :sample_rate, :bit_depth, :bitrate, :channels,
                    :file_size, :is_hires, :is_dsd, :artwork_path,
                    :cloud_file_id, :subtitle_path, :added_at,
                    :container_path, :cue_start, :cue_end, :byte_start, :byte_end
                )
                ON CONFLICT(file_path) DO UPDATE SET
                    source = excluded.source,
                    format = excluded.format,
                    title = excluded.title,
                    artist = excluded.artist,
                    album = excluded.album,
                    genre = excluded.genre,
                    year = excluded.year,
                    track_number = excluded.track_number,
                    duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE media_files.duration END,
                    sample_rate = CASE WHEN excluded.sample_rate > 0 THEN excluded.sample_rate ELSE media_files.sample_rate END,
                    bit_depth = CASE WHEN excluded.bit_depth > 0 THEN excluded.bit_depth ELSE media_files.bit_depth END,
                    bitrate = CASE WHEN excluded.bitrate > 0 THEN excluded.bitrate ELSE media_files.bitrate END,
                    channels = excluded.channels,
                    file_size = excluded.file_size,
                    is_hires = excluded.is_hires,
                    is_dsd = excluded.is_dsd,
                    artwork_path = CASE WHEN excluded.artwork_path != '' THEN excluded.artwork_path ELSE media_files.artwork_path END,
                    subtitle_path = CASE WHEN excluded.subtitle_path != '' THEN excluded.subtitle_path ELSE media_files.subtitle_path END,
                    container_path = excluded.container_path,
                    cue_start = excluded.cue_start,
                    cue_end = excluded.cue_end,
                    byte_start = excluded.byte_start,
                    byte_end = excluded.byte_end
                """,
                {
                    "source": item.get("source", "local"),
                    "file_path": item["file_path"],
                    "file_name": item.get("file_name", os.path.basename(item["file_path"])),
                    "media_type": item.get("media_type", "audio"),
                    "format": item.get("format", "UNKNOWN"),
                    "title": item.get("title", "Untitled"),
                    "artist": item.get("artist", "Unknown Artist"),
                    "album": item.get("album", "Unknown Album"),
                    "genre": item.get("genre", "Unknown"),
                    "year": str(item.get("year", "")),
                    "track_number": int(item.get("track_number", 0) or 0),
                    "duration": float(item.get("duration", 0) or 0),
                    "sample_rate": int(item.get("sample_rate", 0) or 0),
                    "bit_depth": int(item.get("bit_depth", 0) or 0),
                    "bitrate": int(item.get("bitrate", 0) or 0),
                    "channels": int(item.get("channels", 2) or 2),
                    "file_size": int(item.get("file_size", 0) or 0),
                    "is_hires": 1 if item.get("is_hires") else 0,
                    "is_dsd": 1 if item.get("is_dsd") else 0,
                    "artwork_path": item.get("artwork_path", ""),
                    "cloud_file_id": item.get("cloud_file_id", ""),
                    "subtitle_path": item.get("subtitle_path", ""),
                    "added_at": item.get("added_at", now),
                    "container_path": item.get("container_path", ""),
                    "cue_start": float(item.get("cue_start", 0) or 0),
                    "cue_end": float(item.get("cue_end", 0) or 0),
                    "byte_start": int(item.get("byte_start", 0) or 0),
                    "byte_end": int(item.get("byte_end", 0) or 0),
                },
            )
            row = conn.execute(
                "SELECT id FROM media_files WHERE file_path = ?", (item["file_path"],)
            ).fetchone()
            return int(row["id"])

    def get_media(self, media_id: int) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM media_files WHERE id = ?", (media_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_media(
        self,
        media_type: Optional[str] = None,
        source: Optional[str] = None,
        fmt: Optional[str] = None,
        smart: Optional[str] = None,
        search: Optional[str] = None,
        album: Optional[str] = None,
        artist: Optional[str] = None,
        folder: Optional[str] = None,
        sort: str = "added_desc",
        limit: int = 0,
    ) -> List[Dict[str, Any]]:
        clauses: List[str] = []
        params: List[Any] = []

        if media_type:
            clauses.append("media_type = ?")
            params.append(media_type)
        if source:
            if source == "gdrive":
                clauses.append("source IN ('gdrive', 'gdrive_local')")
            elif source == "onedrive":
                clauses.append("source IN ('onedrive', 'onedrive_local')")
            else:
                clauses.append("source = ?")
                params.append(source)
        if fmt:
            clauses.append("UPPER(format) = UPPER(?)")
            params.append(fmt)
        if album:
            clauses.append("album = ?")
            params.append(album)
        if artist:
            clauses.append("artist = ?")
            params.append(artist)

        if smart == "dsd":
            clauses.append("is_dsd = 1")
        elif smart == "hires":
            clauses.append("is_hires = 1")
        elif smart == "lossless":
            clauses.append("UPPER(format) IN ('FLAC','WAV','DSF','DFF','DSD','AIFF','ALAC','APE')")
        elif smart == "favorites":
            clauses.append("is_favorite = 1")
        elif smart == "recent":
            clauses.append("last_played_at > 0")
        elif smart == "video":
            clauses.append("media_type = 'video'")

        if search:
            like = f"%{search}%"
            clauses.append(
                "(title LIKE ? OR artist LIKE ? OR album LIKE ? OR genre LIKE ? OR format LIKE ?)"
            )
            params.extend([like, like, like, like, like])

        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""

        order_map = {
            "added_desc": "added_at DESC, id DESC",
            "title_asc": "title COLLATE NOCASE ASC",
            "artist_asc": "artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC, track_number ASC",
            "album_asc": "album COLLATE NOCASE ASC, track_number ASC, title COLLATE NOCASE ASC",
            "recent_played": "last_played_at DESC, play_count DESC",
            "quality_desc": "is_dsd DESC, is_hires DESC, sample_rate DESC, bit_depth DESC",
        }
        order = order_map.get(sort, "added_at DESC, id DESC")
        if smart == "recent":
            order = "last_played_at DESC"

        limit_sql = f" LIMIT {int(limit)}" if (limit and int(limit) > 0 and not folder) else ""
        with self._connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM media_files {where} ORDER BY {order}{limit_sql}", params
            ).fetchall()
            out = [dict(r) for r in rows]
        if folder:
            target_dir = os.path.normcase(os.path.normpath(folder))
            out = [
                it
                for it in out
                if os.path.normcase(
                    os.path.normpath(
                        os.path.dirname((it.get("container_path") or it.get("file_path") or "").split("#track=")[0])
                    )
                )
                == target_dir
            ]
            if limit and int(limit) > 0:
                out = out[: int(limit)]
        return out

    def toggle_favorite(self, media_id: int) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            conn.execute(
                "UPDATE media_files SET is_favorite = CASE WHEN is_favorite = 1 THEN 0 ELSE 1 END WHERE id = ?",
                (media_id,),
            )
            row = conn.execute(
                "SELECT * FROM media_files WHERE id = ?", (media_id,)
            ).fetchone()
            return dict(row) if row else None

    def record_play(self, media_id: int) -> None:
        now = time.time()
        with self._connect() as conn:
            conn.execute(
                "UPDATE media_files SET last_played_at = ?, play_count = play_count + 1 WHERE id = ?",
                (now, media_id),
            )
            conn.execute(
                "INSERT INTO playback_history(media_id, played_at) VALUES (?, ?)",
                (media_id, now),
            )

    def update_media_duration(self, media_id: int, duration: float) -> None:
        if duration <= 0:
            return
        with self._connect() as conn:
            conn.execute(
                "UPDATE media_files SET duration = ? WHERE id = ? AND (duration IS NULL OR duration <= 0)",
                (duration, media_id),
            )

    def delete_media(self, media_id: int) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM media_files WHERE id = ?", (media_id,))

    # ---------- Aggregations ----------
    def get_albums(self) -> List[Dict[str, Any]]:
        """Group audio tracks by album, identifying the dominant folder (most tracks) for each album's cover."""
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT
                    album, artist, year, genre, duration, is_hires, is_dsd,
                    format, sample_rate, bit_depth, artwork_path, file_path, container_path
                FROM media_files
                WHERE media_type = 'audio'
                """
            ).fetchall()

        non_local_prefixes = ("http://", "https://", "content://", "gdrive://", "onedrive://")
        groups: Dict[str, Dict[str, Any]] = {}

        for r in rows:
            alb = (r["album"] or "").strip() or "Single / Unknown Album"
            key = alb.lower()
            g = groups.get(key)
            if not g:
                g = {
                    "album": alb,
                    "artist_counts": {},
                    "year": "",
                    "genre": "",
                    "track_count": 0,
                    "total_duration": 0.0,
                    "is_hires": False,
                    "is_dsd": False,
                    "top_format": r["format"] or "AUDIO",
                    "max_sample_rate": 0,
                    "max_bit_depth": 0,
                    "folder_counts": {},     # normcase_dir -> [count, original_dir, best_art]
                    "fallback_art": "",
                }
                groups[key] = g

            g["track_count"] += 1
            art_name = (r["artist"] or "").strip()
            if art_name:
                g["artist_counts"][art_name] = g["artist_counts"].get(art_name, 0) + 1
            if r["year"] and str(r["year"]) > g["year"]:
                g["year"] = str(r["year"])
            if r["genre"] and not g["genre"]:
                g["genre"] = str(r["genre"])
            g["total_duration"] += float(r["duration"] or 0)
            if r["is_hires"]:
                g["is_hires"] = True
            if r["is_dsd"]:
                g["is_dsd"] = True
                g["top_format"] = r["format"] or "DSD"
            elif not g["is_dsd"] and int(r["sample_rate"] or 0) >= g["max_sample_rate"]:
                g["top_format"] = r["format"] or g["top_format"]
            g["max_sample_rate"] = max(g["max_sample_rate"], int(r["sample_rate"] or 0))
            g["max_bit_depth"] = max(g["max_bit_depth"], int(r["bit_depth"] or 0))

            row_art = (r["artwork_path"] or "").strip()
            if row_art and not g["fallback_art"]:
                g["fallback_art"] = row_art

            fp = (r["container_path"] or r["file_path"] or "").split("#track=")[0].strip()
            if fp and not fp.lower().startswith(non_local_prefixes):
                fdir = os.path.normpath(os.path.dirname(fp))
                if fdir and fdir not in (".", "\\", "/"):
                    fkey = os.path.normcase(fdir)
                    slot = g["folder_counts"].get(fkey)
                    if not slot:
                        g["folder_counts"][fkey] = [1, fdir, row_art]
                    else:
                        slot[0] += 1
                        if row_art and not slot[2]:
                            slot[2] = row_art

        out: List[Dict[str, Any]] = []
        for g in groups.values():
            # Pick artist with most tracks in this album
            artist_counts = g.pop("artist_counts")
            if artist_counts:
                artist = max(artist_counts.items(), key=lambda kv: (kv[1], kv[0]))[0]
            else:
                artist = "Unknown Artist"

            # Pick the folder containing the MOST tracks of this album!
            folder_counts = g.pop("folder_counts")
            dominant_folder = ""
            dominant_art = ""
            if folder_counts:
                best_slot = max(folder_counts.values(), key=lambda s: s[0])
                dominant_folder = best_slot[1]
                dominant_art = best_slot[2]

            fallback_art = g.pop("fallback_art")
            g["artist"] = artist
            g["folder_path"] = dominant_folder
            g["artwork_path"] = dominant_art or fallback_art
            out.append(g)

        out.sort(key=lambda x: x["album"].lower())
        return out

    def get_folders(self) -> List[Dict[str, Any]]:
        """Group library audio tracks by their parent directory for folder-thumbnail browsing."""
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, file_path, container_path, artist, album, format, duration, sample_rate, bit_depth,
                       is_hires, is_dsd, artwork_path, source
                FROM media_files
                WHERE media_type = 'audio'
                ORDER BY album COLLATE NOCASE ASC, track_number ASC, title COLLATE NOCASE ASC
                """
            ).fetchall()

        groups: Dict[str, Dict[str, Any]] = {}
        for r in rows:
            fp = (r["container_path"] or r["file_path"] or "").split("#track=")[0]
            if fp.lower().startswith(("http://", "https://", "content://", "gdrive://", "onedrive://")):
                fdir = r["album"] or "Cloud Library"
                fname = fdir
                parent_name = (r["source"] or "cloud").upper()
            else:
                fdir = os.path.normpath(os.path.dirname(fp))
                fname = os.path.basename(fdir) or fdir
                parent_name = os.path.basename(os.path.dirname(fdir)) or ""

            key = os.path.normcase(fdir)
            g = groups.get(key)
            if not g:
                g = {
                    "folder_path": fdir,
                    "folder_name": fname,
                    "parent_name": parent_name,
                    "artist": r["artist"] or "Unknown Artist",
                    "track_count": 0,
                    "albums": set(),
                    "total_duration": 0.0,
                    "is_hires": False,
                    "is_dsd": False,
                    "top_format": r["format"] or "AUDIO",
                    "max_sample_rate": 0,
                    "max_bit_depth": 0,
                    "artwork_path": "",
                    "source": r["source"] or "local",
                }
                groups[key] = g

            g["track_count"] += 1
            if r["album"]:
                g["albums"].add(r["album"])
            g["total_duration"] += float(r["duration"] or 0)
            if r["is_hires"]:
                g["is_hires"] = True
            if r["is_dsd"]:
                g["is_dsd"] = True
                g["top_format"] = r["format"] or "DSD"
            elif not g["is_dsd"] and (r["sample_rate"] or 0) >= g["max_sample_rate"]:
                g["top_format"] = r["format"] or g["top_format"]
            g["max_sample_rate"] = max(g["max_sample_rate"], int(r["sample_rate"] or 0))
            g["max_bit_depth"] = max(g["max_bit_depth"], int(r["bit_depth"] or 0))
            if not g["artwork_path"] and r["artwork_path"]:
                g["artwork_path"] = r["artwork_path"]

        result = []
        for g in groups.values():
            g["album_count"] = len(g.pop("albums"))
            result.append(g)
        result.sort(key=lambda x: x["folder_name"].lower())
        return result

    def list_local_media_paths_for_art_sync(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, file_path, artwork_path
                FROM media_files
                WHERE source IN ('local', 'gdrive_local', 'onedrive_local')
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def update_media_artwork_batch(self, updates: List[tuple]) -> int:
        if not updates:
            return 0
        with self._connect() as conn:
            conn.executemany(
                "UPDATE media_files SET artwork_path = ? WHERE id = ?",
                updates,
            )
            return len(updates)

    # ---------- Persistent Lyrics ----------
    def get_lyrics(self, media_id: int) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT media_id, lyrics_text, source, updated_at FROM lyrics WHERE media_id = ?",
                (media_id,),
            ).fetchone()
            return dict(row) if row else None

    def save_lyrics(self, media_id: int, lyrics_text: str, source: str = "user") -> Dict[str, Any]:
        now = time.time()
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO lyrics(media_id, lyrics_text, source, updated_at) VALUES (?, ?, ?, ?) "
                "ON CONFLICT(media_id) DO UPDATE SET lyrics_text = excluded.lyrics_text, source = excluded.source, updated_at = excluded.updated_at",
                (media_id, lyrics_text, source or "user", now),
            )
        return {"media_id": media_id, "lyrics_text": lyrics_text, "source": source or "user", "updated_at": now}

    # ---------- Persistent Artist Biographies ----------
    def get_artist_bio(self, artist_name: str) -> Optional[Dict[str, Any]]:
        key = (artist_name or "").strip().lower()
        if not key:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT artist_name, summary, description, thumbnail, wiki_url, source, updated_at "
                "FROM artist_bios WHERE artist_key = ?",
                (key,),
            ).fetchone()
            return dict(row) if row else None

    def save_artist_bio(
        self,
        artist_name: str,
        summary: str,
        description: str = "",
        thumbnail: str = "",
        wiki_url: str = "",
        source: str = "user",
    ) -> Dict[str, Any]:
        clean_name = (artist_name or "").strip()
        key = clean_name.lower()
        now = time.time()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO artist_bios(artist_key, artist_name, summary, description, thumbnail, wiki_url, source, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(artist_key) DO UPDATE SET
                    artist_name = excluded.artist_name,
                    summary = excluded.summary,
                    description = CASE WHEN excluded.description != '' THEN excluded.description ELSE artist_bios.description END,
                    thumbnail = CASE WHEN excluded.thumbnail != '' THEN excluded.thumbnail ELSE artist_bios.thumbnail END,
                    wiki_url = CASE WHEN excluded.wiki_url != '' THEN excluded.wiki_url ELSE artist_bios.wiki_url END,
                    source = excluded.source,
                    updated_at = excluded.updated_at
                """,
                (key, clean_name, summary, description or "", thumbnail or "", wiki_url or "", source or "user", now),
            )
        return {
            "artist_name": clean_name,
            "summary": summary,
            "description": description or "",
            "thumbnail": thumbnail or "",
            "wiki_url": wiki_url or "",
            "source": source or "user",
            "updated_at": now,
        }

    def get_artist_library_stats(self, artist_name: str) -> Dict[str, Any]:
        name = (artist_name or "").strip()
        if not name:
            return {"track_count": 0, "album_count": 0, "albums": []}
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COUNT(*) AS track_count, COUNT(DISTINCT album) AS album_count
                FROM media_files
                WHERE media_type = 'audio' AND LOWER(artist) = LOWER(?)
                """,
                (name,),
            ).fetchone()
            albs = conn.execute(
                """
                SELECT DISTINCT album FROM media_files
                WHERE media_type = 'audio' AND LOWER(artist) = LOWER(?) AND album != ''
                ORDER BY album COLLATE NOCASE ASC LIMIT 10
                """,
                (name,),
            ).fetchall()
            return {
                "track_count": int(row["track_count"] or 0) if row else 0,
                "album_count": int(row["album_count"] or 0) if row else 0,
                "albums": [r["album"] for r in albs],
            }

    def get_artists(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT
                    artist,
                    COUNT(*) AS track_count,
                    COUNT(DISTINCT album) AS album_count,
                    MAX(artwork_path) AS artwork_path,
                    MAX(is_hires) AS is_hires,
                    MAX(is_dsd) AS is_dsd
                FROM media_files
                WHERE media_type = 'audio'
                GROUP BY artist
                ORDER BY artist COLLATE NOCASE ASC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def get_stats(self) -> Dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_files,
                    SUM(CASE WHEN media_type = 'audio' THEN 1 ELSE 0 END) AS audio_count,
                    SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) AS video_count,
                    SUM(CASE WHEN is_dsd = 1 THEN 1 ELSE 0 END) AS dsd_count,
                    SUM(CASE WHEN is_hires = 1 THEN 1 ELSE 0 END) AS hires_count,
                    SUM(CASE WHEN UPPER(format) IN ('FLAC','WAV','DSF','DFF','DSD','AIFF','ALAC','APE') THEN 1 ELSE 0 END) AS lossless_count,
                    SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END) AS favorites_count,
                    COUNT(DISTINCT album) AS album_count,
                    COUNT(DISTINCT artist) AS artist_count,
                    COALESCE(SUM(file_size), 0) AS total_size
                FROM media_files
                """
            ).fetchone()
            playlists_count = conn.execute("SELECT COUNT(*) AS c FROM playlists").fetchone()["c"]
            yt_count = conn.execute("SELECT COUNT(*) AS c FROM youtube_items").fetchone()["c"]
            stats = dict(row)
            stats["playlists_count"] = playlists_count
            stats["youtube_count"] = yt_count
            return stats

    # ---------- Playlists / Collections ----------
    def list_playlists(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT p.*, COUNT(pi.id) AS item_count
                FROM playlists p
                LEFT JOIN playlist_items pi ON p.id = pi.playlist_id
                GROUP BY p.id
                ORDER BY p.created_at DESC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def create_playlist(
        self, name: str, description: str = "", cover_color: str = "#e2b76e"
    ) -> Dict[str, Any]:
        now = time.time()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO playlists(name, description, cover_color, created_at) VALUES (?, ?, ?, ?)",
                (name.strip(), description.strip(), cover_color, now),
            )
            pid = cur.lastrowid
            row = conn.execute("SELECT * FROM playlists WHERE id = ?", (pid,)).fetchone()
            out = dict(row)
            out["item_count"] = 0
            return out

    def delete_playlist(self, playlist_id: int) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))

    def add_to_playlist(self, playlist_id: int, media_id: int) -> None:
        now = time.time()
        with self._connect() as conn:
            pos_row = conn.execute(
                "SELECT COALESCE(MAX(position), 0) + 1 AS p FROM playlist_items WHERE playlist_id = ?",
                (playlist_id,),
            ).fetchone()
            conn.execute(
                "INSERT OR IGNORE INTO playlist_items(playlist_id, media_id, position, added_at) VALUES (?, ?, ?, ?)",
                (playlist_id, media_id, int(pos_row["p"]), now),
            )

    def remove_from_playlist(self, playlist_id: int, media_id: int) -> None:
        with self._connect() as conn:
            conn.execute(
                "DELETE FROM playlist_items WHERE playlist_id = ? AND media_id = ?",
                (playlist_id, media_id),
            )

    def get_playlist_tracks(self, playlist_id: int) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT m.* FROM media_files m
                JOIN playlist_items pi ON m.id = pi.media_id
                WHERE pi.playlist_id = ?
                ORDER BY pi.position ASC, pi.id ASC
                """,
                (playlist_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    # ---------- YouTube ----------
    def list_youtube(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM youtube_items ORDER BY added_at DESC"
            ).fetchall()
            return [dict(r) for r in rows]

    def save_youtube(
        self,
        video_id: str,
        title: str,
        channel: str = "YouTube",
        playlist_name: str = "Saved Videos",
    ) -> Dict[str, Any]:
        now = time.time()
        thumb = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO youtube_items(video_id, title, channel, thumbnail, playlist_name, added_at, last_played_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(video_id) DO UPDATE SET
                    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE youtube_items.title END,
                    channel = CASE WHEN excluded.channel != '' THEN excluded.channel ELSE youtube_items.channel END,
                    playlist_name = excluded.playlist_name,
                    last_played_at = excluded.last_played_at
                """,
                (video_id, title or f"YouTube Video ({video_id})", channel, thumb, playlist_name, now, now),
            )
            row = conn.execute(
                "SELECT * FROM youtube_items WHERE video_id = ?", (video_id,)
            ).fetchone()
            return dict(row)

    def delete_youtube(self, item_id: int) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM youtube_items WHERE id = ?", (item_id,))

    # ---------- Cloud Configs ----------
    def get_cloud_configs(self) -> Dict[str, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM cloud_configs").fetchall()
            out: Dict[str, Dict[str, Any]] = {}
            now = time.time()
            for r in rows:
                d = dict(r)
                d["has_token"] = bool(d.get("access_token"))
                d["has_refresh_token"] = bool(d.get("refresh_token"))
                d["has_client_secret"] = bool(d.get("client_secret"))
                d["token_preview"] = (
                    (d["access_token"][:8] + "…" + d["access_token"][-4:])
                    if len(d.get("access_token", "")) > 16
                    else ("••••" if d.get("access_token") else "")
                )
                exp = float(d.get("token_expires_at") or 0)
                d["expires_in_sec"] = max(0, int(exp - now)) if exp > 0 else 0
                d.pop("access_token", None)
                d.pop("refresh_token", None)
                d.pop("client_secret", None)
                out[d["provider"]] = d
            return out

    def get_cloud_token(self, provider: str) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM cloud_configs WHERE provider = ?", (provider,)
            ).fetchone()
            return dict(row) if row else None

    def save_cloud_config(
        self,
        provider: str,
        account_label: Optional[str] = None,
        account_email: Optional[str] = None,
        folder_id: Optional[str] = None,
        folder_name: Optional[str] = None,
        client_id: Optional[str] = None,
        client_secret: Optional[str] = None,
        access_token: Optional[str] = None,
        refresh_token: Optional[str] = None,
        token_expires_at: Optional[float] = None,
        api_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        now = time.time()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM cloud_configs WHERE provider = ?",
                (provider,),
            ).fetchone()
            cur = dict(row) if row else {}

            def pick(val, key, default=""):
                if val is not None and val != "":
                    return val
                return cur.get(key, default)

            final_label = pick(account_label, "account_label", "Google Drive" if provider == "gdrive" else "OneDrive")
            final_email = pick(account_email, "account_email", "")
            final_fid = pick(folder_id, "folder_id", "root")
            final_fname = pick(folder_name, "folder_name", "Root")
            final_cid = pick(client_id, "client_id", "")
            final_csec = pick(client_secret, "client_secret", "")
            final_token = pick(access_token, "access_token", "")
            final_rtoken = pick(refresh_token, "refresh_token", "")
            final_exp = float(token_expires_at) if token_expires_at is not None else float(cur.get("token_expires_at") or 0)
            final_key = pick(api_key, "api_key", "")

            conn.execute(
                """
                INSERT INTO cloud_configs(
                    provider, account_label, account_email, folder_id, folder_name,
                    client_id, client_secret, access_token, refresh_token, token_expires_at,
                    api_key, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(provider) DO UPDATE SET
                    account_label = excluded.account_label,
                    account_email = excluded.account_email,
                    folder_id = excluded.folder_id,
                    folder_name = excluded.folder_name,
                    client_id = excluded.client_id,
                    client_secret = excluded.client_secret,
                    access_token = excluded.access_token,
                    refresh_token = excluded.refresh_token,
                    token_expires_at = excluded.token_expires_at,
                    api_key = excluded.api_key,
                    updated_at = excluded.updated_at
                """,
                (
                    provider,
                    final_label,
                    final_email,
                    final_fid,
                    final_fname,
                    final_cid,
                    final_csec,
                    final_token,
                    final_rtoken,
                    final_exp,
                    final_key,
                    now,
                ),
            )
        return self.get_cloud_configs().get(provider, {})

    def clear_cloud_source(self, provider: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "DELETE FROM media_files WHERE source IN (?, ?)",
                (provider, f"{provider}_local"),
            )
            conn.execute("DELETE FROM cloud_configs WHERE provider = ?", (provider,))
