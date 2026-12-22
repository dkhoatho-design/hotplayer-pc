/* AURELIA Frontend REST Client, Formatters & Inline SVG Icon Library */

window.AureliaAPI = (() => {
  async function req(url, options = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  return {
    bootstrap: () => req("/api/bootstrap"),
    listMedia: (params = {}) => {
      const sp = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== "") sp.set(k, v);
      });
      const qs = sp.toString();
      return req("/api/media" + (qs ? `?${qs}` : ""));
    },
    getAlbums: () => req("/api/albums"),
    getFolders: () => req("/api/folders"),
    refreshArtwork: () => req("/api/artwork/refresh", { method: "POST" }),
    getLyrics: (id) => req(`/api/lyrics/${id}`),
    saveLyrics: (id, lyrics, source = "user", embed = true) =>
      req(`/api/lyrics/${id}`, { method: "POST", body: JSON.stringify({ lyrics, source, embed }) }),
    exportSharedPack: () => req("/api/shared-pack/export"),
    importSharedPack: (payload) =>
      req("/api/shared-pack/import", { method: "POST", body: JSON.stringify(payload) }),
    searchLyrics: (params = {}) => {
      const sp = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== "") sp.set(k, v);
      });
      return req("/api/lyrics/search?" + sp.toString());
    },
    getArtistBio: (artist, refresh = false) =>
      req(`/api/artist/bio?artist=${encodeURIComponent(artist || "")}&refresh=${refresh ? "1" : "0"}`),
    saveArtistBio: (payload) =>
      req("/api/artist/bio", { method: "POST", body: JSON.stringify(payload) }),
    embedArtistImage: (payload) =>
      req("/api/artist/embed-image", { method: "POST", body: JSON.stringify(payload) }),
    getArtists: () => req("/api/artists"),
    getPlaylists: () => req("/api/playlists"),
    createPlaylist: (name, description = "", cover_color = "#e2b76e") =>
      req("/api/playlists", { method: "POST", body: JSON.stringify({ name, description, cover_color }) }),
    deletePlaylist: (id) => req(`/api/playlists/${id}`, { method: "DELETE" }),
    getPlaylistTracks: (id) => req(`/api/playlists/${id}/tracks`),
    addToPlaylist: (pid, mediaId) =>
      req(`/api/playlists/${pid}/items`, { method: "POST", body: JSON.stringify({ media_id: mediaId }) }),
    removeFromPlaylist: (pid, mediaId) =>
      req(`/api/playlists/${pid}/items/${mediaId}`, { method: "DELETE" }),
    pickFolder: async (initial_dir = "") => {
      const res = await req("/api/pick-folder", { method: "POST", body: JSON.stringify({ initial_dir }) });
      const chosen = (res && (res.folder || res.path || "")).trim();
      return Object.assign({}, res || {}, { folder: chosen, path: chosen, ok: Boolean(chosen) });
    },
    pickFolders: async (initial_dir = "") => {
      const res = await req("/api/pick-folders", { method: "POST", body: JSON.stringify({ initial_dir }) });
      const arr = Array.isArray(res && res.folders) ? res.folders
        : Array.isArray(res && res.paths) ? res.paths
        : (res && (res.folder || res.path) ? [res.folder || res.path] : []);
      const clean = arr.map((s) => String(s || "").trim()).filter(Boolean);
      return { ok: clean.length > 0, folders: clean, paths: clean, folder: clean[0] || "", path: clean[0] || "" };
    },
    pickFiles: (initial_dir = "", source = "local") =>
      req("/api/pick-files", { method: "POST", body: JSON.stringify({ initial_dir, source }) }),
    browseLocalCloud: (path = "", provider = "gdrive") =>
      req(`/api/local-browse?path=${encodeURIComponent(path)}&provider=${encodeURIComponent(provider)}`),
    playLocalCloudFile: (file_path, sibling_paths = [], source = "gdrive_local") =>
      req("/api/local-play", { method: "POST", body: JSON.stringify({ file_path, sibling_paths, source }) }),
    playVideoNative: (media_id) =>
      req("/api/video/play-native", { method: "POST", body: JSON.stringify({ media_id }) }),
    getVideoGpuInfo: () => req("/api/video/gpu-info"),
    scanFolder: (folder, label = "", source = "local") =>
      req("/api/scan", { method: "POST", body: JSON.stringify({ folder, label, source }) }),
    startScanJob: (folder, label = "", source = "local") =>
      req("/api/scan/start", { method: "POST", body: JSON.stringify({ folder, label, source }) }),
    getScanProgress: (jobId) => req(`/api/scan/progress/${encodeURIComponent(jobId)}`),
    cancelScanJob: (jobId) => req(`/api/scan/cancel/${encodeURIComponent(jobId)}`, { method: "POST" }),
    removeFolder: (id) => req(`/api/folders/${id}`, { method: "DELETE" }),
    getDefaultFolders: () => req("/api/library/default-folders"),
    addDefaultFolder: (folder_path, include_subfolders = true, auto_sync = true, scan_now = true) =>
      req("/api/library/default-folders", {
        method: "POST",
        body: JSON.stringify({ folder_path, include_subfolders, auto_sync, scan_now }),
      }),
    updateDefaultFolder: (id, updates) =>
      req(`/api/library/default-folders/${id}`, { method: "POST", body: JSON.stringify(updates) }),
    getLibrarySyncStatus: () => req("/api/library/sync-status"),
    syncDefaultFoldersNow: (folder_id = null) =>
      req("/api/library/sync-now", { method: "POST", body: JSON.stringify(folder_id ? { folder_id } : {}) }),
    repairLibraryMetadata: () => req("/api/library/repair-metadata", { method: "POST" }),
    generateDemo: () => req("/api/demo", { method: "POST" }),
    toggleFavorite: (id) => req(`/api/media/${id}/favorite`, { method: "POST" }),
    recordPlay: (id, duration = 0) =>
      req(`/api/media/${id}/play`, { method: "POST", body: JSON.stringify({ duration }) }),
    deleteMedia: (id) => req(`/api/media/${id}`, { method: "DELETE" }),
    launchMpv: (id, exclusive = false, audio_device = "auto") =>
      req(`/api/media/${id}/mpv`, { method: "POST", body: JSON.stringify({ exclusive, audio_device }) }),
    getEngineStatus: (refresh = false, upnp = false) =>
      req(`/api/engine/status?refresh=${refresh ? "1" : "0"}&upnp=${upnp ? "1" : "0"}`),
    getAudioDevices: (refresh = false, upnp = false) =>
      req(`/api/engine/devices?refresh=${refresh ? "1" : "0"}&upnp=${upnp ? "1" : "0"}`),
    mpvPlay: (payload) => req("/api/mpv/play", { method: "POST", body: JSON.stringify(payload) }),
    mpvControl: (action, value = null) =>
      req("/api/mpv/control", { method: "POST", body: JSON.stringify({ action, value }) }),
    mpvStatus: () => req("/api/mpv/status"),
    testWasapi: (audio_device = "auto") =>
      req("/api/mpv/test", { method: "POST", body: JSON.stringify({ audio_device }) }),
    preloadTracks: (media_ids = []) =>
      req("/api/preload", { method: "POST", body: JSON.stringify({ media_ids }) }),
    getPreloadStatus: () => req("/api/preload/status"),
    clearPreloadCache: () => req("/api/preload/clear", { method: "POST" }),
    prepareDriveStream: (id) => req(`/api/stream/prepare/${id}`, { method: "POST" }),
    getStreamBufferStatus: (id) => req(`/api/stream/buffer-status/${id}`),
    updateSettings: (updates) =>
      req("/api/settings", { method: "POST", body: JSON.stringify(updates) }),
    listYouTube: () => req("/api/youtube"),
    searchYouTube: (q, limit = 16) =>
      req(`/api/youtube/search?q=${encodeURIComponent(q)}&limit=${encodeURIComponent(limit)}`),
    saveYouTube: (payload) =>
      req("/api/youtube", { method: "POST", body: JSON.stringify(payload) }),
    deleteYouTube: (id) => req(`/api/youtube/${id}`, { method: "DELETE" }),
    scanGDrive: (payload) =>
      req("/api/cloud/gdrive/scan", { method: "POST", body: JSON.stringify(payload) }),
    addGDriveLink: (payload) =>
      req("/api/cloud/gdrive/add-link", { method: "POST", body: JSON.stringify(payload) }),
    startGDriveOAuth: (payload) =>
      req("/api/oauth/gdrive/start", { method: "POST", body: JSON.stringify(payload) }),
    importGDriveJson: (payload = {}) =>
      req("/api/oauth/gdrive/import-json", { method: "POST", body: JSON.stringify(payload) }),
    getGDriveOAuthStatus: () => req("/api/oauth/gdrive/status"),
    refreshGDriveToken: () => req("/api/oauth/gdrive/refresh", { method: "POST" }),
    listGDriveFolders: (parent = "root") =>
      req(`/api/cloud/gdrive/folders?parent=${encodeURIComponent(parent)}`),
    scanOneDrive: (payload) =>
      req("/api/cloud/onedrive/scan", { method: "POST", body: JSON.stringify(payload) }),
    startOneDriveOAuth: (payload) =>
      req("/api/oauth/onedrive/start", { method: "POST", body: JSON.stringify(payload) }),
    getOneDriveOAuthStatus: () => req("/api/oauth/onedrive/status"),
    refreshOneDriveToken: () => req("/api/oauth/onedrive/refresh", { method: "POST" }),
    listOneDriveFolders: (parent = "root") =>
      req(`/api/cloud/onedrive/folders?parent=${encodeURIComponent(parent)}`),
    clearCloud: (provider) => req(`/api/cloud/${provider}`, { method: "DELETE" }),
  };
})();

