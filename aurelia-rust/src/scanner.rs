//! Native Rust Hi-Res Audio/Video Scanner (`lofty` + `.CUE` + `.NRG` + smart artist/front-cover extractor)

#![allow(dead_code)]

use crate::db::AureliaDb;
use lofty::prelude::*;
use lofty::probe::Probe;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use walkdir::WalkDir;

pub const AUDIO_EXTS: &[&str] = &[
    "dsf", "dff", "dsd", "flac", "wav", "aiff", "aif", "alac", "ape", "mp3", "aac", "m4a", "ogg",
    "opus", "wma",
];
pub const VIDEO_EXTS: &[&str] = &[
    "mp4", "mkv", "mov", "avi", "wmv", "mpeg", "mpg", "webm", "ts", "m2ts", "mts", "m2t", "m4v", "vob", "flv",
];
pub const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];

pub fn is_bad_artist_name(name: &str) -> bool {
    let s = name.trim();
    if s.is_empty() || s.len() <= 1 {
        return true;
    }
    let low = s.to_lowercase();
    if low.contains('@') || low.contains("http://") || low.contains("https://") || low.contains(".com") || low.contains(".vn") {
        return true;
    }
    let generic = [
        "unknown", "unknown artist", "various", "various artists", "va", "nhac", "nhạc",
        "nhac viet", "nhạc việt", "nhac vang", "nhạc vàng", "nhac tru tinh", "nhạc trữ tình",
        "music", "my music", "audio", "lossless", "hires", "hi-res", "dsd", "flac", "wav", "mp3",
        "cd", "cd1", "cd2", "disc 1", "disc 2", "album", "albums", "downloads", "download",
        "local library", "my drive", "google drive", "onedrive", "tape & reel", "reel to reel",
        "hires - remastered", "remastered", "audiophile", "master", "tracks", "songs", "folder",
    ];
    if generic.contains(&low.as_str()) {
        return true;
    }
    if low.starts_with("cd ") || low.starts_with("disc ") || low.starts_with("hires") || low.starts_with("hi-res") {
        return true;
    }
    false
}

fn clean_stem(s: &str) -> String {
    static RE_NUM: OnceLock<Regex> = OnceLock::new();
    let re = RE_NUM.get_or_init(|| Regex::new(r"^\d{1,3}[\s._-]+").unwrap());
    re.replace(s.trim(), "").trim().to_string()
}

pub fn infer_artist_from_context(file_path: &str, album: &str, file_name: &str) -> Option<String> {
    // 1. Check "Artist - Album" or "Artist - Title" in album name or parent folder name
    let p = Path::new(file_path);
    let mut candidates: Vec<String> = Vec::new();
    if !album.trim().is_empty() {
        candidates.push(album.trim().to_string());
    }
    if let Some(par) = p.parent() {
        if let Some(n) = par.file_name() {
            candidates.push(n.to_string_lossy().to_string());
        }
        if let Some(gp) = par.parent().and_then(|x| x.file_name()) {
            candidates.push(gp.to_string_lossy().to_string());
        }
    }
    let stem = Path::new(file_name)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if !stem.is_empty() {
        candidates.push(clean_stem(&stem));
    }

    for cand in candidates {
        for sep in [" - ", " – ", " — ", "-"] {
            if let Some((left, _right)) = cand.split_once(sep) {
                let l = clean_stem(left);
                if !is_bad_artist_name(&l) && l.len() >= 2 && l.len() <= 48 {
                    return Some(l);
                }
            }
        }
        let cleaned = clean_stem(&cand);
        if !is_bad_artist_name(&cleaned) && cleaned.len() >= 2 && cleaned.len() <= 40 {
            return Some(cleaned);
        }
    }
    None
}

pub fn find_folder_cover_file(dir: &Path) -> Option<(PathBuf, bool)> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut imgs: Vec<PathBuf> = Vec::new();
    for e in entries.flatten() {
        let p = e.path();
        if p.is_file() {
            let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            if IMAGE_EXTS.contains(&ext.as_str()) {
                imgs.push(p);
            }
        }
    }
    if imgs.is_empty() {
        return None;
    }
    // Priority 1: exact front.*
    for p in &imgs {
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
        if stem == "front" {
            return Some((p.clone(), true));
        }
    }
    // Priority 2: *front*.*
    for p in &imgs {
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
        if stem.contains("front") {
            return Some((p.clone(), true));
        }
    }
    // Priority 3: cover / folder / albumart
    for kw in ["cover", "folder", "albumart", "album", "booklet"] {
        for p in &imgs {
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            if stem.contains(kw) {
                return Some((p.clone(), false));
            }
        }
    }
    imgs.sort();
    Some((imgs[0].clone(), false))
}

