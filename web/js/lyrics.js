/* AURELIA Track Info & Lyrics Module (v2.9.1):
   - Renders inside BOTH the permanent split bottom half of the Stage Queue column (#stageTrackInfoMount)
     AND the slide-over drawer (#lyricsDrawerContent) accessible from any page
   - 3 selectable content panels:
     1) Lời bài hát (Lyrics): synced LRC karaoke highlight, click-to-seek, online search by filename or
        custom query (LRCLIB + Lyrics.ovh), inline editor & persistent SQLite save
     2) Metadata: complete Hi-Fi technical specs (Format, Sample Rate, Bit Depth, Bitrate, CUE/NRG, Path)
     3) Tiểu sử ca sĩ (Artist Bio): Wikipedia VI/EN auto-lookup + SQLite cache + custom search + edit/save */

window.AureliaLyrics = (() => {
  const { esc, fmtTime, fmtSampleRate, fmtBytes, toast } = window.AureliaUtils;

  let currentMediaId = null;
  let currentTrack = null;

  // Main section selector: "lyrics" | "metadata" | "artist"
  let activeSection = localStorage.getItem("aurelia_info_section") || "lyrics";
  if (!["lyrics", "metadata", "artist"].includes(activeSection)) activeSection = "lyrics";

  // Lyrics state
  let rawLyrics = "";
  let lyricSource = "none";
  let parsedLines = []; // [{ time: number|null, text: string }]
  let activeLineIdx = -1;
  let lyricSubMode = "view"; // "view" | "search" | "edit"
  let searchQuery = "";
  let searchResults = [];
  let searching = false;
  let searchError = "";
  let fontSizePx = Number(localStorage.getItem("aurelia_lyrics_fs") || "13.5") || 13.5;
  let autoScrollEnabled = localStorage.getItem("aurelia_lyrics_autoscroll") !== "false";
  let lastCurrentTime = 0;
  let lastDuration = 0;
  let lastTimeStampMs = 0;
  let isAudioPlaying = false;
  let userScrollPauseUntil = 0;
  let scrollRafId = null;

  // Artist Bio state
  let bioArtistKey = "";
  let bioQuery = "";
  let bioData = null; // { artist_name, summary, description, thumbnail, wiki_url, source, library_stats }
  let bioLoading = false;
  let bioEditMode = false;
  let bioError = "";

  function isDrawerOpen() {
    const bd = document.getElementById("lyricsDrawerBackdrop");
    return Boolean(bd && !bd.classList.contains("hidden"));
  }

  function isInlineMountVisible() {
    const el = document.getElementById("stageTrackInfoMount");
    return Boolean(el && el.offsetParent !== null);
  }

  function hasSwipeMounts() {
    return Boolean(
      document.getElementById("stageSwipeLyrics") ||
      document.getElementById("stageSwipeArtist") ||
      document.getElementById("stageSwipeMeta")
    );
  }

  function isAnyVisible() {
    return isDrawerOpen() || isInlineMountVisible() || hasSwipeMounts();
  }

  function ensureArtistBioLoaded() {
    const tr = currentTrack || (window.AureliaAudio && window.AureliaAudio.currentTrack && window.AureliaAudio.currentTrack());
    if (tr && !currentTrack) currentTrack = tr;
    const artist = (tr && tr.artist) ? String(tr.artist).trim() : "";
    if (artist && (!bioData || bioArtistKey !== artist.toLowerCase()) && !bioLoading) {
      loadArtistBio(artist, false);
    }
  }

  function cleanFilenameForSearch(track) {
    if (!track) return "";
    let s = track.title || track.file_name || "";
    s = s.replace(/\.[a-z0-9]{2,5}$/i, "");
    s = s.replace(/^\d{1,3}[\s._-]+/, "");
    s = s.replace(/\([^)]*(24[- ]?bit|16[- ]?bit|khz|flac|wav|dsd|remaster|live|official|hd|hq|audio)[^)]*\)/gi, "");
    s = s.replace(/\[[^\]]*\]/g, "");
    s = s.replace(/_/g, " ").replace(/\s+/g, " ").trim();
    const artist = (track.artist || "").trim();
    if (artist && !/^(unknown artist|cd audio artist|local library|various artists)$/i.test(artist)) {
      if (!s.toLowerCase().includes(artist.toLowerCase())) {
        return `${s} ${artist}`.trim();
      }
    }
    return s;
  }

  function parseLrc(text) {
    const src = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!src.trim()) return [];
    const lines = [];
    const tagRe = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;
    let hasTimed = false;

    for (const rawLine of src.split("\n")) {
      const matches = [...rawLine.matchAll(tagRe)];
      const cleanTxt = rawLine.replace(tagRe, "").trim();
      if (matches.length) {
        hasTimed = true;
        for (const m of matches) {
          const mins = parseInt(m[1], 10) || 0;
          const secs = parseInt(m[2], 10) || 0;
          const fracStr = (m[3] || "0").padEnd(3, "0").slice(0, 3);
          const frac = parseInt(fracStr, 10) / 1000;
          lines.push({ time: mins * 60 + secs + frac, text: cleanTxt || "♪" });
        }
      } else {
        if (/^\[(ti|ar|al|by|offset|re|ve):/i.test(rawLine.trim())) continue;
        lines.push({ time: null, text: rawLine.trim() });
      }
    }

    if (hasTimed) {
      return lines.filter((l) => l.time !== null).sort((a, b) => a.time - b.time);
    }
    return lines;
  }

  function updateButtonIndicator() {
    const btn = document.getElementById("btnLyricsToggle");
    if (!btn) return;
    btn.classList.toggle("has-lyrics", Boolean(rawLyrics.trim()));
  }

  async function loadArtistBio(artistName, forceRefresh = false) {
    const target = String(artistName || "").trim();
    bioQuery = target;
    bioEditMode = false;
    bioError = "";
    if (!target) {
      bioArtistKey = "";
      bioData = null;
      bioLoading = false;
      renderAll();
      return;
    }
    const key = target.toLowerCase();
    if (!forceRefresh && bioArtistKey === key && bioData) {
      renderAll();
      return;
    }
    bioArtistKey = key;
    bioLoading = true;
    renderAll();

    try {
      const res = await window.AureliaAPI.getArtistBio(target, forceRefresh);
      if (bioArtistKey !== key) return;
      bioData = res || null;
      bioLoading = false;
    } catch (err) {
      if (bioArtistKey !== key) return;
      bioLoading = false;
      bioError = err.message || "Không thể tải tiểu sử ca sĩ.";
    }
    renderAll();
  }

  async function loadForTrack(track) {
    currentTrack = track || null;
    currentMediaId = track ? track.id : null;
    rawLyrics = "";
    lyricSource = "none";
    parsedLines = [];
    activeLineIdx = -1;
    lastCurrentTime = 0;
    lastDuration = Number(track && track.duration) || 0;
    lastTimeStampMs = performance.now();
    userScrollPauseUntil = 0;
    lyricSubMode = "view";
    searchResults = [];
    searchError = "";
    searchQuery = cleanFilenameForSearch(track);

    const nextArtist = (track && track.artist) ? String(track.artist).trim() : "";
    if (nextArtist.toLowerCase() !== bioArtistKey) {
      bioData = null;
      bioArtistKey = "";
      bioQuery = nextArtist;
      bioEditMode = false;
      bioError = "";
    }

    updateButtonIndicator();
    if (isAnyVisible()) renderAll();

    if (track && track.id) {
      try {
        const res = await window.AureliaAPI.getLyrics(track.id);
        if (currentMediaId !== track.id) return;
        rawLyrics = (res && res.lyrics) || "";
        lyricSource = (res && res.source) || "none";
        parsedLines = parseLrc(rawLyrics);
        updateButtonIndicator();
      } catch {
        rawLyrics = "";
        parsedLines = [];
      }
    }

    if (isAnyVisible()) {
      isAudioPlaying = Boolean(window.AureliaAudio && window.AureliaAudio.state && window.AureliaAudio.state.isPlaying);
      renderAll();
      if (parsedLines.length) {
        const timing = window.AureliaAudio && window.AureliaAudio.getTiming ? window.AureliaAudio.getTiming() : null;
        if (timing) {
          lastCurrentTime = Math.max(0, Number(timing.currentTime) || 0);
          if (timing.duration > 0) lastDuration = Number(timing.duration);
          lastTimeStampMs = performance.now();
        }
        scrollToCurrentNow(false);
      }
      const swipePage = (window.AureliaPlayers && window.AureliaPlayers.getSwipePage) ? window.AureliaPlayers.getSwipePage() : 0;
      if ((activeSection === "artist" || swipePage === 2) && nextArtist && !bioData && !bioLoading) {
        loadArtistBio(nextArtist, false);
      }
    }
  }

  function getEffectivePlayTime() {
    if (!isAudioPlaying) return lastCurrentTime;
    const dt = Math.max(0, Math.min(1.5, (performance.now() - lastTimeStampMs) / 1000));
    const rate = (window.AureliaAudio && window.AureliaAudio.state && window.AureliaAudio.state.playbackRate) || 1.0;
    const t = lastCurrentTime + dt * rate;
    const dur = lastDuration || (currentTrack && Number(currentTrack.duration)) || 0;
    return dur > 0 ? Math.min(dur, t) : t;
  }

  function computePlainProgress(curTime, dur) {
    if (!dur || dur <= 0) return 0;
    // Small 4% intro lead-in and 5% outro buffer so lyrics glide naturally with vocals
    const raw = curTime / dur;
    return Math.max(0, Math.min(1, (raw - 0.04) / 0.91));
  }

  function applyHighlightToAllContainers(idx, isTimed) {
    document.querySelectorAll(".lyrics-view-body").forEach((listEl) => {
      listEl.querySelectorAll(".lyric-line").forEach((el) => {
        const i = Number(el.dataset.lidx);
        el.classList.toggle("active", i === idx);
        el.classList.toggle("past", idx >= 0 && i < idx);
      });
    });
  }

  function scrollLyricsContainers(smooth = true, force = false) {
    if (!autoScrollEnabled && !force) return;
    if (!force && Date.now() < userScrollPauseUntil) return;
    if (lyricSubMode !== "view" || !parsedLines.length) return;

    const isTimed = parsedLines[0].time !== null;
    const curTime = getEffectivePlayTime();
    const dur = lastDuration || (currentTrack && Number(currentTrack.duration)) || 0;
    const plainProg = !isTimed ? computePlainProgress(curTime, dur) : 0;

    document.querySelectorAll(".lyrics-view-body").forEach((listEl) => {
      if (listEl.offsetParent === null) return;
      const scrollBox = listEl.closest(".info-scroll-body");
      if (!scrollBox) return;
      const maxScroll = Math.max(0, scrollBox.scrollHeight - scrollBox.clientHeight);
      if (maxScroll <= 2) return;

      if (isTimed) {
        if (activeLineIdx < 0) return;
        const activeEl = listEl.querySelector(`.lyric-line[data-lidx="${activeLineIdx}"]`);
        if (!activeEl) return;
        const boxRect = scrollBox.getBoundingClientRect();
        const elRect = activeEl.getBoundingClientRect();
        const relTop = elRect.top - boxRect.top + scrollBox.scrollTop;
        const targetTop = Math.max(0, Math.min(maxScroll, relTop - scrollBox.clientHeight * 0.4 + elRect.height * 0.5));
        if (Math.abs(scrollBox.scrollTop - targetTop) > 2) {
          scrollBox.scrollTo({ top: targetTop, behavior: smooth ? "smooth" : "auto" });
        }
      } else {
        // Plain-text lyrics: continuous gentle proportional glide matching playback progress!
        const targetTop = plainProg * maxScroll;
        if (!smooth || Math.abs(scrollBox.scrollTop - targetTop) > 65) {
          scrollBox.scrollTo({ top: targetTop, behavior: smooth ? "smooth" : "auto" });
        } else {
          // Ultra-smooth frame interpolation (zero jitter!)
          scrollBox.scrollTop += (targetTop - scrollBox.scrollTop) * 0.16;
        }
      }
    });
  }

  function ensureAutoScrollLoop() {
    if (scrollRafId !== null) return;
    const tick = () => {
      scrollRafId = null;
      const hasDedicatedLyrics = Boolean(document.getElementById("stageSwipeLyrics"));
      const lyricsModeVisible =
        isAnyVisible() &&
        (hasDedicatedLyrics || activeSection === "lyrics") &&
        lyricSubMode === "view" &&
        parsedLines.length > 0;

      if (!isAudioPlaying || !autoScrollEnabled || !lyricsModeVisible) {
        return;
      }

      const isTimed = parsedLines[0].time !== null;
      if (!isTimed) {
        const curTime = getEffectivePlayTime();
        const dur = lastDuration || (currentTrack && Number(currentTrack.duration)) || 0;
        if (dur > 0) {
          const prog = computePlainProgress(curTime, dur);
          const nonEmptyIndices = [];
          for (let i = 0; i < parsedLines.length; i++) {
            if (parsedLines[i].text && parsedLines[i].text.trim()) nonEmptyIndices.push(i);
          }
          const estIdx = nonEmptyIndices.length
            ? nonEmptyIndices[Math.min(nonEmptyIndices.length - 1, Math.floor(prog * nonEmptyIndices.length))]
            : -1;
          if (estIdx !== activeLineIdx) {
            activeLineIdx = estIdx;
            applyHighlightToAllContainers(estIdx, false);
          }
          scrollLyricsContainers(true, false);
        }
        scrollRafId = requestAnimationFrame(tick);
      }
    };
    scrollRafId = requestAnimationFrame(tick);
  }

  function syncTime(currentTime, duration = 0) {
    lastCurrentTime = Math.max(0, Number(currentTime) || 0);
    if (duration && Number(duration) > 0) {
      lastDuration = Number(duration);
    } else if (!lastDuration && currentTrack && Number(currentTrack.duration) > 0) {
      lastDuration = Number(currentTrack.duration);
    }
    lastTimeStampMs = performance.now();

    const hasDedicatedLyrics = Boolean(document.getElementById("stageSwipeLyrics"));
    if (!isAnyVisible() || (!hasDedicatedLyrics && activeSection !== "lyrics") || lyricSubMode !== "view" || !parsedLines.length) return;

    const isTimed = parsedLines[0].time !== null;
    if (isTimed) {
      let idx = -1;
      for (let i = 0; i < parsedLines.length; i++) {
        if (parsedLines[i].time <= lastCurrentTime + 0.15) idx = i;
        else break;
      }
      if (idx !== activeLineIdx) {
        activeLineIdx = idx;
        applyHighlightToAllContainers(idx, true);
        scrollLyricsContainers(true, false);
      }
    } else {
      const dur = lastDuration || (currentTrack && Number(currentTrack.duration)) || 0;
      if (dur > 0) {
        const prog = computePlainProgress(lastCurrentTime, dur);
        const nonEmptyIndices = [];
        for (let i = 0; i < parsedLines.length; i++) {
          if (parsedLines[i].text && parsedLines[i].text.trim()) nonEmptyIndices.push(i);
        }
        const estIdx = nonEmptyIndices.length
          ? nonEmptyIndices[Math.min(nonEmptyIndices.length - 1, Math.floor(prog * nonEmptyIndices.length))]
          : -1;
        if (estIdx !== activeLineIdx) {
          activeLineIdx = estIdx;
          applyHighlightToAllContainers(estIdx, false);
        }
        if (isAudioPlaying && autoScrollEnabled) {
          if (scrollRafId === null) {
            scrollLyricsContainers(true, false);
            ensureAutoScrollLoop();
          }
        } else {
          scrollLyricsContainers(true, false);
        }
      }
    }
  }

  function scrollToCurrentNow(smooth = true) {
    userScrollPauseUntil = 0;
    const dur = lastDuration || (currentTrack && Number(currentTrack.duration)) || 0;
    syncTime(getEffectivePlayTime(), dur);
    requestAnimationFrame(() => scrollLyricsContainers(smooth, true));
    if (isAudioPlaying && autoScrollEnabled && parsedLines.length && parsedLines[0].time === null) {
      ensureAutoScrollLoop();
    }
  }

  function setSection(sec) {
    if (!["lyrics", "metadata", "artist"].includes(sec)) return;
    activeSection = sec;
    try {
      localStorage.setItem("aurelia_info_section", sec);
    } catch {}
    renderAll();
    if (sec === "lyrics") {
      scrollToCurrentNow(false);
    } else if (sec === "artist" && currentTrack && currentTrack.artist) {
      if (!bioData || bioArtistKey !== String(currentTrack.artist).trim().toLowerCase()) {
        loadArtistBio(currentTrack.artist, false);
      }
    }
  }

  function open(section = null) {
    if (section) activeSection = section;
    const tr = window.AureliaAudio.currentTrack();
    if (tr && tr.id !== currentMediaId) {
      loadForTrack(tr);
    } else if (tr && !currentTrack) {
      currentTrack = tr;
    }

    // 1. Desktop split panel is actually visible on screen -> focus it directly!
    if (isInlineMountVisible()) {
      const inlineMount = document.getElementById("stageTrackInfoMount");
      renderAll();
      if (inlineMount) {
        inlineMount.classList.add("info-flash");
        setTimeout(() => inlineMount.classList.remove("info-flash"), 600);
      }
      if (activeSection === "artist") ensureArtistBioLoaded();
      return;
    }

    // 2. Mobile / Zen Stage swipe carousel is mounted -> jump straight to the matching full-screen swipe page!
    if (hasSwipeMounts() && window.AureliaPlayers && window.AureliaPlayers.setSwipePage) {
      const pageMap = { lyrics: 1, artist: 2, metadata: 3 };
      const targetPage = pageMap[activeSection] || 1;
      window.AureliaPlayers.setSwipePage(targetPage, 1);
      renderAll();
      if (targetPage === 2) ensureArtistBioLoaded();
      return;
    }

    // 3. Any other view (Library / Albums / Home) -> open slide-over drawer!
    const bd = document.getElementById("lyricsDrawerBackdrop");
    if (!bd) return;
    bd.classList.remove("hidden");
    renderAll();
    if (activeSection === "lyrics") scrollToCurrentNow(false);
    if (activeSection === "artist") ensureArtistBioLoaded();
  }

  function close() {
    const bd = document.getElementById("lyricsDrawerBackdrop");
    if (bd) bd.classList.add("hidden");
  }

  function toggle() {
    if (!isInlineMountVisible() && hasSwipeMounts() && window.AureliaPlayers && window.AureliaPlayers.getSwipePage) {
      const curPage = window.AureliaPlayers.getSwipePage();
      if (curPage === 1) {
        window.AureliaPlayers.setSwipePage(0, -1);
      } else {
        open("lyrics");
      }
      return;
    }
    if (isDrawerOpen()) close();
    else open("lyrics");
  }

  async function doOnlineSearch(queryText) {
    const q = String(queryText || "").trim();
    if (!q) {
      toast("Vui lòng nhập tên bài hát hoặc tên file để tìm lời.", "info");
      return;
    }
    searchQuery = q;
    searching = true;
    searchError = "";
    searchResults = [];
    renderAll();

    try {
      const res = await window.AureliaAPI.searchLyrics({ q });
      searchResults = (res && res.results) || [];
      if (!searchResults.length) {
        searchError = `Không tìm thấy lời bài hát cho "${q}". Hãy thử rút gọn tên bài hát hoặc chuyển sang tab Sửa để tự nhập.`;
      }
    } catch (err) {
      searchError = err.message || "Không thể kết nối tìm lời bài hát (kiểm tra kết nối mạng).";
    } finally {
      searching = false;
      renderAll();
    }
  }

  async function saveLyricsText(text, source = "user", embed = true) {
    if (!currentTrack || !currentTrack.id) {
      toast("Chưa có bản nhạc đang phát để lưu lời.", "info");
      return false;
    }
    try {
      const res = await window.AureliaAPI.saveLyrics(currentTrack.id, text, source, embed);
      rawLyrics = (res && res.lyrics !== undefined) ? res.lyrics : text;
      lyricSource = (res && res.source) || source;
      parsedLines = parseLrc(rawLyrics);
      activeLineIdx = -1;
      lyricSubMode = "view";
      updateButtonIndicator();
      if (text && text.trim()) {
        if (res && res.embedded) toast("Đã lưu lời bài hát & nhúng trực tiếp vào metadata file nhạc!", "ok");
        else if (res && res.embed_error) toast(`Đã lưu lời vào thư viện (không nhúng được file: ${res.embed_error}).`, "info");
        else toast("Đã lưu lời bài hát vào thư viện!", "ok");
      } else {
        toast("Đã xóa lời bài hát.", "info");
      }
      renderAll();
      return true;
    } catch (err) {
      toast(err.message || "Không thể lưu lời bài hát.", "err");
      return false;
    }
  }

  function buildLyricsHtml() {
    if (!currentTrack) {
      return `<div class="info-empty-state">
        <div class="info-empty-ico">♪</div>
        <p>Chọn một bài hát để xem hoặc tìm lời bài hát.</p>
      </div>`;
    }

    const srcBadge =
      lyricSource && lyricSource !== "none"
        ? `<span class="info-mini-badge">${esc(
            lyricSource.startsWith("file:") ? lyricSource.slice(5) : lyricSource === "user" ? "Đã lưu" : lyricSource
          )}</span>`
        : "";

    const actionBar = `
      <div class="info-subbar">
        <div class="info-subbar-left">
          <button class="info-chip-btn ${lyricSubMode === "view" ? "active" : ""}" data-lsub="view">Xem</button>
          <button class="info-chip-btn ${lyricSubMode === "search" ? "active" : ""}" data-lsub="search">🔍 Tìm lời</button>
          <button class="info-chip-btn ${lyricSubMode === "edit" ? "active" : ""}" data-lsub="edit">✎ Sửa</button>
        </div>
        <div class="info-subbar-right">
          ${srcBadge}
          ${
            lyricSubMode === "view"
              ? `<button class="info-chip-btn ${autoScrollEnabled ? "active" : ""}" data-lauto-scroll title="Tự động cuộn lời bài hát theo nhạc đang phát">${autoScrollEnabled ? "⬇ Tự cuộn" : "Tự cuộn"}</button>
                 <button class="info-chip-btn" data-lfs="-1" title="Giảm cỡ chữ">A-</button>
                 <button class="info-chip-btn" data-lfs="1" title="Tăng cỡ chữ">A+</button>`
              : ""
          }
        </div>
      </div>
    `;

    let bodyHtml = "";
    if (lyricSubMode === "view") {
      if (!parsedLines.length) {
        bodyHtml = `
          <div class="info-empty-state">
            <p>Chưa có lời cho <strong>${esc(currentTrack.title)}</strong>.</p>
            <div class="info-empty-actions">
              <button class="btn btn-primary" data-lquick="search" style="height:28px;font-size:11.5px;padding:0 11px;">🔍 Tìm theo tên file</button>
              <button class="btn btn-subtle" data-lquick="edit" style="height:28px;font-size:11.5px;padding:0 11px;">✎ Nhập / Dán lời</button>
            </div>
          </div>
        `;
      } else {
        const isTimed = parsedLines[0].time !== null;
        bodyHtml = `
          <div class="lyrics-view-body ${isTimed ? "mode-lrc" : "mode-plain"}" style="font-size:${fontSizePx}px;">
            ${parsedLines
              .map(
                (ln, i) => `
                  <div class="lyric-line ${isTimed ? "is-timed" : "is-plain"} ${i === activeLineIdx ? "active" : ""} ${
                    activeLineIdx >= 0 && i < activeLineIdx ? "past" : ""
                  }" data-lidx="${i}" ${ln.time !== null ? `data-ltime="${ln.time.toFixed(2)}" title="Nhấn để tua đến ${fmtTime(ln.time)}"` : ""}>
                    ${ln.text ? esc(ln.text) : "&nbsp;"}
                  </div>`
              )
              .join("")}
          </div>
        `;
      }
    } else if (lyricSubMode === "search") {
      const resultsHtml = searching
        ? `<div class="info-empty-state"><p>Đang tìm lời bài hát trực tuyến...</p></div>`
        : searchResults.length
        ? `<div class="lyrics-results-list">
            ${searchResults
              .map(
                (r, idx) => `
                  <div class="lyrics-res-card">
                    <div class="lyrics-res-head">
                      <div style="min-width:0;">
                        <div class="lyrics-res-title">${esc(r.title || searchQuery)}</div>
                        <div class="muted" style="font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                          ${esc(r.artist || "—")}${r.album ? ` · ${esc(r.album)}` : ""}${r.duration ? ` · ${fmtTime(r.duration)}` : ""}
                        </div>
                      </div>
                      <span class="badge ${r.has_synced ? "hires" : ""}" style="font-size:9.5px;flex-shrink:0;">${r.has_synced ? "LRC" : "TXT"}</span>
                    </div>
                    <pre class="lyrics-res-preview">${esc((r.lyrics || "").split("\n").slice(0, 3).join("\n"))}</pre>
                    <div style="display:flex;gap:6px;margin-top:6px;">
                      <button class="btn btn-primary" data-lapply="${idx}" style="height:26px;font-size:11px;padding:0 10px;">✓ Áp dụng &amp; Lưu</button>
                      <button class="btn btn-subtle" data-lpreviewedit="${idx}" style="height:26px;font-size:11px;padding:0 9px;">Mở sửa</button>
                    </div>
                  </div>`
              )
              .join("")}
           </div>`
        : searchError
        ? `<div class="info-empty-state"><p style="color:var(--accent);">${esc(searchError)}</p></div>`
        : `<div class="info-empty-state"><p>Nhập tên bài hát hoặc dùng tên file để tìm lời có timecode LRC.</p></div>`;

      bodyHtml = `
        <div class="info-search-pane">
          <div class="info-search-row">
            <input type="text" class="input-field info-search-input" data-lsearch-input value="${esc(searchQuery)}" placeholder="Tên bài hát, ca sĩ..." />
            <button class="btn btn-primary" data-lsearch-go style="height:30px;font-size:11.5px;padding:0 10px;flex-shrink:0;">Tìm</button>
          </div>
          <div class="info-search-hints">
            <button class="info-chip-btn" data-luse-file>Tên file</button>
            <button class="info-chip-btn" data-luse-title>Tên bài + Ca sĩ</button>
          </div>
          ${resultsHtml}
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="info-edit-pane">
          <textarea class="lyrics-textarea" data-ledit-area placeholder="Dán lời bài hát thường hoặc định dạng LRC:&#10;[00:12.50] Dòng 1...&#10;[00:18.00] Dòng 2...">${esc(rawLyrics)}</textarea>
          <div class="info-edit-foot">
            <button class="btn btn-primary" data-lsave style="height:28px;font-size:11.5px;padding:0 12px;">💾 Lưu lời</button>
            <button class="btn btn-subtle" data-lsub="view" style="height:28px;font-size:11.5px;padding:0 10px;">Hủy</button>
            ${rawLyrics ? `<button class="btn btn-danger" data-lclear style="height:28px;font-size:11px;padding:0 9px;margin-left:auto;">Xóa</button>` : ""}
          </div>
        </div>
      `;
    }

    return `${actionBar}<div class="info-scroll-body">${bodyHtml}</div>`;
  }

  function buildMetadataHtml() {
    if (!currentTrack) {
      return `<div class="info-empty-state">
        <div class="info-empty-ico">ⓘ</div>
        <p>Chọn một bài hát để xem thông số kỹ thuật Hi-Fi &amp; Metadata.</p>
      </div>`;
    }
    const t = currentTrack;
    const isCue = Number(t.cue_end || 0) > Number(t.cue_start || 0);
    const isNrg = String(t.format || "").toUpperCase().includes("NRG");
    const srcMap = {
      local: "Ổ đĩa cục bộ (Local)",
      gdrive: "Google Drive Cloud",
      gdrive_local: "Google Drive Đồng bộ",
      onedrive: "OneDrive Cloud",
      onedrive_local: "OneDrive Đồng bộ",
    };
    const qualityTag = t.is_dsd ? "DSD DIRECT" : t.is_hires ? "HI-RES AUDIO" : isNrg ? "NERO CD MASTER" : (t.format || "AUDIO");
    const rows = [
      ["Tên bài hát", t.title || "—"],
      ["Ca sĩ / Nghệ sĩ", t.artist || "Unknown Artist"],
      ["Album", t.album || "—"],
      ["Thể loại / Năm", [t.genre || "—", t.year || ""].filter(Boolean).join(" · ")],
      ["Định dạng", `${t.format || "AUDIO"}${t.track_number ? ` · Track #${t.track_number}` : ""}`],
      ["Tần số lấy mẫu", fmtSampleRate(t.sample_rate, t.is_dsd)],
      ["Độ sâu bit", t.bit_depth ? `${t.bit_depth}-bit` : t.is_dsd ? "1-bit DSD" : "—"],
      ["Bitrate", t.bitrate ? `${t.bitrate} kbps` : "—"],
      ["Số kênh", t.channels ? (t.channels === 2 ? "2 kênh (Stereo)" : `${t.channels} kênh`) : "—"],
      ["Thời lượng", fmtTime(t.duration)],
      ["Dung lượng", fmtBytes(t.file_size)],
      ["Nguồn phát", isNrg ? "Ảnh đĩa CD (.NRG trực tiếp)" : isCue ? "Tách bài từ .CUE Sheet" : (srcMap[t.source] || t.source || "Local")],
    ];
    if (isCue) {
      rows.push(["Phân đoạn CUE", `${fmtTime(t.cue_start)} → ${fmtTime(t.cue_end)}`]);
    }
    if (Number(t.byte_end || 0) > Number(t.byte_start || 0)) {
      rows.push(["Vùng dữ liệu PCM", `${fmtBytes(t.byte_start)} → ${fmtBytes(t.byte_end)}`]);
    }
    const displayPath = t.container_path || t.file_path || "";

    return `
      <div class="info-scroll-body meta-scroll-body">
        <div class="meta-hero-strip">
          <span class="badge ${t.is_dsd ? "dsd" : t.is_hires ? "hires" : ""}">${esc(qualityTag)}</span>
          <span class="muted" style="font-size:11px;font-family:var(--font-mono);">${esc(fmtSampleRate(t.sample_rate, t.is_dsd))}${t.bit_depth ? ` / ${t.bit_depth}b` : ""}</span>
        </div>
        <div class="meta-kv-grid">
          ${rows
            .map(
              ([k, v]) => `
                <div class="meta-kv-row">
                  <span class="meta-k">${esc(k)}</span>
                  <span class="meta-v">${esc(v)}</span>
                </div>`
            )
            .join("")}
        </div>
        ${
          displayPath
            ? `<div class="meta-path-box">
                <div class="meta-path-head">
                  <span class="meta-k">Đường dẫn tệp</span>
                  <button class="info-chip-btn" data-copy-path="${esc(displayPath)}">Copy</button>
                </div>
                <div class="meta-path-val">${esc(displayPath)}</div>
              </div>`
            : ""
        }
      </div>
    `;
  }

  function buildArtistBioHtml() {
    const defaultArtist = (currentTrack && currentTrack.artist) ? String(currentTrack.artist).trim() : "";
    const shownArtist = (bioData && bioData.artist_name) || bioQuery || defaultArtist;

    const topBar = `
      <div class="info-subbar">
        <div class="info-subbar-left" style="flex:1;min-width:0;">
          <input type="text" class="input-field info-mini-search" data-bio-input value="${esc(bioQuery || defaultArtist)}" placeholder="Tìm tiểu sử ca sĩ..." />
          <button class="info-chip-btn active" data-bio-go title="Tìm tiểu sử ca sĩ">Tìm</button>
        </div>
        <div class="info-subbar-right">
          <button class="info-chip-btn" data-bio-paste title="Dán ảnh ca sĩ từ Clipboard (Ctrl+V)">📋 Dán ảnh</button>
          <label class="info-chip-btn" style="cursor:pointer;" title="Chọn ảnh ca sĩ từ máy">🖼<input type="file" accept="image/*" data-bio-img-file style="display:none;" /></label>
          <button class="info-chip-btn" data-bio-refresh title="Tải lại từ MusicBrainz / Wikidata / Wikipedia / TheAudioDB / Commons">↻</button>
          <button class="info-chip-btn ${bioEditMode ? "active" : ""}" data-bio-edit title="Sửa / Tự ghi hồ sơ">✎</button>
        </div>
      </div>
    `;

    let bodyHtml = "";
    if (bioEditMode) {
      const genresVal = Array.isArray(bioData && bioData.genres) ? bioData.genres.join(", ") : ((bioData && bioData.genres) || "");
      const awardsVal = Array.isArray(bioData && bioData.awards) ? bioData.awards.join(", ") : ((bioData && bioData.awards) || "");
      bodyHtml = `
        <div class="info-edit-pane">
          <input type="text" class="input-field" data-bio-desc-input value="${esc((bioData && bioData.description) || "")}" placeholder="Mô tả ngắn (VD: Ca sĩ nhạc trữ tình Việt Nam)..." style="height:28px;font-size:11.5px;" />
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
            <input type="text" class="input-field" data-bio-realname value="${esc((bioData && bioData.real_name) || "")}" placeholder="Tên thật..." style="height:28px;font-size:11.5px;" />
            <input type="text" class="input-field" data-bio-birthdate value="${esc((bioData && bioData.birth_date) || "")}" placeholder="Ngày sinh (YYYY-MM-DD)..." style="height:28px;font-size:11.5px;" />
            <input type="text" class="input-field" data-bio-birthplace value="${esc((bioData && bioData.birth_place) || "")}" placeholder="Quê quán..." style="height:28px;font-size:11.5px;" />
            <input type="text" class="input-field" data-bio-nationality value="${esc((bioData && bioData.nationality) || "")}" placeholder="Quốc tịch..." style="height:28px;font-size:11.5px;" />
          </div>
          <input type="text" class="input-field" data-bio-genres value="${esc(genresVal)}" placeholder="Thể loại (phân cách bằng dấu phẩy)..." style="height:28px;font-size:11.5px;" />
          <input type="text" class="input-field" data-bio-awards value="${esc(awardsVal)}" placeholder="Giải thưởng (phân cách bằng dấu phẩy)..." style="height:28px;font-size:11.5px;" />
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
            <input type="text" class="input-field" data-bio-thumb value="${esc((bioData && bioData.thumbnail) || "")}" placeholder="URL ảnh chân dung..." style="height:28px;font-size:11px;" />
            <input type="text" class="input-field" data-bio-backdrop value="${esc((bioData && bioData.backdrop) || "")}" placeholder="URL ảnh nền HD..." style="height:28px;font-size:11px;" />
          </div>
          <textarea class="lyrics-textarea" data-bio-area placeholder="Nhập hoặc dán tiểu sử của ca sĩ ${esc(shownArtist)}...">${esc((bioData && bioData.summary) || "")}</textarea>
          <div class="info-edit-foot">
            <button class="btn btn-primary" data-bio-save style="height:28px;font-size:11.5px;padding:0 12px;">💾 Lưu hồ sơ ca sĩ</button>
            <button class="btn btn-subtle" data-bio-cancel style="height:28px;font-size:11.5px;padding:0 10px;">Hủy</button>
          </div>
        </div>
      `;
    } else if (bioLoading) {
      bodyHtml = `<div class="info-empty-state"><p>Đang tra cứu hồ sơ <strong>${esc(shownArtist)}</strong> từ MusicBrainz, Wikidata, Wikipedia VI, TheAudioDB &amp; Wikimedia Commons...</p></div>`;
    } else if (bioError) {
      bodyHtml = `<div class="info-empty-state"><p style="color:var(--accent);">${esc(bioError)}</p></div>`;
    } else if (!shownArtist) {
      bodyHtml = `<div class="info-empty-state"><div class="info-empty-ico">👤</div><p>Phát một bản nhạc hoặc nhập tên ca sĩ ở trên để xem hồ sơ.</p></div>`;
    } else if (!bioData || (!(bioData.summary || "").trim() && !(Array.isArray(bioData.images) && bioData.images.length))) {
      const st = (bioData && bioData.library_stats) || {};
      bodyHtml = `
        <div class="info-empty-state">
          <p>Chưa tìm thấy hồ sơ cho <strong>${esc(shownArtist)}</strong>.</p>
          ${st.track_count ? `<p class="muted" style="font-size:11.5px;">Trong thư viện: ${st.album_count || 0} album · ${st.track_count} bài hát</p>` : ""}
          <div class="info-empty-actions">
            <button class="btn btn-primary" data-bio-refresh style="height:28px;font-size:11.5px;padding:0 11px;">🔍 Tra đa nguồn</button>
            <button class="btn btn-subtle" data-bio-edit style="height:28px;font-size:11.5px;padding:0 11px;">✎ Tự nhập hồ sơ</button>
          </div>
        </div>
      `;
    } else {
      const st = bioData.library_stats || {};
      const srcArr = Array.isArray(bioData.sources) && bioData.sources.length
        ? bioData.sources
        : (bioData.source ? [bioData.source] : []);
      const srcBadges = srcArr.slice(0, 5).map((s) => `<span class="info-mini-badge">${esc(s === "user" ? "Đã lưu" : s)}</span>`).join("");

      const facts = [];
      if (bioData.real_name) facts.push(["Tên thật", bioData.real_name]);
      if (bioData.birth_date) facts.push(["Ngày sinh", bioData.birth_date]);
      if (bioData.birth_place) facts.push(["Quê quán", bioData.birth_place]);
      if (bioData.nationality) facts.push(["Quốc tịch", bioData.nationality]);
      if (bioData.career_start) facts.push(["Bắt đầu", bioData.career_start]);
      if (Array.isArray(bioData.genres) && bioData.genres.length) facts.push(["Thể loại", bioData.genres.join(", ")]);
      if (Array.isArray(bioData.awards) && bioData.awards.length) facts.push(["Giải thưởng", bioData.awards.join(", ")]);
      const factsHtml = facts.length
        ? `<div class="artist-facts-grid">${facts.map(([k, v]) => `<div class="artist-fact-item"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>`
        : "";

      const imgs = Array.isArray(bioData.images) ? bioData.images.filter((x) => x && x.url) : [];
      const galleryHtml = imgs.length > 1
        ? `
          <div class="artist-gallery-wrap">
            <div class="artist-gallery-head">🖼 Bộ sưu tập ảnh (${imgs.length}) · <span class="muted">nhấn để chọn ảnh đại diện / nền</span></div>
            <div class="artist-gallery-grid">
              ${imgs.slice(0, 8).map((im, idx) => {
                const isSelected = im.url === bioData.thumbnail || im.url === bioData.backdrop;
                const kindLbl = im.kind === "backdrop" ? "Nền HD" : im.kind === "performance" ? "Biểu diễn" : "Chân dung";
                return `
                  <button class="artist-gallery-item ${isSelected ? "active" : ""}" data-bio-pick-img="${idx}" title="${esc(`${kindLbl} · ${im.source || ""} ${im.license ? `(${im.license})` : ""}`)}">
                    <img src="${esc(im.url)}" alt="${esc(kindLbl)}" loading="lazy" />
                    <span class="artist-gallery-tag">${esc(kindLbl)}</span>
                  </button>
                `;
              }).join("")}
            </div>
          </div>
        `
        : "";

      const linksObj = bioData.links || {};
      const linkDefs = [
        ["official", "Website"],
        ["youtube", "YouTube"],
        ["musicbrainz", "MusicBrainz"],
        ["wikidata", "Wikidata"],
        ["wikipedia", "Wikipedia"],
        ["discogs", "Discogs"],
        ["allmusic", "AllMusic"],
      ];
      const linksHtml = linkDefs
        .filter(([k]) => linksObj[k])
        .map(([k, lbl]) => `<a href="${esc(linksObj[k])}" target="_blank" rel="noopener" class="artist-wiki-link">${esc(lbl)} ↗</a>`)
        .join("");

      const backdropStyle = bioData.backdrop
        ? `style="background-image:linear-gradient(180deg, rgba(16,18,24,0.42), rgba(16,18,24,0.92)), url('${esc(bioData.backdrop)}');background-size:cover;background-position:center;"`
        : "";

      const updatedStr = bioData.updated_at
        ? new Date((Number(bioData.updated_at) > 1e12 ? Number(bioData.updated_at) : Number(bioData.updated_at) * 1000)).toLocaleDateString("vi-VN")
        : "";

      bodyHtml = `
        <div class="artist-bio-card">
          <div class="artist-bio-head" ${backdropStyle}>
            ${
              bioData.thumbnail
                ? `<img class="artist-bio-avatar" src="${esc(bioData.thumbnail)}" alt="${esc(shownArtist)}" loading="lazy" />`
                : `<div class="artist-bio-avatar fallback">${esc(window.AureliaUtils.monogram(shownArtist))}</div>`
            }
            <div class="artist-bio-titles">
              <div class="artist-bio-name">${esc(shownArtist)}</div>
              ${bioData.description ? `<div class="artist-bio-desc">${esc(bioData.description)}</div>` : ""}
              <div class="artist-bio-badges">
                ${st.track_count ? `<span class="info-mini-badge">${st.album_count || 0} album · ${st.track_count} bài</span>` : ""}
                ${bioData.mbid ? `<span class="info-mini-badge" title="MusicBrainz ID: ${esc(bioData.mbid)}">MBID ✓</span>` : ""}
                ${srcBadges}
              </div>
            </div>
          </div>
          ${factsHtml}
          ${(bioData.summary || "").trim() ? `<div class="artist-bio-text">${esc(bioData.summary).replace(/\n/g, "<br/>")}</div>` : ""}
          ${
            bioData.thumbnail
              ? `<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding-top:2px;">
                  <button class="info-chip-btn" data-bio-embed-track title="Nhúng ảnh ca sĩ này vào metadata của bài hát đang phát">📎 Nhúng vào bài đang phát</button>
                  <button class="info-chip-btn" data-bio-embed-artist title="Nhúng ảnh ca sĩ này vào metadata tất cả bài hát local của ca sĩ">📎 Nhúng tất cả bài của ca sĩ</button>
                </div>`
              : ""
          }
          ${galleryHtml}
          ${
            linksHtml || updatedStr
              ? `<div class="artist-bio-foot" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
                  <div style="display:flex;flex-wrap:wrap;gap:8px;">${linksHtml || (bioData.wiki_url ? `<a href="${esc(bioData.wiki_url)}" target="_blank" rel="noopener" class="artist-wiki-link">Xem nguồn ↗</a>` : "")}</div>
                  ${updatedStr ? `<span class="muted" style="font-size:10px;">Cập nhật: ${esc(updatedStr)}</span>` : ""}
                </div>`
              : ""
          }
        </div>
      `;
    }

    return `${topBar}<div class="info-scroll-body">${bodyHtml}</div>`;
  }

  function renderIntoContainer(root, forcedSection = null) {
    if (!root) return;

    const sec = forcedSection || activeSection;
    const sectionHtml =
      sec === "metadata"
        ? buildMetadataHtml()
        : sec === "artist"
        ? buildArtistBioHtml()
        : buildLyricsHtml();

    if (forcedSection) {
      const hdrMeta = {
        lyrics: { ico: "🎤", label: "Lời bài hát" },
        artist: { ico: "👤", label: "Tiểu sử ca sĩ" },
        metadata: { ico: "ⓘ", label: "Thông số & Metadata" },
      }[sec] || { ico: "♪", label: "Thông tin" };
      const trackSub = currentTrack
        ? `${currentTrack.title || "—"} · ${currentTrack.artist || "Unknown Artist"}`
        : "Chưa chọn bài hát";
      root.innerHTML = `
        <div class="info-panel-shell swipe-dedicated-shell">
          <div class="swipe-page-head">
            <div class="swipe-page-head-main">
              <span class="swipe-page-badge">${hdrMeta.ico} ${hdrMeta.label}</span>
              <span class="swipe-page-track">${esc(trackSub)}</span>
            </div>
            <span class="swipe-page-hint">Quét ngang ⇄</span>
          </div>
          ${sectionHtml}
        </div>
      `;
    } else {
      root.innerHTML = `
        <div class="info-panel-shell">
          <div class="info-mode-tabs">
            <button class="info-mode-tab ${activeSection === "lyrics" ? "active" : ""}" data-infosec="lyrics">🎤 Lời bài hát</button>
            <button class="info-mode-tab ${activeSection === "metadata" ? "active" : ""}" data-infosec="metadata">ⓘ Metadata</button>
            <button class="info-mode-tab ${activeSection === "artist" ? "active" : ""}" data-infosec="artist">👤 Ca sĩ</button>
          </div>
          ${sectionHtml}
        </div>
      `;
    }

    // Main 3-way tab switching (Lyrics / Metadata / Artist Bio)
    root.querySelectorAll("[data-infosec]").forEach((btn) => {
      btn.addEventListener("click", () => setSection(btn.dataset.infosec));
    });

    // Lyrics sub-tabs
    root.querySelectorAll("[data-lsub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        lyricSubMode = btn.dataset.lsub;
        renderAll();
      });
    });

    root.querySelectorAll("[data-lquick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.lquick;
        lyricSubMode = mode;
        renderAll();
        if (mode === "search" && searchQuery) {
          doOnlineSearch(searchQuery);
        }
      });
    });

    // Auto-scroll toggle button
    root.querySelectorAll("[data-lauto-scroll]").forEach((btn) => {
      btn.addEventListener("click", () => {
        autoScrollEnabled = !autoScrollEnabled;
        try { localStorage.setItem("aurelia_lyrics_autoscroll", String(autoScrollEnabled)); } catch {}
        renderAll();
        if (autoScrollEnabled) {
          toast("Đã bật tự động cuộn lời bài hát.", "info");
          scrollToCurrentNow(true);
        } else {
          toast("Đã tắt tự động cuộn lời bài hát.", "info");
        }
      });
    });

    // Pause auto-scroll briefly when user manually wheels/touches the lyrics container
    const scrollBox = root.querySelector(".info-scroll-body");
    if (scrollBox && root.querySelector(".lyrics-view-body")) {
      const pauseAuto = () => {
        if (autoScrollEnabled) userScrollPauseUntil = Date.now() + 4500;
      };
      scrollBox.addEventListener("wheel", pauseAuto, { passive: true });
      scrollBox.addEventListener("touchstart", pauseAuto, { passive: true });
      scrollBox.addEventListener("pointerdown", pauseAuto, { passive: true });
    }

    // Font size controls
    root.querySelectorAll("[data-lfs]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const delta = Number(btn.dataset.lfs) || 0;
        fontSizePx = Math.max(11, Math.min(22, fontSizePx + delta));
        try { localStorage.setItem("aurelia_lyrics_fs", String(fontSizePx)); } catch {}
        renderAll();
      });
    });

    // Click timed lyric line to seek
    root.querySelectorAll(".lyric-line[data-ltime]").forEach((el) => {
      el.addEventListener("click", () => {
        const sec = Number(el.dataset.ltime);
        if (!isNaN(sec) && window.AureliaAudio.seekToSec) {
          userScrollPauseUntil = 0;
          window.AureliaAudio.seekToSec(sec);
        }
      });
    });

    // Lyrics search handlers
    const lInp = root.querySelector("[data-lsearch-input]");
    const lGo = root.querySelector("[data-lsearch-go]");
    if (lGo && lInp) {
      lGo.addEventListener("click", () => doOnlineSearch(lInp.value));
      lInp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") doOnlineSearch(lInp.value);
      });
    }
    const btnFile = root.querySelector("[data-luse-file]");
    if (btnFile && currentTrack && lInp) {
      btnFile.addEventListener("click", () => {
        const raw = (currentTrack.file_name || currentTrack.title || "").replace(/\.[a-z0-9]{2,5}$/i, "");
        lInp.value = raw;
        doOnlineSearch(raw);
      });
    }
    const btnTitle = root.querySelector("[data-luse-title]");
    if (btnTitle && currentTrack && lInp) {
      btnTitle.addEventListener("click", () => {
        const q = cleanFilenameForSearch(currentTrack);
        lInp.value = q;
        doOnlineSearch(q);
      });
    }

    root.querySelectorAll("[data-lapply]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const r = searchResults[Number(btn.dataset.lapply)];
        if (r && r.lyrics) saveLyricsText(r.lyrics, r.source || "LRCLIB");
      });
    });
    root.querySelectorAll("[data-lpreviewedit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const r = searchResults[Number(btn.dataset.lpreviewedit)];
        if (r && r.lyrics) {
          rawLyrics = r.lyrics;
          lyricSubMode = "edit";
          renderAll();
        }
      });
    });

    // Lyrics editor save/clear
    const lSave = root.querySelector("[data-lsave]");
    const lArea = root.querySelector("[data-ledit-area]");
    if (lSave && lArea) {
      lSave.addEventListener("click", () => saveLyricsText(lArea.value, "user"));
    }
    const lClear = root.querySelector("[data-lclear]");
    if (lClear) {
      lClear.addEventListener("click", () => saveLyricsText("", "none"));
    }

    // Metadata copy path
    root.querySelectorAll("[data-copy-path]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const txt = btn.dataset.copyPath || "";
        try {
          await navigator.clipboard.writeText(txt);
          toast("Đã sao chép đường dẫn tệp.", "ok");
        } catch {
          toast(txt, "info");
        }
      });
    });

    // Artist Bio handlers
    const bioInp = root.querySelector("[data-bio-input]");
    const bioGo = root.querySelector("[data-bio-go]");
    if (bioGo && bioInp) {
      bioGo.addEventListener("click", () => loadArtistBio(bioInp.value, false));
      bioInp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") loadArtistBio(bioInp.value, false);
      });
    }
    root.querySelectorAll("[data-bio-refresh]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = (bioInp && bioInp.value.trim()) || bioQuery || (currentTrack && currentTrack.artist) || "";
        loadArtistBio(name, true);
      });
    });
    root.querySelectorAll("[data-bio-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        bioEditMode = !bioEditMode;
        renderAll();
      });
    });
    const bioCancel = root.querySelector("[data-bio-cancel]");
    if (bioCancel) {
      bioCancel.addEventListener("click", () => {
        bioEditMode = false;
        renderAll();
      });
    }
    // Helper: save pasted/chosen artist image & optionally embed into audio file metadata
    async function applyPastedArtistImage(dataUriOrUrl, scope = "track", embed = true) {
      const artistName = (bioInp && bioInp.value.trim()) || (bioData && bioData.artist_name) || bioQuery || (currentTrack && currentTrack.artist) || "";
      if (!artistName) {
        toast("Vui lòng chọn bài hát hoặc nhập tên ca sĩ trước khi dán ảnh.", "info");
        return;
      }
      const mediaId = currentTrack && currentTrack.id ? Number(currentTrack.id) : 0;
      try {
        toast(embed ? "Đang lưu ảnh ca sĩ & nhúng vào metadata file nhạc..." : "Đang lưu ảnh ca sĩ...", "info");
        const res = await window.AureliaAPI.embedArtistImage({
          artist: artistName,
          media_id: mediaId,
          image_data: dataUriOrUrl,
          scope,
          embed,
        });
        if (!res || !res.ok) {
          toast((res && res.error) || "Không thể lưu ảnh ca sĩ.", "err");
          return;
        }
        if (res.profile && res.profile.artist_name) {
          bioData = res.profile;
        } else {
          bioData = Object.assign({}, bioData || { artist_name: artistName }, { thumbnail: res.image_url });
        }
        bioArtistKey = artistName.toLowerCase();
        if (res.note) toast(res.note, "info");
        else if (embed && res.updated > 0) toast(`Đã lưu ảnh ca sĩ & nhúng vào metadata (${res.updated} file${res.failed ? `, lỗi ${res.failed}` : ""}).`, "ok");
        else if (embed && res.failed > 0) toast(`Đã lưu ảnh ca sĩ nhưng không nhúng được metadata: ${res.error || "file không hỗ trợ ghi"}`, "info");
        else toast("Đã lưu ảnh ca sĩ offline.", "ok");
        renderAll();
      } catch (err) {
        toast(err.message || "Lỗi lưu ảnh ca sĩ.", "err");
      }
    }

    const fileToDataUri = (blob) => new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });

    root.querySelectorAll("[data-bio-paste]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.read) {
            const items = await navigator.clipboard.read();
            for (const it of items) {
              const imgType = it.types.find((t) => t.startsWith("image/"));
              if (imgType) {
                const blob = await it.getType(imgType);
                const uri = await fileToDataUri(blob);
                await applyPastedArtistImage(uri, "track", true);
                return;
              }
            }
          }
          toast("Hãy copy một ảnh (Chuột phải → Sao chép hình ảnh) rồi nhấn Ctrl+V ngay tại khung Ca sĩ.", "info");
        } catch {
          toast("Nhấn Ctrl+V trực tiếp vào khung Ca sĩ để dán ảnh từ clipboard.", "info");
        }
      });
    });

    root.querySelectorAll("[data-bio-img-file]").forEach((inp) => {
      inp.addEventListener("change", async () => {
        const f = inp.files && inp.files[0];
        if (!f) return;
        const uri = await fileToDataUri(f);
        await applyPastedArtistImage(uri, "track", true);
        inp.value = "";
      });
    });

    root.querySelectorAll("[data-bio-embed-track]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (bioData && bioData.thumbnail) applyPastedArtistImage(bioData.thumbnail, "track", true);
      });
    });
    root.querySelectorAll("[data-bio-embed-artist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (bioData && bioData.thumbnail) applyPastedArtistImage(bioData.thumbnail, "artist", true);
      });
    });

    // Support Ctrl+V pasting an image directly inside the Artist Bio panel
    if (!root.dataset.bioPasteBound) {
      root.dataset.bioPasteBound = "1";
      root.addEventListener("paste", async (e) => {
        if (activeSection !== "artist" && !root.querySelector("[data-bio-input]")) return;
        const items = (e.clipboardData && e.clipboardData.items) || [];
        for (const it of items) {
          if (it.type && it.type.startsWith("image/")) {
            e.preventDefault();
            const blob = it.getAsFile();
            if (blob) {
              const uri = await fileToDataUri(blob);
              await applyPastedArtistImage(uri, "track", true);
            }
            return;
          }
        }
      });
    }

    root.querySelectorAll("[data-bio-pick-img]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.bioPickImg);
        const imgs = Array.isArray(bioData && bioData.images) ? bioData.images : [];
        const picked = imgs[idx];
        if (!picked || !picked.url) return;
        const artistName = (bioData && bioData.artist_name) || bioQuery || (currentTrack && currentTrack.artist) || "";
        const patch = { artist: artistName, source: (bioData && bioData.source) || "user" };
        if (picked.kind === "backdrop") patch.backdrop = picked.url;
        else patch.thumbnail = picked.url;
        try {
          const saved = await window.AureliaAPI.saveArtistBio(patch);
          bioData = saved;
          toast(`Đã chọn ảnh ${picked.kind === "backdrop" ? "nền HD" : "đại diện"} từ ${picked.source || "nguồn"}.`, "ok");
          renderAll();
        } catch (err) {
          toast(err.message || "Không thể cập nhật ảnh ca sĩ.", "err");
        }
      });
    });
    const bioSave = root.querySelector("[data-bio-save]");
    if (bioSave) {
      bioSave.addEventListener("click", async () => {
        const artistName = (bioInp && bioInp.value.trim()) || bioQuery || (currentTrack && currentTrack.artist) || "";
        const area = root.querySelector("[data-bio-area]");
        const descInp = root.querySelector("[data-bio-desc-input]");
        const realInp = root.querySelector("[data-bio-realname]");
        const birthInp = root.querySelector("[data-bio-birthdate]");
        const placeInp = root.querySelector("[data-bio-birthplace]");
        const natInp = root.querySelector("[data-bio-nationality]");
        const genresInp = root.querySelector("[data-bio-genres]");
        const awardsInp = root.querySelector("[data-bio-awards]");
        const thumbInp = root.querySelector("[data-bio-thumb]");
        const bdInp = root.querySelector("[data-bio-backdrop]");
        if (!artistName) {
          toast("Vui lòng nhập tên ca sĩ trước khi lưu.", "info");
          return;
        }
        const splitList = (el) => el ? el.value.split(",").map((s) => s.trim()).filter(Boolean) : [];
        try {
          const saved = await window.AureliaAPI.saveArtistBio({
            artist: artistName,
            summary: area ? area.value : "",
            description: descInp ? descInp.value : "",
            real_name: realInp ? realInp.value.trim() : "",
            birth_date: birthInp ? birthInp.value.trim() : "",
            birth_place: placeInp ? placeInp.value.trim() : "",
            nationality: natInp ? natInp.value.trim() : "",
            genres: splitList(genresInp),
            awards: splitList(awardsInp),
            thumbnail: thumbInp ? thumbInp.value.trim() : ((bioData && bioData.thumbnail) || ""),
            backdrop: bdInp ? bdInp.value.trim() : ((bioData && bioData.backdrop) || ""),
            wiki_url: (bioData && bioData.wiki_url) || "",
            source: "user",
          });
          bioData = saved;
          bioArtistKey = artistName.toLowerCase();
          bioEditMode = false;
          toast(`Đã lưu hồ sơ ca sĩ "${artistName}".`, "ok");
          renderAll();
        } catch (err) {
          toast(err.message || "Không thể lưu hồ sơ ca sĩ.", "err");
        }
      });
    }
  }

  function renderAll() {
    // 1. Permanent inline split panel on Desktop Player Stage
    const inlineMount = document.getElementById("stageTrackInfoMount");
    if (inlineMount) {
      renderIntoContainer(inlineMount, null);
    }

    // 2. Dedicated 4-page horizontal swipe screens on Player Stage (Mobile & Desktop)
    const swLyrics = document.getElementById("stageSwipeLyrics");
    if (swLyrics) renderIntoContainer(swLyrics, "lyrics");
    const swArtist = document.getElementById("stageSwipeArtist");
    if (swArtist) renderIntoContainer(swArtist, "artist");
    const swMeta = document.getElementById("stageSwipeMeta");
    if (swMeta) renderIntoContainer(swMeta, "metadata");

    // 3. Slide-over drawer (when open from Library/Home/etc.)
    if (isDrawerOpen()) {
      const titleEl = document.getElementById("lyricsTrackTitle");
      const subEl = document.getElementById("lyricsTrackSub");
      if (titleEl) titleEl.textContent = currentTrack ? currentTrack.title : "Thông tin & Lời bài hát";
      if (subEl) subEl.textContent = currentTrack ? `${currentTrack.artist || "Unknown Artist"} · ${currentTrack.album || ""}` : "Lời bài hát · Metadata · Tiểu sử ca sĩ";
      renderIntoContainer(document.getElementById("lyricsDrawerContent"), null);
    }
  }

  function renderInline() {
    const tr = window.AureliaAudio.currentTrack();
    if (tr && tr.id !== currentMediaId) {
      loadForTrack(tr);
      return;
    }
    if (!currentTrack && tr) currentTrack = tr;
    renderAll();
    const swipePage = (window.AureliaPlayers && window.AureliaPlayers.getSwipePage) ? window.AureliaPlayers.getSwipePage() : 0;
    if ((activeSection === "artist" || swipePage === 2) && currentTrack && currentTrack.artist && !bioData && !bioLoading) {
      loadArtistBio(currentTrack.artist, false);
    }
  }

  let initialized = false;

  function init() {
    if (initialized) return;
    initialized = true;

    const btnToggle = document.getElementById("btnLyricsToggle");
    if (btnToggle) {
      btnToggle.addEventListener("click", () => toggle());
    }
    const btnClose = document.getElementById("btnCloseLyricsDrawer");
    if (btnClose) {
      btnClose.addEventListener("click", () => close());
    }
    const bd = document.getElementById("lyricsDrawerBackdrop");
    if (bd) {
      bd.addEventListener("click", (e) => {
        if (e.target === bd) close();
      });
    }

    const subFn = window.AureliaAudio && (window.AureliaAudio.subscribe || window.AureliaAudio.on);
    if (subFn) {
      isAudioPlaying = Boolean(window.AureliaAudio.state && window.AureliaAudio.state.isPlaying);
      subFn((ev, payload) => {
        if (ev === "track") {
          loadForTrack(payload ? payload.track : null);
        } else if (ev === "playstate" && payload) {
          isAudioPlaying = Boolean(payload.isPlaying);
          if (isAudioPlaying && autoScrollEnabled) {
            const timing = window.AureliaAudio.getTiming ? window.AureliaAudio.getTiming() : null;
            if (timing) syncTime(timing.currentTime || 0, timing.duration || 0);
            ensureAutoScrollLoop();
          }
        } else if (ev === "time" && payload) {
          syncTime(payload.currentTime || 0, payload.duration || 0);
        }
      });
    }
  }

  return {
    init,
    open,
    close,
    toggle,
    isOpen: isDrawerOpen,
    setSection,
    loadForTrack,
    ensureArtistBioLoaded,
    syncTime,
    scrollToCurrentNow,
    render: renderAll,
    renderInline,
    renderSwipePages: renderInline,
  };
})();
