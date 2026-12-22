//! Native Rust Async Online Services:
//! - Lyrics: sidecar `.lrc`/`.txt` + LRCLIB + Lyrics.ovh
//! - Artist Bio: strict priority chain Discogs -> MusicBrainz -> AllMusic -> Wikipedia (VI/EN)
//! - YouTube search + Windows native File/Folder pickers

#![allow(dead_code)]

use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const UA: &str = "AURELIA-HiFi-Rust/3.0 (https://aurelia.local; audiophile-client)";

fn http_client() -> Client {
    Client::builder()
        .user_agent(UA)
        .timeout(Duration::from_secs(9))
        .build()
        .unwrap_or_else(|_| Client::new())
}

pub fn read_sidecar_lyrics(file_path: &str, container_path: &str) -> Option<(String, String)> {
    let base_str = if !container_path.is_empty() { container_path } else { file_path };
    let p = Path::new(base_str);
    for ext in ["lrc", "txt"] {
        let cand = p.with_extension(ext);
        if cand.is_file() {
            if let Ok(text) = std::fs::read_to_string(&cand) {
                let t = text.trim();
                if !t.is_empty() {
                    return Some((t.to_string(), format!("file:.{ext}")));
                }
            }
        }
    }
    None
}

pub async fn search_lyrics_online(q: &str, title: &str, artist: &str) -> Vec<Value> {
    let client = http_client();
    let mut results = Vec::new();
    let query = if !q.trim().is_empty() {
        q.trim().to_string()
    } else {
        format!("{} {}", title.trim(), artist.trim()).trim().to_string()
    };
    if query.is_empty() {
        return results;
    }

    // 1. LRCLIB (primary — supports synced LRC timecodes!)
    let url = format!("https://lrclib.net/api/search?q={}", urlencoding::encode(&query));
    if let Ok(resp) = client.get(&url).send().await {
        if let Ok(arr) = resp.json::<Vec<Value>>().await {
            for item in arr.into_iter().take(10) {
                let synced = item.get("syncedLyrics").and_then(|v| v.as_str()).unwrap_or("").trim();
                let plain = item.get("plainLyrics").and_then(|v| v.as_str()).unwrap_or("").trim();
                let best = if !synced.is_empty() { synced } else { plain };
                if best.is_empty() {
                    continue;
                }
                results.push(json!({
                    "title": item.get("trackName").and_then(|v| v.as_str()).unwrap_or(&query),
                    "artist": item.get("artistName").and_then(|v| v.as_str()).unwrap_or(""),
                    "album": item.get("albumName").and_then(|v| v.as_str()).unwrap_or(""),
                    "duration": item.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    "lyrics": best,
                    "has_synced": !synced.is_empty(),
                    "source": "LRCLIB",
                }));
            }
        }
    }

    // 2. Lyrics.ovh fallback if artist & title known and LRCLIB returned nothing
    if results.is_empty() && !artist.trim().is_empty() && !title.trim().is_empty() {
        let ovh = format!(
            "https://api.lyrics.ovh/v1/{}/{}",
            urlencoding::encode(artist.trim()),
            urlencoding::encode(title.trim())
        );
        if let Ok(resp) = client.get(&ovh).send().await {
            if let Ok(obj) = resp.json::<Value>().await {
                if let Some(lyr) = obj.get("lyrics").and_then(|v| v.as_str()) {
                    let clean = lyr.trim();
                    if !clean.is_empty() {
                        results.push(json!({
                            "title": title.trim(),
                            "artist": artist.trim(),
                            "album": "",
                            "duration": 0.0,
                            "lyrics": clean,
                            "has_synced": false,
                            "source": "Lyrics.ovh",
                        }));
                    }
                }
            }
        }
    }

    results
}

fn clean_bbcode(s: &str) -> String {
    let re = Regex::new(r"\[/?[a-zA-Z0-9=_-]+\]").unwrap();
    re.replace_all(s, "").trim().to_string()
}

async fn fetch_wikipedia_page_summary(client: &Client, lang: &str, title: &str, src_tag: &str) -> Option<Value> {
    let sum_url = format!(
        "https://{lang}.wikipedia.org/api/rest_v1/page/summary/{}",
        urlencoding::encode(title)
    );
    let resp = client.get(&sum_url).send().await.ok()?;
    let so = resp.json::<Value>().await.ok()?;
    let ext = so.get("extract").and_then(|v| v.as_str()).unwrap_or("").trim();
    if ext.len() < 40 {
        return None;
    }
    let thumb = so.pointer("/thumbnail/source").and_then(|v| v.as_str()).unwrap_or("");
    let orig = so.pointer("/originalimage/source").and_then(|v| v.as_str()).unwrap_or(thumb);
    let page_url = so.pointer("/content_urls/desktop/page").and_then(|v| v.as_str()).unwrap_or("");
    let desc = so.get("description").and_then(|v| v.as_str()).unwrap_or("");
    Some(json!({
        "artist_name": so.get("title").and_then(|v| v.as_str()).unwrap_or(title),
        "summary": ext,
        "description": desc,
        "thumbnail": if !orig.is_empty() { orig } else { thumb },
        "thumb_small": thumb,
        "wiki_url": page_url,
        "source": src_tag,
    }))
}