pub fn cache_folder_artwork(dir: &Path, art_dir: &Path) -> (String, bool) {
    let Some((src, is_front)) = find_folder_cover_file(dir) else {
        return (String::new(), false);
    };
    let dir_str = dir.to_string_lossy().trim_end_matches(&['\\', '/'][..]).to_lowercase();
    let md = format!("{:x}", md5::compute(dir_str.as_bytes()));
    let prefix = if is_front { "front" } else { "dir" };
    let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("jpg").to_lowercase();
    let dest_name = format!("{prefix}_{}.{ext}", &md[..16]);
    let dest_path = art_dir.join(&dest_name);
    if !dest_path.is_file() {
        let _ = std::fs::create_dir_all(art_dir);
        let _ = std::fs::copy(&src, &dest_path);
    }
    (dest_name, is_front)
}

pub fn probe_media_file(path: &Path, art_dir: &Path, source: &str) -> Option<Map<String, Value>> {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
    let is_audio = AUDIO_EXTS.contains(&ext.as_str());
    let is_video = VIDEO_EXTS.contains(&ext.as_str());
    if !is_audio && !is_video {
        return None;
    }

    let meta = std::fs::metadata(path).ok()?;
    let file_size = meta.len() as i64;
    // Automatically skip media files smaller than 1 MB (< 1,048,576 bytes)
    if file_size < crate::db::MIN_MEDIA_FILE_SIZE {
        return None;
    }
    let file_name = path.file_name()?.to_string_lossy().to_string();
    let stem = path.file_stem()?.to_string_lossy().to_string();
    let parent_dir = path.parent().unwrap_or_else(|| Path::new(""));
    let parent_name = parent_dir
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Unknown Album".into());

    let fmt = ext.to_uppercase();
    let is_dsd = matches!(ext.as_str(), "dsf" | "dff" | "dsd");

    let mut title = clean_stem(&stem);
    let mut artist = String::new();
    let mut album = parent_name.clone();
    let mut genre = "Audiophile".to_string();
    let mut year = String::new();
    let mut track_number: i64 = 0;
    let mut duration: f64 = 0.0;
    let mut sample_rate: i64 = if is_dsd { 2_822_400 } else { 44_100 };
    let mut bit_depth: i64 = if is_dsd { 1 } else { 16 };
    let mut bitrate: i64 = 0;
    let mut channels: i64 = 2;
    let mut artwork_path = String::new();

    if is_audio {
        if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
            let props = tagged.properties();
            duration = props.duration().as_secs_f64();
            if let Some(sr) = props.sample_rate() {
                if sr > 0 { sample_rate = sr as i64; }
            }
            if let Some(bd) = props.bit_depth() {
                if bd > 0 { bit_depth = bd as i64; }
            }
            if let Some(br) = props.audio_bitrate() {
                if br > 0 { bitrate = br as i64; }
            }
            if let Some(ch) = props.channels() {
                if ch > 0 { channels = ch as i64; }
            }

            if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                if let Some(t) = tag.title() {
                    let ts = t.trim();
                    if !ts.is_empty() { title = ts.to_string(); }
                }
                if let Some(a) = tag.artist() {
                    let as_ = a.trim();
                    if !as_.is_empty() && !is_bad_artist_name(as_) { artist = as_.to_string(); }
                }
                if let Some(al) = tag.album() {
                    let als = al.trim();
                    if !als.is_empty() { album = als.to_string(); }
                }
                if let Some(g) = tag.genre() {
                    let gs = g.trim();
                    if !gs.is_empty() { genre = gs.to_string(); }
                }
                if let Some(y) = tag.year() {
                    if y > 0 { year = y.to_string(); }
                }
                if let Some(tn) = tag.track() {
                    track_number = tn as i64;
                }
                // Extract embedded cover art if folder has no front cover
                if let Some(pic) = tag.pictures().first() {
                    let data = pic.data();
                    if !data.is_empty() {
                        let md = format!("{:x}", md5::compute(data));
                        let pic_name = format!("emb_{}.jpg", &md[..16]);
                        let pic_dest = art_dir.join(&pic_name);
                        if !pic_dest.is_file() {
                            let _ = std::fs::create_dir_all(art_dir);
                            let _ = std::fs::write(&pic_dest, data);
                        }
                        artwork_path = pic_name;
                    }
                }
            }
        }
    }

    // Prefer folder front.jpg cover over embedded artwork when available
    let (folder_art, is_front) = cache_folder_artwork(parent_dir, art_dir);
    if is_front || artwork_path.is_empty() {
        if !folder_art.is_empty() {
            artwork_path = folder_art;
        }
    }

    if is_bad_artist_name(&artist) {
        artist = infer_artist_from_context(&path.to_string_lossy(), &album, &file_name)
            .unwrap_or_else(|| "Unknown Artist".into());
    }

    if bitrate == 0 && duration > 1.0 && file_size > 0 {
        bitrate = ((file_size as f64 * 8.0) / duration / 1000.0).round() as i64;
    }

    let is_hires = is_dsd || bit_depth >= 24 || sample_rate >= 88_200;

    let mut m = Map::new();
    m.insert("file_path".into(), path.to_string_lossy().to_string().into());
    m.insert("file_name".into(), file_name.into());
    m.insert("media_type".into(), (if is_video { "video" } else { "audio" }).into());
    m.insert("source".into(), source.into());
    m.insert("cloud_file_id".into(), "".into());
    m.insert("title".into(), title.into());
    m.insert("artist".into(), artist.into());
    m.insert("album".into(), album.into());
    m.insert("genre".into(), genre.into());
    m.insert("year".into(), year.into());
    m.insert("track_number".into(), track_number.into());
    m.insert("duration".into(), duration.into());
    m.insert("file_size".into(), file_size.into());
    m.insert("format".into(), fmt.into());
    m.insert("sample_rate".into(), sample_rate.into());
    m.insert("bit_depth".into(), bit_depth.into());
    m.insert("bitrate".into(), bitrate.into());
    m.insert("channels".into(), channels.into());
    m.insert("is_hires".into(), (if is_hires { 1 } else { 0 }).into());
    m.insert("is_dsd".into(), (if is_dsd { 1 } else { 0 }).into());
    m.insert("artwork_path".into(), artwork_path.into());
    m.insert("subtitle_path".into(), "".into());
    m.insert("container_path".into(), "".into());
    m.insert("cue_start".into(), 0.0.into());
    m.insert("cue_end".into(), 0.0.into());
    m.insert("byte_start".into(), 0i64.into());
    m.insert("byte_end".into(), 0i64.into());
    Some(m)
}

