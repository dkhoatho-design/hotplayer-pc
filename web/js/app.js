/* AURELIA Main SPA Application Controller */

(() => {
  const API = window.AureliaAPI;
  const U = window.AureliaUtils;
  const Audio = window.AureliaAudio;
  const Players = window.AureliaPlayers;
  const CloudYT = window.AureliaCloudYouTube;

  const state = {
    view: "stage",
    search: "",
    filterChip: "all",
    sortBy: "added_desc",
    libViewMode: localStorage.getItem("aurelia_lib_mode") || "folders",
    albumFilter: "all",
    albumSort: "name_asc",
    drillAlbum: null,
    drillAlbumMeta: null,
    drillArtist: null,
    drillFolder: null,
    drillFolderMeta: null,
    drillPlaylist: null,
    drillSmart: null,
    stats: {},
    settings: {},
    engine: {},
    folders: [],
    playlists: [],
    cloud: {},
    detected_cloud_dirs: {},
    activeVideoTrack: null,
    selectedIds: new Set(),
    uiPrefs: {
      hideSidebar: false,
      hideTopbar: false,
      hideQueue: false,
      hideSignal: false,
      zenMode: false,
    },
  };

  function loadUiPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem("aurelia_ui_prefs") || "null");
      if (saved && typeof saved === "object") {
        state.uiPrefs = { ...state.uiPrefs, ...saved };
      }
    } catch {}
  }

  function saveUiPrefs() {
    try {
      localStorage.setItem("aurelia_ui_prefs", JSON.stringify(state.uiPrefs));
    } catch {}
  }

  // ---------- Persistent Last-Played Playlist & Session Restore ----------
  const SESSION_STORAGE_KEY = "aurelia_last_session_v1";
  let sessionSaveTimer = null;
  let lastTimeSaveAt = 0;
  let isRestoringSession = false;

  function compactTrackForSession(t) {
    if (!t || !t.id) return null;
    return {
      id: t.id,
      title: t.title || "",
      artist: t.artist || "",
      album: t.album || "",
      genre: t.genre || "",
      year: t.year || "",
      track_number: t.track_number || 0,
      format: t.format || "",
      sample_rate: t.sample_rate || 0,
      bit_depth: t.bit_depth || 0,
      bitrate: t.bitrate || 0,
      channels: t.channels || 2,
      duration: t.duration || 0,
      file_size: t.file_size || 0,
      file_path: t.file_path || "",
      file_name: t.file_name || "",
      folder_path: t.folder_path || "",
      container_path: t.container_path || "",
      cue_start: t.cue_start || 0,
      cue_end: t.cue_end || 0,
      byte_start: t.byte_start || 0,
      byte_end: t.byte_end || 0,
      artwork_path: t.artwork_path || "",
      source: t.source || "local",
      media_type: t.media_type || "audio",
      is_hires: Boolean(t.is_hires),
      is_dsd: Boolean(t.is_dsd),
      is_favorite: Boolean(t.is_favorite),
    };
  }

  function buildSessionPayload() {
    const rawQueue = (Audio.state.queue || []).slice(0, 250).map(compactTrackForSession).filter(Boolean);
    const timing = Audio.getTiming ? Audio.getTiming() : { currentTime: 0 };
    const idx = rawQueue.length ? Math.max(0, Math.min(Audio.state.currentIndex || 0, rawQueue.length - 1)) : -1;
    return {
      queue: rawQueue,
      index: idx,
      time: rawQueue.length ? Math.max(0, Math.round((timing.currentTime || 0) * 10) / 10) : 0,
      shuffle: Boolean(Audio.state.shuffle),
      repeat: Audio.state.repeat || "off",
      player_mode: Players.getMode ? Players.getMode() : "modern",
      updated_at: Date.now(),
    };
  }

  function persistPlaybackSession(immediate = false, useBeacon = false) {
    if (isRestoringSession) return;
    const snap = buildSessionPayload();
    let jsonStr = "";
    try {
      jsonStr = JSON.stringify(snap);
      localStorage.setItem(SESSION_STORAGE_KEY, jsonStr);
    } catch {
      return;
    }

    if (useBeacon && navigator.sendBeacon) {
      try {
        const body = JSON.stringify({ last_session_json: jsonStr, player_mode: snap.player_mode });
        navigator.sendBeacon("/api/settings", new Blob([body], { type: "application/json" }));
        return;
      } catch {}
    }

    const pushToDb = () => {
      sessionSaveTimer = null;
      API.updateSettings({
        last_session_json: jsonStr,
        player_mode: snap.player_mode,
      }).catch(() => {});
    };

    if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
    if (immediate) {
      pushToDb();
    } else {
      sessionSaveTimer = setTimeout(pushToDb, 450);
    }
  }

  function parseSessionCandidate(raw) {
    if (!raw) return null;
    try {
      const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (obj && typeof obj === "object" && Array.isArray(obj.queue)) {
        return obj;
      }
    } catch {}
    return null;
  }

  function loadSavedPlaybackSession() {
    let localSnap = null;
    try {
      localSnap = parseSessionCandidate(localStorage.getItem(SESSION_STORAGE_KEY));
    } catch {}
    const dbSnap = parseSessionCandidate(state.settings && state.settings.last_session_json);

    let chosen = null;
    if (localSnap && dbSnap) {
      chosen = (Number(localSnap.updated_at) || 0) >= (Number(dbSnap.updated_at) || 0) ? localSnap : dbSnap;
    } else {
      chosen = localSnap || dbSnap;
    }
    if (!chosen || !Array.isArray(chosen.queue) || !chosen.queue.length) return null;
    return chosen;
  }

  function applyUiPrefs() {
    const p = state.uiPrefs;
    const hideSide = Boolean(p.hideSidebar || p.zenMode);
    const hideTop = Boolean(p.hideTopbar || p.zenMode);
    document.body.classList.toggle("hide-sidebar", hideSide);
    document.body.classList.toggle("hide-topbar", hideTop);
    const fab = document.getElementById("btnExitZenFloat");
    if (fab) {
      fab.classList.toggle("hidden", !(hideSide || hideTop));
    }
  }

  function toggleUiPref(key) {
    if (key === "zenMode") {
      const next = !state.uiPrefs.zenMode;
      state.uiPrefs.zenMode = next;
      state.uiPrefs.hideSidebar = next;
      state.uiPrefs.hideTopbar = next;
      state.uiPrefs.hideQueue = next;
      state.uiPrefs.hideSignal = next;
    } else if (key in state.uiPrefs) {
      state.uiPrefs[key] = !state.uiPrefs[key];
      state.uiPrefs.zenMode = Boolean(
        state.uiPrefs.hideSidebar && state.uiPrefs.hideTopbar && state.uiPrefs.hideQueue && state.uiPrefs.hideSignal
      );
    }
    saveUiPrefs();
    applyUiPrefs();
    if (state.view === "stage") {
      Players.renderStage(document.getElementById("contentArea"), state.engine, getStageQueueActions());
    }
  }

  const VIEW_META = {
    home: ["Trang chủ", "Trung tâm thưởng thức âm thanh Hi-Res & đa phương tiện"],
    stage: ["Máy phát Hi-Fi", "Chuyển đổi mượt mà giữa Modern, Vinyl, Reel-to-Reel và Cassette"],
    library: ["Thư viện nhạc", "Quản lý toàn bộ file DSD, FLAC, WAV, MP3, OGG, AIFF, ALAC"],
    albums: ["Albums", "Bộ sưu tập album kèm thông số chất lượng và ảnh bìa"],
    artists: ["Nghệ sĩ", "Phân loại thư viện theo nghệ sĩ"],
    collections: ["Bộ sưu tập & Playlist", "Smart Collections tự động và danh sách phát cá nhân"],
    favorites: ["Nhạc yêu thích", "Các bản nhạc bạn đánh dấu yêu thích"],
    videos: ["Thư viện Video", "Phát video MP4, MKV, MOV, AVI, WebM cùng phụ đề SRT/VTT"],
    gdrive: ["Google Drive", "Phát trực tiếp nội dung âm thanh & video từ Google Drive"],
    onedrive: ["OneDrive", "Phát trực tiếp từ Microsoft OneDrive & thư mục đồng bộ"],
    youtube: ["YouTube", "Tìm kiếm, lưu và phát video YouTube qua trình phát nhúng"],
    settings: ["Cài đặt & Media Engine", "Quản lý thư mục quét, bộ giải mã FFmpeg/mpv và tùy biến"],
  };

  // ---------- Bootstrap & State Sync ----------
  async function refreshBootstrap() {
    const data = await API.bootstrap();
    state.stats = data.stats || {};
    state.settings = data.settings || {};
    state.engine = data.engine || {};
    state.folders = data.folders || [];
    state.playlists = data.playlists || [];
    state.cloud = data.cloud || {};
    state.detected_cloud_dirs = data.detected_cloud_dirs || {};
    if (data.bg_sync) state.bgSync = data.bg_sync;

    document.getElementById("cntAudio").textContent = state.stats.audio_count || 0;
    document.getElementById("cntAlbums").textContent = state.stats.album_count || 0;
    document.getElementById("cntFav").textContent = state.stats.favorites_count || 0;
    document.getElementById("cntVideo").textContent = state.stats.video_count || 0;
    syncWasapiUI();
  }

  function getOutputProfileObj(devId) {
    const devices = state.engine.audio_devices || [];
    const found = devices.find((d) => d.id === devId);
    if (found) return found;
    if (!devId || devId === "webaudio") {
      return { id: "webaudio", label: "Web Audio Hi-Fi DSP (10-Band EQ)", short_label: "Web Audio Hi-Fi", protocol: "webaudio", exclusive: false };
    }
    return { id: devId, label: devId, short_label: devId, protocol: "wasapi", exclusive: true };
  }

  function getSelectedDeviceLabel(devId) {
    return getOutputProfileObj(devId).label;
  }

  function buildGroupedOutputOptionsHtml(selectedId) {
    const devices = state.engine.audio_devices || [
      { id: "webaudio", label: "Web Audio Hi-Fi DSP (10-Band EQ)", group: "Mặc định trình phát" },
    ];
    const groups = new Map();
    devices.forEach((d) => {
      const g = d.group || "Thiết bị đầu ra";
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(d);
    });
    let html = "";
    for (const [gName, items] of groups.entries()) {
      html += `<optgroup label="${U.esc(gName)}">`;
      items.forEach((d) => {
        html += `<option value="${U.esc(d.id)}" ${selectedId === d.id ? "selected" : ""}>${U.esc(d.label)}</option>`;
      });
      html += `</optgroup>`;
    }
    return html;
  }

  function syncWasapiUI() {
    const active = Boolean(Audio.state.wasapiExclusive);
    const mpvOk = Boolean(state.engine.mpv_available);
    const prof = getOutputProfileObj(Audio.state.audioDevice);
    const chip = document.getElementById("sidebarEngineChip");
    const chipText = document.getElementById("sidebarEngineText");
    if (chip && chipText) {
      chip.classList.toggle("wasapi-on", active);
      if (active) {
        chipText.textContent = prof.short_label || prof.label;
      } else {
        chipText.textContent = state.engine.active_engine || "Web Audio Hi-Fi";
      }
    }
    const barBtn = document.getElementById("btnWasapiToggle");
    const barText = document.getElementById("barOutputText");
    if (barBtn) {
      barBtn.classList.toggle("active", active);
      barBtn.classList.toggle("unavailable", !mpvOk && active);
      if (barText) {
        const short = active ? (prof.short_label || prof.label) : "Web Audio";
        barText.textContent = short.length > 26 ? short.slice(0, 25) + "…" : short;
      }
      barBtn.title = `Đầu ra hiện tại: ${prof.label} — Nhấn để đổi thiết bị Output`;
    }
  }

  function closeOutputPicker() {
    const pop = document.getElementById("outputPickerPopover");
    if (pop) pop.classList.add("hidden");
  }

  function renderOutputPickerList() {
    const listEl = document.getElementById("outputPickerList");
    if (!listEl) return;
    const devices = state.engine.audio_devices || [];
    const currentId = Audio.state.wasapiExclusive ? Audio.state.audioDevice : "webaudio";
    const groups = new Map();
    devices.forEach((d) => {
      const g = d.group || "Thiết bị đầu ra";
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(d);
    });

    let html = "";
    for (const [gName, items] of groups.entries()) {
      html += `<div class="output-group-title">${U.esc(gName)}</div>`;
      items.forEach((d) => {
        const sel = d.id === currentId;
        html += `
          <button class="output-row ${sel ? "active" : ""}" data-pickout="${U.esc(d.id)}">
            <span class="output-row-check">${sel ? "✓" : ""}</span>
            <span class="output-row-label">${U.esc(d.label)}</span>
          </button>
        `;
      });
    }
    listEl.innerHTML = html || `<div class="muted" style="padding:12px;font-size:12px;">Chưa tìm thấy thiết bị đầu ra nào.</div>`;

    listEl.querySelectorAll("[data-pickout]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.pickout;
        closeOutputPicker();
        await selectOutputProfile(id);
      });
    });
  }

  function openOutputPicker(anchorEl) {
    const pop = document.getElementById("outputPickerPopover");
    if (!pop) return;
    const wasHidden = pop.classList.contains("hidden");
    if (!wasHidden) {
      closeOutputPicker();
      return;
    }
    renderOutputPickerList();
    pop.classList.remove("hidden");
    // Auto-refresh active local DACs (hotplug detection, <100ms, no slow UPnP wait)
    if (!window.AureliaAndroid) {
      API.getEngineStatus(true, false)
        .then((res) => {
          if (res && res.engine) {
            state.engine = res.engine;
            syncWasapiUI();
            if (!pop.classList.contains("hidden")) renderOutputPickerList();
          }
        })
        .catch(() => {});
    }
    if (anchorEl) {
      const rect = anchorEl.getBoundingClientRect();
      const popW = Math.min(440, window.innerWidth - 24);
      let left = rect.right - popW;
      if (left < 12) left = 12;
      pop.style.left = `${left}px`;
      if (rect.top > window.innerHeight * 0.55) {
        pop.style.bottom = `${window.innerHeight - rect.top + 10}px`;
        pop.style.top = "auto";
      } else {
        pop.style.top = `${rect.bottom + 8}px`;
        pop.style.bottom = "auto";
      }
    }
  }

  let lastOutErrMsg = "";
  let lastOutErrAt = 0;

  function showOutputError(message) {
    const msg = String(message || "Không thể kết nối thiết bị đầu ra âm thanh (loa / DAC).").trim();
    const banner = document.getElementById("outputErrorBanner");
    const msgEl = document.getElementById("outputErrorMsg");
    if (msgEl) msgEl.textContent = msg;
    if (banner) banner.classList.remove("hidden");
    const now = Date.now();
    if (msg !== lastOutErrMsg || now - lastOutErrAt > 4000) {
      lastOutErrMsg = msg;
      lastOutErrAt = now;
      U.toast(`Lỗi thiết bị đầu ra: ${msg}`, "err");
    }
  }

  function hideOutputError() {
    const banner = document.getElementById("outputErrorBanner");
    if (banner) banner.classList.add("hidden");
    lastOutErrMsg = "";
  }

  async function selectOutputProfile(profileId) {
    const pid = (profileId || "webaudio").trim() || "webaudio";
    const prof = getOutputProfileObj(pid);
    const isExt = prof.protocol !== "webaudio";

    if (isExt && prof.protocol !== "upnp" && !state.engine.mpv_available) {
      try {
        const fresh = await API.getEngineStatus(true, false);
        state.engine = fresh.engine || state.engine;
      } catch {}
    }
    if (isExt && prof.protocol !== "upnp" && !state.engine.mpv_available) {
      showOutputError("Chưa tìm thấy bộ phát mpv.exe để xuất ra thiết bị DAC / WASAPI. Hãy cài đặt mpv hoặc chọn lại thiết bị đầu ra.");
      setView("settings");
      return false;
    }

    const res = await Audio.setWasapiExclusive(isExt, pid, { label: prof.short_label || prof.label });
    if (!res.ok) {
      showOutputError(res.error || `Không mở được thiết bị đầu ra "${prof.label}".`);
      syncWasapiUI();
      if (state.view === "settings") renderSettings(document.getElementById("contentArea"));
      return false;
    }
    hideOutputError();

    state.settings.output_profile = pid;
    state.settings.mpv_exclusive = isExt;
    state.settings.audio_device = pid;
    await API.updateSettings({ output_profile: pid, mpv_exclusive: isExt, audio_device: pid }).catch(() => {});
    syncWasapiUI();

    U.toast(`Đầu ra âm thanh → ${prof.label}`, isExt ? "ok" : "info");

    if (state.view === "stage") {
      Players.renderStage(document.getElementById("contentArea"), state.engine, getStageQueueActions());
    } else if (state.view === "settings") {
      renderSettings(document.getElementById("contentArea"));
    }
    return true;
  }

  async function toggleWasapiExclusive(nextEnabled, customDevice = null) {
    if (!nextEnabled) {
      return selectOutputProfile("webaudio");
    }
    let target = customDevice;
    if (!target || target === "webaudio" || target === "auto") {
      const firstWasapi = (state.engine.audio_devices || []).find((d) => d.id.startsWith("wasapi_event::"));
      target = firstWasapi ? firstWasapi.id : "wasapi_event::auto";
    }
    return selectOutputProfile(target);
  }

  function setView(view, opts = {}) {
    if (state.view === "stage" && view !== "stage") {
      Players.stopAnim();
    }
    state.view = view;
    document.body.classList.toggle("view-stage", view === "stage");
    state.drillAlbum = opts.album || null;
    state.drillAlbumMeta = opts.albumMeta || null;
    state.drillArtist = opts.artist || null;
    state.drillFolder = opts.folder || null;
    state.drillFolderMeta = opts.folderMeta || null;
    state.drillPlaylist = opts.playlist || null;
    state.drillSmart = opts.smart || null;

    document.querySelectorAll(".nav-item").forEach((el) => {
      el.classList.toggle("active", el.dataset.view === view);
    });

    const [t, sub] = VIEW_META[view] || ["HotPlayer", ""];
    const ptEl = document.getElementById("pageTitle");
    const psEl = document.getElementById("pageSubtitle");
    if (ptEl) ptEl.textContent = opts.titleOverride || t;
    if (psEl) psEl.textContent = sub;

    renderActiveView();
  }

  // ---------- Playback Helpers ----------
  function playTracks(tracks, idx = 0) {
    const picked = tracks[idx];
    if (!picked) return;
    if (picked.media_type === "video") {
      openVideoModal(picked);
      return;
    }
    const audioTracks = tracks.filter((t) => t.media_type !== "video");
    const audioIdx = audioTracks.findIndex((t) => t.id === picked.id);
    Audio.setQueueAndPlay(audioTracks, Math.max(0, audioIdx));
  }

  function buildInAppVideoUrl(track, forceTranscode = false) {
    const hwOn = state.settings ? (state.settings.hw_decode_enabled !== false && state.settings.hw_decode_enabled !== "false") : true;
    const gpu = (state.settings && state.settings.hw_decode_gpu) || "auto";
    const fmt = String(track.format || "").toLowerCase();
    const fname = String(track.file_name || track.file_path || "").toLowerCase();
    const needsRemux = ["m2ts", "mts", "m2t", "ts", "vob", "avi", "wmv", "flv", "mpg", "mpeg", "mkv"].includes(fmt)
      || /\.(m2ts|mts|m2t|vob|avi|wmv|flv|mkv)$/i.test(fname);
    if (!window.AureliaAndroid && (needsRemux || forceTranscode)) {
      return `/api/video/remux/${track.id}?hw=${hwOn ? "1" : "0"}&gpu=${encodeURIComponent(hwOn ? gpu : "off")}${forceTranscode ? "&transcode=1" : ""}&_=${Date.now()}`;
    }
    return `/api/stream/${track.id}`;
  }

  let videoTelemetryTimer = null;

  function stopVideoTelemetry() {
    if (videoTelemetryTimer) {
      clearInterval(videoTelemetryTimer);
      videoTelemetryTimer = null;
    }
  }

  function openVideoModal(track) {
    Audio.stop();
    stopVideoTelemetry();
    state.activeVideoTrack = track;
    const hwOn = state.settings ? (state.settings.hw_decode_enabled !== false && state.settings.hw_decode_enabled !== "false") : true;
    const gpu = (state.settings && state.settings.hw_decode_gpu) || "auto";

    // On Android, route video playback directly through pure LibVLC (TextureView HW)
    if (window.AureliaAndroid && typeof window.AureliaAndroid.openNativeVideoPlayer === "function") {
      const httpUrl = `${window.location.origin}/api/stream/${track.id}`;
      window.AureliaAndroid.openNativeVideoPlayer(String(track.file_path || ""), httpUrl, String(track.title || "Video"), hwOn ? gpu : "cpu");
      API.recordPlay(track.id).catch(() => {});
      return;
    }

    const modal = document.getElementById("videoModalBackdrop");
    const videoEl = document.getElementById("videoElement");
    const telBar = document.getElementById("videoTelemetryBar");
    const chkHw = document.getElementById("chkVideoHwDecode");
    const selGpu = document.getElementById("selVideoGpuMode");
    if (chkHw) chkHw.checked = hwOn;
    if (selGpu) selGpu.value = gpu;

    document.getElementById("videoModalTitle").textContent = track.title;
    document.getElementById("videoModalMeta").textContent = `${track.format} · ${U.fmtBytes(track.file_size)} · ${hwOn ? `GPU: ${gpu.toUpperCase()}` : "CPU"}`;
    if (telBar) telBar.textContent = "Smart Buffer: RAM 192 MB · SSD 4 GB · HTTP 206 Range (8 MiB/khối)";

    const resumeKey = `hotplayer_vid_pos_${track.id}`;
    let retriedTranscode = false;
    videoEl.innerHTML = "";
    videoEl.onloadedmetadata = () => {
      try {
        const savedPos = parseFloat(localStorage.getItem(resumeKey) || "0");
        if (savedPos > 5 && videoEl.duration > 30 && savedPos < videoEl.duration - 10) {
          videoEl.currentTime = savedPos;
        }
      } catch {}
    };
    videoEl.ontimeupdate = () => {
      if (videoEl.currentTime > 3) {
        try { localStorage.setItem(resumeKey, String(Math.floor(videoEl.currentTime))); } catch {}
      }
    };
    videoEl.onerror = () => {
      if (!window.AureliaAndroid && !retriedTranscode) {
        retriedTranscode = true;
        document.getElementById("videoModalMeta").textContent = `${track.format} · Giải mã nội bộ (${hwOn ? gpu.toUpperCase() : "CPU"})`;
        videoEl.src = buildInAppVideoUrl(track, true);
        videoEl.play().catch(() => {});
        return;
      }
      U.toast("Định dạng này nên phát bằng nút ⚡ Phát Native (VLC / MPV) để có GPU D3D11VA và không qua FFmpeg.", "info");
    };

    const startModalVideo = () => {
      if (state.activeVideoTrack?.id !== track.id) return;
      videoEl.src = buildInAppVideoUrl(track, false);
      if (track.subtitle_path) {
        const trk = document.createElement("track");
        trk.kind = "subtitles";
        trk.label = "Phụ đề";
        trk.src = `/api/subtitle/${track.id}`;
        trk.default = true;
        videoEl.appendChild(trk);
      }
      videoEl.play().catch(() => {});
      API.recordPlay(track.id).catch(() => {});
    };

    modal.classList.remove("hidden");
    document.body.classList.add("video-modal-open");
    const srcLow = String(track.source || "").toLowerCase();
    const fpLow = String(track.file_path || "").toLowerCase();
    const isGdriveVid = srcLow === "gdrive" || srcLow === "gdrive_local"
      || fpLow.startsWith("gdrive://") || fpLow.startsWith("gdrive_public://")
      || fpLow.includes("\\my drive\\") || fpLow.includes("\\shared drives\\")
      || fpLow.includes("\\drive của tôi\\") || fpLow.includes("\\google drive\\");

    const startTelemetryPoll = () => {
      if (!telBar || !API.getStreamBufferStatus) return;
      stopVideoTelemetry();
      videoTelemetryTimer = setInterval(async () => {
        if (!state.activeVideoTrack || state.activeVideoTrack.id !== track.id) {
          stopVideoTelemetry();
          return;
        }
        try {
          const st = await API.getStreamBufferStatus(track.id);
          if (st && st.active) {
            const dl = Number(st.download_mbps || 0).toFixed(1);
            const br = Number(st.bitrate_mbps || 0).toFixed(1);
            const ramMb = ((st.ram_used_bytes || 0) / 1048576).toFixed(0);
            const ramCap = ((st.ram_cap_bytes || 201326592) / 1048576).toFixed(0);
            const ssdGb = ((st.disk_used_bytes || 0) / 1073741824).toFixed(2);
            const ssdCap = ((st.disk_cap_bytes || 4294967296) / 1073741824).toFixed(1);
            const bufS = Number(st.buffered_seconds || 0).toFixed(1);
            telBar.textContent = `☁ HTTP 206 Range · Tải ${dl} Mbps · Bitrate ~${br} Mbps · Đệm ${bufS}s · RAM ${ramMb}/${ramCap} MB · SSD ${ssdGb}/${ssdCap} GB`;
          }
        } catch {}
      }, 900);
    };

    if (isGdriveVid && API.prepareDriveStream) {
      startTelemetryPoll();
      (async () => {
        try {
          let st = await API.prepareDriveStream(track.id);
          while (st && st.is_gdrive && !st.ready_to_play && !st.error && state.activeVideoTrack?.id === track.id) {
            const dlMb = ((st.downloaded_bytes || 0) / 1048576).toFixed(1);
            const tgtMb = Math.max(0.1, (st.target_2min_bytes || 4194304) / 1048576).toFixed(1);
            document.getElementById("videoModalMeta").textContent =
              `☁ Smart Buffer (HTTP 206 · 8 MiB): ${dlMb}/${tgtMb} MB (${st.ready_pct || 0}%) — khởi động nhanh 2–5s`;
            await new Promise((r) => setTimeout(r, 250));
            st = await API.getStreamBufferStatus(track.id).catch(() => st);
          }
          if (state.activeVideoTrack?.id === track.id) {
            document.getElementById("videoModalMeta").textContent =
              `${track.format} · ${U.fmtBytes(track.file_size)} · ☁ HTTP 206 Range (tải nền 8 MiB)`;
            startModalVideo();
          }
        } catch {
          startModalVideo();
        }
      })();
    } else {
      startModalVideo();
    }
  }

  function closeVideoModal() {
    stopVideoTelemetry();
    const modal = document.getElementById("videoModalBackdrop");
    const videoEl = document.getElementById("videoElement");
    videoEl.pause();
    videoEl.removeAttribute("src");
    videoEl.load();
    modal.classList.add("hidden");
    document.body.classList.remove("video-modal-open");
    state.activeVideoTrack = null;
  }

  // ---------- Refresh Folder front.* Artwork Action ----------
  async function handleRefreshArtwork(btnEl = null) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "Đang đồng bộ front.jpg...";
    }
    try {
      const res = await API.refreshArtwork();
      await refreshBootstrap();
      const updated = res.tracks_updated || 0;
      const fronts = res.front_found || 0;
      if (fronts > 0 || updated > 0) {
        U.toast(`Đã nhận diện ${fronts} ảnh front.jpg và cập nhật ${updated} bản nhạc.`, "ok");
      } else {
        U.toast("Ảnh bìa thư mục (front.jpg) đã được đồng bộ đầy đủ.", "info");
      }
      renderActiveView();
    } catch (err) {
      U.toast(err.message || "Không thể đồng bộ ảnh bìa.", "err");
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = "🖼 Đồng bộ front.jpg";
      }
    }
  }

  // ---------- Reusable Collection Hero (Album / Folder / Artist Detail) ----------
  function renderCollectionHero({ kind, title, subtitle, artUrl, isFront, items, backLabel }) {
    const grad = U.coverGradient(title);
    const totalDur = items.reduce((s, it) => s + (Number(it.duration) || 0), 0);
    const hasDsd = items.some((x) => x.is_dsd);
    const hasHires = items.some((x) => x.is_hires);
    const topSr = items.reduce((m, x) => Math.max(m, Number(x.sample_rate) || 0), 0);
    const topBd = items.reduce((m, x) => Math.max(m, Number(x.bit_depth) || 0), 0);
    const topFmt = (items.find((x) => x.is_dsd) || items.find((x) => x.is_hires) || items[0] || {}).format || "AUDIO";

    const eyebrow =
      kind === "folder"
        ? `THƯ MỤC NHẠC${isFront ? " · FRONT.JPG" : ""}`
        : kind === "artist"
        ? "NGHỆ SĨ"
        : hasDsd
        ? "DSD MASTER ALBUM"
        : hasHires
        ? "HI-RES AUDIOPHILE ALBUM"
        : "ALBUM BỘ SƯU TẬP";

    const specParts = [topFmt];
    if (topBd > 0) specParts.push(`${topBd}-bit`);
    if (topSr > 0) specParts.push(U.fmtSampleRate(topSr, hasDsd));

    const coverClass = kind === "artist" ? "hero-cover-frame is-artist" : kind === "folder" ? "hero-cover-frame is-folder" : "hero-cover-frame is-album";

    return `
      <section class="collection-hero">
        ${artUrl ? `<div class="collection-hero-bg" style="background-image:url('${U.esc(artUrl)}');"></div>` : `<div class="collection-hero-bg" style="background:${grad.bg};opacity:0.55;"></div>`}
        <div class="collection-hero-inner">
          <div class="collection-hero-top">
            <button class="btn btn-subtle hero-back-btn" id="btnBackDrill">← ${U.esc(backLabel || "Quay lại")}</button>
          </div>
          <div class="collection-hero-body">
            <div class="${coverClass}">
              ${kind === "album" ? `<div class="hero-vinyl-peek"></div>` : ""}
              <div class="hero-cover-art" style="background:${grad.bg};">
                ${
                  artUrl
                    ? `<img src="${U.esc(artUrl)}" alt="${U.esc(title)}" />`
                    : `<div class="cover-monogram" style="color:${grad.fg};font-size:44px;">${U.esc(U.monogram(title))}</div>`
                }
              </div>
            </div>
            <div class="collection-hero-meta">
              <div class="hero-eyebrow-row">
                <span class="badge ${hasDsd ? "dsd" : hasHires ? "hires" : ""}">${U.esc(eyebrow)}</span>
                <span class="badge">${U.esc(specParts.join(" · "))}</span>
              </div>
              <h2 class="collection-hero-title">${U.esc(title)}</h2>
              ${subtitle ? `<div class="collection-hero-sub" title="${U.esc(subtitle)}">${U.esc(subtitle)}</div>` : ""}
              <div class="collection-hero-stats">
                <span><strong>${items.length}</strong> bản nhạc</span>
                ${totalDur > 0 ? `<span>·</span><span>${U.esc(U.fmtTotalDuration(totalDur))}</span>` : ""}
              </div>
              <div class="collection-hero-actions">
                ${items.length ? `<button class="btn btn-primary" id="btnPlayDrillAll">▶ Phát toàn bộ</button>` : ""}
                ${items.length > 1 ? `<button class="btn btn-subtle" id="btnShuffleDrillAll">🔀 Phát ngẫu nhiên</button>` : ""}
                ${items.length ? `<button class="btn btn-subtle" id="btnQueueDrillAll">+ Thêm vào hàng đợi</button>` : ""}
              </div>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  // ---------- Reusable Album Card (Vinyl Sleeve + Hover Play) ----------
  function renderAlbumCardHtml(al) {
    const art = U.artUrl(al);
    const grad = U.coverGradient(al.album);
    const fmtLabel = al.is_dsd
      ? "DSD"
      : al.is_hires
      ? (al.max_bit_depth >= 24 ? `${al.max_bit_depth}-BIT HI-RES` : "HI-RES")
      : (al.top_format || al.format || "AUDIO");
    const badgeClass = al.is_dsd ? "dsd" : al.is_hires ? "hires" : "";
    const durText = U.fmtTotalDuration(al.total_duration);
    const rateTag = al.max_sample_rate
      ? (al.is_dsd ? `DSD${Math.round(al.max_sample_rate / 44100)}` : `${(al.max_sample_rate / 1000).toFixed(al.max_sample_rate % 1000 ? 1 : 0)}k`)
      : "";

    return `
      <div class="album-card-pro" data-openalbum="${U.esc(al.album)}">
        <div class="album-sleeve-stage">
          <div class="album-vinyl-disc" aria-hidden="true"></div>
          <div class="album-cover-box" style="background:${grad.bg};">
            ${
              art
                ? `<img src="${U.esc(art)}" alt="${U.esc(al.album)}" loading="lazy" decoding="async" onerror="this.style.display='none';this.nextElementSibling.style.display='grid';" /><div class="cover-monogram" style="display:none;color:${grad.fg};">${U.esc(U.monogram(al.album))}</div>`
                : `<div class="cover-monogram" style="color:${grad.fg};">${U.esc(U.monogram(al.album))}</div>`
            }
            <div class="album-cover-top-badges">
              <span class="cover-glass-pill ${badgeClass}">${U.esc(fmtLabel)}</span>
              ${al.thumb_is_front ? `<span class="cover-front-pill" title="Ảnh bìa lấy từ file front trong thư mục chứa nhiều bài nhất">FRONT</span>` : ""}
            </div>
            <span class="album-track-count-pill" title="${al.track_count} bài hát trong album">${al.track_count} bài</span>
            <div class="album-hover-overlay">
              <button class="album-play-fab" data-playalbum="${U.esc(al.album)}" title="Phát ngay toàn bộ album">${U.ICONS.play}</button>
              <button class="album-queue-fab" data-queuealbum="${U.esc(al.album)}" title="Thêm album vào hàng đợi">${U.ICONS.queueAdd}</button>
            </div>
          </div>
        </div>
        <div class="album-card-body">
          <div class="album-card-title" title="${U.esc(al.album)}">${U.esc(al.album)}</div>
          <div class="album-card-artist" title="${U.esc(al.artist)}">${U.esc(al.artist)}</div>
          <div class="album-card-foot">
            <span>${al.track_count} bài hát${durText ? ` · ${durText}` : ""}</span>
            ${rateTag ? `<span class="album-rate-chip">${U.esc(rateTag)}</span>` : ""}
          </div>
        </div>
      </div>
    `;
  }

  function bindAlbumCardEvents(container, albumsList) {
    container.querySelectorAll("[data-playalbum]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const albumName = btn.dataset.playalbum;
        try {
          const { items } = await API.listMedia({ type: "audio", album: albumName, sort: "album_asc" });
          if (items.length) {
            playTracks(items, 0);
            U.toast(`Đang phát album "${albumName}" (${items.length} bài).`, "ok");
          }
        } catch (err) {
          U.toast(err.message, "err");
        }
      });
    });

    container.querySelectorAll("[data-queuealbum]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const albumName = btn.dataset.queuealbum;
        try {
          const { items } = await API.listMedia({ type: "audio", album: albumName, sort: "album_asc" });
          if (items.length) {
            const added = Audio.addToQueue(items, false);
            U.toast(`Đã thêm ${added} bài từ "${albumName}" vào hàng đợi.`, "ok");
          }
        } catch (err) {
          U.toast(err.message, "err");
        }
      });
    });

    container.querySelectorAll("[data-openalbum]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        const name = card.dataset.openalbum;
        const meta = (albumsList || []).find((a) => a.album === name) || null;
        setView("library", { album: name, albumMeta: meta, titleOverride: name });
      });
    });
  }

  // ---------- Reusable Track Table (with Multi-Select, Cover Hover Play & +Queue) ----------
  function renderTrackTableHtml(items, opts = {}) {
    if (!items.length) {
      return `
        <div class="empty-box">
          <h3>Chưa có file media phù hợp</h3>
          <p>Nhấn <strong>Quét thư mục</strong> hoặc <strong>Thêm file</strong> ở thanh trên để nhập nhạc DSD, FLAC, WAV, MP3, OGG hoặc Video.</p>
          <div style="margin-top:14px;display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
            <button class="btn btn-primary" data-action="scan-folder">Quét thư mục máy tính</button>
            <button class="btn btn-subtle" data-action="gen-demo">Tạo album thử 24-bit WAV</button>
          </div>
        </div>
      `;
    }
    const cur = Audio.currentTrack();
    const audioItems = items.filter((x) => x.media_type !== "video");
    const selectedVisible = audioItems.filter((x) => state.selectedIds.has(x.id));
    const allChecked = audioItems.length > 0 && selectedVisible.length === audioItems.length;

    const bulkBarHtml = selectedVisible.length
      ? `
        <div class="bulk-bar" id="bulkActionBar">
          <div><strong>Đã chọn ${selectedVisible.length} bài</strong></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-primary" id="btnBulkPlay" style="height:32px;font-size:12px;">▶ Phát ngay</button>
            <button class="btn btn-subtle" id="btnBulkQueue" style="height:32px;font-size:12px;">+ Thêm vào đang phát</button>
            <button class="btn btn-subtle" id="btnBulkClear" style="height:32px;font-size:12px;">Bỏ chọn</button>
          </div>
        </div>`
      : "";

    return `
      ${bulkBarHtml}
      <div class="track-table-wrap pro-table-wrap">
        <table class="track-table pro-track-table">
          <thead>
            <tr>
              <th style="width:36px;text-align:center;">
                <input type="checkbox" class="track-chk" id="chkAllTracks" ${allChecked ? "checked" : ""} title="Chọn tất cả" />
              </th>
              <th style="width:38px;">#</th>
              <th>Bản nhạc</th>
              <th style="width:140px;max-width:140px;">Album</th>
              <th style="width:172px;min-width:162px;white-space:nowrap;">Chất lượng</th>
              <th style="width:68px;white-space:nowrap;">Thời lượng</th>
              <th style="width:118px;text-align:right;white-space:nowrap;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((it, i) => {
                const isCur = cur && cur.id === it.id;
                const isSel = state.selectedIds.has(it.id);
                const fallbackArt = U.artUrl(it);
                const frontArt = opts.preferFolderFront ? U.folderFrontUrl(it) : "";
                const art = frontArt || fallbackArt;
                const fbAttr = frontArt && fallbackArt && fallbackArt !== frontArt ? ` data-fb="${U.esc(fallbackArt)}"` : "";
                const grad = U.coverGradient(it.album || it.title);
                const qClass = it.media_type === "video" ? "video" : it.is_dsd ? "dsd" : it.is_hires ? "hires" : "";
                return `
                <tr class="track-row ${isCur ? "playing" : ""}" data-tidx="${i}">
                  <td style="text-align:center;">
                    ${
                      it.media_type !== "video"
                        ? `<input type="checkbox" class="track-chk" data-selid="${it.id}" ${isSel ? "checked" : ""} />`
                        : ""
                    }
                  </td>
                  <td class="time-mono tr-idx-cell">
                    ${
                      isCur
                        ? `<span class="eq-bars" aria-label="Đang phát"><i></i><i></i><i></i></span>`
                        : `<span>${String(i + 1).padStart(2, "0")}</span>`
                    }
                  </td>
                  <td>
                    <div class="tr-title-cell">
                      <div class="tr-thumb pro-thumb" style="background:${grad.bg};">
                        <span style="color:${grad.fg};">${U.esc(U.monogram(it.title))}</span>
                        ${art ? `<img src="${U.esc(art)}"${fbAttr} alt="" loading="lazy" onerror="if(this.dataset.fb){const f=this.dataset.fb;this.dataset.fb='';this.src=f;}else{this.remove();}" />` : ""}
                        <span class="tr-thumb-play">▶</span>
                      </div>
                      <div class="tr-text-col">
                        <div class="tr-name" title="${U.esc(it.title)}">${U.esc(it.title)}</div>
                        <div class="tr-sub">${U.esc(it.artist)}</div>
                      </div>
                    </div>
                  </td>
                  <td style="max-width:140px;">
                    <button class="tr-album-link" style="max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block;text-align:left;" data-jumpalbum="${U.esc(it.album)}" title="Mở album ${U.esc(it.album)}">${U.esc(it.album)}</button>
                  </td>
                  <td style="white-space:nowrap;"><span class="badge ${qClass}" style="white-space:nowrap;display:inline-flex;align-items:center;">${U.esc(U.fmtQualityBadge(it))}</span></td>
                  <td class="time-mono" style="white-space:nowrap;">${U.fmtTime(it.duration)}</td>
                  <td style="text-align:right;">
                    <div class="row-actions">
                      ${
                        it.media_type !== "video"
                          ? `<button class="icon-btn" data-addq="${i}" title="Thêm vào danh sách đang phát">${U.ICONS.queueAdd}</button>`
                          : ""
                      }
                      <button class="icon-btn ${it.is_favorite ? "active" : ""}" data-fav="${it.id}" title="Yêu thích">${it.is_favorite ? U.ICONS.heartFill : U.ICONS.heart}</button>
                      <button class="icon-btn" data-addpl="${it.id}" title="Thêm vào bộ sưu tập">+</button>
                      ${
                        opts.playlistId
                          ? `<button class="icon-btn" data-rmpl="${it.id}" title="Gỡ khỏi bộ sưu tập">✕</button>`
                          : ""
                      }
                    </div>
                  </td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function bindTrackTableEvents(container, items, opts = {}) {
    container.querySelectorAll("[data-action='scan-folder']").forEach((b) =>
      b.addEventListener("click", handlePickAndScanFolder)
    );
    container.querySelectorAll("[data-action='gen-demo']").forEach((b) =>
      b.addEventListener("click", handleGenerateDemo)
    );

    // Multi-select checkboxes
    const chkAll = container.querySelector("#chkAllTracks");
    if (chkAll) {
      chkAll.addEventListener("change", () => {
        items
          .filter((x) => x.media_type !== "video")
          .forEach((x) => {
            if (chkAll.checked) state.selectedIds.add(x.id);
            else state.selectedIds.delete(x.id);
          });
        renderActiveView();
      });
    }
    container.querySelectorAll("[data-selid]").forEach((cb) => {
      cb.addEventListener("click", (e) => e.stopPropagation());
      cb.addEventListener("change", () => {
        const id = Number(cb.dataset.selid);
        if (cb.checked) state.selectedIds.add(id);
        else state.selectedIds.delete(id);
        renderActiveView();
      });
    });

    const bulkPlay = container.querySelector("#btnBulkPlay");
    if (bulkPlay) {
      bulkPlay.addEventListener("click", () => {
        const picked = items.filter((x) => state.selectedIds.has(x.id) && x.media_type !== "video");
        if (!picked.length) return;
        Audio.setQueueAndPlay(picked, 0);
        state.selectedIds.clear();
        U.toast(`Đang phát ${picked.length} bài đã chọn.`, "ok");
        renderActiveView();
      });
    }
    const bulkQueue = container.querySelector("#btnBulkQueue");
    if (bulkQueue) {
      bulkQueue.addEventListener("click", () => {
        const picked = items.filter((x) => state.selectedIds.has(x.id) && x.media_type !== "video");
        const added = Audio.addToQueue(picked, false);
        state.selectedIds.clear();
        U.toast(`Đã thêm ${added} bài vào danh sách đang phát.`, "ok");
        renderActiveView();
      });
    }
    const bulkClear = container.querySelector("#btnBulkClear");
    if (bulkClear) {
      bulkClear.addEventListener("click", () => {
        state.selectedIds.clear();
        renderActiveView();
      });
    }

    container.querySelectorAll("[data-addq]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const tr = items[Number(btn.dataset.addq)];
        if (tr) {
          Audio.addToQueue(tr, false);
          U.toast(`Đã thêm "${tr.title}" vào danh sách đang phát.`, "ok");
        }
      });
    });

    container.querySelectorAll("[data-jumpalbum]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const alb = btn.dataset.jumpalbum;
        if (alb) setView("library", { album: alb, titleOverride: alb });
      });
    });

    container.querySelectorAll(".track-row[data-tidx]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("button") || e.target.closest("input")) return;
        playTracks(items, Number(row.dataset.tidx));
      });
    });
    container.querySelectorAll("[data-fav]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        await API.toggleFavorite(Number(btn.dataset.fav));
        await refreshBootstrap();
        renderActiveView();
      });
    });
    container.querySelectorAll("[data-addpl]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openAddToPlaylistModal(Number(btn.dataset.addpl));
      });
    });
    container.querySelectorAll("[data-rmpl]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!opts.playlistId) return;
        await API.removeFromPlaylist(opts.playlistId, Number(btn.dataset.rmpl));
        await refreshBootstrap();
        renderActiveView();
      });
    });
  }

  let homeAlbumTab = "recent"; // "recent" | "frequent"

  // ---------- Views ----------
  async function renderHome(container) {
    const [{ items: recent }, { albums }] = await Promise.all([
      API.listMedia({ type: "audio", sort: "added_desc", limit: 24 }),
      API.getAlbums().catch(() => ({ albums: [] })),
    ]);
    const topTracks = recent.slice(0, 8);
    const frequentAlbums = [...(albums || [])].sort((a, b) => (b.play_count || b.track_count || 0) - (a.play_count || a.track_count || 0)).slice(0, 6);
    const recentAlbums = [...(albums || [])].sort((a, b) => (b.last_added || b.id || 0) - (a.last_added || a.id || 0)).slice(0, 6);
    const shownAlbums = homeAlbumTab === "frequent" ? frequentAlbums : recentAlbums;
    const s = state.stats;

    container.innerHTML = `
      <section class="hero-banner">
        <div class="hero-copy">
          <span class="badge hires" style="margin-bottom:8px;">HOTPLAYER MEDIA CENTER</span>
          <h2>Nghe nhạc chuẩn Hi-Res theo phong cách của riêng bạn</h2>
          <p>Quản lý thư viện DSD, FLAC, WAV, MP3, OGG &amp; Video. Chuyển đổi tức thì giữa 4 giao diện máy phát mà không gián đoạn dòng nhạc.</p>
          <div class="hero-actions">
            <button class="btn btn-primary" id="heroPlayAll">▶ Phát thư viện ngay</button>
            <button class="btn btn-subtle" id="heroScan">Quét thư mục nhạc</button>
            <button class="btn btn-subtle" id="heroOpenStage">Mở Máy phát Hi-Fi</button>
          </div>
        </div>
        <div class="hero-modes">
          <button class="hero-mode-card" data-launchmode="modern">
            <span class="hm-title">Modern</span>
            <span class="hm-sub">Tối giản · Spectrum</span>
          </button>
          <button class="hero-mode-card" data-launchmode="vinyl">
            <span class="hm-title">Vinyl</span>
            <span class="hm-sub">Đĩa than · Kim đọc</span>
          </button>
          <button class="hero-mode-card" data-launchmode="reel">
            <span class="hm-title">Reel-to-Reel</span>
            <span class="hm-sub">Băng cối · VU Meter</span>
          </button>
          <button class="hero-mode-card" data-launchmode="cassette">
            <span class="hm-title">Cassette</span>
            <span class="hm-sub">Băng từ · Analog</span>
          </button>
        </div>
      </section>

      <div class="stats-grid">
        <div class="stat-card" data-nav="library">
          <div class="stat-label">Tổng bài hát</div>
          <div class="stat-value">${s.audio_count || 0}</div>
          <span class="stat-tag">Lossless: ${s.lossless_count || 0}</span>
        </div>
        <div class="stat-card" data-smart="hires">
          <div class="stat-label">Hi-Res &amp; DSD</div>
          <div class="stat-value">${s.hires_count || 0}</div>
          <span class="stat-tag">DSD Files: ${s.dsd_count || 0}</span>
        </div>
        <div class="stat-card" data-nav="albums">
          <div class="stat-label">Albums / Nghệ sĩ</div>
          <div class="stat-value">${s.album_count || 0}</div>
          <span class="stat-tag">${s.artist_count || 0} nghệ sĩ</span>
        </div>
        <div class="stat-card" data-nav="videos">
          <div class="stat-label">Thư viện Video</div>
          <div class="stat-value">${s.video_count || 0}</div>
          <span class="stat-tag">YouTube đã lưu: ${s.youtube_count || 0}</span>
        </div>
      </div>

      ${
        shownAlbums.length
          ? `<div class="section-head" style="flex-wrap:wrap;gap:10px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <button class="chip ${homeAlbumTab === "frequent" ? "active" : ""}" data-home-alb-tab="frequent">Album thường nghe</button>
                <button class="chip ${homeAlbumTab === "recent" ? "active" : ""}" data-home-alb-tab="recent">Album mới thêm vào</button>
              </div>
              <button class="btn btn-subtle" id="btnViewAllAlbums" style="height:30px;font-size:12px;">Xem tất cả (${albums.length})</button>
            </div>
            <div class="album-grid-pro" style="margin-bottom:28px;">
              ${shownAlbums.map(renderAlbumCardHtml).join("")}
            </div>`
          : ""
      }

      <div class="section-head">
        <h2>Smart Collections (Tự động phân loại)</h2>
      </div>
      <div class="smart-grid">
        <button class="smart-card" data-smart="dsd">
          <span class="smart-badge">DSD64 · DSD128 · DSD256</span>
          <span class="smart-title">DSD Collection</span>
          <span class="smart-desc">Tự động gom toàn bộ file .dsf / .dff</span>
        </button>
        <button class="smart-card" data-smart="hires">
          <span class="smart-badge">24-BIT / 96–192 KHZ</span>
          <span class="smart-title">Hi-Res 24-bit</span>
          <span class="smart-desc">Âm thanh độ phân giải cao chuẩn phòng thu</span>
        </button>
        <button class="smart-card" data-smart="lossless">
          <span class="smart-badge">FLAC · WAV · ALAC · APE</span>
          <span class="smart-title">Lossless Archive</span>
          <span class="smart-desc">Nhạc không nén &amp; nén không suy hao</span>
        </button>
        <button class="smart-card" data-smart="favorites">
          <span class="smart-badge">CURATED</span>
          <span class="smart-title">Yêu thích</span>
          <span class="smart-desc">Các bản nhạc đã đánh dấu tim</span>
        </button>
      </div>

      <div class="section-head">
        <h2>Mới thêm gần đây</h2>
        <button class="btn btn-subtle" id="btnViewAllLib" style="height:30px;font-size:12px;">Xem tất cả</button>
      </div>
      ${renderTrackTableHtml(topTracks)}
    `;

    container.querySelector("#heroPlayAll").addEventListener("click", () => {
      if (recent.length) {
        playTracks(recent, 0);
        setView("stage");
      } else {
        handleGenerateDemo();
      }
    });
    container.querySelector("#heroScan").addEventListener("click", handlePickAndScanFolder);
    container.querySelector("#heroOpenStage").addEventListener("click", () => setView("stage"));
    container.querySelector("#btnViewAllLib").addEventListener("click", () => setView("library"));
    const allAlbBtn = container.querySelector("#btnViewAllAlbums");
    if (allAlbBtn) allAlbBtn.addEventListener("click", () => setView("albums"));
    container.querySelectorAll("[data-home-alb-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        homeAlbumTab = btn.dataset.homeAlbTab || "recent";
        renderHome(container);
      });
    });

    container.querySelectorAll("[data-launchmode]").forEach((b) => {
      b.addEventListener("click", () => {
        Players.setMode(b.dataset.launchmode);
        setView("stage");
      });
    });
    container.querySelectorAll("[data-nav]").forEach((c) => {
      c.addEventListener("click", () => setView(c.dataset.nav));
    });
    container.querySelectorAll("[data-smart]").forEach((c) => {
      c.addEventListener("click", () => {
        state.filterChip = c.dataset.smart;
        state.libViewMode = "tracks";
        setView("library");
      });
    });

    bindAlbumCardEvents(container, shownAlbums);
    bindTrackTableEvents(container, topTracks);
  }

  function renderFolderCardHtml(fl) {
    const art = U.artUrl(fl);
    const grad = U.coverGradient(fl.folder_name);
    const badgeClass = fl.is_dsd ? "dsd" : fl.is_hires ? "hires" : "";
    const fmtLabel = fl.is_dsd ? "DSD" : fl.is_hires ? "HI-RES" : (fl.top_format || "AUDIO");
    const durText = U.fmtTotalDuration(fl.total_duration);

    return `
      <div class="folder-card-pro" data-openfolder="${U.esc(fl.folder_path)}">
        <div class="folder-tab-lip" aria-hidden="true"></div>
        <div class="folder-cover-box" style="background:${grad.bg};">
          ${
            art
              ? `<img src="${U.esc(art)}" alt="${U.esc(fl.folder_name)}" loading="lazy" decoding="async" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" /><div class="folder-empty-glyph" style="display:none;color:${grad.fg};"><svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg><span>${U.esc(U.monogram(fl.folder_name))}</span></div>`
              : `<div class="folder-empty-glyph" style="color:${grad.fg};">
                  <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
                  <span>${U.esc(U.monogram(fl.folder_name))}</span>
                 </div>`
          }
          <div class="album-cover-top-badges">
            <span class="cover-glass-pill ${badgeClass}">${U.esc(fmtLabel)}</span>
            ${fl.thumb_is_front ? `<span class="cover-front-pill" title="Ảnh bìa từ ${U.esc(fl.thumb_name || "front.jpg")}">FRONT</span>` : ""}
          </div>
          <div class="album-hover-overlay">
            <button class="album-play-fab" data-playfolder="${U.esc(fl.folder_path)}" title="Phát ngay toàn bộ thư mục">${U.ICONS.play}</button>
            <button class="album-queue-fab" data-queuefolder="${U.esc(fl.folder_path)}" title="Thêm thư mục vào hàng đợi">${U.ICONS.queueAdd}</button>
          </div>
        </div>
        <div class="album-card-body">
          <div class="album-card-title" title="${U.esc(fl.folder_name)}">${U.esc(fl.folder_name)}</div>
          <div class="album-card-artist" title="${U.esc(fl.folder_path)}">${U.esc(fl.parent_name || fl.artist || "Thư mục nhạc")}</div>
          <div class="album-card-foot">
            <span>${fl.track_count} bài${durText ? ` · ${durText}` : ""}</span>
            ${fl.album_count > 1 ? `<span class="album-rate-chip">${fl.album_count} album</span>` : ""}
          </div>
        </div>
      </div>
    `;
  }

  function renderVisualTrackGridHtml(items) {
    if (!items.length) return renderTrackTableHtml(items);
    const cur = Audio.currentTrack();
    return `
      <div class="album-grid-pro">
        ${items
          .map((it, i) => {
            const isCur = cur && cur.id === it.id;
            const art = U.artUrl(it);
            const grad = U.coverGradient(it.album || it.title);
            const qClass = it.is_dsd ? "dsd" : it.is_hires ? "hires" : "";
            return `
              <div class="album-card-pro track-grid-card ${isCur ? "is-playing-card" : ""}" data-gidx="${i}">
                <div class="album-cover-box" style="background:${grad.bg};">
                  ${art ? `<img src="${U.esc(art)}" alt="${U.esc(it.title)}" loading="lazy" />` : `<div class="cover-monogram" style="color:${grad.fg};">${U.esc(U.monogram(it.title))}</div>`}
                  <div class="album-cover-top-badges">
                    <span class="cover-glass-pill ${qClass}">${U.esc(it.format || "AUDIO")}</span>
                  </div>
                  <div class="album-hover-overlay">
                    <button class="album-play-fab" data-gplay="${i}" title="Phát ngay">${U.ICONS.play}</button>
                    <button class="album-queue-fab" data-gqueue="${i}" title="Thêm vào hàng đợi">${U.ICONS.queueAdd}</button>
                  </div>
                </div>
                <div class="album-card-body">
                  <div class="album-card-title" title="${U.esc(it.title)}">${isCur ? "▶ " : ""}${U.esc(it.title)}</div>
                  <div class="album-card-artist" title="${U.esc(it.artist)}">${U.esc(it.artist)}</div>
                  <div class="album-card-foot">
                    <span>${U.esc(it.album)}</span>
                    <span class="time-mono">${U.fmtTime(it.duration)}</span>
                  </div>
                </div>
              </div>`;
          })
          .join("")}
      </div>
    `;
  }

  async function renderLibrary(container, forceSmart = null) {
    const chip = forceSmart || state.filterChip;
    const isDrill = Boolean(state.drillAlbum || state.drillArtist || state.drillFolder);

    // 1. Drill-down detail view (Album / Folder / Artist) with Cinematic Blurred-Artwork Hero
    if (isDrill) {
      const params = { type: "audio", q: state.search, sort: "album_asc" };
      if (state.drillAlbum) params.album = state.drillAlbum;
      if (state.drillArtist) params.artist = state.drillArtist;
      if (state.drillFolder) params.folder = state.drillFolder;

      const { items } = await API.listMedia(params);

      let heroKind = "album";
      let heroTitle = state.drillAlbum || "";
      let heroSub = items[0] ? items[0].artist : "";
      let heroArt = "";
      let heroIsFront = false;
      let backLabel = "Albums";
      let backDest = "albums";

      if (state.drillFolder) {
        heroKind = "folder";
        const fm = state.drillFolderMeta || {};
        heroTitle = fm.folder_name || state.drillFolder.split(/[\\/]/).filter(Boolean).pop() || state.drillFolder;
        heroSub = state.drillFolder;
        heroArt = U.artUrl(fm) || (items.find((x) => x.artwork_path) ? U.artUrl(items.find((x) => x.artwork_path)) : "");
        heroIsFront = Boolean(fm.thumb_is_front);
        backLabel = "Thư viện thư mục";
        backDest = "library";
      } else if (state.drillArtist) {
        heroKind = "artist";
        heroTitle = state.drillArtist;
        heroSub = `${new Set(items.map((x) => x.album)).size} album trong thư viện`;
        const frontTrack = items.find((x) => U.folderFrontUrl(x));
        const firstArt = items.find((x) => x.artwork_path);
        heroArt = frontTrack ? U.folderFrontUrl(frontTrack) : (firstArt ? U.artUrl(firstArt) : "");
        heroIsFront = Boolean(frontTrack);
        backLabel = "Nghệ sĩ";
        backDest = "artists";
      } else {
        const am = state.drillAlbumMeta || {};
        heroTitle = state.drillAlbum;
        heroSub = am.artist || (items[0] ? items[0].artist : "");
        heroArt = U.artUrl(am) || (items.find((x) => x.artwork_path) ? U.artUrl(items.find((x) => x.artwork_path)) : "");
        heroIsFront = Boolean(am.thumb_is_front);
        backLabel = "Albums";
        backDest = "albums";
      }

      container.innerHTML = `
        ${renderCollectionHero({
          kind: heroKind,
          title: heroTitle,
          subtitle: heroSub,
          artUrl: heroArt,
          isFront: heroIsFront,
          items,
          backLabel,
        })}
        ${renderTrackTableHtml(items, { preferFolderFront: Boolean(state.drillArtist) })}
      `;

      const backBtn = container.querySelector("#btnBackDrill");
      if (backBtn) {
        backBtn.addEventListener("click", () => setView(backDest));
      }
      const playDrill = container.querySelector("#btnPlayDrillAll");
      if (playDrill) playDrill.addEventListener("click", () => playTracks(items, 0));
      const shufDrill = container.querySelector("#btnShuffleDrillAll");
      if (shufDrill) {
        shufDrill.addEventListener("click", () => {
          const copy = [...items].sort(() => Math.random() - 0.5);
          playTracks(copy, 0);
        });
      }
      const qDrill = container.querySelector("#btnQueueDrillAll");
      if (qDrill) {
        qDrill.addEventListener("click", () => {
          const added = Audio.addToQueue(items, false);
          U.toast(`Đã thêm ${added} bài vào danh sách đang phát.`, "ok");
        });
      }
      bindTrackTableEvents(container, items);
      return;
    }

    // 2. Main Library View (Supports 3 Modes: Folders with front.jpg | Tracklist | Visual Grid)
    const activeMode = forceSmart ? "tracks" : state.libViewMode || "folders";

    const modeTabsHtml = !forceSmart
      ? `
        <div class="lib-mode-bar">
          <div class="lib-mode-tabs" id="libModeTabs">
            <button class="lib-mode-tab ${activeMode === "folders" ? "active" : ""}" data-libmode="folders">📁 Thư mục</button>
            <button class="lib-mode-tab ${activeMode === "tracks" ? "active" : ""}" data-libmode="tracks">🎵 Danh sách bài</button>
            <button class="lib-mode-tab ${activeMode === "grid" ? "active" : ""}" data-libmode="grid">⊞ Lưới bìa</button>
          </div>
          <div class="lib-mode-actions">
            <button class="btn btn-primary" id="btnLibAddFolder" style="height:34px;font-size:12px;" title="Chọn thư mục chứa nhạc (FLAC/DSD/WAV/MP3/NRG/CUE) đưa vào thư viện">+ Chọn thư mục</button>
            <button class="btn btn-subtle" id="btnLibRefreshArt" style="height:34px;font-size:12px;" title="Tự động tìm tệp front.jpg / front.png trong từng thư mục nhạc làm ảnh bìa">🖼 Đồng bộ front.jpg</button>
          </div>
        </div>`
      : "";

    if (activeMode === "folders" && !forceSmart) {
      const { folders } = await API.getFolders().catch(() => ({ folders: [] }));
      const q = (state.search || "").trim().toLowerCase();
      let list = folders || [];
      if (q) {
        list = list.filter(
          (f) =>
            (f.folder_name || "").toLowerCase().includes(q) ||
            (f.folder_path || "").toLowerCase().includes(q) ||
            (f.artist || "").toLowerCase().includes(q)
        );
      }
      if (chip === "dsd") list = list.filter((f) => f.is_dsd);
      else if (chip === "hires") list = list.filter((f) => f.is_hires || f.is_dsd);
      else if (chip === "lossless") list = list.filter((f) => ["FLAC", "WAV", "DSF", "DFF", "DSD", "AIFF", "ALAC", "APE"].includes((f.top_format || "").toUpperCase()));
      else if (["FLAC", "WAV", "MP3", "OGG"].includes(chip)) list = list.filter((f) => (f.top_format || "").toUpperCase() === chip);

      const filterChipsHtml = `
        <div class="filter-bar">
          <div class="chip-row" id="libChips">
            ${[
              ["all", `Tất cả (${(folders || []).length} thư mục)`],
              ["dsd", "DSD"],
              ["hires", "Hi-Res 24-bit"],
              ["lossless", "Lossless"],
              ["FLAC", "FLAC"],
              ["WAV", "WAV"],
              ["MP3", "MP3"],
            ]
              .map(([k, lbl]) => `<button class="chip ${chip === k ? "active" : ""}" data-chip="${k}">${lbl}</button>`)
              .join("")}
          </div>
        </div>`;

      const foldersBodyHtml = list.length
        ? `<div class="album-grid-pro folder-grid-pro">${list.map(renderFolderCardHtml).join("")}</div>`
        : `<div class="empty-box">
             <h3>Chưa có thư mục nhạc nào phù hợp</h3>
             <p>Quét thư mục chứa nhạc trên máy tính — nếu trong thư mục có tệp <code>front.jpg</code> / <code>front.png</code>, AURELIA sẽ tự động lấy làm ảnh đại diện cho thư mục đó.</p>
             <div style="margin-top:14px;display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
               <button class="btn btn-primary" data-action="scan-folder">Quét thư mục nhạc</button>
               <button class="btn btn-subtle" id="btnSwitchToTracksEmpty">Xem dạng danh sách bài</button>
             </div>
           </div>`;

      container.innerHTML = `${modeTabsHtml}${filterChipsHtml}${foldersBodyHtml}`;

      container.querySelectorAll("[data-libmode]").forEach((b) => {
        b.addEventListener("click", () => {
          state.libViewMode = b.dataset.libmode;
          localStorage.setItem("aurelia_lib_mode", state.libViewMode);
          renderLibrary(container, forceSmart);
        });
      });
      const addDirBtn = container.querySelector("#btnLibAddFolder");
      if (addDirBtn) addDirBtn.addEventListener("click", handlePickAndScanFolder);
      const refBtn = container.querySelector("#btnLibRefreshArt");
      if (refBtn) refBtn.addEventListener("click", () => handleRefreshArtwork(refBtn));
      container.querySelectorAll("#libChips .chip").forEach((b) => {
        b.addEventListener("click", () => {
          state.filterChip = b.dataset.chip;
          renderLibrary(container, forceSmart);
        });
      });
      container.querySelectorAll("[data-action='scan-folder']").forEach((b) =>
        b.addEventListener("click", handlePickAndScanFolder)
      );
      const swEmpty = container.querySelector("#btnSwitchToTracksEmpty");
      if (swEmpty) {
        swEmpty.addEventListener("click", () => {
          state.libViewMode = "tracks";
          localStorage.setItem("aurelia_lib_mode", "tracks");
          renderLibrary(container, forceSmart);
        });
      }

      container.querySelectorAll("[data-playfolder]").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          const fp = btn.dataset.playfolder;
          try {
            const { items } = await API.listMedia({ type: "audio", folder: fp, sort: "album_asc" });
            if (items.length) {
              playTracks(items, 0);
              const fm = list.find((x) => x.folder_path === fp);
              U.toast(`Đang phát thư mục "${(fm && fm.folder_name) || fp}" (${items.length} bài).`, "ok");
            }
          } catch (err) {
            U.toast(err.message, "err");
          }
        });
      });

      container.querySelectorAll("[data-queuefolder]").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          const fp = btn.dataset.queuefolder;
          try {
            const { items } = await API.listMedia({ type: "audio", folder: fp, sort: "album_asc" });
            if (items.length) {
              const added = Audio.addToQueue(items, false);
              U.toast(`Đã thêm ${added} bài vào hàng đợi.`, "ok");
            }
          } catch (err) {
            U.toast(err.message, "err");
          }
        });
      });

      container.querySelectorAll("[data-openfolder]").forEach((card) => {
        card.addEventListener("click", (e) => {
          if (e.target.closest("button")) return;
          const fp = card.dataset.openfolder;
          const fm = list.find((x) => x.folder_path === fp) || null;
          setView("library", {
            folder: fp,
            folderMeta: fm,
            titleOverride: (fm && fm.folder_name) || fp,
          });
        });
      });
      return;
    }

    // Tracklist or Visual Grid Mode
    const params = {
      type: chip === "video" ? "video" : "audio",
      q: state.search,
      sort: state.sortBy,
    };
    if (["dsd", "hires", "lossless", "favorites", "recent"].includes(chip)) {
      params.smart = chip;
    } else if (["FLAC", "WAV", "MP3", "OGG"].includes(chip)) {
      params.format = chip;
    } else if (chip === "cloud") {
      params.source = "gdrive";
    }

    const { items } = await API.listMedia(params);

    const filterHtml = !forceSmart
      ? `
        <div class="filter-bar">
          <div class="chip-row" id="libChips">
            ${[
              ["all", "Tất cả"],
              ["dsd", "DSD"],
              ["hires", "Hi-Res 24-bit"],
              ["lossless", "Lossless"],
              ["FLAC", "FLAC"],
              ["WAV", "WAV"],
              ["MP3", "MP3"],
              ["OGG", "OGG"],
            ]
              .map(([k, lbl]) => `<button class="chip ${chip === k ? "active" : ""}" data-chip="${k}">${lbl}</button>`)
              .join("")}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <select class="select-field" id="libSortSelect" style="width:180px;height:34px;">
              <option value="added_desc" ${state.sortBy === "added_desc" ? "selected" : ""}>Mới thêm gần đây</option>
              <option value="quality_desc" ${state.sortBy === "quality_desc" ? "selected" : ""}>Chất lượng cao nhất</option>
              <option value="title_asc" ${state.sortBy === "title_asc" ? "selected" : ""}>Tên bài hát A → Z</option>
              <option value="artist_asc" ${state.sortBy === "artist_asc" ? "selected" : ""}>Nghệ sĩ A → Z</option>
              <option value="album_asc" ${state.sortBy === "album_asc" ? "selected" : ""}>Album A → Z</option>
            </select>
            ${items.length ? `<button class="btn btn-primary" id="btnPlayFiltered" style="height:34px;">▶ Phát tất cả (${items.length})</button>` : ""}
          </div>
        </div>`
      : "";

    const bodyHtml = activeMode === "grid" ? renderVisualTrackGridHtml(items) : renderTrackTableHtml(items);
    container.innerHTML = `${modeTabsHtml}${filterHtml}${bodyHtml}`;

    container.querySelectorAll("[data-libmode]").forEach((b) => {
      b.addEventListener("click", () => {
        state.libViewMode = b.dataset.libmode;
        localStorage.setItem("aurelia_lib_mode", state.libViewMode);
        renderLibrary(container, forceSmart);
      });
    });
    const refBtn = container.querySelector("#btnLibRefreshArt");
    if (refBtn) refBtn.addEventListener("click", () => handleRefreshArtwork(refBtn));

    const playFiltered = container.querySelector("#btnPlayFiltered");
    if (playFiltered) playFiltered.addEventListener("click", () => playTracks(items, 0));

    container.querySelectorAll("#libChips .chip").forEach((b) => {
      b.addEventListener("click", () => {
        state.filterChip = b.dataset.chip;
        renderLibrary(container, forceSmart);
      });
    });
    const sortSel = container.querySelector("#libSortSelect");
    if (sortSel) {
      sortSel.addEventListener("change", () => {
        state.sortBy = sortSel.value;
        renderLibrary(container, forceSmart);
      });
    }

    if (activeMode === "grid") {
      container.querySelectorAll("[data-gplay]").forEach((b) => {
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          playTracks(items, Number(b.dataset.gplay));
        });
      });
      container.querySelectorAll("[data-gqueue]").forEach((b) => {
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          const tr = items[Number(b.dataset.gqueue)];
          if (tr) {
            Audio.addToQueue(tr, false);
            U.toast(`Đã thêm "${tr.title}" vào hàng đợi.`, "ok");
          }
        });
      });
      container.querySelectorAll("[data-gidx]").forEach((c) => {
        c.addEventListener("click", (e) => {
          if (e.target.closest("button")) return;
          playTracks(items, Number(c.dataset.gidx));
        });
      });
    } else {
      bindTrackTableEvents(container, items);
    }
  }

  async function renderAlbums(container) {
    const { albums } = await API.getAlbums();
    const q = (state.search || "").trim().toLowerCase();
    let list = (albums || []).slice();
    if (q) {
      list = list.filter(
        (a) =>
          (a.album || "").toLowerCase().includes(q) ||
          (a.artist || "").toLowerCase().includes(q)
      );
    }
    if (state.albumFilter === "dsd") list = list.filter((a) => a.is_dsd);
    else if (state.albumFilter === "hires") list = list.filter((a) => a.is_hires || a.is_dsd);
    else if (state.albumFilter === "lossless") {
      list = list.filter((a) =>
        ["FLAC", "WAV", "DSF", "DFF", "DSD", "AIFF", "ALAC", "APE"].includes((a.top_format || a.format || "").toUpperCase())
      );
    }

    if (state.albumSort === "artist_asc") {
      list.sort((a, b) => (a.artist || "").localeCompare(b.artist || ""));
    } else if (state.albumSort === "tracks_desc") {
      list.sort((a, b) => (b.track_count || 0) - (a.track_count || 0));
    } else if (state.albumSort === "quality_desc") {
      list.sort((a, b) => (Number(b.is_dsd) - Number(a.is_dsd)) || (Number(b.is_hires) - Number(a.is_hires)) || ((b.max_sample_rate || 0) - (a.max_sample_rate || 0)));
    } else {
      list.sort((a, b) => (a.album || "").localeCompare(b.album || ""));
    }

    const hiresTotal = (albums || []).filter((a) => a.is_hires || a.is_dsd).length;

    const toolbarHtml = `
      <div class="albums-toolbar">
        <div class="chip-row" id="albChips">
          ${[
            ["all", `Tất cả (${(albums || []).length})`],
            ["hires", `Hi-Res (${hiresTotal})`],
            ["dsd", "DSD"],
            ["lossless", "Lossless"],
          ]
            .map(([k, lbl]) => `<button class="chip ${state.albumFilter === k ? "active" : ""}" data-albchip="${k}">${lbl}</button>`)
            .join("")}
        </div>
        <div class="albums-toolbar-right">
          <select class="select-field" id="albSortSelect" style="width:170px;height:34px;">
            <option value="name_asc" ${state.albumSort === "name_asc" ? "selected" : ""}>Tên Album A → Z</option>
            <option value="artist_asc" ${state.albumSort === "artist_asc" ? "selected" : ""}>Nghệ sĩ A → Z</option>
            <option value="quality_desc" ${state.albumSort === "quality_desc" ? "selected" : ""}>Chất lượng Hi-Res</option>
            <option value="tracks_desc" ${state.albumSort === "tracks_desc" ? "selected" : ""}>Nhiều bài hát nhất</option>
          </select>
          <button class="btn btn-subtle" id="btnAlbRefreshArt" style="height:34px;font-size:12px;" title="Cập nhật ảnh bìa từ tệp front.jpg trong mỗi thư mục">🖼 Đồng bộ front.jpg</button>
        </div>
      </div>
    `;

    if (!list.length) {
      container.innerHTML = `
        ${toolbarHtml}
        <div class="empty-box">
          <h3>Chưa có Album nào phù hợp</h3>
          <p>Hãy quét thư mục nhạc để AURELIA tự động nhận diện album và lấy tệp <code>front.jpg</code> làm ảnh bìa.</p>
          <div style="margin-top:14px;"><button class="btn btn-primary" data-action="scan-folder">Quét thư mục nhạc</button></div>
        </div>`;
      container.querySelectorAll("[data-action='scan-folder']").forEach((b) => b.addEventListener("click", handlePickAndScanFolder));
    } else {
      container.innerHTML = `
        ${toolbarHtml}
        <div class="album-grid-pro">
          ${list.map(renderAlbumCardHtml).join("")}
        </div>
      `;
      bindAlbumCardEvents(container, list);
    }

    container.querySelectorAll("[data-albchip]").forEach((b) => {
      b.addEventListener("click", () => {
        state.albumFilter = b.dataset.albchip;
        renderAlbums(container);
      });
    });
    const albSort = container.querySelector("#albSortSelect");
    if (albSort) {
      albSort.addEventListener("change", () => {
        state.albumSort = albSort.value;
        renderAlbums(container);
      });
    }
    const refBtn = container.querySelector("#btnAlbRefreshArt");
    if (refBtn) refBtn.addEventListener("click", () => handleRefreshArtwork(refBtn));
  }

  async function renderArtists(container) {
    const { artists } = await API.getArtists();
    const filtered = state.search
      ? artists.filter((a) => a.artist.toLowerCase().includes(state.search.toLowerCase()))
      : artists;

    if (!artists.length) {
      container.innerHTML = `<div class="empty-box"><h3>Chưa có nghệ sĩ nào</h3><p>Quét thư mục nhạc để phân loại theo nghệ sĩ.</p></div>`;
      return;
    }

    const optsHtml = artists
      .map((a) => `<option value="${U.esc(a.artist)}">${U.esc(a.artist)} (${a.track_count} bài)</option>`)
      .join("");

    container.innerHTML = `
      <div class="panel-card" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 14px;margin-bottom:14px;">
        <label style="font-size:12.5px;font-weight:600;color:var(--text-secondary);">Chọn nghệ sĩ:</label>
        <select id="selPickArtist" class="input-field" style="min-width:220px;max-width:340px;height:34px;font-size:12.5px;">
          <option value="">-- Tất cả nghệ sĩ (${artists.length}) --</option>
          ${optsHtml}
        </select>
        <input id="inpFilterArtist" class="input-field" value="${U.esc(state.search || "")}" placeholder="Lọc nhanh tên nghệ sĩ..." style="flex:1;min-width:180px;height:34px;font-size:12.5px;" />
      </div>
      <div class="album-grid-pro">
        ${filtered
          .map((ar) => {
            const photo = (ar.artist_photo || ar.thumbnail || "").trim();
            const grad = U.coverGradient(ar.artist);
            return `
            <div class="artist-card-pro" data-openartist="${U.esc(ar.artist)}">
              <div class="artist-avatar-ring">
                <div class="artist-avatar-inner" style="background:${grad.bg};display:flex;align-items:center;justify-content:center;padding:10px;text-align:center;">
                  ${
                    photo
                      ? `<img src="${U.esc(photo)}" alt="${U.esc(ar.artist)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
                         <span class="artist-circle-name" style="display:none;color:${grad.fg};font-size:12.5px;font-weight:700;line-height:1.25;">${U.esc(ar.artist)}</span>`
                      : `<span class="artist-circle-name" style="display:flex;color:${grad.fg};font-size:12.5px;font-weight:700;line-height:1.25;align-items:center;justify-content:center;">${U.esc(ar.artist)}</span>`
                  }
                </div>
              </div>
              <div class="artist-card-name" title="${U.esc(ar.artist)}">${U.esc(ar.artist)}</div>
              <div class="artist-card-meta">${ar.album_count} album · ${ar.track_count} bài</div>
            </div>`;
          })
          .join("")}
      </div>
    `;

    const sel = container.querySelector("#selPickArtist");
    if (sel) {
      sel.addEventListener("change", () => {
        if (sel.value) setView("library", { artist: sel.value, titleOverride: sel.value });
      });
    }
    const inp = container.querySelector("#inpFilterArtist");
    if (inp) {
      inp.addEventListener("input", () => {
        state.search = inp.value;
        const q = inp.value.trim().toLowerCase();
        container.querySelectorAll("[data-openartist]").forEach((card) => {
          const n = (card.dataset.openartist || "").toLowerCase();
          card.style.display = !q || n.includes(q) ? "" : "none";
        });
      });
    }
    container.querySelectorAll("[data-openartist]").forEach((card) => {
      card.addEventListener("click", () => {
        setView("library", { artist: card.dataset.openartist, titleOverride: card.dataset.openartist });
      });
    });
  }

  async function renderCollections(container) {
    if (state.drillPlaylist) {
      const pl = state.drillPlaylist;
      const { items } = await API.getPlaylistTracks(pl.id);
      container.innerHTML = `
        <div class="section-head">
          <div style="display:flex;align-items:center;gap:10px;">
            <button class="btn btn-subtle" id="btnBackPl">← Bộ sưu tập</button>
            <h2>${U.esc(pl.name)} (${items.length} bài)</h2>
          </div>
          <div style="display:flex;gap:8px;">
            ${items.length ? `<button class="btn btn-primary" id="btnPlayPl">Phát bộ sưu tập</button>` : ""}
            <button class="btn btn-danger" id="btnDelPl">Xóa bộ sưu tập</button>
          </div>
        </div>
        ${renderTrackTableHtml(items, { playlistId: pl.id })}
      `;
      container.querySelector("#btnBackPl").addEventListener("click", () => setView("collections"));
      const playBtn = container.querySelector("#btnPlayPl");
      if (playBtn) playBtn.addEventListener("click", () => playTracks(items, 0));
      container.querySelector("#btnDelPl").addEventListener("click", async () => {
        await API.deletePlaylist(pl.id);
        await refreshBootstrap();
        U.toast("Đã xóa bộ sưu tập.", "info");
        setView("collections");
      });
      bindTrackTableEvents(container, items, { playlistId: pl.id });
      return;
    }

    const { playlists } = await API.getPlaylists();
    state.playlists = playlists;

    container.innerHTML = `
      <div class="section-head">
        <h2>Bộ sưu tập của tôi (${playlists.length})</h2>
        <button class="btn btn-primary" id="btnCreatePlaylist">+ Tạo bộ sưu tập mới</button>
      </div>
      ${
        playlists.length
          ? `<div class="card-grid" style="margin-bottom:28px;">
              ${playlists
                .map(
                  (p) => `
                <div class="media-card" data-plid="${p.id}">
                  <div class="media-cover" style="background:linear-gradient(135deg, ${U.esc(p.cover_color || "#e2b76e")}33, #12151d);">
                    <div class="cover-monogram" style="color:${U.esc(p.cover_color || "#e2b76e")}">${U.esc(U.monogram(p.name))}</div>
                  </div>
                  <div class="card-title">${U.esc(p.name)}</div>
                  <div class="card-meta">${p.item_count} bài · ${U.esc(p.description || "Bộ sưu tập cá nhân")}</div>
                </div>`
                )
                .join("")}
            </div>`
          : `<div class="empty-box" style="margin-bottom:26px;"><h3>Chưa có bộ sưu tập cá nhân</h3><p>Tạo bộ sưu tập như "Audiophile Test", "Đêm Vinyl", "Nhạc Cổ Điển" và thêm bài hát từ thư viện.</p></div>`
      }

      <div class="section-head">
        <h2>Smart Collections (Tự động theo định dạng)</h2>
      </div>
      <div class="smart-grid">
        <button class="smart-card" data-opensmart="dsd">
          <span class="smart-badge">DSF / DFF</span>
          <span class="smart-title">DSD Collection</span>
          <span class="smart-desc">${state.stats.dsd_count || 0} bản nhạc DSD</span>
        </button>
        <button class="smart-card" data-opensmart="hires">
          <span class="smart-badge">24-BIT / HI-RES</span>
          <span class="smart-title">Hi-Res Audio</span>
          <span class="smart-desc">${state.stats.hires_count || 0} bản nhạc độ phân giải cao</span>
        </button>
        <button class="smart-card" data-opensmart="lossless">
          <span class="smart-badge">FLAC · WAV · ALAC</span>
          <span class="smart-title">Lossless Collection</span>
          <span class="smart-desc">${state.stats.lossless_count || 0} bản nhạc lossless</span>
        </button>
        <button class="smart-card" data-opensmart="recent">
          <span class="smart-badge">HISTORY</span>
          <span class="smart-title">Nghe gần đây</span>
          <span class="smart-desc">Lịch sử thưởng thức của bạn</span>
        </button>
      </div>
    `;

    container.querySelector("#btnCreatePlaylist").addEventListener("click", openCreatePlaylistModal);
    container.querySelectorAll("[data-plid]").forEach((card) => {
      card.addEventListener("click", () => {
        const pl = playlists.find((x) => x.id === Number(card.dataset.plid));
        if (pl) setView("collections", { playlist: pl, titleOverride: pl.name });
      });
    });
    container.querySelectorAll("[data-opensmart]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filterChip = btn.dataset.opensmart;
        setView("library");
      });
    });
  }

  async function renderVideos(container) {
    const { items } = await API.listMedia({ type: "video", q: state.search });
    if (!items.length) {
      container.innerHTML = `
        <div class="empty-box">
          <h3>Chưa có video nào trong thư viện</h3>
          <p>Hỗ trợ MP4, MKV, MOV, AVI, WebM, WMV, TS cùng phụ đề SRT/VTT đi kèm tên file.</p>
          <div style="margin-top:14px;"><button class="btn btn-primary" id="btnAddVidFiles">Chọn file Video từ máy</button></div>
        </div>
      `;
      container.querySelector("#btnAddVidFiles").addEventListener("click", handlePickFiles);
      return;
    }

    container.innerHTML = `
      <div class="card-grid">
        ${items
          .map(
            (v, idx) => `
          <div class="media-card" data-vidx="${idx}">
            <div class="media-cover video-ratio">
              <div class="cover-monogram" style="font-size:26px;">▶</div>
              <span class="badge video cover-badge">${U.esc(v.format)}</span>
            </div>
            <div class="card-title">${U.esc(v.title)}</div>
            <div class="card-meta">${U.fmtBytes(v.file_size)}${v.subtitle_path ? " · Có phụ đề" : ""}</div>
          </div>`
          )
          .join("")}
      </div>
    `;

    container.querySelectorAll("[data-vidx]").forEach((card) => {
      card.addEventListener("click", () => openVideoModal(items[Number(card.dataset.vidx)]));
    });
  }

  let settingsOAuthPoll = null;

  function stopSettingsOAuthPoll() {
    if (settingsOAuthPoll) {
      clearInterval(settingsOAuthPoll);
      settingsOAuthPoll = null;
    }
  }

  function renderSettings(container) {
    stopSettingsOAuthPoll();
    const eng = state.engine;
    const isAndroid = Boolean(window.AureliaAndroid);
    const curFinish = localStorage.getItem("aurelia_chassis_finish") || "auto";
    const cur3d = localStorage.getItem("aurelia_hw_3d") !== "false";

    const syncInfo = state.bgSync || {};
    const syncBannerHtml = syncInfo.running
      ? `<div style="margin-bottom:10px;padding:8px 11px;border-radius:9px;background:rgba(226,183,110,0.12);border:1px solid rgba(226,183,110,0.32);font-size:12px;color:var(--accent);">
           ⏳ Đang quét ngầm bổ sung thư mục mới: <strong>${U.esc(syncInfo.current_folder || "")}</strong>
           (${syncInfo.new_tracks_added || 0} bài mới · bỏ qua ${syncInfo.skipped_existing || 0} bài đã lưu)
         </div>`
      : syncInfo.message
      ? `<div style="margin-bottom:10px;padding:7px 11px;border-radius:9px;background:rgba(82,209,155,0.09);border:1px solid rgba(82,209,155,0.25);font-size:11.5px;color:var(--success);">
           ✓ ${U.esc(syncInfo.message)}
         </div>`
      : "";

    const foldersHtml = state.folders.length
      ? state.folders
          .map(
            (f) => `
          <div style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);margin-bottom:8px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:600;font-size:13px;display:flex;align-items:center;gap:6px;">
                  <span>📁 ${U.esc(f.label)}</span>
                  ${f.include_subfolders !== false ? `<span class="badge" style="font-size:9.5px;padding:1px 6px;">+ Thư mục con</span>` : ""}
                </div>
                <div class="muted" style="font-size:11px;font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${U.esc(f.folder_path)}">${U.esc(f.folder_path)}</div>
              </div>
              <div style="display:flex;gap:5px;flex-shrink:0;">
                <button class="btn btn-subtle" style="height:28px;font-size:11.5px;padding:0 9px;" data-syncfolder="${f.id}" title="Chỉ quét bổ sung thư mục con &amp; bài mới (giữ nguyên dữ liệu đã lưu)">↻ Bổ sung mới</button>
                <button class="btn btn-danger" style="height:28px;font-size:11.5px;padding:0 9px;" data-rmfolder="${f.id}">Gỡ</button>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--text-secondary);">
              <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                <input type="checkbox" data-fsub="${f.id}" ${f.include_subfolders !== false ? "checked" : ""} />
                <span>Duyệt luôn thư mục con</span>
              </label>
              <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                <input type="checkbox" data-fauto="${f.id}" ${f.auto_sync !== false ? "checked" : ""} />
                <span>Tự quét ngầm bổ sung khi mở app</span>
              </label>
            </div>
          </div>`
          )
          .join("")
      : `<div class="muted" style="font-size:12.5px;line-height:1.5;">Chưa khai báo thư mục thư viện mặc định. Nhấn <strong>+ Thêm thư mục mặc định</strong> để thêm một hoặc nhiều thư mục nhạc (tự động duyệt thư mục con, lưu cache hiển thị tức thì và tự bổ sung thư mục mới chạy ngầm).</div>`;

    function parseFolderList(key, legacyKey) {
      const raw = state.settings && state.settings[key];
      let arr = [];
      if (Array.isArray(raw)) arr = raw;
      else if (typeof raw === "string" && raw.trim()) {
        try { const p = JSON.parse(raw); if (Array.isArray(p)) arr = p; else arr = [raw]; } catch { arr = [raw]; }
      }
      const leg = state.settings && state.settings[legacyKey];
      if (typeof leg === "string" && leg.trim() && !arr.includes(leg.trim())) arr.push(leg.trim());
      return arr.map((s) => String(s || "").trim()).filter(Boolean);
    }
    const musicDirs = parseFolderList("default_music_folders", "default_music_folder");
    const videoDirs = parseFolderList("default_video_folders", "default_video_folder");

    function renderDirRows(list, kind) {
      if (!list.length) {
        return `<div class="muted" style="font-size:11.5px;padding:6px 4px;">Chưa có thư mục mặc định nào. Nhấn <strong>+ Chọn nhiều thư mục</strong> để thêm một hoặc nhiều thư mục cùng lúc.</div>`;
      }
      return `<div style="display:flex;flex-direction:column;gap:5px;">
        ${list.map((d, idx) => `
          <div style="display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:7px;background:rgba(255,255,255,0.03);border:1px solid var(--border-subtle);">
            <code style="flex:1;min-width:0;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${U.esc(d)}">${U.esc(d)}</code>
            <button class="btn btn-subtle" data-scan-def-one="${kind}" data-idx="${idx}" style="height:26px;font-size:11px;padding:0 9px;flex-shrink:0;">Quét</button>
            <button class="btn btn-subtle" data-rm-def-one="${kind}" data-idx="${idx}" style="height:26px;font-size:11px;padding:0 8px;color:#ef6f6c;flex-shrink:0;" title="Xóa khỏi danh sách">✕</button>
          </div>
        `).join("")}
      </div>`;
    }

    const defaultFoldersCardHtml = `
      <div class="panel-card" style="height:100%;margin-bottom:0;display:flex;flex-direction:column;">
        <div class="section-head" style="margin-bottom:8px;flex-wrap:wrap;gap:6px;">
          <div>
            <h3 style="margin:0;">Thư viện Media Mặc định (Nhạc &amp; Video)</h3>
            <div class="muted" style="font-size:11.5px;margin-top:2px;">
              Dùng đồng thời nhiều thư mục Nhạc và Video; tự động quét ngầm bổ sung file mới.
            </div>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            ${isAndroid ? `<button class="btn btn-primary" style="height:29px;font-size:11px;padding:0 10px;" id="btnScanDeviceStorage">📱 Quét ĐT</button>` : ""}
            <button class="btn btn-subtle" style="height:29px;font-size:11px;padding:0 9px;" id="btnSyncDefaultsNow">↻ Bổ sung mới</button>
            <button class="btn btn-subtle" style="height:29px;font-size:11px;padding:0 9px;" id="btnRepairMetadata" title="Sửa lỗi đọc nhầm tên thư mục (Nhac, Hires, Tape & Reel...) thành tên ca sĩ">✨ Chuẩn hóa Metadata</button>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr;gap:8px;margin-bottom:10px;">
          <div style="padding:8px 10px;border-radius:9px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
              <strong style="font-size:12px;">🎵 Thư viện Nhạc (${musicDirs.length})</strong>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button class="btn btn-subtle" id="btnPickDefaultMusic" style="height:27px;font-size:11px;padding:0 9px;">+ Chọn nhiều</button>
                <button class="btn btn-primary" id="btnScanDefaultMusic" style="height:27px;font-size:11px;padding:0 10px;">Quét tất cả</button>
              </div>
            </div>
            ${renderDirRows(musicDirs, "music")}
          </div>

          <div style="padding:8px 10px;border-radius:9px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
              <strong style="font-size:12px;">🎬 Thư viện Video (${videoDirs.length})</strong>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button class="btn btn-subtle" id="btnPickDefaultVideo" style="height:27px;font-size:11px;padding:0 9px;">+ Chọn nhiều</button>
                <button class="btn btn-primary" id="btnScanDefaultVideo" style="height:27px;font-size:11px;padding:0 10px;">Quét tất cả</button>
              </div>
            </div>
            ${renderDirRows(videoDirs, "video")}
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;flex-wrap:wrap;gap:6px;">
          <span style="font-size:11.5px;font-weight:600;color:var(--text-secondary);">Thư mục thư viện bổ sung</span>
          <button class="btn btn-subtle" style="height:27px;font-size:11px;padding:0 9px;" id="btnAddDefaultFolder">+ Thêm nhiều</button>
        </div>
        ${syncBannerHtml}
        <div style="max-height:130px;overflow-y:auto;">${foldersHtml}</div>
      </div>
    `;

    const appearancePrefsHtml = `
      <div class="panel-card" style="margin-bottom:16px;">
        <h3 style="margin:0 0 10px;">Tinh chỉnh giao diện &amp; âm thanh Hi-Fi</h3>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div>
              <div style="font-size:13px;font-weight:600;">Chất liệu vỏ máy mặc định</div>
              <div class="muted" style="font-size:11.5px;">Áp dụng cho Vinyl, Reel-to-Reel và Cassette</div>
            </div>
            <select id="setDefaultFinish" class="input-field" style="width:155px;height:34px;font-size:12px;">
              <option value="auto" ${curFinish === "auto" ? "selected" : ""}>Tự động theo máy</option>
              <option value="champagne" ${curFinish === "champagne" ? "selected" : ""}>Vàng Champagne</option>
              <option value="silver" ${curFinish === "silver" ? "selected" : ""}>Nhôm Bạc Phay</option>
              <option value="black" ${curFinish === "black" ? "selected" : ""}>Đen Anodized</option>
            </select>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div>
              <div style="font-size:13px;font-weight:600;">Hiệu ứng chiều sâu &amp; ánh sáng 3D</div>
              <div class="muted" style="font-size:11.5px;">Phản xạ ánh kim và bóng đổ thực tế trên mặt nhôm</div>
            </div>
            <label class="switch-label">
              <input type="checkbox" id="setToggle3dPref" ${cur3d ? "checked" : ""} />
              <span>${cur3d ? "Bật" : "Tắt"}</span>
            </label>
          </div>

          <div class="ram-preload-row" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);flex-wrap:wrap;">
            <div style="flex:1 1 200px;min-width:0;">
              <div style="font-size:13px;font-weight:600;line-height:1.3;">Nạp trước bài kế tiếp vào RAM (Preload)</div>
              <div class="muted" style="font-size:11.5px;line-height:1.35;margin-top:2px;">Đệm trước các bài tiếp theo trong playlist để chuyển bài tức thì, giảm giật &amp; ổn định âm thanh.</div>
              <div id="preloadStatusText" class="muted" style="font-size:11px;margin-top:4px;color:var(--accent);">Đang kiểm tra bộ nhớ đệm RAM...</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;margin-left:auto;">
              <select id="setPreloadCountPref" class="input-field" style="width:106px;height:32px;font-size:11.5px;padding:0 6px;">
                <option value="0" ${Audio.getPreloadCount && Audio.getPreloadCount() === 0 ? "selected" : ""}>Tắt nạp</option>
                <option value="1" ${Audio.getPreloadCount && Audio.getPreloadCount() === 1 ? "selected" : ""}>1 bài kế</option>
                <option value="2" ${!Audio.getPreloadCount || Audio.getPreloadCount() === 2 ? "selected" : ""}>2 bài kế</option>
                <option value="3" ${Audio.getPreloadCount && Audio.getPreloadCount() === 3 ? "selected" : ""}>3 bài kế</option>
              </select>
              <button class="btn btn-subtle" id="btnClearPreloadCache" style="height:32px;font-size:11px;padding:0 9px;white-space:nowrap;" title="Giải phóng bộ nhớ đệm RAM">Xóa đệm</button>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);flex-wrap:wrap;">
            <div style="min-width:200px;flex:1;">
              <div style="font-size:13px;font-weight:600;">Giải mã video bằng phần cứng (GPU Acceleration)</div>
              <div id="gpuDetectedLine" class="muted" style="font-size:11px;">Hỗ trợ NVIDIA NVDEC, Intel QuickSync, AMD AMF, Direct3D 11 VA, DXVA2 — phát M2TS ngay trong ứng dụng</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
              <label class="switch-label">
                <input type="checkbox" id="setHwDecodeEnabled" ${state.settings.hw_decode_enabled !== false && state.settings.hw_decode_enabled !== "false" ? "checked" : ""} />
                <span>${state.settings.hw_decode_enabled !== false && state.settings.hw_decode_enabled !== "false" ? "Bật" : "Tắt"}</span>
              </label>
              <select id="setHwDecodeGpu" class="input-field" style="width:170px;height:32px;font-size:11.5px;">
                <option value="auto" ${(state.settings.hw_decode_gpu || "auto") === "auto" ? "selected" : ""}>Tự động GPU</option>
                <option value="nvdec" ${state.settings.hw_decode_gpu === "nvdec" ? "selected" : ""}>NVIDIA NVDEC (CUDA)</option>
                <option value="qsv" ${state.settings.hw_decode_gpu === "qsv" ? "selected" : ""}>Intel QuickSync (QSV)</option>
                <option value="amf" ${state.settings.hw_decode_gpu === "amf" ? "selected" : ""}>AMD Radeon (AMF)</option>
                <option value="d3d11va" ${state.settings.hw_decode_gpu === "d3d11va" ? "selected" : ""}>Direct3D 11 VA (PC)</option>
                <option value="dxva2" ${state.settings.hw_decode_gpu === "dxva2" ? "selected" : ""}>DXVA2 (PC cũ)</option>
                <option value="adreno" ${state.settings.hw_decode_gpu === "adreno" ? "selected" : ""}>Snapdragon / Adreno (ĐT)</option>
                <option value="mali" ${state.settings.hw_decode_gpu === "mali" ? "selected" : ""}>MediaTek / Mali (ĐT)</option>
                <option value="exynos" ${state.settings.hw_decode_gpu === "exynos" ? "selected" : ""}>Exynos / Xclipse (ĐT)</option>
                <option value="tensor" ${state.settings.hw_decode_gpu === "tensor" ? "selected" : ""}>Google Tensor (ĐT)</option>
                <option value="mediacodec" ${state.settings.hw_decode_gpu === "mediacodec" ? "selected" : ""}>Android MediaCodec (ĐT)</option>
                <option value="off" ${state.settings.hw_decode_gpu === "off" ? "selected" : ""}>CPU (phần mềm)</option>
              </select>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);flex-wrap:wrap;">
            <div style="min-width:200px;flex:1;">
              <div style="font-size:13px;font-weight:600;">Gói dữ liệu dùng chung (Tiểu sử, Ảnh ca sĩ &amp; Lời bài hát)</div>
              <div class="muted" style="font-size:11px;">Xuất ra 1 file <code>hotplayer-shared-pack.json</code> để sao lưu hoặc dùng chung giữa nhiều máy PC / điện thoại Android</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <button class="btn btn-primary" id="btnExportSharedPack" style="height:32px;font-size:11.5px;padding:0 11px;">📤 Xuất gói</button>
              <label class="btn btn-subtle" style="height:32px;font-size:11.5px;padding:0 11px;display:inline-flex;align-items:center;cursor:pointer;">📥 Nhập gói<input type="file" id="inpImportSharedPack" accept=".json,application/json" style="display:none;" /></label>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);flex-wrap:wrap;">
            <div style="min-width:180px;flex:1;">
              <div style="font-size:13px;font-weight:600;">Fanart.tv API Key (tùy chọn)</div>
              <div class="muted" style="font-size:11px;">Tải thêm ảnh nền HD, chân dung &amp; logo nghệ sĩ theo mã MBID</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <input type="password" id="setFanartApiKey" class="input-field" value="${U.esc(state.settings.fanart_api_key || "")}" placeholder="Dán Fanart.tv API key..." style="width:190px;height:32px;font-size:11.5px;" />
              <button class="btn btn-subtle" id="btnSaveFanartKey" style="height:32px;font-size:11.5px;padding:0 10px;">Lưu</button>
            </div>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div>
              <div style="font-size:13px;font-weight:600;">Không tắt màn hình khi đang phát</div>
              <div class="muted" style="font-size:11.5px;">Giữ màn hình luôn sáng khi đang xem video hoặc nghe nhạc (Android)</div>
            </div>
            <label class="switch-label">
              <input type="checkbox" id="setKeepScreenOnPref" ${state.settings.keep_screen_on !== false ? "checked" : ""} />
              <span>${state.settings.keep_screen_on !== false ? "Bật" : "Tắt"}</span>
            </label>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
            <div>
              <div style="font-size:13px;font-weight:600;">Giả lập tiếng kim đĩa than (Vinyl Crackle)</div>
              <div class="muted" style="font-size:11.5px;">Tạo không khí analog ấm áp khi nghe đĩa than</div>
            </div>
            <label class="switch-label">
              <input type="checkbox" id="setVinylCracklePref" ${Audio.state.vinylCrackle ? "checked" : ""} />
              <span>${Audio.state.vinylCrackle ? "Bật" : "Tắt"}</span>
            </label>
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:2px;">
            <button class="btn btn-primary" id="btnSettingsOpenEq" style="height:34px;font-size:12px;">Mở Equalizer 10-Band Hi-Fi</button>
            <button class="btn btn-subtle" id="btnSettingsDemo" style="height:34px;font-size:12px;">Tạo lại Album Demo 24-bit WAV</button>
          </div>
        </div>
      </div>
    `;

    const appVerLabel = (window.AureliaAndroid && window.AureliaAndroid.getAppVersion)
      ? window.AureliaAndroid.getAppVersion()
      : (state.version || "3.8.0");
    if (isAndroid) {
      container.innerHTML = `
        <div class="panel-card" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <div style="font-size:16px;font-weight:700;">HotPlayer <span class="badge hires" style="margin-left:6px;font-size:11px;vertical-align:middle;">v${U.esc(appVerLabel)}</span></div>
          <span class="muted" style="font-size:12px;">Android · LibVLC HW</span>
        </div>
        ${defaultFoldersCardHtml}
        ${appearancePrefsHtml}

        <div class="panel-card" style="margin-bottom:16px;">
          <h3 style="margin:0 0 8px;">Hệ thống âm thanh Android Hi-Fi</h3>
          <div class="signal-strip" style="grid-template-columns:1fr 1fr;margin-top:0;padding-top:0;border:none;gap:8px;">
            <div class="sig-cell">
              <div class="sig-k">Bộ giải mã</div>
              <div class="sig-v" style="color:var(--success);">Android Hi-Fi + 10-Band DSP</div>
            </div>
            <div class="sig-cell">
              <div class="sig-k">Phát nền</div>
              <div class="sig-v" style="color:var(--success);">Foreground Service + WakeLock</div>
            </div>
            <div class="sig-cell">
              <div class="sig-k">Định dạng</div>
              <div class="sig-v">FLAC · WAV · MP3 · OGG · MP4</div>
            </div>
            <div class="sig-cell">
              <div class="sig-k">Cơ sở dữ liệu</div>
              <div class="sig-v">SQLite (aurelia_android.db)</div>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
            <button class="btn btn-primary" id="btnSettingsScan" style="height:36px;font-size:12.5px;">Quét lại nhạc/video trên máy</button>
            <button class="btn btn-subtle" id="btnAndSettingsPick" style="height:36px;font-size:12.5px;">+ Chọn file từ máy / Drive</button>
          </div>
        </div>
      `;
    } else {
      container.innerHTML = `
        <div class="panel-card" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <div style="font-size:16px;font-weight:700;">HotPlayer <span class="badge hires" style="margin-left:6px;font-size:11px;vertical-align:middle;">v${U.esc(appVerLabel)}</span></div>
          <span class="muted" style="font-size:12px;">Windows PC · 100% Rust</span>
        </div>
        <div class="panel-grid settings-top-grid" style="grid-template-columns:1fr 1fr;gap:14px;align-items:stretch;margin-bottom:14px;">
          <div class="panel-card" style="height:100%;margin-bottom:0;display:flex;flex-direction:column;">
              <h3 style="margin:0 0 4px;">Bộ giải mã &amp; Thiết bị đầu ra (HotPlayer Native Engine)</h3>
              <p class="muted" style="font-size:12px;margin:0 0 10px;">HotPlayer tích hợp sẵn bộ giải mã nội bộ — phát trực tiếp nhạc &amp; video không cần tải thêm phần mềm ngoài.</p>

              <div class="signal-strip" style="grid-template-columns:1fr 1fr;margin-top:0;padding-top:0;border:none;gap:8px;margin-bottom:10px;">
                <div class="sig-cell">
                  <div class="sig-k">Bộ giải mã tích hợp</div>
                  <div class="sig-v" style="color:var(--success);white-space:normal;line-height:1.3;">Sẵn sàng (DSD, FLAC, WAV, ALAC, WMA, MP3, OGG, MP4)</div>
                </div>
                <div class="sig-cell">
                  <div class="sig-k">Bộ lọc thư viện tự động</div>
                  <div class="sig-v" style="color:var(--success);">Loại bỏ file &lt; 1 MB</div>
                </div>
                <div class="sig-cell">
                  <div class="sig-k">Xuất DAC trực tiếp (WASAPI / ASIO)</div>
                  <div class="sig-v" style="color:${eng.mpv_available ? "var(--success)" : "var(--text-secondary)"};">
                    ${eng.mpv_available ? (Audio.state.wasapiExclusive ? "Đang bật WASAPI Exclusive" : "Sẵn sàng (DAC trực tiếp)") : "Đang dùng đầu ra chuẩn hệ thống"}
                  </div>
                </div>
                <div class="sig-cell">
                  <div class="sig-k">Cơ sở dữ liệu SQLite</div>
                  <div class="sig-v">data/aurelia.db</div>
                </div>
              </div>

              <div class="wasapi-box" style="flex:1;display:flex;flex-direction:column;justify-content:space-between;gap:10px;">
                <div class="wasapi-box-head">
                  <div>
                    <strong style="font-size:13px;">Chế độ WASAPI Exclusive (Bit-Perfect DAC)</strong>
                    <div class="muted" style="font-size:11.5px;margin-top:2px;">
                      Bỏ qua Windows Audio Mixer, xuất tín hiệu nguyên bản trực tiếp ra DAC rời.
                    </div>
                  </div>
                  <label class="switch-label" style="font-weight:600;color:${Audio.state.wasapiExclusive ? "var(--success)" : "var(--text-primary)"};">
                    <input type="checkbox" id="setWasapiToggle" ${Audio.state.wasapiExclusive ? "checked" : ""} ${eng.mpv_available ? "" : "disabled"} />
                    <span>${Audio.state.wasapiExclusive ? "Đang bật" : "Đang tắt"}</span>
                  </label>
                </div>

                <div>
                  ${
                    eng.default_dac_label
                      ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;border-radius:8px;background:rgba(82,209,155,0.09);border:1px solid rgba(82,209,155,0.28);margin-bottom:8px;">
                           <div style="min-width:0;font-size:12px;">
                             <span style="color:var(--success);font-weight:700;">★ DAC đang hoạt động:</span>
                             <strong style="margin-left:4px;">${U.esc(eng.default_dac_label)}</strong>
                           </div>
                           ${
                             eng.default_dac_id && Audio.state.audioDevice !== eng.default_dac_id
                               ? `<button class="btn btn-primary" id="btnUseActiveDac" style="height:26px;font-size:11px;padding:0 9px;flex-shrink:0;">Dùng DAC này</button>`
                               : `<span class="badge hires" style="font-size:10px;flex-shrink:0;">Đang chọn</span>`
                           }
                         </div>`
                      : ""
                  }
                  <label class="muted" for="setAudioDevice" style="display:block;font-size:11.5px;margin-bottom:5px;">
                    Thiết bị đầu ra âm thanh (WASAPI event/push/shared · DSD · ASIO · UPnP):
                  </label>
                  <select id="setAudioDevice" class="wasapi-select">
                    ${buildGroupedOutputOptionsHtml(Audio.state.wasapiExclusive ? Audio.state.audioDevice : "webaudio")}
                  </select>
                </div>

                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                  <button class="btn btn-primary" style="height:31px;font-size:12px;" id="btnTestWasapi">Kiểm tra thiết bị Output</button>
                  <button class="btn btn-subtle" style="height:31px;font-size:12px;" id="btnRefreshEngine">Quét lại DAC, ASIO &amp; UPnP (LAN)</button>
                </div>
                <div id="wasapiTestResult" class="muted" style="font-size:11.5px;line-height:1.45;">
                  ${
                    Audio.state.wasapiExclusive && Audio.state.mpvLive?.accepted_format
                      ? `<span style="color:var(--success);">✓ Đang xuất: ${U.esc(Audio.state.mpvLive.device_name || "")} · ${U.esc(Audio.state.mpvLive.accepted_format)}</span>`
                      : "Mẹo: Mọi định dạng Hi-Res (DSD/DSF/DFF, AIFF, FLAC, WAV 32-bit, ALAC, WMA, NRG/CUE) đều phát trực tiếp bằng bộ giải mã tích hợp sẵn."
                  }
                </div>
              </div>
          </div>

          <div style="display:flex;flex-direction:column;height:100%;">
            ${defaultFoldersCardHtml}
          </div>
        </div>

        ${appearancePrefsHtml}

        <div class="panel-card" style="padding:12px 16px;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <strong style="font-size:13px;">Phím tắt nhanh</strong>
            <div class="muted" style="font-size:12px;">
              <code>Space</code> Phát / Tạm dừng &nbsp;·&nbsp;
              <code>← / →</code> Tua ±5 giây &nbsp;·&nbsp;
              <code>1–4</code> Đổi 4 máy phát &nbsp;·&nbsp;
              <code>L</code> Lời bài hát &nbsp;·&nbsp;
              <code>F</code> Phóng to trình phát &nbsp;·&nbsp;
              <code>Q</code> Ẩn/hiện Hàng đợi
            </div>
          </div>
        </div>
      `;
    }

    // Appearance & Hi-Fi Preference bindings
    const finSel = container.querySelector("#setDefaultFinish");
    if (finSel) {
      finSel.addEventListener("change", () => {
        try { localStorage.setItem("aurelia_chassis_finish", finSel.value); } catch {}
        U.toast("Đã lưu chất liệu vỏ máy mặc định.", "ok");
      });
    }
    const t3d = container.querySelector("#setToggle3dPref");
    if (t3d) {
      t3d.addEventListener("change", () => {
        try { localStorage.setItem("aurelia_hw_3d", String(t3d.checked)); } catch {}
        renderSettings(container);
      });
    }
    const vcPref = container.querySelector("#setVinylCracklePref");
    if (vcPref) {
      vcPref.addEventListener("change", () => {
        Audio.setVinylCrackle(vcPref.checked);
        API.updateSettings({ vinyl_crackle: vcPref.checked }).catch(() => {});
        renderSettings(container);
      });
    }
    const refreshPreloadStatusUi = async () => {
      const el = container.querySelector("#preloadStatusText");
      if (!el || !API.getPreloadStatus) return;
      try {
        const st = await API.getPreloadStatus();
        const mb = ((Number(st.total_bytes) || 0) / (1024 * 1024)).toFixed(1);
        const maxMb = Math.round((Number(st.max_bytes) || 0) / (1024 * 1024));
        el.textContent = st.count > 0
          ? `✓ Đang đệm trong RAM: ${st.count} bài (${mb} MB / ${maxMb} MB)`
          : `Bộ nhớ đệm RAM sẵn sàng (tối đa ${maxMb || 256} MB) — tự nạp khi phát playlist.`;
      } catch {
        el.textContent = "Sẵn sàng nạp trước bài kế tiếp vào RAM.";
      }
    };
    refreshPreloadStatusUi();
    const preSel = container.querySelector("#setPreloadCountPref");
    if (preSel) {
      preSel.addEventListener("change", () => {
        const n = Number(preSel.value) || 0;
        if (Audio.setPreloadCount) Audio.setPreloadCount(n);
        API.updateSettings({ preload_count: n }).catch(() => {});
        U.toast(n > 0 ? `Đã bật nạp trước ${n} bài kế tiếp vào bộ nhớ đệm RAM.` : "Đã tắt nạp trước vào bộ nhớ đệm.", "ok");
        setTimeout(refreshPreloadStatusUi, 700);
      });
    }
    const clearPreBtn = container.querySelector("#btnClearPreloadCache");
    if (clearPreBtn) {
      clearPreBtn.addEventListener("click", async () => {
        try {
          await API.clearPreloadCache();
          U.toast("Đã giải phóng bộ nhớ đệm RAM.", "info");
          refreshPreloadStatusUi();
        } catch {}
      });
    }
    const hwChk = container.querySelector("#setHwDecodeEnabled");
    const hwSel = container.querySelector("#setHwDecodeGpu");
    if (hwChk) {
      hwChk.addEventListener("change", async () => {
        const val = hwChk.checked;
        hwChk.nextElementSibling.textContent = val ? "Bật" : "Tắt";
        state.settings.hw_decode_enabled = val;
        await API.updateSettings({ hw_decode_enabled: val });
        U.toast(val ? "Đã bật giải mã video bằng GPU." : "Đã chuyển sang giải mã video bằng CPU.", "ok");
      });
    }
    if (hwSel) {
      hwSel.addEventListener("change", async () => {
        state.settings.hw_decode_gpu = hwSel.value;
        await API.updateSettings({ hw_decode_gpu: hwSel.value });
        U.toast(`Đã chọn bộ giải mã video: ${hwSel.options[hwSel.selectedIndex].text}`, "ok");
      });
    }
    if (isAndroid && window.AureliaAndroid && typeof window.AureliaAndroid.getMobileGpuInfo === "function") {
      try {
        const minfo = JSON.parse(window.AureliaAndroid.getMobileGpuInfo() || "{}");
        const line = container.querySelector("#gpuDetectedLine");
        if (line && minfo.soc) {
          line.textContent = `Chip/GPU điện thoại: ${minfo.soc} (${minfo.brand || ""} ${minfo.model || ""}) · Hỗ trợ giải mã phần cứng MediaCodec (đề xuất: ${(minfo.recommended || "mediacodec").toUpperCase()})`;
        }
      } catch {}
    } else if (!isAndroid && API.getVideoGpuInfo) {
      API.getVideoGpuInfo().then((info) => {
        const line = container.querySelector("#gpuDetectedLine");
        if (!line || !info) return;
        const gnames = Array.isArray(info.gpus) && info.gpus.length ? info.gpus.join(" · ") : "Chưa phát hiện GPU rời";
        line.textContent = `GPU: ${gnames} · Bộ giải mã tích hợp: ${info.ffmpeg_available ? "Sẵn sàng (M2TS/MTS/MKV/AC3/DTS)" : "Cần FFmpeg"}`;
      }).catch(() => {});
    }

    const exportPackBtn = container.querySelector("#btnExportSharedPack");
    if (exportPackBtn) {
      exportPackBtn.addEventListener("click", async () => {
        try {
          U.toast("Đang đóng gói tiểu sử, hình ca sĩ & lời bài hát...", "info");
          const pack = await API.exportSharedPack();
          const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "hotplayer-shared-pack.json";
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1500);
          U.toast(`Đã xuất gói dùng chung: ${pack.artist_bios_count || 0} hồ sơ ca sĩ · ${pack.artist_images_count || 0} ảnh · ${pack.lyrics_count || 0} lời bài hát.`, "ok");
        } catch (err) {
          U.toast(err.message || "Không thể xuất gói dùng chung.", "err");
        }
      });
    }
    const importPackInp = container.querySelector("#inpImportSharedPack");
    if (importPackInp) {
      importPackInp.addEventListener("change", async () => {
        const f = importPackInp.files && importPackInp.files[0];
        if (!f) return;
        try {
          const text = await f.text();
          const parsed = JSON.parse(text);
          parsed.embed_lyrics = true;
          U.toast("Đang nhập gói dữ liệu dùng chung...", "info");
          const res = await API.importSharedPack(parsed);
          U.toast(`Đã nhập: ${res.artist_bios_imported || 0} hồ sơ ca sĩ · ${res.artist_images_imported || 0} ảnh · ${res.lyrics_imported || 0} lời bài hát${res.lyrics_embedded ? ` (nhúng ${res.lyrics_embedded} file)` : ""}.`, "ok");
        } catch (err) {
          U.toast(err.message || "File gói dùng chung không hợp lệ.", "err");
        } finally {
          importPackInp.value = "";
        }
      });
    }
    const saveFanartBtn = container.querySelector("#btnSaveFanartKey");
    if (saveFanartBtn) {
      saveFanartBtn.addEventListener("click", async () => {
        const inp = container.querySelector("#setFanartApiKey");
        const val = inp ? inp.value.trim() : "";
        try {
          await API.updateSettings({ fanart_api_key: val });
          state.settings.fanart_api_key = val;
          U.toast(val ? "Đã lưu Fanart.tv API key." : "Đã xóa Fanart.tv API key.", "ok");
        } catch (err) {
          U.toast(err.message || "Không thể lưu API key.", "err");
        }
      });
    }
    const keepScreenChk = container.querySelector("#setKeepScreenOnPref");
    if (keepScreenChk) {
      keepScreenChk.addEventListener("change", () => {
        const on = keepScreenChk.checked;
        state.settings.keep_screen_on = on;
        const lbl = keepScreenChk.nextElementSibling;
        if (lbl) lbl.textContent = on ? "Bật" : "Tắt";
        if (window.AureliaAndroid && window.AureliaAndroid.setKeepScreenOn) {
          window.AureliaAndroid.setKeepScreenOn(on);
        }
        API.updateSettings({ keep_screen_on: on }).catch(() => {});
        U.toast(on ? "Đã bật giữ sáng màn hình khi đang phát." : "Đã tắt giữ sáng màn hình.", "ok");
      });
    }
    const openEqBtn = container.querySelector("#btnSettingsOpenEq");
    if (openEqBtn) {
      openEqBtn.addEventListener("click", () => {
        document.getElementById("eqDrawerBackdrop")?.classList.remove("hidden");
      });
    }
    const andPickBtn = container.querySelector("#btnAndSettingsPick");
    if (andPickBtn) {
      andPickBtn.addEventListener("click", handlePickFiles);
    }
    async function saveMultiFolders(kind, nextArr) {
      const clean = [...new Set(nextArr.map((s) => String(s || "").trim()).filter(Boolean))];
      const key = kind === "video" ? "default_video_folders" : "default_music_folders";
      const legacyKey = kind === "video" ? "default_video_folder" : "default_music_folder";
      const payload = {};
      payload[key] = JSON.stringify(clean);
      payload[legacyKey] = clean[0] || "";
      await API.updateSettings(payload);
      state.settings[key] = JSON.stringify(clean);
      state.settings[legacyKey] = clean[0] || "";
    }

    async function scanMultipleFolders(dirs, label) {
      if (!dirs.length) {
        U.toast(`Chưa có thư mục mặc định nào cho ${label}.`, "info");
        return;
      }
      let totalScanned = 0, totalAudio = 0, totalVideo = 0;
      for (let i = 0; i < dirs.length; i++) {
        const d = dirs[i];
        U.toast(`Đang quét ${label} (${i + 1}/${dirs.length}): ${d}`, "info");
        try {
          const res = await API.scanFolder(d);
          totalScanned += res.scanned || 0;
          totalAudio += res.audio || 0;
          totalVideo += res.video || 0;
        } catch (err) {
          U.toast(`Lỗi quét ${d}: ${err.message}`, "err");
        }
      }
      await refreshBootstrap();
      U.toast(`Hoàn tất quét ${dirs.length} thư mục ${label}! (${totalAudio} nhạc, ${totalVideo} video)`, "ok");
      renderSettings(container);
    }

    const pickMusicBtn = container.querySelector("#btnPickDefaultMusic");
    const scanMusicBtn = container.querySelector("#btnScanDefaultMusic");
    if (pickMusicBtn) {
      pickMusicBtn.addEventListener("click", async () => {
        try {
          const picked = await API.pickFolders(musicDirs[0] || "");
          if (picked && picked.folders && picked.folders.length) {
            await saveMultiFolders("music", [...musicDirs, ...picked.folders]);
            U.toast(`Đã thêm ${picked.folders.length} thư mục nhạc mặc định.`, "ok");
            renderSettings(container);
          }
        } catch {}
      });
    }
    if (scanMusicBtn) {
      scanMusicBtn.addEventListener("click", () => scanMultipleFolders(musicDirs, "nhạc"));
    }

    const pickVideoBtn = container.querySelector("#btnPickDefaultVideo");
    const scanVideoBtn = container.querySelector("#btnScanDefaultVideo");
    if (pickVideoBtn) {
      pickVideoBtn.addEventListener("click", async () => {
        try {
          const picked = await API.pickFolders(videoDirs[0] || "");
          if (picked && picked.folders && picked.folders.length) {
            await saveMultiFolders("video", [...videoDirs, ...picked.folders]);
            U.toast(`Đã thêm ${picked.folders.length} thư mục video mặc định.`, "ok");
            renderSettings(container);
          }
        } catch {}
      });
    }
    if (scanVideoBtn) {
      scanVideoBtn.addEventListener("click", () => scanMultipleFolders(videoDirs, "video"));
    }

    container.querySelectorAll("[data-scan-def-one]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.dataset.scanDefOne;
        const idx = Number(btn.dataset.idx);
        const list = kind === "video" ? videoDirs : musicDirs;
        if (list[idx]) scanMultipleFolders([list[idx]], kind === "video" ? "video" : "nhạc");
      });
    });
    container.querySelectorAll("[data-rm-def-one]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const kind = btn.dataset.rmDefOne;
        const idx = Number(btn.dataset.idx);
        const list = [...(kind === "video" ? videoDirs : musicDirs)];
        list.splice(idx, 1);
        await saveMultiFolders(kind, list);
        U.toast("Đã xóa thư mục khỏi danh sách mặc định.", "info");
        renderSettings(container);
      });
    });

    const scanDevBtn = container.querySelector("#btnScanDeviceStorage");
    if (scanDevBtn) {
      scanDevBtn.addEventListener("click", async () => {
        scanDevBtn.disabled = true;
        scanDevBtn.textContent = "Đang quét bộ nhớ...";
        try {
          const r = await fetch("/api/scan/device", { method: "POST" });
          const data = await r.json();
          await refreshBootstrap();
          renderSettings(container);
          U.toast(`Đã quét bộ nhớ điện thoại: ${data.added || 0} bài mới (đã lọc bỏ file < 1 MB).`, "ok");
        } catch (err) {
          U.toast("Không quét được bộ nhớ điện thoại: " + (err?.message || ""), "err");
        } finally {
          scanDevBtn.disabled = false;
          scanDevBtn.textContent = "📱 Quét bộ nhớ điện thoại";
        }
      });
    }

    const useActiveDacBtn = container.querySelector("#btnUseActiveDac");
    if (useActiveDacBtn && eng.default_dac_id) {
      useActiveDacBtn.addEventListener("click", async () => {
        await selectOutputProfile(eng.default_dac_id);
      });
    }

    // WASAPI Exclusive Settings bindings (PC)
    const wasapiToggle = container.querySelector("#setWasapiToggle");
    const audioDevSelect = container.querySelector("#setAudioDevice");
    const wasapiResultEl = container.querySelector("#wasapiTestResult");

    if (wasapiToggle) {
      wasapiToggle.addEventListener("change", async () => {
        const devId = audioDevSelect ? audioDevSelect.value : "wasapi_event::auto";
        await toggleWasapiExclusive(wasapiToggle.checked, devId);
      });
    }
    if (audioDevSelect) {
      audioDevSelect.addEventListener("change", async () => {
        const devId = audioDevSelect.value || "webaudio";
        await selectOutputProfile(devId);
      });
    }
    const testWasapiBtn = container.querySelector("#btnTestWasapi");
    if (testWasapiBtn) {
      testWasapiBtn.addEventListener("click", async () => {
        const devId = audioDevSelect ? audioDevSelect.value : "wasapi_event::auto";
        testWasapiBtn.disabled = true;
        wasapiResultEl.innerHTML = `<span style="color:var(--accent);">Đang kiểm tra kết nối thiết bị Output...</span>`;
        try {
          const res = await API.testWasapi(devId);
          wasapiResultEl.innerHTML = `<span style="color:var(--success);">✓ ${U.esc(res.message || "Thiết bị Output sẵn sàng!")}</span>`;
          U.toast(res.message || "Output hoạt động tốt!", "ok");
        } catch (err) {
          wasapiResultEl.innerHTML = `<span style="color:#ef6f6c;">✕ ${U.esc(err.message)}</span>`;
          U.toast(err.message, "err");
        } finally {
          testWasapiBtn.disabled = false;
        }
      });
    }
    const refreshEngBtn = container.querySelector("#btnRefreshEngine");
    if (refreshEngBtn) {
      refreshEngBtn.addEventListener("click", async () => {
        refreshEngBtn.disabled = true;
        refreshEngBtn.textContent = "Đang quét DAC & UPnP...";
        try {
          const res = await API.getEngineStatus(true, true);
          state.engine = res.engine || state.engine;
          syncWasapiUI();
          U.toast(
            `Đã quét xong: ${(state.engine.audio_devices || []).length} cấu hình Output (${state.engine.upnp_count || 0} UPnP, ${(state.engine.asio_drivers || []).length} ASIO).`,
            "ok"
          );
          renderSettings(container);
        } catch (err) {
          U.toast(err.message, "err");
          refreshEngBtn.disabled = false;
        }
      });
    }

    const addDefBtn = container.querySelector("#btnAddDefaultFolder");
    if (addDefBtn) {
      addDefBtn.addEventListener("click", async () => {
        try {
          const picked = await API.pickFolders();
          if (!picked || !picked.folders || !picked.folders.length) return;
          for (const dir of picked.folders) {
            const res = await API.addDefaultFolder(dir, true, true, true);
            state.folders = res.folders || state.folders;
            state.bgSync = res.sync || state.bgSync;
          }
          U.toast(`Đã thêm ${picked.folders.length} thư mục mặc định (duyệt cả thư mục con) và đang quét ngầm bổ sung.`, "ok");
          startBgSyncWatcher(true);
          renderSettings(container);
        } catch (err) {
          U.toast(err.message || "Không thể thêm thư mục mặc định.", "err");
        }
      });
    }

    const syncNowBtn = container.querySelector("#btnSyncDefaultsNow");
    if (syncNowBtn) {
      syncNowBtn.addEventListener("click", async () => {
        try {
          const res = await API.syncDefaultFoldersNow();
          state.bgSync = res.sync || {};
          U.toast("Đang kiểm tra ngầm các thư mục con & bài hát mới...", "info");
          startBgSyncWatcher(true);
          renderSettings(container);
        } catch (err) {
          U.toast(err.message || "Không thể đồng bộ thư mục.", "err");
        }
      });
    }

    const repairBtn = container.querySelector("#btnRepairMetadata");
    if (repairBtn) {
      repairBtn.addEventListener("click", async () => {
        repairBtn.disabled = true;
        repairBtn.textContent = "Đang chuẩn hóa...";
        try {
          const res = await API.repairLibraryMetadata();
          await refreshBootstrap();
          U.toast(`Đã chuẩn hóa metadata cho ${res.updated || 0} / ${res.checked || 0} bản nhạc.`, "ok");
          renderSettings(container);
        } catch (err) {
          U.toast(err.message || "Lỗi chuẩn hóa metadata.", "err");
          repairBtn.disabled = false;
          repairBtn.textContent = "✨ Chuẩn hóa Ca sĩ / Metadata";
        }
      });
    }

    container.querySelectorAll("[data-syncfolder]").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          const res = await API.syncDefaultFoldersNow(Number(b.dataset.syncfolder));
          state.bgSync = res.sync || {};
          U.toast("Đang quét ngầm bổ sung thư mục mới...", "info");
          startBgSyncWatcher(true);
          renderSettings(container);
        } catch (err) {
          U.toast(err.message, "err");
        }
      });
    });

    container.querySelectorAll("[data-fsub]").forEach((cb) => {
      cb.addEventListener("change", async () => {
        const res = await API.updateDefaultFolder(Number(cb.dataset.fsub), { include_subfolders: cb.checked });
        state.folders = res.folders || state.folders;
        U.toast(cb.checked ? "Đã bật duyệt thư mục con." : "Chỉ duyệt thư mục gốc (không duyệt thư mục con).", "info");
        renderSettings(container);
      });
    });

    container.querySelectorAll("[data-fauto]").forEach((cb) => {
      cb.addEventListener("change", async () => {
        const res = await API.updateDefaultFolder(Number(cb.dataset.fauto), { auto_sync: cb.checked });
        state.folders = res.folders || state.folders;
        U.toast(cb.checked ? "Sẽ tự động quét ngầm bổ sung khi mở app." : "Đã tắt tự quét ngầm cho thư mục này.", "info");
      });
    });

    const scanBtn = container.querySelector("#btnSettingsScan");
    if (scanBtn) scanBtn.addEventListener("click", handlePickAndScanFolder);
    const demoBtn = container.querySelector("#btnSettingsDemo");
    if (demoBtn) demoBtn.addEventListener("click", handleGenerateDemo);
    container.querySelectorAll("[data-rmfolder]").forEach((b) => {
      b.addEventListener("click", async () => {
        await API.removeFolder(Number(b.dataset.rmfolder));
        await refreshBootstrap();
        U.toast("Đã gỡ thư mục khỏi thư viện.", "info");
        renderSettings(container);
      });
    });
  }

  function getStageQueueActions() {
    return {
      onOpenFiles: openFilesIntoQueue,
      onPickLibrary: openLibraryPickerForQueue,
      onToggleWasapi: (enabled) => toggleWasapiExclusive(enabled),
      onToggleUiPref: (key) => toggleUiPref(key),
      onOpenOutputPicker: (anchorEl) => openOutputPicker(anchorEl),
      uiPrefs: state.uiPrefs,
    };
  }

  async function renderActiveView() {
    const container = document.getElementById("contentArea");
    try {
      if (state.view === "home") await renderHome(container);
      else if (state.view === "stage") Players.renderStage(container, state.engine, getStageQueueActions());
      else if (state.view === "library") await renderLibrary(container);
      else if (state.view === "favorites") await renderLibrary(container, "favorites");
      else if (state.view === "albums") await renderAlbums(container);
      else if (state.view === "artists") await renderArtists(container);
      else if (state.view === "collections") await renderCollections(container);
      else if (state.view === "videos") await renderVideos(container);
      else if (state.view === "youtube") await CloudYT.renderYouTube(container);
      else if (state.view === "gdrive")
        await CloudYT.renderCloudView(container, "gdrive", state, playTracks, refreshBootstrap, () => setView("settings"));
      else if (state.view === "onedrive")
        await CloudYT.renderCloudView(container, "onedrive", state, playTracks, refreshBootstrap, () => setView("settings"));
      else if (state.view === "settings") {
        renderSettings(container);
        if (!window.AureliaAndroid) {
          API.getEngineStatus(true, false)
            .then((res) => {
              if (res && res.engine && state.view === "settings") {
                state.engine = res.engine;
                syncWasapiUI();
                renderSettings(container);
              }
            })
            .catch(() => {});
        }
      }
    } catch (err) {
      container.innerHTML = `<div class="empty-box"><h3>Đã xảy ra lỗi</h3><p>${U.esc(err.message)}</p></div>`;
    }
  }

  // ---------- Dialogs & Actions ----------
  function showModal(html) {
    const back = document.getElementById("genericModalBackdrop");
    const body = document.getElementById("genericModalBody");
    body.innerHTML = html;
    back.classList.remove("hidden");
    return { back, body, close: () => back.classList.add("hidden") };
  }

  async function handlePickAndScanFolder(prefillPath = "") {
    let pickedFolder = String(prefillPath || "").trim();
    if (!pickedFolder) {
      try {
        const { folder } = await API.pickFolder();
        if (folder) pickedFolder = folder;
      } catch {
        // Fallback to manual path modal
      }
    }

    const { body, close } = showModal(`
      <h3>Quét thư mục trên máy tính</h3>
      <p class="muted" style="font-size:12.5px;margin:0 0 12px;">Nhập hoặc xác nhận đường dẫn thư mục chứa nhạc Hi-Res / DSD / FLAC / Video (ví dụ: D:\\Music).</p>
      <div class="form-group">
        <label>Đường dẫn thư mục</label>
        <input class="input-field" id="manualFolderInput" value="${U.esc(pickedFolder)}" placeholder="C:\\Users\\...\\Music" />
      </div>
      <div class="dialog-actions">
        <button class="btn btn-subtle" id="mBrowse">Chọn lại...</button>
        <button class="btn btn-subtle" id="mCancel">Hủy</button>
        <button class="btn btn-primary" id="mConfirm">Bắt đầu quét</button>
      </div>
    `);
    const inp = body.querySelector("#manualFolderInput");
    if (inp && pickedFolder) { inp.focus(); inp.select(); }
    body.querySelector("#mBrowse").addEventListener("click", async () => {
      try {
        const { folder } = await API.pickFolder();
        if (folder && inp) inp.value = folder;
      } catch {}
    });
    body.querySelector("#mCancel").addEventListener("click", close);
    body.querySelector("#mConfirm").addEventListener("click", async () => {
      const val = inp.value.trim();
      if (!val) return;
      try {
        close();
        U.toast(`Đang quét ${val}...`, "info");
        const res = await API.scanFolder(val);
        await refreshBootstrap();
        U.toast(`Đã thêm ${res.scanned} file (${res.audio} nhạc, ${res.video} video).`, "ok");
        renderActiveView();
      } catch (err) {
        U.toast(err.message, "err");
      }
    });
  }

  async function openFilesIntoQueue() {
    try {
      const res = await API.pickFiles();
      const picked = res.items || [];
      if (!picked.length) return;
      await refreshBootstrap();
      const audioPicked = picked.filter((x) => x.media_type !== "video");
      const videoPicked = picked.filter((x) => x.media_type === "video");
      if (audioPicked.length) {
        const added = Audio.addToQueue(audioPicked, true);
        U.toast(`Đã mở & thêm ${added} bài nhạc vào danh sách đang phát.`, "ok");
      } else if (videoPicked.length) {
        openVideoModal(videoPicked[0]);
      }
      renderQueueDrawer();
      if (state.view === "stage") {
        Players.renderStage(document.getElementById("contentArea"), state.engine, getStageQueueActions());
      }
    } catch (err) {
      U.toast(err.message, "err");
    }
  }

  async function openLibraryPickerForQueue() {
    const { items: allAudio } = await API.listMedia({ type: "audio", sort: "title_asc" });
    const pickedIds = new Set();
    let filterQ = "";
    let filterFmt = "all";

    const { body, close } = showModal(`
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
        <h3 style="margin:0;">Chọn nhạc từ Thư viện</h3>
        <button class="icon-btn" id="lpCloseX" title="Đóng">✕</button>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:8px;">
        <input class="input-field" id="lpSearch" placeholder="Tìm theo tên bài, nghệ sĩ, album, FLAC, DSD..." />
        <button class="btn btn-subtle" id="lpSelectVisible" style="height:38px;white-space:nowrap;">Chọn tất cả</button>
      </div>
      <div class="chip-row" id="lpChips">
        <button class="chip active" data-lpfmt="all">Tất cả (${allAudio.length})</button>
        <button class="chip" data-lpfmt="dsd">DSD</button>
        <button class="chip" data-lpfmt="hires">Hi-Res</button>
        <button class="chip" data-lpfmt="FLAC">FLAC</button>
        <button class="chip" data-lpfmt="WAV">WAV</button>
        <button class="chip" data-lpfmt="MP3">MP3</button>
      </div>
      <div class="picker-list" id="lpList"></div>
      <div class="dialog-actions" style="justify-content:space-between;align-items:center;">
        <span class="muted" id="lpCountText" style="font-size:12.5px;">Đã chọn: 0 bài</span>
        <div style="display:flex;gap:8px;">
          <button class="btn btn-subtle" id="lpAddQueue">+ Vào đang phát</button>
          <button class="btn btn-primary" id="lpPlayNow">Phát ngay</button>
        </div>
      </div>
    `);

    function filteredList() {
      return allAudio.filter((t) => {
        if (filterFmt === "dsd" && !t.is_dsd) return false;
        if (filterFmt === "hires" && !t.is_hires) return false;
        if (["FLAC", "WAV", "MP3"].includes(filterFmt) && (t.format || "").toUpperCase() !== filterFmt) return false;
        if (filterQ) {
          const hay = `${t.title} ${t.artist} ${t.album} ${t.format}`.toLowerCase();
          if (!hay.includes(filterQ)) return false;
        }
        return true;
      });
    }

    function renderPickerRows() {
      const list = filteredList();
      const box = body.querySelector("#lpList");
      body.querySelector("#lpCountText").textContent = `Đã chọn: ${pickedIds.size} bài`;
      if (!list.length) {
        box.innerHTML = `<div class="muted" style="padding:20px;text-align:center;font-size:13px;">Không có bài hát phù hợp.</div>`;
        return;
      }
      box.innerHTML = list
        .map(
          (t) => `
        <label class="picker-row">
          <input type="checkbox" class="track-chk" data-lpid="${t.id}" ${pickedIds.has(t.id) ? "checked" : ""} />
          <div style="min-width:0;flex:1;">
            <div style="font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${U.esc(t.title)}</div>
            <div class="muted" style="font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${U.esc(t.artist)} · ${U.esc(t.album)}</div>
          </div>
          <span class="badge ${t.is_dsd ? "dsd" : t.is_hires ? "hires" : ""}">${U.esc(t.format)}</span>
        </label>`
        )
        .join("");

      box.querySelectorAll("[data-lpid]").forEach((cb) => {
        cb.addEventListener("change", () => {
          const id = Number(cb.dataset.lpid);
          if (cb.checked) pickedIds.add(id);
          else pickedIds.delete(id);
          body.querySelector("#lpCountText").textContent = `Đã chọn: ${pickedIds.size} bài`;
        });
      });
    }

    body.querySelector("#lpCloseX").addEventListener("click", close);
    body.querySelector("#lpSearch").addEventListener("input", (e) => {
      filterQ = e.target.value.trim().toLowerCase();
      renderPickerRows();
    });
    body.querySelectorAll("#lpChips .chip").forEach((c) => {
      c.addEventListener("click", () => {
        body.querySelectorAll("#lpChips .chip").forEach((x) => x.classList.remove("active"));
        c.classList.add("active");
        filterFmt = c.dataset.lpfmt;
        renderPickerRows();
      });
    });
    body.querySelector("#lpSelectVisible").addEventListener("click", () => {
      const list = filteredList();
      const allSel = list.length > 0 && list.every((t) => pickedIds.has(t.id));
      list.forEach((t) => {
        if (allSel) pickedIds.delete(t.id);
        else pickedIds.add(t.id);
      });
      renderPickerRows();
    });

    body.querySelector("#lpAddQueue").addEventListener("click", () => {
      const chosen = allAudio.filter((t) => pickedIds.has(t.id));
      if (!chosen.length) {
        U.toast("Hãy tích chọn ít nhất 1 bài hát.", "info");
        return;
      }
      const n = Audio.addToQueue(chosen, true);
      close();
      U.toast(`Đã thêm ${n} bài vào danh sách đang phát.`, "ok");
    });

    body.querySelector("#lpPlayNow").addEventListener("click", () => {
      const chosen = allAudio.filter((t) => pickedIds.has(t.id));
      if (!chosen.length) {
        U.toast("Hãy tích chọn ít nhất 1 bài hát.", "info");
        return;
      }
      Audio.setQueueAndPlay(chosen, 0);
      close();
      U.toast(`Đang phát ${chosen.length} bài đã chọn.`, "ok");
    });

    renderPickerRows();
  }

  function renderQueueDrawer() {
    const q = Audio.state.queue;
    const idx = Audio.state.currentIndex;
    const badge = document.getElementById("queueCountBadge");
    if (badge) badge.textContent = q.length;
    const dCount = document.getElementById("drawerQueueCount");
    if (dCount) dCount.textContent = q.length;
    const listEl = document.getElementById("drawerQueueList");
    if (listEl) {
      listEl.innerHTML = Players.renderQueueItemsHtml(q, idx);
      Players.bindQueueItemEvents(listEl);
    }
  }

  async function handlePickFiles() {
    try {
      const res = await API.pickFiles();
      if (res.added > 0) {
        await refreshBootstrap();
        const audioPicked = (res.items || []).filter((x) => x.media_type !== "video");
        if (audioPicked.length && Audio.state.queue.length === 0) {
          Audio.addToQueue(audioPicked, true);
        }
        U.toast(`Đã thêm ${res.added} file vào thư viện AURELIA.`, "ok");
        renderActiveView();
      }
    } catch (err) {
      U.toast(err.message, "err");
    }
  }

  async function handleGenerateDemo() {
    try {
      U.toast("Đang tạo 3 bản nhạc chuẩn 24-bit/48kHz WAV...", "info");
      const res = await API.generateDemo();
      await refreshBootstrap();
      U.toast(`Đã sẵn sàng ${res.audio} bản nhạc Hi-Res Reference!`, "ok");
      renderActiveView();
    } catch (err) {
      U.toast(err.message, "err");
    }
  }

  function openCreatePlaylistModal() {
    const { body, close } = showModal(`
      <h3>Tạo bộ sưu tập mới</h3>
      <div class="form-group">
        <label>Tên bộ sưu tập</label>
        <input class="input-field" id="plNameIn" placeholder="Ví dụ: Audiophile Reference, Đêm Vinyl..." />
      </div>
      <div class="form-group">
        <label>Mô tả ngắn</label>
        <input class="input-field" id="plDescIn" placeholder="Nhạc lossless thử dàn âm thanh" />
      </div>
      <div class="dialog-actions">
        <button class="btn btn-subtle" id="plCancel">Hủy</button>
        <button class="btn btn-primary" id="plSave">Tạo bộ sưu tập</button>
      </div>
    `);
    body.querySelector("#plCancel").addEventListener("click", close);
    body.querySelector("#plSave").addEventListener("click", async () => {
      const name = body.querySelector("#plNameIn").value.trim();
      if (!name) return;
      await API.createPlaylist(name, body.querySelector("#plDescIn").value.trim());
      await refreshBootstrap();
      close();
      U.toast(`Đã tạo bộ sưu tập "${name}".`, "ok");
      renderActiveView();
    });
  }

  function openAddToPlaylistModal(mediaId) {
    const list = state.playlists;
    const { body, close } = showModal(`
      <h3>Thêm vào bộ sưu tập</h3>
      ${
        list.length
          ? `<div style="display:flex;flex-direction:column;gap:8px;margin-top:12px;">
              ${list
                .map(
                  (p) =>
                    `<button class="btn btn-subtle" style="justify-content:space-between;border-radius:10px;height:40px;" data-pickpl="${p.id}">
                      <span>${U.esc(p.name)}</span>
                      <span class="muted" style="font-size:12px;">${p.item_count} bài</span>
                    </button>`
                )
                .join("")}
            </div>`
          : `<p class="muted">Bạn chưa có bộ sưu tập nào. Hãy tạo nhanh bên dưới:</p>
             <input class="input-field" id="quickPlName" placeholder="Tên bộ sưu tập mới..." style="margin-top:8px;" />`
      }
      <div class="dialog-actions">
        <button class="btn btn-subtle" id="addPlClose">Đóng</button>
        ${!list.length ? `<button class="btn btn-primary" id="quickPlCreate">Tạo &amp; Thêm</button>` : ""}
      </div>
    `);
    body.querySelector("#addPlClose").addEventListener("click", close);
    body.querySelectorAll("[data-pickpl]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await API.addToPlaylist(Number(btn.dataset.pickpl), mediaId);
        await refreshBootstrap();
        close();
        U.toast("Đã thêm bài hát vào bộ sưu tập.", "ok");
      });
    });
    const qBtn = body.querySelector("#quickPlCreate");
    if (qBtn) {
      qBtn.addEventListener("click", async () => {
        const name = body.querySelector("#quickPlName").value.trim();
        if (!name) return;
        const { playlist } = await API.createPlaylist(name);
        await API.addToPlaylist(playlist.id, mediaId);
        await refreshBootstrap();
        close();
        U.toast(`Đã thêm vào "${name}".`, "ok");
      });
    }
  }

  // ---------- Equalizer UI ----------
  function initEqualizerUI() {
    const bandsEl = document.getElementById("eqBands");
    bandsEl.innerHTML = Audio.EQ_FREQS.map((freq, idx) => {
      const lbl = freq >= 1000 ? `${freq / 1000}k` : `${freq}`;
      return `
        <div class="eq-band">
          <span class="eq-val" id="eqVal${idx}">0 dB</span>
          <input type="range" min="-12" max="12" step="0.5" value="0" data-eqidx="${idx}" />
          <span class="eq-freq">${lbl}Hz</span>
        </div>`;
    }).join("");

    bandsEl.querySelectorAll("[data-eqidx]").forEach((sl) => {
      sl.addEventListener("input", () => {
        const i = Number(sl.dataset.eqidx);
        const val = Number(sl.value);
        document.getElementById(`eqVal${i}`).textContent = `${val > 0 ? "+" : ""}${val} dB`;
        Audio.setEqBand(i, val);
      });
    });

    const toggle = document.getElementById("eqEnabledToggle");
    toggle.addEventListener("change", () => {
      Audio.setEqEnabled(toggle.checked);
      document.getElementById("btnEqToggle").classList.toggle("active", toggle.checked);
      API.updateSettings({ eq_enabled: toggle.checked, eq_gains: Audio.state.eqGains }).catch(() => {});
    });

    document.querySelectorAll("#eqPresets .chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll("#eqPresets .chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        if (!Audio.state.eqEnabled) {
          toggle.checked = true;
          Audio.setEqEnabled(true);
          document.getElementById("btnEqToggle").classList.add("active");
        }
        Audio.applyEqPreset(chip.dataset.preset);
        Audio.state.eqGains.forEach((g, idx) => {
          const sl = bandsEl.querySelector(`[data-eqidx="${idx}"]`);
          if (sl) sl.value = g;
          document.getElementById(`eqVal${idx}`).textContent = `${g > 0 ? "+" : ""}${g} dB`;
        });
        API.updateSettings({ eq_enabled: true, eq_gains: Audio.state.eqGains }).catch(() => {});
      });
    });
  }

  // ---------- Bind Player Bar & Global Events ----------
  function bindGlobalEvents() {
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.body.classList.remove("mobile-nav-open");
        setView(btn.dataset.view);
      });
    });
    const mobBtn = document.getElementById("btnMobileMenu");
    const mobBack = document.getElementById("mobileNavBackdrop");
    if (mobBtn) mobBtn.addEventListener("click", () => document.body.classList.toggle("mobile-nav-open"));
    if (mobBack) mobBack.addEventListener("click", () => document.body.classList.remove("mobile-nav-open"));

    window.AureliaAndroidAction = (action) => {
      if (action === "toggle") Audio.togglePlay();
      else if (action === "pause") Audio.pauseOnly();
      else if (action === "play") Audio.playOnly();
      else if (action === "prev") Audio.prev();
      else if (action === "next") Audio.next();
      else if (action === "stop") Audio.stop();
    };
    window.AureliaOnAndroidStorageScanned = async (added) => {
      try {
        await refreshBootstrap();
        renderActiveView();
        if (Number(added) > 0) {
          U.toast(`Đã tự động quét bộ nhớ điện thoại: +${added} file media vào thư viện mặc định.`, "ok");
        }
      } catch {}
    };
    window.HotPlayerOnSharedDriveLink = async (sharedUrl) => {
      const u = String(sharedUrl || "").trim();
      if (!u) return;
      try {
        setView("gdrive");
        U.toast("☁ Đang nhận link Google Drive chia sẻ (HTTP 206 Range)...", "info");
        const res = await API.addGDriveLink({ url: u, title: "", format: "" });
        await refreshBootstrap();
        renderActiveView();
        if (res.is_folder) {
          U.toast(`✓ Đã quét ${res.added} file từ thư mục Google Drive! Bấm bất kỳ phim nào để phát ngay.`, "ok");
        } else if (res.item) {
          U.toast(`✓ Đã thêm "${res.item.title}" — đang phát Range 206!`, "ok");
          playTracks([res.item], 0);
        }
      } catch (err) {
        U.toast(err.message || "Không mở được link Google Drive chia sẻ.", "err");
      }
    };
    if (window.AureliaAndroid && window.AureliaAndroid.consumePendingSharedUrl) {
      setTimeout(() => {
        const pending = String(window.AureliaAndroid.consumePendingSharedUrl() || "").trim();
        if (pending && window.HotPlayerOnSharedDriveLink) {
          window.HotPlayerOnSharedDriveLink(pending);
        }
      }, 900);
    }

    // Re-sync Stage & Canvas cleanly whenever a phone rotates between Portrait and Landscape
    let orientTimer = null;
    let lastIsLandscape = window.innerWidth > window.innerHeight;
    const onViewportRotate = () => {
      const nowLand = window.innerWidth > window.innerHeight;
      if (nowLand === lastIsLandscape) return;
      lastIsLandscape = nowLand;
      document.body.classList.remove("mobile-nav-open");
      clearTimeout(orientTimer);
      orientTimer = setTimeout(() => {
        if (state.view === "stage") {
          Players.renderStage(document.getElementById("contentArea"), state.engine, getStageQueueActions());
        }
      }, 140);
    };
    window.addEventListener("resize", onViewportRotate);
    window.addEventListener("orientationchange", onViewportRotate);
    document.getElementById("brandHome").addEventListener("click", () => setView("home"));
    const btnScanFolder = document.getElementById("btnScanFolder");
    if (btnScanFolder) btnScanFolder.addEventListener("click", handlePickAndScanFolder);
    const btnAddFiles = document.getElementById("btnAddFiles");
    if (btnAddFiles) btnAddFiles.addEventListener("click", handlePickFiles);

    // Output Device Error Banner Controls
    const btnOutErrSettings = document.getElementById("btnOutputErrorSettings");
    if (btnOutErrSettings) {
      btnOutErrSettings.addEventListener("click", () => {
        hideOutputError();
        setView("settings");
      });
    }
    const btnOutErrClose = document.getElementById("btnCloseOutputError");
    if (btnOutErrClose) {
      btnOutErrClose.addEventListener("click", () => hideOutputError());
    }

    // Search (guarded if removed from topbar)
    let searchTimer = null;
    const globalSearchEl = document.getElementById("globalSearch");
    if (globalSearchEl) {
      globalSearchEl.addEventListener("input", (e) => {
        state.search = e.target.value.trim();
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          if (["home", "stage", "settings"].includes(state.view) && state.search) {
            setView("library");
          } else {
            renderActiveView();
          }
        }, 180);
      });
    }

    // Bottom Player Bar Controls
    document.getElementById("btnPlayPause").addEventListener("click", () => Audio.togglePlay());
    document.getElementById("btnPrev").addEventListener("click", () => Audio.prev());
    document.getElementById("btnNext").addEventListener("click", () => Audio.next());
    document.getElementById("btnShuffle").addEventListener("click", () => Audio.toggleShuffle());
    document.getElementById("btnRepeat").addEventListener("click", () => Audio.cycleRepeat());

    document.getElementById("pbTrackInfo").addEventListener("click", (e) => {
      if (e.target.closest("#pbFavBtn")) return;
      setView("stage");
    });
    document.getElementById("btnExpandStage").addEventListener("click", () => {
      setView(state.view === "stage" ? "library" : "stage");
    });

    document.getElementById("pbFavBtn").addEventListener("click", async () => {
      const cur = Audio.currentTrack();
      if (!cur) return;
      const { item } = await API.toggleFavorite(cur.id);
      if (item) cur.is_favorite = item.is_favorite;
      updatePlayerBarTrack(cur);
      await refreshBootstrap();
    });

    // Seek bar
    const seekSlider = document.getElementById("seekSlider");
    seekSlider.addEventListener("input", () => {
      Audio.seekToRatio(Number(seekSlider.value) / 1000);
    });

    // Volume
    const volSlider = document.getElementById("volSlider");
    volSlider.addEventListener("input", () => Audio.setVolume(volSlider.value));
    document.getElementById("btnMute").addEventListener("click", () => Audio.toggleMute());

    // 4-Mode Player Hover/Tap Dropdown Switcher (uninterrupted audio!)
    const barModeDd = document.getElementById("barModeSwitcher");
    const barModeTrig = document.getElementById("barModeTrigger");
    if (barModeTrig && barModeDd) {
      barModeTrig.addEventListener("click", (e) => {
        e.stopPropagation();
        barModeDd.classList.toggle("open");
      });
    }
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".mode-dropdown")) {
        document.querySelectorAll(".mode-dropdown.open").forEach((el) => el.classList.remove("open"));
      }
    });
    document.querySelectorAll("#barModeSwitcher .mode-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (barModeDd) barModeDd.classList.remove("open");
        Players.setMode(btn.dataset.mode);
        if (state.view !== "stage") {
          setView("stage");
        } else {
          Players.renderStage(document.getElementById("contentArea"), state.engine, getStageQueueActions());
        }
      });
    });

    // Global Slide-Over Queue Drawer
    const qBack = document.getElementById("queueDrawerBackdrop");
    document.getElementById("btnQueueDrawer").addEventListener("click", () => {
      renderQueueDrawer();
      qBack.classList.remove("hidden");
    });
    document.getElementById("btnCloseQueueDrawer").addEventListener("click", () => qBack.classList.add("hidden"));
    qBack.addEventListener("click", (e) => {
      if (e.target === qBack) qBack.classList.add("hidden");
    });
    document.getElementById("btnDrawerOpenFiles").addEventListener("click", openFilesIntoQueue);
    const pbOpenFile = document.getElementById("btnPbOpenFile");
    if (pbOpenFile) pbOpenFile.addEventListener("click", openFilesIntoQueue);

    // Floating Mini-Player Bar Controls + Native Windows Drag Anywhere + Rust Mini-Mode Sync
    const btnMiniPrev = document.getElementById("btnMiniPrev");
    const btnMiniPlay = document.getElementById("btnMiniPlay");
    const btnMiniNext = document.getElementById("btnMiniNext");
    const btnMiniRestore = document.getElementById("btnMiniRestore");
    const btnMiniToTray = document.getElementById("btnMiniToTray");
    const miniDrag = document.getElementById("miniDragHandle");
    if (btnMiniPrev) btnMiniPrev.addEventListener("click", () => Audio.prev());
    if (btnMiniPlay) btnMiniPlay.addEventListener("click", () => Audio.togglePlay());
    if (btnMiniNext) btnMiniNext.addEventListener("click", () => Audio.next());
    if (btnMiniRestore) {
      btnMiniRestore.addEventListener("click", () => {
        fetch("/api/window/restore", { method: "POST" }).catch(() => {});
        document.body.classList.remove("mini-player-mode");
        setTimeout(() => Players.fitStageDeckToViewport && Players.fitStageDeckToViewport(document), 120);
      });
    }
    if (btnMiniToTray) {
      btnMiniToTray.addEventListener("click", () => {
        fetch("/api/window/hide-tray", { method: "POST" }).catch(() => {});
      });
    }
    if (miniDrag) {
      miniDrag.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        fetch("/api/window/begin-drag", { method: "POST" }).catch(() => {});
      });
      miniDrag.addEventListener("dblclick", () => {
        fetch("/api/window/restore", { method: "POST" }).catch(() => {});
      });
    }
    document.addEventListener("mousedown", (e) => {
      if (!document.body.classList.contains("mini-player-mode") || e.button !== 0) return;
      if (e.target.closest("button, input, a, .akai-canvas-hit, .akai-big-knob-ring, .sl1200-pitch-well, .ctf-big-knob")) return;
      fetch("/api/window/begin-drag", { method: "POST" }).catch(() => {});
    });

    if (!window.AureliaAndroid) {
      let lastMiniFlag = false;
      setInterval(async () => {
        try {
          const r = await fetch("/api/window/state", { cache: "no-store" });
          if (!r.ok) return;
          const ws = await r.json();
          const isMini = Boolean(ws && ws.mini);
          if (isMini !== lastMiniFlag) {
            lastMiniFlag = isMini;
            document.body.classList.toggle("mini-player-mode", isMini);
            if (isMini) {
              if (state.view !== "stage") {
                await setView("stage");
              }
              if (Players.setSwipePage) Players.setSwipePage(0);
            }
            setTimeout(() => Players.fitStageDeckToViewport && Players.fitStageDeckToViewport(document), 90);
            setTimeout(() => Players.fitStageDeckToViewport && Players.fitStageDeckToViewport(document), 260);
          }
        } catch {}
      }, 250);
    }
    document.getElementById("btnDrawerPickLibrary").addEventListener("click", openLibraryPickerForQueue);
    document.getElementById("btnDrawerClearQueue").addEventListener("click", () => {
      Audio.clearQueue();
      U.toast("Đã xóa danh sách đang phát.", "info");
    });

    // Sidebar Engine Chip -> jump to Settings & Engine
    const engChip = document.getElementById("sidebarEngineChip");
    if (engChip) {
      engChip.addEventListener("click", () => setView("settings"));
    }

    // Bottom Bar Output Device Picker (Foobar-style grouped WASAPI/DSD/ASIO/UPnP)
    const barWasapiBtn = document.getElementById("btnWasapiToggle");
    if (barWasapiBtn) {
      barWasapiBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openOutputPicker(barWasapiBtn);
      });
    }

    const scanPopBtn = document.getElementById("btnPopScanOutputs");
    if (scanPopBtn) {
      scanPopBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        scanPopBtn.disabled = true;
        scanPopBtn.textContent = "Đang quét...";
        try {
          const res = await API.getEngineStatus(true, true);
          state.engine = res.engine || state.engine;
          renderOutputPickerList();
          syncWasapiUI();
          U.toast(`Đã tìm thấy ${(state.engine.audio_devices || []).length} cấu hình Output (${state.engine.upnp_count || 0} UPnP).`, "ok");
        } catch (err) {
          U.toast(err.message, "err");
        } finally {
          scanPopBtn.disabled = false;
          scanPopBtn.textContent = "Quét DAC & UPnP";
        }
      });
    }

    document.addEventListener("click", (e) => {
      const pop = document.getElementById("outputPickerPopover");
      if (pop && !pop.classList.contains("hidden") && !pop.contains(e.target) && !e.target.closest("#btnWasapiToggle") && !e.target.closest("#btnStageOutputPick")) {
        closeOutputPicker();
      }
    });

    const exitZenBtn = document.getElementById("btnExitZenFloat");
    if (exitZenBtn) {
      exitZenBtn.addEventListener("click", () => {
        state.uiPrefs = { hideSidebar: false, hideTopbar: false, hideQueue: false, hideSignal: false, zenMode: false };
        saveUiPrefs();
        applyUiPrefs();
        if (state.view === "stage") {
          Players.renderStage(document.getElementById("contentArea"), state.engine, getStageQueueActions());
        }
      });
    }

    // Equalizer Drawer
    const eqBack = document.getElementById("eqDrawerBackdrop");
    document.getElementById("btnEqToggle").addEventListener("click", () => eqBack.classList.remove("hidden"));
    document.getElementById("btnCloseEq").addEventListener("click", () => eqBack.classList.add("hidden"));
    eqBack.addEventListener("click", (e) => {
      if (e.target === eqBack) eqBack.classList.add("hidden");
    });

    // Video Modal — only close via explicit Close button (prevent accidental clicks outside from closing video!)
    document.getElementById("btnCloseVideo").addEventListener("click", closeVideoModal);
    const chkModalHw = document.getElementById("chkVideoHwDecode");
    const selModalGpu = document.getElementById("selVideoGpuMode");
    const reloadActiveVideo = async () => {
      if (chkModalHw) state.settings.hw_decode_enabled = chkModalHw.checked;
      if (selModalGpu) state.settings.hw_decode_gpu = selModalGpu.value;
      await API.updateSettings({
        hw_decode_enabled: Boolean(state.settings.hw_decode_enabled),
        hw_decode_gpu: state.settings.hw_decode_gpu || "auto",
      }).catch(() => {});
      if (state.activeVideoTrack) openVideoModal(state.activeVideoTrack);
    };
    if (chkModalHw) chkModalHw.addEventListener("change", reloadActiveVideo);
    if (selModalGpu) selModalGpu.addEventListener("change", reloadActiveVideo);

    document.getElementById("btnVideoMpv").addEventListener("click", async () => {
      if (!state.activeVideoTrack) return;
      try {
        closeVideoModal();
        if (API.playVideoNative) {
          const res = await API.playVideoNative(state.activeVideoTrack.id);
          U.toast(res && res.ok ? `Đã mở video bằng ${res.player === "mpv" ? "mpv" : res.player === "vlc" ? "VLC" : "trình phát Windows"}.` : (res?.error || "Không mở được mpv."), res && res.ok ? "ok" : "err");
        } else {
          await API.launchMpv(state.activeVideoTrack.id, false);
          U.toast("Đã mở video bằng mpv.", "ok");
        }
      } catch (err) {
        U.toast(err.message, "err");
      }
    });

    document.getElementById("genericModalBackdrop").addEventListener("click", (e) => {
      if (e.target.id === "genericModalBackdrop") e.target.classList.add("hidden");
    });

    // Coalesce rapid back-to-back Stage renders (e.g., queue + track events) into 1 frame to prevent any flash!
    let stageRenderRaf = 0;
    const scheduleStageRender = () => {
      if (state.view !== "stage") return;
      if (stageRenderRaf) return;
      stageRenderRaf = requestAnimationFrame(() => {
        stageRenderRaf = 0;
        if (state.view === "stage") {
          Players.renderStage(document.getElementById("contentArea"), state.engine, getStageQueueActions());
        }
      });
    };

    // Audio Engine Subscriptions
    Audio.subscribe((ev, payload) => {
      if (ev === "track") {
        updatePlayerBarTrack(payload.track);
        renderQueueDrawer();
        persistPlaybackSession(false);
        if (state.view === "stage") {
          scheduleStageRender();
        } else if (["home", "library", "favorites", "collections"].includes(state.view)) {
          renderActiveView();
        }
      } else if (ev === "queue") {
        renderQueueDrawer();
        persistPlaybackSession(false);
        if (state.view === "stage") {
          scheduleStageRender();
        }
      } else if (ev === "playstate") {
        document.getElementById("playPauseIcon").innerHTML = payload.isPlaying ? U.ICONS.pause : U.ICONS.play;
        const miniPlayBtn = document.getElementById("btnMiniPlay");
        if (miniPlayBtn) miniPlayBtn.textContent = payload.isPlaying ? "❚❚" : "▶";
        Players.syncPlayStateVisuals(payload.isPlaying);
        if (!payload.isPlaying && Audio.state.queue.length) {
          persistPlaybackSession(false);
        }
        if (window.AureliaAndroid && window.AureliaAndroid.updateNowPlaying) {
          const cur = Audio.currentTrack();
          try {
            window.AureliaAndroid.updateNowPlaying(
              cur ? cur.title : "HotPlayer",
              cur ? (cur.artist || "Hi-Res Audio") : "Sẵn sàng phát nhạc",
              Boolean(payload.isPlaying)
            );
          } catch {}
        }
        if (window.AureliaAndroid && window.AureliaAndroid.setKeepScreenOn) {
          const keepPref = state.settings ? state.settings.keep_screen_on !== false : true;
          try {
            window.AureliaAndroid.setKeepScreenOn(Boolean(payload.isPlaying && keepPref));
          } catch {}
        }
      } else if (ev === "time") {
        const { currentTime, duration } = payload;
        document.getElementById("timeCurrent").textContent = U.fmtTime(currentTime);
        document.getElementById("timeTotal").textContent = U.fmtTime(duration);
        if (duration > 0) {
          seekSlider.value = Math.round((currentTime / duration) * 1000);
        }
        if (Audio.state.isPlaying && Audio.state.queue.length) {
          const nowMs = Date.now();
          if (nowMs - lastTimeSaveAt >= 5000) {
            lastTimeSaveAt = nowMs;
            persistPlaybackSession(false);
          }
        }
      } else if (ev === "volume") {
        volSlider.value = payload.muted ? 0 : payload.volume;
        document.getElementById("volIcon").innerHTML =
          payload.muted || payload.volume === 0 ? U.ICONS.mute : U.ICONS.volume;
      } else if (ev === "modes") {
        document.getElementById("btnShuffle").classList.toggle("active", payload.shuffle);
        const repBtn = document.getElementById("btnRepeat");
        repBtn.classList.toggle("active", payload.repeat !== "off");
        repBtn.title = `Lặp lại: ${payload.repeat}`;
        persistPlaybackSession(false);
      } else if (ev === "wasapi") {
        syncWasapiUI();
      } else if (ev === "output_error") {
        showOutputError(payload.message || "Lỗi thiết bị đầu ra âm thanh.");
      } else if (ev === "output_ok") {
        hideOutputError();
      } else if (ev === "requestDefaultTrack") {
        API.listMedia({ type: "audio" }).then(({ items }) => {
          if (items.length) playTracks(items, 0);
          else U.toast("Thư viện chưa có nhạc. Hãy nhấn Quét thư mục!", "info");
        });
      }
    });

    // Save active playlist & exact position before app closes or goes to background
    window.addEventListener("pagehide", () => {
      if (Audio.state.queue.length) persistPlaybackSession(true, true);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && Audio.state.queue.length) persistPlaybackSession(true, false);
    });

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
      if (e.code === "Space") {
        e.preventDefault();
        Audio.togglePlay();
      } else if (e.code === "ArrowRight") {
        Audio.seekBy(5);
      } else if (e.code === "ArrowLeft") {
        Audio.seekBy(-5);
      } else if (["Digit1", "Digit2", "Digit3", "Digit4"].includes(e.code)) {
        const modes = { Digit1: "modern", Digit2: "vinyl", Digit3: "reel", Digit4: "cassette" };
        Players.setMode(modes[e.code]);
        if (state.view === "stage") {
          Players.renderStage(document.getElementById("contentArea"), state.engine, getStageQueueActions());
        }
      } else if (e.code === "KeyF") {
        e.preventDefault();
        if (state.view !== "stage") setView("stage");
        toggleUiPref("zenMode");
      } else if (e.code === "KeyL") {
        e.preventDefault();
        if (window.AureliaLyrics) window.AureliaLyrics.open();
      } else if (e.code === "KeyQ" && state.view === "stage") {
        e.preventDefault();
        toggleUiPref("hideQueue");
      }
    });
  }

  function updatePlayerBarTrack(track) {
    if (!track) {
      document.getElementById("pbTitle").textContent = "Chưa chọn bản nhạc";
      document.getElementById("pbArtist").textContent = "Chọn bài từ Thư viện hoặc + Mở file trong danh sách đang phát";
      document.getElementById("pbTechBadge").classList.add("hidden");
      document.getElementById("pbArt").innerHTML = `<div class="art-placeholder">A</div>`;
      document.getElementById("pbFavBtn").innerHTML = U.ICONS.heart;
      return;
    }
    document.getElementById("pbTitle").textContent = track.title;
    document.getElementById("pbArtist").textContent = `${track.artist} · ${track.album}`;
    const miniTrackEl = document.getElementById("miniTrackName");
    if (miniTrackEl) miniTrackEl.textContent = track.title || track.file_name || "HotPlayer";
    const badge = document.getElementById("pbTechBadge");
    badge.textContent = U.fmtQualityBadge(track);
    badge.classList.remove("hidden");

    const art = U.artUrl(track);
    document.getElementById("pbArt").innerHTML = art
      ? `<img src="${art}" alt="${U.esc(track.title)}" />`
      : `<div class="art-placeholder">${U.esc(U.monogram(track.title))}</div>`;
    document.getElementById("pbFavBtn").innerHTML = track.is_favorite ? U.ICONS.heartFill : U.ICONS.heart;
    if (window.AureliaAndroid && window.AureliaAndroid.updateNowPlaying) {
      try {
        window.AureliaAndroid.updateNowPlaying(track.title, track.artist || "AURELIA Hi-Fi", Boolean(Audio.state.isPlaying));
      } catch {}
    }
  }

  let bgSyncTimer = null;
  let lastBgSyncNotifiedAt = 0;

  function startBgSyncWatcher(immediate = false) {
    if (bgSyncTimer) clearInterval(bgSyncTimer);
    const poll = async () => {
      try {
        const res = await API.getLibrarySyncStatus();
        const st = (res && res.sync) || {};
        state.bgSync = st;
        if (!st.running) {
          if (bgSyncTimer) {
            clearInterval(bgSyncTimer);
            bgSyncTimer = null;
          }
          if (st.finished_at && st.finished_at !== lastBgSyncNotifiedAt) {
            lastBgSyncNotifiedAt = st.finished_at;
            await refreshBootstrap();
            if (st.new_tracks_added > 0) {
              U.toast(
                `Đã tự động bổ sung ${st.new_tracks_added} bài mới từ ${st.new_folders_found || 1} thư mục mới trong thư viện.`,
                "ok"
              );
              if (["home", "library", "albums", "artists", "settings"].includes(state.view)) {
                renderActiveView();
              }
            } else if (state.view === "settings") {
              renderActiveView();
            }
          }
        } else if (state.view === "settings") {
          renderSettings(document.getElementById("contentArea"));
        }
      } catch {
        if (bgSyncTimer) {
          clearInterval(bgSyncTimer);
          bgSyncTimer = null;
        }
      }
    };
    if (immediate) poll();
    bgSyncTimer = setInterval(poll, 2200);
  }

  // ---------- Startup ----------
  async function boot() {
    U.hydrateIcons(document);
    Audio.init();
    if (window.AureliaLyrics && typeof window.AureliaLyrics.init === "function") {
      try { window.AureliaLyrics.init(); } catch (e) { console.error(e); }
    }
    initEqualizerUI();
    bindGlobalEvents();

    try {
      await refreshBootstrap();
    } catch (e) {
      console.error("Bootstrap error:", e);
    }

    // Restore persisted user preferences (default volume 50%, default startup player = Reel-to-Reel)
    loadUiPrefs();
    applyUiPrefs();
    Players.setMode("reel");
    if (state.settings.cassette_theme) Players.setCassetteTheme(state.settings.cassette_theme);
    // On Android phones, keep software volume at 100% so physical hardware volume buttons control loudness directly!
    const initVol = window.AureliaAndroid ? 1.0 : (typeof state.settings.volume === "number" ? state.settings.volume : 0.5);
    Audio.setVolume(initVol);
    if (state.settings.vinyl_crackle) Audio.setVinylCrackle(true);

    const savedProfile = state.settings.output_profile || (state.settings.mpv_exclusive ? (state.settings.audio_device || "wasapi_event::auto") : "webaudio");
    if (savedProfile && savedProfile !== "webaudio" && state.engine.mpv_available) {
      try {
        const prof = getOutputProfileObj(savedProfile);
        await Audio.setWasapiExclusive(true, savedProfile, { silent: true, label: prof.short_label || prof.label });
      } catch (e) {
        console.warn("Output restore skipped:", e);
      }
    }
    syncWasapiUI();

    // Restore last-played playlist & always open Reel-to-Reel Player directly on startup!
    const savedSession = loadSavedPlaybackSession();
    if (savedSession && savedSession.queue.length) {
      isRestoringSession = true;
      try {
        const restored = Audio.restoreQueue(
          savedSession.queue,
          savedSession.index,
          savedSession.time,
          { shuffle: savedSession.shuffle, repeat: savedSession.repeat }
        );
        setView("stage");
        if (restored) {
          U.toast(`Đã khôi phục danh sách phát lần trước (${savedSession.queue.length} bài).`, "info");
        }
      } finally {
        isRestoringSession = false;
      }
    } else {
      setView("stage");
    }

    // Gently watch the silent background incremental sync after UI is already live!
    setTimeout(() => startBgSyncWatcher(true), 3500);
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