async fn fetch_wikipedia_bio(client: &Client, artist: &str) -> Option<Value> {
    for (lang, src_tag) in [("vi", "wikipedia-vi"), ("en", "wikipedia-en")] {
        let search_url = format!(
            "https://{lang}.wikipedia.org/w/api.php?action=opensearch&search={}&limit=4&namespace=0&format=json",
            urlencoding::encode(artist)
        );
        if let Ok(resp) = client.get(&search_url).send().await {
            if let Ok(arr) = resp.json::<Value>().await {
                if let Some(titles) = arr.get(1).and_then(|v| v.as_array()) {
                    for tval in titles {
                        let Some(title) = tval.as_str() else { continue };
                        if let Some(res) = fetch_wikipedia_page_summary(client, lang, title, src_tag).await {
                            return Some(res);
                        }
                    }
                }
            }
        }
    }
    None
}

async fn fetch_wikidata_labels(client: &Client, ids: &[String]) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    if ids.is_empty() {
        return out;
    }
    let joined = ids.iter().take(12).cloned().collect::<Vec<_>>().join("|");
    let url = format!(
        "https://www.wikidata.org/w/api.php?action=wbgetentities&ids={}&props=labels&languages=vi|en&format=json",
        urlencoding::encode(&joined)
    );
    if let Ok(resp) = client.get(&url).send().await {
        if let Ok(obj) = resp.json::<Value>().await {
            if let Some(ents) = obj.get("entities").and_then(|v| v.as_object()) {
                for (id, ent) in ents {
                    let lbl = ent.pointer("/labels/vi/value")
                        .or_else(|| ent.pointer("/labels/en/value"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if !lbl.is_empty() {
                        out.insert(id.clone(), lbl.to_string());
                    }
                }
            }
        }
    }
    out
}

fn wd_entity_id(claims: &Value, prop: &str) -> Option<String> {
    claims.pointer(&format!("/{prop}/0/mainsnak/datavalue/value/id"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

fn wd_entity_ids(claims: &Value, prop: &str, max_n: usize) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = claims.get(prop).and_then(|v| v.as_array()) {
        for item in arr.iter().take(max_n) {
            if let Some(id) = item.pointer("/mainsnak/datavalue/value/id").and_then(|v| v.as_str()) {
                out.push(id.to_string());
            }
        }
    }
    out
}

fn wd_string(claims: &Value, prop: &str) -> Option<String> {
    let dv = claims.pointer(&format!("/{prop}/0/mainsnak/datavalue/value"))?;
    if let Some(s) = dv.as_str() {
        return Some(s.to_string());
    }
    dv.get("text").and_then(|v| v.as_str()).map(|s| s.to_string())
}

fn wd_time(claims: &Value, prop: &str) -> Option<String> {
    let t = claims.pointer(&format!("/{prop}/0/mainsnak/datavalue/value/time")).and_then(|v| v.as_str())?;
    let trimmed = t.trim_start_matches('+');
    let date_part = trimmed.split('T').next().unwrap_or(trimmed);
    if date_part.ends_with("-00-00") {
        return Some(date_part[..4].to_string());
    }
    if date_part.ends_with("-00") {
        return Some(date_part[..7].to_string());
    }
    Some(date_part.to_string())
}

fn commons_file_url(filename: &str, width: u32) -> String {
    let clean = filename.trim().replace(' ', "_");
    format!(
        "https://commons.wikimedia.org/wiki/Special:FilePath/{}?width={width}",
        urlencoding::encode(&clean)
    )
}

async fn fetch_wikimedia_commons_images(client: &Client, artist: &str, max_n: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let url = format!(
        "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch={}&gsrlimit={}&prop=imageinfo&iiprop=url|extmetadata|mime&iiurlwidth=900&format=json",
        urlencoding::encode(&format!("{artist} singer")),
        max_n.min(8)
    );
    let Ok(resp) = client.get(&url).send().await else { return out; };
    let Ok(obj) = resp.json::<Value>().await else { return out; };
    let Some(pages) = obj.pointer("/query/pages").and_then(|v| v.as_object()) else { return out; };
    let artist_low = artist.to_lowercase();
    for (_k, p) in pages {
        let title = p.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let title_low = title.to_lowercase();
        if !title_low.contains(&artist_low) && !artist_low.split_whitespace().all(|w| w.len() < 2 || title_low.contains(w)) {
            continue;
        }
        let Some(ii) = p.pointer("/imageinfo/0") else { continue; };
        let mime = ii.get("mime").and_then(|v| v.as_str()).unwrap_or("");
        if !mime.starts_with("image/") || mime.contains("svg") {
            continue;
        }
        let img_url = ii.get("thumburl").or_else(|| ii.get("url")).and_then(|v| v.as_str()).unwrap_or("");
        if img_url.is_empty() {
            continue;
        }
        let desc_url = ii.get("descriptionurl").and_then(|v| v.as_str()).unwrap_or("");
        let license = ii.pointer("/extmetadata/LicenseShortName/value").and_then(|v| v.as_str()).unwrap_or("Wikimedia Commons");
        let credit_raw = ii.pointer("/extmetadata/Artist/value").and_then(|v| v.as_str()).unwrap_or("");
        let re_tags = Regex::new(r"<[^>]+>").unwrap();
        let credit = re_tags.replace_all(credit_raw, "").trim().to_string();
        let kind = if title_low.contains("live") || title_low.contains("concert") || title_low.contains("stage") || title_low.contains("perform") {
            "performance"
        } else {
            "portrait"
        };
        out.push(json!({
            "url": img_url,
            "kind": kind,
            "source": "Wikimedia Commons",
            "license": license,
            "attribution": credit,
            "source_url": desc_url,
        }));
        if out.len() >= max_n {
            break;
        }
    }
    out
}

fn push_unique_image(images: &mut Vec<Value>, seen: &mut std::collections::HashSet<String>, url: &str, kind: &str, source: &str, license: &str, attribution: &str, source_url: &str) {
    let clean = url.trim();
    if clean.is_empty() {
        return;
    }
    if seen.insert(clean.to_string()) {
        images.push(json!({
            "url": clean,
            "kind": kind,
            "source": source,
            "license": license,
            "attribution": attribution,
            "source_url": source_url,
        }));
    }
}

/// Upgraded Multi-Source Artist Profile & Image Pipeline:
/// 1. MusicBrainz (identity, MBID, life-span, area, genres, aliases, relations)
/// 2. Wikidata (real name, birth date, birthplace, nationality, career start, awards, official URL, Commons image, VI/EN wiki sitelinks)
/// 3. Wikipedia VI -> EN (rich Vietnamese bio first for Vietnamese singers, then EN)
/// 4. Wikimedia Commons (portrait & performance photos with license + attribution)
/// 5. TheAudioDB (free API: bio, portrait, HD backdrop, logo)
/// 6. Fanart.tv (optional API key via settings: HD backdrop, portrait, logo via MBID)
/// 7. Discogs (fallback profile text + image via MusicBrainz relation)
/// Never invents birth dates, real names, awards, or AI portraits when data is missing.
pub async fn fetch_artist_bio_online(artist_name: &str, fanart_api_key: &str) -> Option<Value> {
    let primary = artist_name.split(&[',', ';', '/'][..]).next().unwrap_or(artist_name).trim();
    if primary.is_empty() {
        return None;
    }
    let client = http_client();

    let mut mbid = String::new();
    let mut mb_name = primary.to_string();
    let mut mb_desc = String::new();
    let mut mb_facts: Vec<String> = Vec::new();
    let mut mb_annotation = String::new();
    let mut discogs_id = String::new();
    let mut allmusic_url = String::new();
    let mut wikidata_id = String::new();
    let mut official_url = String::new();
    let mut youtube_url = String::new();
    let mut genres: Vec<String> = Vec::new();
    let mut aliases: Vec<String> = Vec::new();
    let mut nationality = String::new();
    let mut birth_place = String::new();
    let mut birth_date = String::new();
    let mut career_start = String::new();
    let mut real_name = String::new();
    let mut awards: Vec<String> = Vec::new();
    let mut sources: Vec<String> = Vec::new();
    let mut images: Vec<Value> = Vec::new();
    let mut seen_imgs: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut backdrop = String::new();
    let mut logo = String::new();
    let mut vi_wiki_title = String::new();
    let mut en_wiki_title = String::new();
    let mut primary_summary = String::new();
    let mut primary_desc = String::new();
    let mut primary_source = String::new();
    let mut primary_url = String::new();
    let mut primary_thumb = String::new();

    // 1. MusicBrainz: identity, MBID, life-span, area, genres, aliases, URL relations
    let mb_url = format!(
        "https://musicbrainz.org/ws/2/artist/?query=artist:%22{}%22&fmt=json&limit=5",
        urlencoding::encode(primary)
    );
    if let Ok(resp) = client.get(&mb_url).send().await {
        if let Ok(obj) = resp.json::<Value>().await {
            if let Some(best) = obj.get("artists").and_then(|v| v.as_array()).and_then(|a| a.first()) {
                let score = best.get("score").and_then(|v| v.as_i64()).unwrap_or(0);
                if score >= 60 {
                    mbid = best.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    mb_name = best.get("name").and_then(|v| v.as_str()).unwrap_or(primary).to_string();
                    if !mbid.is_empty() {
                        sources.push("MusicBrainz".to_string());
                        let det_url = format!("https://musicbrainz.org/ws/2/artist/{mbid}?inc=url-rels+tags+genres+aliases&fmt=json");
                        if let Ok(dr) = client.get(&det_url).send().await {
                            if let Ok(det) = dr.json::<Value>().await {
                                mb_desc = det.get("disambiguation").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                if let Some(al) = det.get("aliases").and_then(|v| v.as_array()) {
                                    for a in al.iter().take(6) {
                                        if let Some(n) = a.get("name").and_then(|v| v.as_str()) {
                                            if !n.eq_ignore_ascii_case(&mb_name) && !aliases.contains(&n.to_string()) {
                                                aliases.push(n.to_string());
                                            }
                                        }
                                    }
                                }
                                if let Some(gs) = det.get("genres").or_else(|| det.get("tags")).and_then(|v| v.as_array()) {
                                    for g in gs.iter().take(6) {
                                        if let Some(n) = g.get("name").and_then(|v| v.as_str()) {
                                            if !genres.iter().any(|x| x.eq_ignore_ascii_case(n)) {
                                                genres.push(n.to_string());
                                            }
                                        }
                                    }
                                }
                                let re_dg = Regex::new(r"/artist/(\d+)").unwrap();
                                let re_wd = Regex::new(r"wikidata\.org/wiki/(Q\d+)").unwrap();
                                if let Some(rels) = det.get("relations").and_then(|v| v.as_array()) {
                                    for rel in rels {
                                        let rtype = rel.get("type").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                                        let rurl = rel.pointer("/url/resource").and_then(|v| v.as_str()).unwrap_or("");
                                        let rlow = rurl.to_lowercase();
                                        if rlow.contains("discogs.com/artist/") && discogs_id.is_empty() {
                                            if let Some(cap) = re_dg.captures(rurl) {
                                                discogs_id = cap[1].to_string();
                                            }
                                        } else if rlow.contains("allmusic.com/artist/") && allmusic_url.is_empty() {
                                            allmusic_url = rurl.to_string();
                                        } else if rlow.contains("wikidata.org/wiki/q") && wikidata_id.is_empty() {
                                            if let Some(cap) = re_wd.captures(rurl) {
                                                wikidata_id = cap[1].to_string();
                                            }
                                        } else if rtype.contains("official homepage") && official_url.is_empty() {
                                            official_url = rurl.to_string();
                                        } else if rlow.contains("youtube.com/") && youtube_url.is_empty() {
                                            youtube_url = rurl.to_string();
                                        }
                                    }
                                }
                                let atype = det.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                let area = det.pointer("/area/name").and_then(|v| v.as_str()).unwrap_or("");
                                let b_area = det.pointer("/begin-area/name").and_then(|v| v.as_str()).unwrap_or("");
                                if !area.is_empty() { nationality = area.to_string(); }
                                if !b_area.is_empty() { birth_place = b_area.to_string(); }
                                let begin = det.pointer("/life-span/begin").and_then(|v| v.as_str()).unwrap_or("");
                                if !begin.is_empty() {
                                    birth_date = begin.to_string();
                                    let end = det.pointer("/life-span/end").and_then(|v| v.as_str()).unwrap_or("");
                                    mb_facts.push(format!("Giai đoạn / Năm sinh: {begin} – {}", if end.is_empty() { "nay" } else { end }));
                                }
                                if !atype.is_empty() || !area.is_empty() {
                                    mb_facts.push(format!("Phân loại: {} · Xuất xứ: {}", if atype.is_empty() { "Nghệ sĩ" } else { atype }, area));
                                }
                            }
                        }
                        let ann_url = format!("https://musicbrainz.org/ws/2/annotation/?query=entity:{mbid}&fmt=json&limit=1");
                        if let Ok(ar) = client.get(&ann_url).send().await {
                            if let Ok(ao) = ar.json::<Value>().await {
                                if let Some(t) = ao.pointer("/annotations/0/text").and_then(|v| v.as_str()) {
                                    mb_annotation = t.trim().to_string();
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Wikidata: discover Q-ID if missing, then fetch structured verified facts & Commons image
    if wikidata_id.is_empty() {
        let wd_search = format!(
            "https://www.wikidata.org/w/api.php?action=wbsearchentities&search={}&language=vi&uselang=vi&limit=3&format=json",
            urlencoding::encode(primary)
        );
        if let Ok(resp) = client.get(&wd_search).send().await {
            if let Ok(obj) = resp.json::<Value>().await {
                if let Some(arr) = obj.get("search").and_then(|v| v.as_array()) {
                    for item in arr {
                        let d = item.get("description").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                        if d.contains("ca sĩ") || d.contains("singer") || d.contains("nhạc") || d.contains("music") || d.contains("nghệ sĩ") || d.contains("artist") || d.contains("band") {
                            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                                wikidata_id = id.to_string();
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    if !wikidata_id.is_empty() {
        let wd_url = format!(
            "https://www.wikidata.org/w/api.php?action=wbgetentities&ids={}&props=labels|descriptions|claims|sitelinks&languages=vi|en&format=json",
            urlencoding::encode(&wikidata_id)
        );
        if let Ok(resp) = client.get(&wd_url).send().await {
            if let Ok(obj) = resp.json::<Value>().await {
                if let Some(ent) = obj.pointer(&format!("/entities/{wikidata_id}")) {
                    sources.push("Wikidata".to_string());
                    let wd_desc = ent.pointer("/descriptions/vi/value")
                        .or_else(|| ent.pointer("/descriptions/en/value"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if primary_desc.is_empty() && !wd_desc.is_empty() {
                        primary_desc = wd_desc.to_string();
                    }
                    if let Some(t) = ent.pointer("/sitelinks/viwiki/title").and_then(|v| v.as_str()) {
                        vi_wiki_title = t.to_string();
                    }
                    if let Some(t) = ent.pointer("/sitelinks/enwiki/title").and_then(|v| v.as_str()) {
                        en_wiki_title = t.to_string();
                    }
                    if let Some(claims) = ent.get("claims") {
                        if let Some(rn) = wd_string(claims, "P1477") { real_name = rn; }
                        if let Some(bd) = wd_time(claims, "P569") { birth_date = bd; }
                        if let Some(cs) = wd_time(claims, "P2031") { career_start = cs; }
                        if official_url.is_empty() {
                            if let Some(site) = wd_string(claims, "P856") { official_url = site; }
                        }
                        if let Some(p18) = wd_string(claims, "P18") {
                            let u = commons_file_url(&p18, 800);
                            push_unique_image(
                                &mut images, &mut seen_imgs, &u, "portrait",
                                "Wikimedia Commons", "CC / Commons", "",
                                &format!("https://commons.wikimedia.org/wiki/File:{}", urlencoding::encode(&p18.replace(' ', "_")))
                            );
                            if primary_thumb.is_empty() { primary_thumb = u; }
                        }
                        let mut qids_to_resolve = Vec::new();
                        let p19 = wd_entity_id(claims, "P19");
                        let p27 = wd_entity_id(claims, "P27");
                        let p136 = wd_entity_ids(claims, "P136", 5);
                        let p166 = wd_entity_ids(claims, "P166", 6);
                        if let Some(ref x) = p19 { qids_to_resolve.push(x.clone()); }
                        if let Some(ref x) = p27 { qids_to_resolve.push(x.clone()); }
                        qids_to_resolve.extend(p136.iter().cloned());
                        qids_to_resolve.extend(p166.iter().cloned());
                        let labels = fetch_wikidata_labels(&client, &qids_to_resolve).await;
                        if let Some(x) = p19 {
                            if let Some(l) = labels.get(&x) { birth_place = l.clone(); }
                        }
                        if let Some(x) = p27 {
                            if let Some(l) = labels.get(&x) { nationality = l.clone(); }
                        }
                        for x in p136 {
                            if let Some(l) = labels.get(&x) {
                                if !genres.iter().any(|g| g.eq_ignore_ascii_case(l)) { genres.push(l.clone()); }
                            }
                        }
                        for x in p166 {
                            if let Some(l) = labels.get(&x) {
                                if !awards.contains(l) { awards.push(l.clone()); }
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Wikipedia (VI first for Vietnamese singers, then EN) — exact sitelink first!
    let mut wp_opt: Option<Value> = None;
    if !vi_wiki_title.is_empty() {
        wp_opt = fetch_wikipedia_page_summary(&client, "vi", &vi_wiki_title, "wikipedia-vi").await;
    }
    if wp_opt.is_none() && !en_wiki_title.is_empty() {
        wp_opt = fetch_wikipedia_page_summary(&client, "en", &en_wiki_title, "wikipedia-en").await;
    }
    if wp_opt.is_none() {
        wp_opt = fetch_wikipedia_bio(&client, primary).await;
    }
    let mut wiki_page_url = String::new();
    if let Some(wp) = wp_opt {
        let wp_src = wp.get("source").and_then(|v| v.as_str()).unwrap_or("wikipedia-vi").to_string();
        let wp_lbl = if wp_src == "wikipedia-vi" { "Wikipedia VI" } else { "Wikipedia EN" };
        if !sources.iter().any(|s| s == wp_lbl) { sources.push(wp_lbl.to_string()); }
        let ext = wp.get("summary").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let wdesc = wp.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let wthumb = wp.get("thumbnail").and_then(|v| v.as_str()).unwrap_or("").to_string();
        wiki_page_url = wp.get("wiki_url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if !ext.is_empty() {
            primary_summary = ext;
            primary_source = wp_src;
            primary_url = wiki_page_url.clone();
        }
        if !wdesc.is_empty() && (primary_desc.is_empty() || wp_lbl == "Wikipedia VI") {
            primary_desc = wdesc;
        }
        if !wthumb.is_empty() {
            push_unique_image(&mut images, &mut seen_imgs, &wthumb, "portrait", wp_lbl, "Wikimedia", "", &wiki_page_url);
            if primary_thumb.is_empty() { primary_thumb = wthumb; }
        }
    }

    // 4. TheAudioDB (free public API: biography, portrait, HD backdrop, logo)
    let adb_url = format!(
        "https://www.theaudiodb.com/api/v1/json/2/search.php?s={}",
        urlencoding::encode(primary)
    );
    if let Ok(resp) = client.get(&adb_url).send().await {
        if let Ok(obj) = resp.json::<Value>().await {
            if let Some(a) = obj.pointer("/artists/0") {
                sources.push("TheAudioDB".to_string());
                if let Some(t) = a.get("strArtistThumb").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    push_unique_image(&mut images, &mut seen_imgs, t, "portrait", "TheAudioDB", "TheAudioDB", "", "https://www.theaudiodb.com");
                    if primary_thumb.is_empty() { primary_thumb = t.to_string(); }
                }
                for fk in ["strArtistFanart", "strArtistFanart2", "strArtistFanart3"] {
                    if let Some(f) = a.get(fk).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        push_unique_image(&mut images, &mut seen_imgs, f, "backdrop", "TheAudioDB", "TheAudioDB", "", "https://www.theaudiodb.com");
                        if backdrop.is_empty() { backdrop = f.to_string(); }
                    }
                }
                if let Some(lg) = a.get("strArtistLogo").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    logo = lg.to_string();
                }
                if genres.is_empty() {
                    if let Some(g) = a.get("strGenre").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        genres.push(g.to_string());
                    }
                }
                if official_url.is_empty() {
                    if let Some(w) = a.get("strWebsite").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        official_url = if w.starts_with("http") { w.to_string() } else { format!("https://{w}") };
                    }
                }
                if primary_summary.is_empty() {
                    let adb_bio = a.get("strBiographyEN").and_then(|v| v.as_str()).unwrap_or("").trim();
                    if adb_bio.len() >= 35 {
                        primary_summary = adb_bio.to_string();
                        primary_source = "TheAudioDB".to_string();
                        primary_url = "https://www.theaudiodb.com".to_string();
                    }
                }
            }
        }
    }

    // 5. Fanart.tv (optional API key configured in Settings — HD backgrounds, portraits, logo via MBID)
    let fkey = fanart_api_key.trim();
    if !fkey.is_empty() && !mbid.is_empty() {
        let fa_url = format!("https://webservice.fanart.tv/v3/music/{mbid}?api_key={}", urlencoding::encode(fkey));
        if let Ok(resp) = client.get(&fa_url).send().await {
            if let Ok(fa) = resp.json::<Value>().await {
                let mut hit = false;
                if let Some(arr) = fa.get("artistbackground").and_then(|v| v.as_array()) {
                    for item in arr.iter().take(3) {
                        if let Some(u) = item.get("url").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                            push_unique_image(&mut images, &mut seen_imgs, u, "backdrop", "Fanart.tv", "Fanart.tv", "", &format!("https://fanart.tv/artist/{mbid}"));
                            if backdrop.is_empty() { backdrop = u.to_string(); }
                            hit = true;
                        }
                    }
                }
                if let Some(arr) = fa.get("artistthumb").and_then(|v| v.as_array()) {
                    for item in arr.iter().take(3) {
                        if let Some(u) = item.get("url").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                            push_unique_image(&mut images, &mut seen_imgs, u, "portrait", "Fanart.tv", "Fanart.tv", "", &format!("https://fanart.tv/artist/{mbid}"));
                            if primary_thumb.is_empty() { primary_thumb = u.to_string(); }
                            hit = true;
                        }
                    }
                }
                if logo.is_empty() {
                    if let Some(u) = fa.pointer("/hdmusiclogo/0/url").or_else(|| fa.pointer("/musiclogo/0/url")).and_then(|v| v.as_str()) {
                        logo = u.to_string();
                        hit = true;
                    }
                }
                if hit { sources.push("Fanart.tv".to_string()); }
            }
        }
    }

    // 6. Wikimedia Commons gallery (portrait & performance photos with license info)
    let commons_imgs = fetch_wikimedia_commons_images(&client, primary, 5).await;
    if !commons_imgs.is_empty() {
        if !sources.iter().any(|s| s == "Wikimedia Commons") { sources.push("Wikimedia Commons".to_string()); }
        for ci in commons_imgs {
            let u = ci.get("url").and_then(|v| v.as_str()).unwrap_or("");
            let kind = ci.get("kind").and_then(|v| v.as_str()).unwrap_or("portrait");
            let lic = ci.get("license").and_then(|v| v.as_str()).unwrap_or("Wikimedia Commons");
            let attr = ci.get("attribution").and_then(|v| v.as_str()).unwrap_or("");
            let surl = ci.get("source_url").and_then(|v| v.as_str()).unwrap_or("");
            push_unique_image(&mut images, &mut seen_imgs, u, kind, "Wikimedia Commons", lic, attr, surl);
            if primary_thumb.is_empty() && kind == "portrait" { primary_thumb = u.to_string(); }
        }
    }

    // 7. Discogs fallback (bio & image) if we have a MusicBrainz Discogs link and bio is still thin
    if !discogs_id.is_empty() && (primary_summary.is_empty() || primary_thumb.is_empty()) {
        let dg_url = format!("https://api.discogs.com/artists/{discogs_id}");
        if let Ok(resp) = client.get(&dg_url).send().await {
            if let Ok(dg) = resp.json::<Value>().await {
                if let Some(u) = dg.pointer("/images/0/uri").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    push_unique_image(&mut images, &mut seen_imgs, u, "portrait", "Discogs", "Discogs", "", &format!("https://www.discogs.com/artist/{discogs_id}"));
                    if primary_thumb.is_empty() { primary_thumb = u.to_string(); }
                }
                if primary_summary.is_empty() {
                    let prof = clean_bbcode(dg.get("profile").and_then(|v| v.as_str()).unwrap_or(""));
                    if prof.len() >= 25 {
                        primary_summary = prof;
                        primary_source = "Discogs".to_string();
                        primary_url = format!("https://www.discogs.com/artist/{discogs_id}");
                        sources.push("Discogs".to_string());
                    }
                }
            }
        }
    }

    // MusicBrainz annotation fallback if bio still empty
    if primary_summary.is_empty() && mb_annotation.len() >= 30 {
        primary_summary = mb_annotation;
        primary_source = "MusicBrainz".to_string();
        primary_url = format!("https://musicbrainz.org/artist/{mbid}");
    } else if primary_summary.is_empty() && !mb_facts.is_empty() {
        primary_summary = mb_facts.join("\n");
        primary_source = "MusicBrainz".to_string();
        primary_url = format!("https://musicbrainz.org/artist/{mbid}");
    }

    if primary_summary.is_empty() && images.is_empty() && mbid.is_empty() && wikidata_id.is_empty() {
        return None;
    }

    if primary_source.is_empty() {
        primary_source = sources.first().cloned().unwrap_or_else(|| "MusicBrainz".to_string());
    }
    if primary_desc.is_empty() {
        primary_desc = if !mb_desc.is_empty() { mb_desc } else { format!("Hồ sơ nghệ sĩ ({primary_source})") };
    }
    if primary_url.is_empty() {
        if !wiki_page_url.is_empty() { primary_url = wiki_page_url.clone(); }
        else if !mbid.is_empty() { primary_url = format!("https://musicbrainz.org/artist/{mbid}"); }
    }

    let links = json!({
        "official": official_url,
        "youtube": youtube_url,
        "musicbrainz": if mbid.is_empty() { String::new() } else { format!("https://musicbrainz.org/artist/{mbid}") },
        "wikidata": if wikidata_id.is_empty() { String::new() } else { format!("https://www.wikidata.org/wiki/{wikidata_id}") },
        "wikipedia": wiki_page_url,
        "discogs": if discogs_id.is_empty() { String::new() } else { format!("https://www.discogs.com/artist/{discogs_id}") },
        "allmusic": allmusic_url,
    });

    Some(json!({
        "artist_name": mb_name,
        "mbid": mbid,
        "wikidata_id": wikidata_id,
        "real_name": real_name,
        "aliases": aliases,
        "birth_date": birth_date,
        "birth_place": birth_place,
        "nationality": nationality,
        "career_start": career_start,
        "genres": genres,
        "awards": awards,
        "summary": primary_summary,
        "description": primary_desc,
        "thumbnail": primary_thumb,
        "backdrop": backdrop,
        "logo": logo,
        "images": images,
        "links": links,
        "sources": sources,
        "wiki_url": primary_url,
        "source": primary_source,
    }))
}

pub async fn search_youtube_online(q: &str, limit: usize) -> Vec<Value> {
    let client = http_client();
    let url = format!("https://www.youtube.com/results?search_query={}", urlencoding::encode(q));
    let Ok(resp) = client.get(&url).header("Accept-Language", "vi-VN,vi;q=0.9,en;q=0.8").send().await else {
        return Vec::new();
    };
    let Ok(html) = resp.text().await else {
        return Vec::new();
    };
    let re = Regex::new(r#""videoId":"([a-zA-Z0-9_-]{11})".{0,400}?"title":\{"runs":\[\{"text":"([^"]+)""#).unwrap();
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for cap in re.captures_iter(&html) {
        let vid = cap[1].to_string();
        if !seen.insert(vid.clone()) {
            continue;
        }
        let title = cap[2].replace("\\u0026", "&").replace("\\\"", "\"");
        out.push(json!({
            "video_id": vid,
            "title": title,
            "channel": "YouTube",
            "thumbnail": format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
            "duration": "",
        }));
        if out.len() >= limit {
            break;
        }
    }
    out
}

pub fn pick_folder_windows(initial_dir: &str) -> Option<String> {
    let init_escaped = initial_dir.trim().replace('\'', "''");
    let init_stmt = if !init_escaped.is_empty() && Path::new(initial_dir.trim()).exists() {
        format!("if (Test-Path '{init_escaped}') {{ $d.SelectedPath = '{init_escaped}' }}; ")
    } else {
        String::new()
    };
    let ps = format!(
        r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; Add-Type -Namespace Win32Top -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);'; $o = New-Object System.Windows.Forms.Form; $o.TopMost = $true; $o.StartPosition = 'CenterScreen'; $o.ShowInTaskbar = $false; $o.FormBorderStyle = 'FixedToolWindow'; $o.Opacity = 0; $o.Size = New-Object System.Drawing.Size(1,1); $o.Show(); $o.Activate(); [Win32Top.Native]::SetForegroundWindow($o.Handle) | Out-Null; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Chọn thư mục cho HotPlayer'; $d.ShowNewFolderButton = $false; {init_stmt}$res = $d.ShowDialog($o); $o.Close(); $o.Dispose(); if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $d.SelectedPath) {{ [Console]::Out.Write($d.SelectedPath) }}"#
    );
    let out = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-STA", "-Command", &ps])
        .output()
        .ok()?;
    let s = String::from_utf8_lossy(&out.stdout)
        .trim_start_matches('\u{feff}')
        .trim()
        .to_string();
    if s.is_empty() { None } else { Some(s) }
}

/// Multi-folder selection dialog on Windows (native WinForms always-on-top):
/// Users can click "+ Thêm thư mục" repeatedly to queue multiple folders at once,
/// remove any entry, then click "Xác nhận" to return all selected folders together.
pub fn pick_folders_windows(initial_dir: &str) -> Vec<String> {
    let init_escaped = initial_dir.trim().replace('\'', "''");
    let init_stmt = if !init_escaped.is_empty() && Path::new(initial_dir.trim()).exists() {
        format!("$d.SelectedPath = '{init_escaped}'; ")
    } else {
        String::new()
    };
    let ps = format!(
        r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
Add-Type -AssemblyName System.Windows.Forms;
Add-Type -AssemblyName System.Drawing;
$f = New-Object System.Windows.Forms.Form;
$f.Text = 'HotPlayer — Chọn nhiều thư mục';
$f.Size = New-Object System.Drawing.Size(560, 390);
$f.StartPosition = 'CenterScreen';
$f.TopMost = $true;
$f.FormBorderStyle = 'FixedDialog';
$f.MaximizeBox = $false;
$f.BackColor = [System.Drawing.Color]::FromArgb(22,24,30);
$f.ForeColor = [System.Drawing.Color]::White;
$lbl = New-Object System.Windows.Forms.Label;
$lbl.Text = 'Bấm "+ Thêm thư mục" để chọn một hoặc nhiều thư mục cùng lúc, sau đó bấm "Xác nhận":';
$lbl.Location = New-Object System.Drawing.Point(14, 12);
$lbl.Size = New-Object System.Drawing.Size(520, 22);
$f.Controls.Add($lbl);
$lb = New-Object System.Windows.Forms.ListBox;
$lb.Location = New-Object System.Drawing.Point(14, 40);
$lb.Size = New-Object System.Drawing.Size(518, 252);
$lb.SelectionMode = 'MultiExtended';
$lb.BackColor = [System.Drawing.Color]::FromArgb(30,33,42);
$lb.ForeColor = [System.Drawing.Color]::FromArgb(236,240,248);
$f.Controls.Add($lb);
$btnAdd = New-Object System.Windows.Forms.Button;
$btnAdd.Text = '+ Thêm thư mục...';
$btnAdd.Location = New-Object System.Drawing.Point(14, 304);
$btnAdd.Size = New-Object System.Drawing.Size(145, 34);
$btnAdd.Add_Click({{
  $d = New-Object System.Windows.Forms.FolderBrowserDialog;
  $d.Description = 'Chọn thư mục thêm vào danh sách';
  $d.ShowNewFolderButton = $false;
  {init_stmt}
  if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK -and $d.SelectedPath) {{
    if (-not $lb.Items.Contains($d.SelectedPath)) {{ [void]$lb.Items.Add($d.SelectedPath) }}
  }}
}});
$f.Controls.Add($btnAdd);
$btnRm = New-Object System.Windows.Forms.Button;
$btnRm.Text = 'Xóa mục chọn';
$btnRm.Location = New-Object System.Drawing.Point(168, 304);
$btnRm.Size = New-Object System.Drawing.Size(120, 34);
$btnRm.Add_Click({{
  while ($lb.SelectedItems.Count -gt 0) {{ $lb.Items.Remove($lb.SelectedItems[0]) }}
}});
$f.Controls.Add($btnRm);
$btnOk = New-Object System.Windows.Forms.Button;
$btnOk.Text = 'Xác nhận';
$btnOk.Location = New-Object System.Drawing.Point(342, 304);
$btnOk.Size = New-Object System.Drawing.Size(92, 34);
$btnOk.DialogResult = [System.Windows.Forms.DialogResult]::OK;
$f.Controls.Add($btnOk);
$btnCancel = New-Object System.Windows.Forms.Button;
$btnCancel.Text = 'Hủy';
$btnCancel.Location = New-Object System.Drawing.Point(442, 304);
$btnCancel.Size = New-Object System.Drawing.Size(90, 34);
$btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel;
$f.Controls.Add($btnCancel);
$f.AcceptButton = $btnOk;
$f.CancelButton = $btnCancel;
$res = $f.ShowDialog();
if ($res -eq [System.Windows.Forms.DialogResult]::OK) {{
  $arr = @();
  foreach ($it in $lb.Items) {{ $arr += [string]$it }}
  if ($arr.Count -gt 0) {{ [Console]::Out.Write(($arr -join "`n")) }}
}}
$f.Dispose();"#
    );
    let Ok(out) = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-STA", "-Command", &ps])
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .trim_start_matches('\u{feff}')
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

pub fn pick_files_windows() -> Vec<String> {
    let ps = r#"Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; Add-Type -Namespace Win32Top -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);'; $o = New-Object System.Windows.Forms.Form; $o.TopMost = $true; $o.StartPosition = 'CenterScreen'; $o.ShowInTaskbar = $false; $o.FormBorderStyle = 'FixedToolWindow'; $o.Opacity = 0; $o.Size = New-Object System.Drawing.Size(1,1); $o.Show(); $o.Activate(); [Win32Top.Native]::SetForegroundWindow($o.Handle) | Out-Null; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Multiselect = $true; $d.Title = 'HotPlayer — Chọn file nhạc / video mở phát'; $d.Filter = 'Media Files|*.flac;*.wav;*.dsf;*.dff;*.mp3;*.m4a;*.aac;*.ogg;*.opus;*.ape;*.aiff;*.alac;*.wma;*.nrg;*.mp4;*.mkv;*.mov;*.avi;*.wmv;*.ts;*.m2ts;*.mts;*.m2t;*.m4v;*.vob;*.flv;*.webm|All Files|*.*'; $res = $d.ShowDialog($o); $o.Close(); $o.Dispose(); if ($res -eq 'OK') { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $d.FileNames -join "`n" }"#;
    let Ok(out) = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-STA", "-Command", ps])
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

pub fn pick_json_file_windows() -> Option<String> {
    let ps = r#"Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; Add-Type -Namespace Win32Top -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);'; $o = New-Object System.Windows.Forms.Form; $o.TopMost = $true; $o.StartPosition = 'CenterScreen'; $o.ShowInTaskbar = $false; $o.FormBorderStyle = 'FixedToolWindow'; $o.Opacity = 0; $o.Size = New-Object System.Drawing.Size(1,1); $o.Show(); $o.Activate(); [Win32Top.Native]::SetForegroundWindow($o.Handle) | Out-Null; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = 'HotPlayer — Chọn file client_secret.json (Google OAuth Desktop)'; $d.Filter = 'JSON Files (*.json)|*.json|All Files (*.*)|*.*'; $res = $d.ShowDialog($o); $o.Close(); $o.Dispose(); if ($res -eq 'OK') { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $d.FileName }"#;
    let out = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-STA", "-Command", ps])
        .output()
        .ok()?;
    let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if p.is_empty() { None } else { Some(p) }
}