/// Parse Nero `.NRG` CD Audio disc image (DAOI/DAOX/CUEX chunks) into zero-extraction playable tracks!
pub fn parse_nrg_tracks(nrg_path: &Path, art_dir: &Path, source: &str) -> Vec<Map<String, Value>> {
    let mut f = match File::open(nrg_path) {
        Ok(f) => f,
        Err(_) => return Vec::new(),
    };
    let file_len = match f.metadata() {
        Ok(m) => m.len(),
        Err(_) => return Vec::new(),
    };
    if file_len < 16 {
        return Vec::new();
    }

    // Read 12-byte footer: NER5 + u64be offset OR NERO + u32be offset
    if f.seek(SeekFrom::End(-12)).is_err() {
        return Vec::new();
    }
    let mut foot = [0u8; 12];
    if f.read_exact(&mut foot).is_err() {
        return Vec::new();
    }
    let (chunk_off, is_v2) = if &foot[0..4] == b"NER5" {
        (u64::from_be_bytes(foot[4..12].try_into().unwrap()), true)
    } else if &foot[4..8] == b"NERO" {
        (u32::from_be_bytes(foot[8..12].try_into().unwrap()) as u64, false)
    } else {
        return Vec::new();
    };

    if chunk_off >= file_len || file_len - chunk_off > 4 * 1024 * 1024 {
        return Vec::new();
    }
    let tail_len = (file_len - chunk_off) as usize;
    let mut buf = vec![0u8; tail_len];
    if f.seek(SeekFrom::Start(chunk_off)).is_err() || f.read_exact(&mut buf).is_err() {
        return Vec::new();
    }

    let mut tracks_ranges: Vec<(i64, u64, u64)> = Vec::new();
    let mut pos = 0usize;
    while pos + 8 <= buf.len() {
        let cid = &buf[pos..pos + 4];
        let clen = u32::from_be_bytes(buf[pos + 4..pos + 8].try_into().unwrap()) as usize;
        pos += 8;
        if pos + clen > buf.len() {
            break;
        }
        let body = &buf[pos..pos + clen];
        if cid == b"DAOX" && body.len() >= 22 {
            let mut off = 22usize;
            let mut idx = 1i64;
            while off + 42 <= body.len() {
                let sector_size = u16::from_be_bytes(body[off + 12..off + 14].try_into().unwrap());
                let start = u64::from_be_bytes(body[off + 26..off + 34].try_into().unwrap());
                let end = u64::from_be_bytes(body[off + 34..off + 42].try_into().unwrap());
                if sector_size == 2352 && end > start && end <= file_len {
                    tracks_ranges.push((idx, start, end));
                    idx += 1;
                }
                off += 42;
            }
        } else if cid == b"DAOI" && !is_v2 && body.len() >= 22 {
            let mut off = 22usize;
            let mut idx = 1i64;
            while off + 30 <= body.len() {
                let sector_size = u16::from_be_bytes(body[off + 12..off + 14].try_into().unwrap());
                let start = u32::from_be_bytes(body[off + 22..off + 26].try_into().unwrap()) as u64;
                let end = u32::from_be_bytes(body[off + 26..off + 30].try_into().unwrap()) as u64;
                if sector_size == 2352 && end > start && end <= file_len {
                    tracks_ranges.push((idx, start, end));
                    idx += 1;
                }
                off += 30;
            }
        } else if cid == b"END!" {
            break;
        }
        pos += clen;
    }

    let parent_dir = nrg_path.parent().unwrap_or_else(|| Path::new(""));
    let (art_name, _) = cache_folder_artwork(parent_dir, art_dir);
    let album = nrg_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "CD Audio Image".into());
    let artist = infer_artist_from_context(&nrg_path.to_string_lossy(), &album, &album)
        .unwrap_or_else(|| "CD Audio Artist".into());

    tracks_ranges
        .into_iter()
        .filter(|(_, bstart, bend)| bend.saturating_sub(*bstart) >= crate::db::MIN_MEDIA_FILE_SIZE as u64)
        .map(|(tnum, bstart, bend)| {
            let bsize = (bend - bstart) as i64;
            let dur = (bsize as f64) / (44100.0 * 4.0);
            let mut m = Map::new();
            m.insert("file_path".into(), format!("{}#track={:02}", nrg_path.to_string_lossy(), tnum).into());
            m.insert("file_name".into(), format!("{album} - Track {tnum:02}.nrg").into());
            m.insert("media_type".into(), "audio".into());
            m.insert("source".into(), source.into());
            m.insert("cloud_file_id".into(), "".into());
            m.insert("title".into(), format!("Track {tnum:02} — {album}").into());
            m.insert("artist".into(), artist.clone().into());
            m.insert("album".into(), album.clone().into());
            m.insert("genre".into(), "CD Master (NRG)".into());
            m.insert("year".into(), "".into());
            m.insert("track_number".into(), tnum.into());
            m.insert("duration".into(), dur.into());
            m.insert("file_size".into(), bsize.into());
            m.insert("format".into(), "NRG CD-DA".into());
            m.insert("sample_rate".into(), 44100i64.into());
            m.insert("bit_depth".into(), 16i64.into());
            m.insert("bitrate".into(), 1411i64.into());
            m.insert("channels".into(), 2i64.into());
            m.insert("is_hires".into(), 0i64.into());
            m.insert("is_dsd".into(), 0i64.into());
            m.insert("artwork_path".into(), art_name.clone().into());
            m.insert("subtitle_path".into(), "".into());
            m.insert("container_path".into(), nrg_path.to_string_lossy().to_string().into());
            m.insert("cue_start".into(), 0.0.into());
            m.insert("cue_end".into(), 0.0.into());
            m.insert("byte_start".into(), (bstart as i64).into());
            m.insert("byte_end".into(), (bend as i64).into());
            m
        })
        .collect()
}