window.AureliaUtils = (() => {
  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtTime(sec) {
    if (!sec || !isFinite(sec) || sec < 0) return "00:00";
    const s = Math.floor(sec);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const mm = String(mins).padStart(2, "0");
    const ss = String(rem).padStart(2, "0");
    return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function fmtSampleRate(sr, isDsd) {
    if (!sr) return "—";
    if (isDsd || sr >= 2000000) {
      const mhz = (sr / 1000000).toFixed(2);
      const mult = Math.round(sr / 44100);
      return `DSD${mult} (${mhz} MHz)`;
    }
    const khz = sr / 1000;
    return Number.isInteger(khz) ? `${khz} kHz` : `${khz.toFixed(1)} kHz`;
  }

  function fmtQualityBadge(track) {
    if (!track) return "";
    if (track.media_type === "video") return track.format || "VIDEO";
    if (track.is_dsd) {
      const mult = track.sample_rate ? Math.round(track.sample_rate / 44100) : 64;
      return `DSD${mult}`;
    }
    const parts = [track.format || "AUDIO"];
    if (track.bit_depth) parts.push(`${track.bit_depth}-bit`);
    if (track.sample_rate) {
      const khz = track.sample_rate / 1000;
      parts.push(Number.isInteger(khz) ? `${khz} kHz` : `${khz.toFixed(1)} kHz`);
    }
    return parts.join(" · ");
  }

  function fmtBytes(bytes) {
    if (!bytes) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let val = bytes;
    let i = 0;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return `${val.toFixed(i > 1 ? 1 : 0)} ${units[i]}`;
  }

  function artUrl(track) {
    if (!track) return "";
    if (track.thumb_url) return track.thumb_url;
    if (!track.artwork_path) return "";
    return `/art/${encodeURIComponent(track.artwork_path)}`;
  }

  function getItemFolder(item) {
    if (!item) return "";
    if (item.folder_path && !/^(https?:|content:|gdrive:|onedrive:)/i.test(item.folder_path)) {
      return String(item.folder_path).replace(/[\\/]+$/, "");
    }
    const raw = item.container_path || item.file_path || "";
    if (!raw || /^(https?:|content:|gdrive:|onedrive:)/i.test(raw)) return "";
    const m = raw.match(/^(.*)[\\/][^\\/]+$/);
    return m ? m[1] : "";
  }

  function folderFrontUrl(item) {
    if (!item) return "";
    if (item.front_thumb_url) return item.front_thumb_url;
    if (item.artwork_path && String(item.artwork_path).startsWith("front_")) {
      return `/art/${encodeURIComponent(item.artwork_path)}`;
    }
    const dir = getItemFolder(item);
    if (dir) return `/api/folder-thumb?path=${encodeURIComponent(dir)}&front_only=1`;
    return "";
  }

  function coverGradient(seed) {
    const palettes = [
      ["#3a2d1b", "#18130c", "#e2b76e"],
      ["#1d2e3d", "#0e151d", "#72c5e8"],
      ["#2f203b", "#15101c", "#c59bff"],
      ["#1b342b", "#0d1915", "#5dd6a3"],
      ["#3a2125", "#190f12", "#eb9387"],
      ["#2a2838", "#12131c", "#b8c4e8"],
    ];
    const s = String(seed || "A");
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    const p = palettes[h % palettes.length];
    return { bg: `linear-gradient(145deg, ${p[0]} 0%, ${p[1]} 100%)`, fg: p[2] };
  }

  function fmtTotalDuration(sec) {
    if (!sec || !isFinite(sec) || sec <= 0) return "";
    const mins = Math.round(sec / 60);
    if (mins < 60) return `${Math.max(1, mins)} phút`;
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${hrs}g ${rem}p` : `${hrs} giờ`;
  }

  function monogram(text) {
    const clean = String(text || "A").trim();
    return clean.slice(0, 2).toUpperCase();
  }

  function toast(message, kind = "info") {
    const stack = document.getElementById("toastStack");
    if (!stack) return;
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  const ICONS = {
    home: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/></svg>`,
    disc: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/></svg>`,
    music: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
    grid: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`,
    user: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-3.6 4.5-5.5 8-5.5s6.5 1.9 8 5.5"/></svg>`,
    layers: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 3 2 8.5 12 14 22 8.5 12 3"/><polyline points="2 14 12 19.5 22 14"/></svg>`,
    heart: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>`,
    heartFill: `<svg width="16" height="16" viewBox="0 0 24 24" fill="#e2b76e" stroke="#e2b76e" stroke-width="1.8"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>`,
    film: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 4v16M17 4v16M2 12h20"/></svg>`,
    cloud: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19H7a5 5 0 0 1-.5-9.98A6.5 6.5 0 0 1 19 10.5 4.5 4.5 0 0 1 17.5 19z"/></svg>`,
    drive: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3"/></svg>`,
    youtube: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="4"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>`,
    settings: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/></svg>`,
    search: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
    plus: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
    folder: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
    play: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
    pause: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`,
    prev: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="5" width="2.4" height="14" rx="1"/><polygon points="20 5 9 12 20 19 20 5"/></svg>`,
    next: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="17.6" y="5" width="2.4" height="14" rx="1"/><polygon points="4 5 15 12 4 19 4 5"/></svg>`,
    shuffle: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>`,
    repeat: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`,
    sliders: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><circle cx="4" cy="12" r="2"/><circle cx="12" cy="10" r="2"/><circle cx="20" cy="14" r="2"/></svg>`,
    volume: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.5a9.5 9.5 0 0 1 0 13"/></svg>`,
    mute: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`,
    maximize: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
    list: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1.2" fill="currentColor"/><circle cx="4" cy="12" r="1.2" fill="currentColor"/><circle cx="4" cy="18" r="1.2" fill="currentColor"/></svg>`,
    lyrics: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg>`,
    queueAdd: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><line x1="3" y1="6" x2="15" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="11" y2="18"/><line x1="18" y1="14" x2="18" y2="22"/><line x1="14" y1="18" x2="22" y2="18"/></svg>`,
  };

  function hydrateIcons(root = document) {
    root.querySelectorAll("[data-icon]").forEach((el) => {
      const name = el.getAttribute("data-icon");
      if (ICONS[name]) el.innerHTML = ICONS[name];
    });
  }

  return { esc, fmtTime, fmtTotalDuration, fmtSampleRate, fmtQualityBadge, fmtBytes, artUrl, getItemFolder, folderFrontUrl, coverGradient, monogram, toast, ICONS, hydrateIcons };
})();