pub fn scan_directory_sync(
    db: &AureliaDb,
    folder: &Path,
    art_dir: &Path,
    source: &str,
    include_subfolders: bool,
    skip_known: bool,
) -> (usize, usize) {
    let known: HashSet<String> = if skip_known {
        db.get_known_paths_under(&folder.to_string_lossy())
    } else {
        HashSet::new()
    };

    let walker = if include_subfolders {
        WalkDir::new(folder).follow_links(false)
    } else {
        WalkDir::new(folder).max_depth(1).follow_links(false)
    };

    let mut scanned = 0usize;
    let mut added = 0usize;

    for entry in walker.into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
        let low_path = path.to_string_lossy().to_lowercase();

        if ext == "nrg" {
            if skip_known && known.contains(&low_path) {
                continue;
            }
            for tr in parse_nrg_tracks(path, art_dir, source) {
                if db.upsert_media(&tr).is_some() {
                    added += 1;
                }
            }
            scanned += 1;
            continue;
        }

        if !AUDIO_EXTS.contains(&ext.as_str()) && !VIDEO_EXTS.contains(&ext.as_str()) {
            continue;
        }
        if skip_known && known.contains(&low_path) {
            continue;
        }
        scanned += 1;
        if let Some(item) = probe_media_file(path, art_dir, source) {
            if db.upsert_media(&item).is_some() {
                added += 1;
            }
        }
    }

    db.mark_folder_scanned(&folder.to_string_lossy());
    (scanned, added)
}

pub fn build_wav_header(data_len: u64, sample_rate: u32, channels: u16, bits: u16) -> [u8; 44] {
    let mut hdr = [0u8; 44];
    let byte_rate = sample_rate * (channels as u32) * (bits as u32 / 8);
    let block_align = channels * (bits / 8);
    let data32 = data_len.min(u32::MAX as u64 - 36) as u32;
    let riff32 = data32.saturating_add(36);
    hdr[0..4].copy_from_slice(b"RIFF");
    hdr[4..8].copy_from_slice(&riff32.to_le_bytes());
    hdr[8..12].copy_from_slice(b"WAVE");
    hdr[12..16].copy_from_slice(b"fmt ");
    hdr[16..20].copy_from_slice(&16u32.to_le_bytes());
    hdr[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM
    hdr[22..24].copy_from_slice(&channels.to_le_bytes());
    hdr[24..28].copy_from_slice(&sample_rate.to_le_bytes());
    hdr[28..32].copy_from_slice(&byte_rate.to_le_bytes());
    hdr[32..34].copy_from_slice(&block_align.to_le_bytes());
    hdr[34..36].copy_from_slice(&bits.to_le_bytes());
    hdr[36..40].copy_from_slice(b"data");
    hdr[40..44].copy_from_slice(&data32.to_le_bytes());
    hdr
}

pub fn guess_mime(path: &str, format: &str) -> &'static str {
    let f = format.to_uppercase();
    if f.contains("NRG") || f == "WAV" {
        return "audio/wav";
    }
    match f.as_str() {
        "FLAC" => "audio/flac",
        "MP3" => "audio/mpeg",
        "OGG" => "audio/ogg",
        "OPUS" => "audio/opus",
        "M4A" | "AAC" | "ALAC" => "audio/mp4",
        "AIFF" | "AIF" => "audio/aiff",
        "MP4" | "M4V" => "video/mp4",
        "WEBM" => "video/webm",
        "MOV" => "video/quicktime",
        "MKV" => "video/x-matroska",
        _ => {
            let ext = Path::new(path).extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            match ext.as_str() {
                "flac" => "audio/flac",
                "wav" => "audio/wav",
                "mp3" => "audio/mpeg",
                "ogg" => "audio/ogg",
                "m4a" | "aac" => "audio/mp4",
                "mp4" => "video/mp4",
                _ => "application/octet-stream",
            }
        }
    }
}

pub fn json_scan_summary(folder: &str, scanned: usize, added: usize) -> Value {
    json!({
        "ok": true,
        "folder": folder,
        "scanned": scanned,
        "added": added
    })
}
