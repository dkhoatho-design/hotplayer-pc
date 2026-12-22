/* Unified Hi-Fi Audio Engine (HTML5 + Web Audio 10-Band EQ + In-App mpv WASAPI Exclusive Bit-Perfect DAC) */

window.AureliaAudio = (() => {
  const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const EQ_PRESETS = {
    flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    warm: [3, 2.5, 1.5, 0.5, 0, -0.5, -1, -1.5, -1, -1.5],
    acoustic: [1, 1.5, 1, 0, 0.5, 1, 1.5, 2, 1.5, 1],
    vocal: [-1.5, -1, 0, 1.5, 2.5, 3, 2, 1, 0, -0.5],
    bass: [5.5, 4.5, 3, 1.5, 0, 0, 0.5, 1, 1, 0.5],
    studio: [0.5, 0.5, 0, -0.5, 0, 0.5, 1, 1.2, 1, 0.8],
  };

  const IS_ANDROID = Boolean(window.AureliaAndroid) || /Android/i.test(navigator.userAgent || "");
  const HAS_ANDROID_NATIVE_AUDIO = Boolean(window.AureliaAndroid && typeof window.AureliaAndroid.nativeAudioPlay === "function");
  let nativePollTimer = null;
  let nativePos = 0;
  let nativeDur = 0;

  function startNativePoll() {
    if (nativePollTimer) return;
    nativePollTimer = setInterval(() => {
      if (!HAS_ANDROID_NATIVE_AUDIO || !state.isPlaying) return;
      try {
        const raw = window.AureliaAndroid.nativeAudioGetState();
        const st = JSON.parse(raw || "{}");
        if (typeof st.position === "number" && isFinite(st.position)) nativePos = st.position;
        if (typeof st.duration === "number" && st.duration > 0) nativeDur = st.duration;
        emit("time", { currentTime: nativePos, duration: nativeDur || currentTrack()?.duration || 0 });
      } catch {}
    }, 220);
  }
  function stopNativePoll() {
    if (nativePollTimer) { clearInterval(nativePollTimer); nativePollTimer = null; }
  }
  if (HAS_ANDROID_NATIVE_AUDIO) {
    window.AureliaOnNativePrepared = (durSec) => {
      if (durSec > 0) nativeDur = durSec;
      state.isPlaying = true;
      emit("playstate", { isPlaying: true });
      emit("time", { currentTime: nativePos, duration: nativeDur || currentTrack()?.duration || 0 });
      startNativePoll();
    };
    window.AureliaOnNativeEnded = () => {
      stopNativePoll();
      state.isPlaying = false;
      emit("playstate", { isPlaying: false });
      next(true);
    };
    window.AureliaOnNativeError = (errMsg) => {
      stopNativePoll();
      state.isPlaying = false;
      emit("playstate", { isPlaying: false });
      const tr = currentTrack();
      reportOutputError(`Không phát được ${tr ? `${tr.format} (${tr.title})` : "file âm thanh"}: ${errMsg || "Format error"}`);
    };
  }

  const state = {
    queue: [],
    currentIndex: -1,
    isPlaying: false,
    shuffle: false,
    repeat: "off", // off | all | one
    volume: IS_ANDROID ? 1.0 : 0.5,
    muted: false,
    eqEnabled: false,
    eqGains: [...EQ_PRESETS.flat],
    vinylCrackle: false,
    wasapiExclusive: false,
    audioDevice: "webaudio",
    outputLabel: "Web Audio Hi-Fi",
    mpvLive: null,
  };

  let audioEl = null;
  let ctx = null;
  let sourceNode = null;
  let filters = [];
  let masterGain = null;
  let analyserMaster = null;
  let analyserL = null;
  let analyserR = null;
  let freqData = null;
  let timeDataL = null;
  let timeDataR = null;

  // Optional subtle vinyl surface crackle generator
  let crackleSource = null;
  let crackleGain = null;

  // In-app mpv WASAPI Exclusive polling & sequencing
  let mpvPollTimer = null;
  let mpvPlaySeq = 0;
  let mpvEndedHandledSeq = -1;
  let mpvTimePos = 0;
  let mpvDuration = 0;
  let mpvVolTimer = null;
  let pendingRestoreTime = 0;
  let synthFreqBuf = new Uint8Array(128);

  // Smart Playlist RAM Preloader (buffers upcoming tracks into server RAM + browser demuxer)
  let preloadCount = 2;
  try {
    const savedPre = localStorage.getItem("hotplayer_preload_count");
    if (savedPre !== null) {
      const n = Number(savedPre);
      if (isFinite(n) && n >= 0 && n <= 3) preloadCount = Math.round(n);
    }
  } catch {}
  let preloadTimer = null;
  let preloadAudioEl = null;
  let lastBrowserPreloadId = -1;

  function getUpcomingTrackIds(count = preloadCount) {
    const n = Math.max(0, Math.min(3, Number(count) || 0));
    if (n === 0 || !state.queue.length || state.currentIndex < 0) return [];
    const curId = state.queue[state.currentIndex]?.id;
    const ids = [];
    const seen = new Set([curId]);
    for (let step = 1; step <= state.queue.length && ids.length < n; step++) {
      const rawIdx = state.currentIndex + step;
      if (rawIdx >= state.queue.length && state.repeat !== "all") break;
      const idx = rawIdx % state.queue.length;
      const tr = state.queue[idx];
      if (!tr || !tr.id || seen.has(tr.id)) continue;
      seen.add(tr.id);
      ids.push(tr.id);
    }
    return ids;
  }

  function warmBrowserNextTrack(nextId) {
    if (!nextId || state.wasapiExclusive) return;
    if (lastBrowserPreloadId === nextId) return;
    lastBrowserPreloadId = nextId;
    try {
      if (!preloadAudioEl) {
        preloadAudioEl = document.createElement("audio");
        preloadAudioEl.preload = "auto";
        preloadAudioEl.muted = true;
        preloadAudioEl.volume = 0;
        if (!IS_ANDROID) preloadAudioEl.crossOrigin = "anonymous";
      }
      preloadAudioEl.src = `/api/stream/${nextId}`;
      preloadAudioEl.load();
    } catch {}
  }

  function schedulePlaylistPreload(delayMs = 850) {
    if (preloadTimer) {
      clearTimeout(preloadTimer);
      preloadTimer = null;
    }
    if (preloadCount <= 0) return;
    preloadTimer = setTimeout(() => {
      preloadTimer = null;
      const ids = getUpcomingTrackIds(preloadCount);
      if (!ids.length) return;
      if (window.AureliaAPI && window.AureliaAPI.preloadTracks) {
        window.AureliaAPI.preloadTracks(ids)
          .then(() => {
            // Once backend RAM buffer has started warming, gently warm the browser demuxer for immediate next track
            setTimeout(() => {
              const curNext = getUpcomingTrackIds(1)[0];
              if (curNext && curNext === ids[0]) warmBrowserNextTrack(curNext);
            }, 350);
          })
          .catch(() => {});
      }
    }, delayMs);
  }

  function setPreloadCount(n) {
    const clamped = Math.max(0, Math.min(3, Math.round(Number(n) || 0)));
    preloadCount = clamped;
    try { localStorage.setItem("hotplayer_preload_count", String(clamped)); } catch {}
    if (clamped === 0) {
      lastBrowserPreloadId = -1;
      if (preloadAudioEl) {
        try { preloadAudioEl.removeAttribute("src"); preloadAudioEl.load(); } catch {}
      }
    } else {
      schedulePlaylistPreload(250);
    }
    emit("preload", { count: preloadCount });
  }

  const listeners = new Set();

  function emit(event, payload = {}) {
    listeners.forEach((fn) => {
      try {
        fn(event, payload);
      } catch (e) {
        console.error(e);
      }
    });
  }

  function reportOutputError(message, detail = "") {
    const msg = String(message || "Không thể kết nối thiết bị đầu ra âm thanh (loa / DAC).").trim();
    emit("output_error", { message: msg, detail: String(detail || "") });
  }

  function clearOutputError() {
    emit("output_ok", {});
  }

  function ensureWebAudio() {
    // On Android WebView, NEVER hijack <audio> with AudioContext.createMediaElementSource()!
    // Chromium Android WebView's MediaCodec -> WebAudio pipeline frequently outputs pure digital silence (0.0f)
    // even while currentTime advances. Direct native HTML5 <audio> uses Android's hardware AudioTrack reliably!
    if (IS_ANDROID) {
      return;
    }
    if (ctx) {
      if (ctx.state === "suspended" || ctx.state === "interrupted") {
        ctx.resume().catch((err) => {
          reportOutputError("Không thể kích hoạt thiết bị đầu ra âm thanh (AudioContext bị tạm dừng hoặc ngắt kết nối).", err?.message || "");
        });
      }
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !audioEl) return;

    try {
      ctx = new AC();
      ctx.onstatechange = () => {
        if (ctx && ctx.state === "interrupted") {
          reportOutputError("Thiết bị đầu ra âm thanh bị gián đoạn hoặc vừa ngắt kết nối.");
        } else if (ctx && ctx.state === "running") {
          clearOutputError();
        }
      };
      sourceNode = ctx.createMediaElementSource(audioEl);
    } catch (err) {
      reportOutputError("Không khởi tạo được bộ xuất âm thanh trên thiết bị hiện tại.", err?.message || "");
      ctx = null;
      return;
    }

    filters = EQ_FREQS.map((freq, idx) => {
      const f = ctx.createBiquadFilter();
      f.type = idx === 0 ? "lowshelf" : idx === EQ_FREQS.length - 1 ? "highshelf" : "peaking";
      f.frequency.value = freq;
      f.Q.value = 1.1;
      f.gain.value = state.eqEnabled ? state.eqGains[idx] : 0;
      return f;
    });

    masterGain = ctx.createGain();
    masterGain.gain.value = 1.0;

    analyserMaster = ctx.createAnalyser();
    analyserMaster.fftSize = 256;
    analyserMaster.smoothingTimeConstant = 0.78;
    freqData = new Uint8Array(analyserMaster.frequencyBinCount);

    const splitter = ctx.createChannelSplitter(2);
    analyserL = ctx.createAnalyser();
    analyserR = ctx.createAnalyser();
    analyserL.fftSize = 512;
    analyserR.fftSize = 512;
    timeDataL = new Float32Array(analyserL.fftSize);
    timeDataR = new Float32Array(analyserR.fftSize);

    let prev = sourceNode;
    filters.forEach((f) => {
      prev.connect(f);
      prev = f;
    });
    prev.connect(masterGain);
    masterGain.connect(analyserMaster);
    analyserMaster.connect(ctx.destination);

    masterGain.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    // Subtle analog vinyl crackle buffer
    const bufLen = ctx.sampleRate * 3;
    const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) {
      const base = (Math.random() * 2 - 1) * 0.012;
      const pop = Math.random() > 0.9994 ? (Math.random() * 2 - 1) * 0.35 : 0;
      ch[i] = base + pop;
    }
    crackleSource = ctx.createBufferSource();
    crackleSource.buffer = noiseBuf;
    crackleSource.loop = true;

    const crackleFilter = ctx.createBiquadFilter();
    crackleFilter.type = "bandpass";
    crackleFilter.frequency.value = 1800;
    crackleFilter.Q.value = 0.8;

    crackleGain = ctx.createGain();
    crackleGain.gain.value = 0;

    crackleSource.connect(crackleFilter);
    crackleFilter.connect(crackleGain);
    crackleGain.connect(ctx.destination);
    crackleSource.start();
    updateCrackleGain();
  }

  function updateCrackleGain() {
    if (!crackleGain || !ctx) return;
    const active = state.vinylCrackle && state.isPlaying && !state.wasapiExclusive;
    crackleGain.gain.setTargetAtTime(active ? 0.16 : 0, ctx.currentTime, 0.08);
  }

  function stopMpvPolling() {
    if (mpvPollTimer) {
      clearInterval(mpvPollTimer);
      mpvPollTimer = null;
    }
  }

  function startMpvPolling(seq) {
    stopMpvPolling();
    mpvPollTimer = setInterval(async () => {
      if (!state.wasapiExclusive || seq !== mpvPlaySeq) {
        stopMpvPolling();
        return;
      }
      try {
        const res = await window.AureliaAPI.mpvStatus();
        if (seq !== mpvPlaySeq || !state.wasapiExclusive) return;
        const st = res.state || {};
        state.mpvLive = st;

        const tr = currentTrack();
        const dur = (st.duration && st.duration > 0 ? st.duration : tr?.duration) || 0;
        const pos = Math.max(0, Number(st.time_pos || 0));
        mpvTimePos = pos;
        mpvDuration = dur;

        if (tr && st.duration > 0 && (!tr.duration || Math.abs(tr.duration - st.duration) > 1)) {
          tr.duration = st.duration;
        }

        const nowPlaying = Boolean(st.running && st.playing && !st.paused && !st.ended);
        if (nowPlaying !== state.isPlaying) {
          state.isPlaying = nowPlaying;
          emit("playstate", { isPlaying: state.isPlaying });
        }

        emit("time", { currentTime: pos, duration: dur });

        if (st.error && !st.running && mpvEndedHandledSeq !== seq) {
          mpvEndedHandledSeq = seq;
          stopMpvPolling();
          state.isPlaying = false;
          emit("playstate", { isPlaying: false });
          reportOutputError(st.error);
          return;
        }

        if (st.ended && mpvEndedHandledSeq !== seq) {
          mpvEndedHandledSeq = seq;
          stopMpvPolling();
          if (state.repeat === "one") {
            playIndex(state.currentIndex);
          } else {
            next(true);
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 350);
  }

  async function startMpvTrack(track, startTime = 0) {
    const seq = ++mpvPlaySeq;
    mpvEndedHandledSeq = -1;
    mpvTimePos = startTime || 0;
    mpvDuration = track.duration || 0;

    // Make sure browser HTML5 audio is paused so it does not compete for audio device
    if (audioEl) {
      audioEl.pause();
    }

    try {
      const res = await window.AureliaAPI.mpvPlay({
        media_id: track.id,
        exclusive: true,
        audio_device: state.audioDevice || "auto",
        start_time: startTime || 0,
        volume: Math.round(state.volume * 100),
        muted: state.muted,
      });
      if (seq !== mpvPlaySeq) return { ok: true };
      state.mpvLive = res.state || null;
      state.isPlaying = true;
      clearOutputError();
      updateCrackleGain();
      emit("playstate", { isPlaying: true });
      emit("time", {
        currentTime: res.state?.time_pos || startTime || 0,
        duration: res.state?.duration || track.duration || 0,
      });
      emit("wasapi", { enabled: state.wasapiExclusive, audioDevice: state.audioDevice, live: state.mpvLive });
      startMpvPolling(seq);
      return { ok: true, state: res.state };
    } catch (err) {
      if (seq === mpvPlaySeq) {
        state.isPlaying = false;
        emit("playstate", { isPlaying: false });
      }
      const errMsg = err?.message || "Không mở được thiết bị đầu ra WASAPI / DAC.";
      reportOutputError(`${errMsg} (Đã chuyển dự phòng sang thiết bị mặc định để không mất tiếng.)`);
      // Automatic audio safety net: fall back to browser Web Audio so user never hears silence!
      if (seq === mpvPlaySeq && audioEl && track) {
        state.wasapiExclusive = false;
        state.audioDevice = "webaudio";
        state.outputLabel = "Web Audio Hi-Fi";
        emit("wasapi", { enabled: false, audioDevice: "webaudio", live: null });
        ensureWebAudio();
        audioEl.src = `/api/stream/${track.id}`;
        if (startTime > 0.2) audioEl.currentTime = startTime;
        audioEl.play().catch((playErr) => {
          reportOutputError("Không thể phát âm thanh trên cả thiết bị DAC lẫn loa mặc định.", playErr?.message || "");
        });
      }
      return { ok: false, error: errMsg };
    }
  }

  function init() {
    audioEl = document.getElementById("audioElement");
    if (!audioEl) return;
    if (IS_ANDROID) {
      // Remove crossorigin attribute on Android WebView so same-origin localhost streams never suffer CORS silence
      try { audioEl.removeAttribute("crossorigin"); } catch {}
      state.volume = 1.0;
      state.muted = false;
    }
    audioEl.muted = state.muted;
    audioEl.volume = state.volume;

    audioEl.addEventListener("play", () => {
      if (state.wasapiExclusive) return;
      if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
      state.isPlaying = true;
      clearOutputError();
      updateCrackleGain();
      emit("playstate", { isPlaying: true });
    });
    audioEl.addEventListener("pause", () => {
      if (state.wasapiExclusive) return;
      state.isPlaying = false;
      updateCrackleGain();
      emit("playstate", { isPlaying: false });
    });
    audioEl.addEventListener("timeupdate", () => {
      if (state.wasapiExclusive) return;
      const tr = currentTrack();
      const b = getCueBounds(tr);
      const rawT = audioEl.currentTime || 0;
      if (b.isCue && b.end > b.start && rawT >= b.end - 0.12 && state.isPlaying) {
        if (state.repeat === "one") {
          audioEl.currentTime = b.start;
          return;
        }
        next(true);
        return;
      }
      const relTime = b.isCue ? Math.max(0, rawT - b.start) : rawT;
      const effDur = b.isCue
        ? (b.end > b.start ? b.end - b.start : Math.max(0, (audioEl.duration || 0) - b.start))
        : (audioEl.duration || tr?.duration || 0);
      emit("time", {
        currentTime: relTime,
        duration: effDur,
      });
    });
    audioEl.addEventListener("loadedmetadata", () => {
      if (state.wasapiExclusive) return;
      const tr = currentTrack();
      const b = getCueBounds(tr);
      if (pendingRestoreTime > 0.2) {
        const target = b.isCue ? (b.start + pendingRestoreTime) : pendingRestoreTime;
        const maxT = b.isCue && b.end > b.start ? Math.max(b.start, b.end - 0.5) : Math.max(0, (audioEl.duration || 0) - 0.5);
        pendingRestoreTime = 0;
        if (target > 0 && (!maxT || target < maxT)) {
          try {
            audioEl.currentTime = target;
          } catch {}
        }
      } else if (b.isCue && b.start > 0 && Math.abs((audioEl.currentTime || 0) - b.start) > 0.6) {
        try {
          audioEl.currentTime = b.start;
        } catch {}
      }
      if (!b.isCue && tr && isFinite(audioEl.duration) && audioEl.duration > 0) {
        tr.duration = audioEl.duration;
        if (state.isPlaying) {
          window.AureliaAPI.recordPlay(tr.id, audioEl.duration).catch(() => {});
        }
      }
      const effDur = b.isCue
        ? (b.end > b.start ? b.end - b.start : Math.max(0, (audioEl.duration || 0) - b.start))
        : (audioEl.duration || 0);
      emit("time", {
        currentTime: b.isCue ? Math.max(0, (audioEl.currentTime || 0) - b.start) : (audioEl.currentTime || 0),
        duration: effDur,
      });
    });
    audioEl.addEventListener("ended", () => {
      if (state.wasapiExclusive) return;
      const b = getCueBounds(currentTrack());
      if (state.repeat === "one") {
        audioEl.currentTime = b.isCue ? b.start : 0;
        audioEl.play().catch(() => {});
      } else {
        next(true);
      }
    });
    audioEl.addEventListener("error", () => {
      if (state.wasapiExclusive) return;
      const tr = currentTrack();
      state.isPlaying = false;
      updateCrackleGain();
      emit("playstate", { isPlaying: false });
      if (tr) {
        const code = audioEl.error ? audioEl.error.code : 0;
        const emsg = audioEl.error && audioEl.error.message ? ` (${audioEl.error.message})` : "";
        const msg =
          code === 4
            ? `Không phát được ${tr.format} (${tr.sample_rate || "?"} Hz / ${tr.bit_depth || "?"}-bit)${emsg}.`
            : `Lỗi phát âm thanh (mã ${code}) khi phát "${tr.title}"${emsg}.`;
        reportOutputError(msg);
      }
    });

    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener("devicechange", async () => {
        try {
          const devs = await navigator.mediaDevices.enumerateDevices();
          const outs = devs.filter((d) => d.kind === "audiooutput");
          if (outs.length === 0) {
            reportOutputError("Không tìm thấy thiết bị đầu ra âm thanh nào (loa / tai nghe / DAC đã bị ngắt kết nối).");
          } else if (state.isPlaying && state.wasapiExclusive) {
            const stRes = await window.AureliaAPI.mpvStatus().catch(() => null);
            if (stRes && stRes.state && stRes.state.error) {
              reportOutputError(stRes.state.error);
            }
          }
        } catch {}
      });
    }
  }

  function currentTrack() {
    if (state.currentIndex < 0 || state.currentIndex >= state.queue.length) return null;
    return state.queue[state.currentIndex];
  }

  function getCueBounds(tr) {
    if (!tr) return { isCue: false, start: 0, end: 0 };
    const hasByteSlice = Number(tr.byte_end || 0) > Number(tr.byte_start || 0);
    if (hasByteSlice) return { isCue: false, start: 0, end: 0 };
    const s = Math.max(0, Number(tr.cue_start || 0));
    const e = Math.max(0, Number(tr.cue_end || 0));
    const isCue = Boolean(tr.container_path && (s > 0 || e > s));
    return { isCue, start: isCue ? s : 0, end: isCue ? e : 0 };
  }

  async function setWasapiExclusive(enabled, audioDevice = null, opts = {}) {
    const nextEnabled = !!enabled;
    const prevEnabled = state.wasapiExclusive;
    const prevDevice = state.audioDevice;
    const prevLabel = state.outputLabel;
    if (audioDevice !== null && audioDevice !== undefined) {
      state.audioDevice = String(audioDevice) || "auto";
    }
    if (opts.label) {
      state.outputLabel = opts.label;
    } else if (!nextEnabled) {
      state.outputLabel = "Web Audio Hi-Fi";
    }
    const deviceChanged = state.audioDevice !== prevDevice;
    state.wasapiExclusive = nextEnabled;

    const tr = currentTrack();
    const wasPlaying = state.isPlaying;
    const resumeTime = prevEnabled ? mpvTimePos : audioEl ? audioEl.currentTime || 0 : 0;

    if (!opts.silent && tr && wasPlaying) {
      if (nextEnabled) {
        // Handoff from Web Audio (or previous output) -> mpv / UPnP output
        if (audioEl) {
          audioEl.pause();
        }
        const res = await startMpvTrack(tr, resumeTime);
        if (!res.ok) {
          state.wasapiExclusive = prevEnabled;
          state.audioDevice = prevDevice;
          state.outputLabel = prevLabel;
          emit("wasapi", { enabled: state.wasapiExclusive, audioDevice: state.audioDevice, live: state.mpvLive });
          return res;
        }
      } else if (prevEnabled) {
        // Handoff from mpv / UPnP -> Web Audio
        stopMpvPolling();
        mpvPlaySeq++;
        await window.AureliaAPI.mpvControl("stop").catch(() => {});
        state.mpvLive = null;
        ensureWebAudio();
        audioEl.src = `/api/stream/${tr.id}`;
        audioEl.currentTime = resumeTime;
        audioEl.play().catch(() => {});
      }
    } else if (!nextEnabled && prevEnabled) {
      stopMpvPolling();
      mpvPlaySeq++;
      await window.AureliaAPI.mpvControl("stop").catch(() => {});
      state.mpvLive = null;
      state.isPlaying = false;
      emit("playstate", { isPlaying: false });
    } else if (nextEnabled && deviceChanged && tr && state.mpvLive?.running) {
      await startMpvTrack(tr, resumeTime);
    }

    updateCrackleGain();
    emit("wasapi", { enabled: state.wasapiExclusive, audioDevice: state.audioDevice, live: state.mpvLive });
    return { ok: true };
  }

  function setQueueAndPlay(tracks, startIndex = 0) {
    const audioOnly = tracks.filter((t) => t.media_type !== "video");
    if (!audioOnly.length) return;
    pendingRestoreTime = 0;
    state.queue = audioOnly;
    const safeIdx = Math.max(0, Math.min(startIndex, audioOnly.length - 1));
    playIndex(safeIdx);
    emit("queue", { queue: state.queue, index: state.currentIndex });
  }

  function restoreQueue(tracks, startIndex = 0, startTime = 0, opts = {}) {
    const audioOnly = (Array.isArray(tracks) ? tracks : []).filter((t) => t && t.id && t.media_type !== "video");
    if (!audioOnly.length) return false;

    const safeIdx = Math.max(0, Math.min(Number(startIndex) || 0, audioOnly.length - 1));
    const tr = audioOnly[safeIdx];
    const safeTime = Math.max(0, Number(startTime) || 0);
    const dur = Number(tr.duration) || 0;
    const clampedTime = dur > 2 ? Math.min(safeTime, Math.max(0, dur - 1)) : safeTime;

    state.queue = audioOnly;
    state.currentIndex = safeIdx;
    state.isPlaying = false;
    if (typeof opts.shuffle === "boolean") state.shuffle = opts.shuffle;
    if (opts.repeat && ["off", "all", "one"].includes(opts.repeat)) state.repeat = opts.repeat;

    mpvTimePos = clampedTime;
    mpvDuration = dur;
    pendingRestoreTime = clampedTime;

    if (audioEl && !state.wasapiExclusive) {
      audioEl.pause();
      audioEl.src = `/api/stream/${tr.id}`;
      audioEl.playbackRate = state.playbackRate || 1.0;
    }

    emit("modes", { shuffle: state.shuffle, repeat: state.repeat });
    emit("queue", { queue: state.queue, index: state.currentIndex });
    emit("track", { track: tr, index: safeIdx, queue: state.queue });
    emit("playstate", { isPlaying: false });
    emit("time", { currentTime: clampedTime, duration: dur });
    schedulePlaylistPreload(1200);
    return true;
  }

  function addToQueue(tracksOrTrack, playIfIdle = false) {
    const list = Array.isArray(tracksOrTrack) ? tracksOrTrack : [tracksOrTrack];
    const audioOnly = list.filter((t) => t && t.media_type !== "video");
    if (!audioOnly.length) return 0;
    const wasEmpty = state.queue.length === 0 || state.currentIndex < 0;
    const startIdx = state.queue.length;
    audioOnly.forEach((t) => state.queue.push(t));
    emit("queue", { queue: state.queue, index: state.currentIndex });
    if (playIfIdle && (wasEmpty || !state.isPlaying)) {
      playIndex(wasEmpty ? 0 : startIdx);
    } else {
      schedulePlaylistPreload(700);
    }
    return audioOnly.length;
  }

  function playNextInQueue(track) {
    if (!track || track.media_type === "video") return false;
    if (state.queue.length === 0 || state.currentIndex < 0) {
      state.queue = [track];
      playIndex(0);
      emit("queue", { queue: state.queue, index: state.currentIndex });
      return true;
    }
    state.queue.splice(state.currentIndex + 1, 0, track);
    emit("queue", { queue: state.queue, index: state.currentIndex });
    schedulePlaylistPreload(500);
    return true;
  }

  function removeFromQueue(idx) {
    if (idx < 0 || idx >= state.queue.length) return;
    const removingCurrent = idx === state.currentIndex;
    state.queue.splice(idx, 1);

    if (state.queue.length === 0) {
      state.currentIndex = -1;
      stop();
      if (audioEl) {
        audioEl.removeAttribute("src");
        audioEl.load();
      }
      emit("track", { track: null, index: -1, queue: state.queue });
      emit("queue", { queue: state.queue, index: -1 });
      return;
    }

    if (idx < state.currentIndex) {
      state.currentIndex -= 1;
    } else if (removingCurrent) {
      const nextIdx = Math.min(idx, state.queue.length - 1);
      if (state.isPlaying) {
        playIndex(nextIdx);
      } else {
        state.currentIndex = nextIdx;
        emit("track", { track: state.queue[nextIdx], index: nextIdx, queue: state.queue });
      }
    }
    emit("queue", { queue: state.queue, index: state.currentIndex });
    schedulePlaylistPreload(600);
  }

  function moveQueueItem(fromIdx, toIdx) {
    if (
      fromIdx < 0 ||
      fromIdx >= state.queue.length ||
      toIdx < 0 ||
      toIdx >= state.queue.length ||
      fromIdx === toIdx
    ) {
      return;
    }
    const [moved] = state.queue.splice(fromIdx, 1);
    state.queue.splice(toIdx, 0, moved);
    if (state.currentIndex === fromIdx) {
      state.currentIndex = toIdx;
    } else if (fromIdx < state.currentIndex && toIdx >= state.currentIndex) {
      state.currentIndex -= 1;
    } else if (fromIdx > state.currentIndex && toIdx <= state.currentIndex) {
      state.currentIndex += 1;
    }
    emit("queue", { queue: state.queue, index: state.currentIndex });
    schedulePlaylistPreload(600);
  }

  function clearQueue() {
    state.queue = [];
    state.currentIndex = -1;
    stop();
    if (audioEl) {
      audioEl.removeAttribute("src");
      audioEl.load();
    }
    emit("track", { track: null, index: -1, queue: state.queue });
    emit("queue", { queue: state.queue, index: -1 });
  }

  let driveBufferSeq = 0;

  function isGoogleDriveTrack(tr) {
    if (!tr) return false;
    const src = String(tr.source || "").toLowerCase();
    const fp = String(tr.file_path || "").toLowerCase();
    return src === "gdrive" || src === "gdrive_local"
      || fp.startsWith("gdrive://") || fp.startsWith("gdrive_public://")
      || fp.startsWith("content://com.google.android.apps.docs")
      || fp.includes("\\my drive\\") || fp.includes("\\shared drives\\")
      || fp.includes("\\drive của tôi\\") || fp.includes("\\google drive\\");
  }

  async function waitTwoMinuteDriveBuffer(tr, mySeq) {
    if (!window.AureliaAPI || !window.AureliaAPI.prepareDriveStream) return true;
    const toastFn = window.AureliaUtils && window.AureliaUtils.toast;
    try {
      let st = await window.AureliaAPI.prepareDriveStream(tr.id);
      if (!st || !st.is_gdrive || st.ready_to_play) return true;
      let lastToastAt = 0;
      const startedAt = Date.now();
      while (driveBufferSeq === mySeq && Date.now() - startedAt < 90000) {
        if (st.error && (st.downloaded_bytes || 0) < 128 * 1024) {
          if (toastFn) toastFn(`Lỗi tải đệm Google Drive: ${st.error}`, "err");
          return false;
        }
        if (st.ready_to_play) {
          if (toastFn) {
            toastFn(`☁ Đã đệm đủ 2 phút (${((st.downloaded_bytes || 0) / 1048576).toFixed(1)} MB) — Bắt đầu phát & tiếp tục tải nền!`, "ok");
          }
          return true;
        }
        const now = Date.now();
        if (toastFn && now - lastToastAt >= 1800) {
          lastToastAt = now;
          const dlMb = ((st.downloaded_bytes || 0) / 1048576).toFixed(1);
          const tgtMb = Math.max(0.1, (st.target_2min_bytes || 1048576) / 1048576).toFixed(1);
          toastFn(`☁ Đang đệm Google Drive (đủ 2 phút sẽ phát ngay): ${dlMb}/${tgtMb} MB (${st.ready_pct || 0}%)...`, "info");
        }
        await new Promise((r) => setTimeout(r, 320));
        if (driveBufferSeq !== mySeq) return false;
        st = await window.AureliaAPI.getStreamBufferStatus(tr.id).catch(() => st);
      }
      return driveBufferSeq === mySeq;
    } catch {
      return true;
    }
  }

  function playIndex(idx) {
    if (idx < 0 || idx >= state.queue.length) return;
    pendingRestoreTime = 0;
    state.currentIndex = idx;
    const tr = state.queue[idx];
    const mySeq = ++driveBufferSeq;

    if (isGoogleDriveTrack(tr) && !state.wasapiExclusive) {
      emit("track", { track: tr, index: idx, queue: state.queue });
      waitTwoMinuteDriveBuffer(tr, mySeq).then((ok) => {
        if (!ok || driveBufferSeq !== mySeq) return;
        startPlaybackNow(tr, idx);
      });
      return;
    }

    startPlaybackNow(tr, idx);
  }

  function startPlaybackNow(tr, idx) {
    // Start audio playback FIRST before heavy Stage DOM/Artwork/Lyrics updates so playback begins instantly!
    if (state.wasapiExclusive) {
      startMpvTrack(tr, 0);
      emit("track", { track: tr, index: idx, queue: state.queue });
      schedulePlaylistPreload(900);
      return;
    }

    // Native Android OS MediaPlayer path (bypasses Chromium WebView FFmpegDemuxer / Format errors!)
    const hasNative = Boolean(window.AureliaAndroid && typeof window.AureliaAndroid.nativeAudioPlay === "function");
    if (hasNative) {
      const fmtLow = String(tr.format || "").toLowerCase();
      const nameLow = String(tr.file_name || tr.file_path || "").toLowerCase();
      const isVidFile = tr.media_type === "video"
        || ["m2ts", "mts", "m2t", "mkv", "mp4", "avi", "mov", "vob", "wmv", "flv"].includes(fmtLow)
        || /\.(m2ts|mts|m2t|mkv|mp4|avi|mov|vob|wmv|flv)$/i.test(nameLow);
      if (isVidFile && typeof window.AureliaAndroid.openNativeVideoPlayer === "function") {
        state.isPlaying = false;
        emit("playstate", { isPlaying: false });
        const httpVidUrl = `${window.location.origin}/api/stream/${tr.id}`;
        window.AureliaAndroid.openNativeVideoPlayer(String(tr.file_path || ""), httpVidUrl, String(tr.title || "Video"), "auto");
        return;
      }
      nativePos = 0;
      nativeDur = tr.duration || 0;
      state.isPlaying = true;
      const isWav = fmtLow === "wav" || fmtLow === "wave";
      const wavSr = Number(tr.sample_rate || 44100);
      const wavBd = Number(tr.bit_depth || 16);
      // Standard 16-bit / <=48kHz PCM WAV plays directly via Android ContentResolver (just like FLAC),
      // EXCEPT Google Drive files which MUST stream via local 2-minute progressive HTTP buffer!
      const wavNeedsServerDecode = isWav && (wavSr > 48000 || wavBd > 16);
      const needsServerDecode = isGoogleDriveTrack(tr) || wavNeedsServerDecode || fmtLow === "dsf" || fmtLow === "dff" || fmtLow === "dsd" || fmtLow === "aiff" || fmtLow === "aif" || fmtLow === "nrg" || Boolean(tr.container_path);
      const directPath = needsServerDecode ? "" : String(tr.file_path || "");
      const httpUrl = `${window.location.origin}/api/stream/${tr.id}`;
      try {
        window.AureliaAndroid.nativeAudioSetVolume(state.muted ? 0 : Math.max(0.05, state.volume || 1.0));
        window.AureliaAndroid.nativeAudioPlay(directPath, httpUrl);
        startNativePoll();
      } catch (err) {
        reportOutputError(`Không phát được ${tr.format}: ${err.message || err}`);
      }
      emit("playstate", { isPlaying: true });
      emit("track", { track: tr, index: idx, queue: state.queue });
      schedulePlaylistPreload(900);
      return;
    }

    ensureWebAudio();
    if (IS_ANDROID) {
      audioEl.muted = state.muted;
      audioEl.volume = state.muted ? 0 : Math.max(0.05, state.volume || 1.0);
    }
    audioEl.src = `/api/stream/${tr.id}`;
    audioEl.playbackRate = state.playbackRate || 1.0;
    if (IS_ANDROID) {
      try { audioEl.load(); } catch {}
    }
    audioEl.play().catch((err) => {
      console.warn("Play interrupted:", err);
      if (err && err.name !== "AbortError") {
        reportOutputError(`Không thể xuất âm thanh ra thiết bị đầu ra (${err.name || "Lỗi phát"}): ${err.message || "Kiểm tra lại loa / DAC."}`);
      }
    });
    emit("track", { track: tr, index: idx, queue: state.queue });
    schedulePlaylistPreload(850);
    // Defer play-history DB write slightly so it never contends with initial stream buffering
    const recId = tr.id;
    const recDur = tr.duration || 0;
    setTimeout(() => {
      if (currentTrack()?.id === recId) {
        window.AureliaAPI.recordPlay(recId, recDur).catch(() => {});
      }
    }, 800);
  }

  function togglePlay() {
    const tr = currentTrack();
    if (!tr) {
      emit("requestDefaultTrack");
      return;
    }
    if (state.wasapiExclusive) {
      if (!state.mpvLive || !state.mpvLive.running) {
        startMpvTrack(tr, mpvTimePos || 0);
        return;
      }
      window.AureliaAPI.mpvControl("toggle")
        .then((res) => {
          state.mpvLive = res.state || state.mpvLive;
          state.isPlaying = Boolean(res.state?.playing);
          emit("playstate", { isPlaying: state.isPlaying });
        })
        .catch(() => {
          startMpvTrack(tr, mpvTimePos || 0);
        });
      return;
    }

    if (HAS_ANDROID_NATIVE_AUDIO) {
      if (state.isPlaying) {
        state.isPlaying = false;
        stopNativePoll();
        try { window.AureliaAndroid.nativeAudioPause(); } catch {}
        emit("playstate", { isPlaying: false });
      } else {
        state.isPlaying = true;
        try {
          if (nativeDur <= 0 && nativePos <= 0.01) {
            playIndex(state.currentIndex >= 0 ? state.currentIndex : 0);
            return;
          }
          window.AureliaAndroid.nativeAudioResume();
          startNativePoll();
        } catch {}
        emit("playstate", { isPlaying: true });
      }
      return;
    }

    ensureWebAudio();
    if (audioEl.paused) {
      if (IS_ANDROID) {
        audioEl.muted = state.muted;
        audioEl.volume = state.muted ? 0 : Math.max(0.05, state.volume || 1.0);
        if (!audioEl.getAttribute("src") && tr) {
          audioEl.src = `/api/stream/${tr.id}`;
          try { audioEl.load(); } catch {}
        }
      }
      audioEl.play().catch((err) => {
        if (err && err.name !== "AbortError") {
          reportOutputError(`Không thể phát ra thiết bị đầu ra âm thanh: ${err.message || "Vui lòng kiểm tra loa / DAC."}`);
        }
      });
    } else {
      audioEl.pause();
    }
  }

  function stop() {
    if (HAS_ANDROID_NATIVE_AUDIO) {
      stopNativePoll();
      nativePos = 0;
      state.isPlaying = false;
      try { window.AureliaAndroid.nativeAudioStop(); } catch {}
      emit("playstate", { isPlaying: false });
      emit("time", { currentTime: 0, duration: currentTrack()?.duration || 0 });
      return;
    }
    if (state.wasapiExclusive || state.mpvLive?.running) {
      stopMpvPolling();
      mpvPlaySeq++;
      mpvTimePos = 0;
      state.isPlaying = false;
      state.mpvLive = null;
      window.AureliaAPI.mpvControl("stop").catch(() => {});
      emit("playstate", { isPlaying: false });
      emit("time", { currentTime: 0, duration: currentTrack()?.duration || 0 });
    }
    if (audioEl) {
      const b = getCueBounds(currentTrack());
      audioEl.pause();
      audioEl.currentTime = b.isCue ? b.start : 0;
      if (!state.wasapiExclusive) {
        const effDur = b.isCue && b.end > b.start ? b.end - b.start : (audioEl.duration || currentTrack()?.duration || 0);
        emit("time", { currentTime: 0, duration: effDur });
      }
    }
  }

  function next(auto = false) {
    if (!state.queue.length) return;
    if (state.shuffle && state.queue.length > 1) {
      let n = state.currentIndex;
      while (n === state.currentIndex) {
        n = Math.floor(Math.random() * state.queue.length);
      }
      playIndex(n);
      return;
    }
    if (state.currentIndex + 1 < state.queue.length) {
      playIndex(state.currentIndex + 1);
    } else if (state.repeat === "all" || !auto) {
      playIndex(0);
    } else {
      stop();
    }
  }

  function prev() {
    if (!state.queue.length) return;
    const curTime = state.wasapiExclusive ? mpvTimePos : audioEl ? audioEl.currentTime : 0;
    if (curTime > 3) {
      if (state.wasapiExclusive) {
        mpvTimePos = 0;
        window.AureliaAPI.mpvControl("seek", 0).catch(() => {});
        emit("time", { currentTime: 0, duration: mpvDuration || currentTrack()?.duration || 0 });
      } else if (audioEl) {
        audioEl.currentTime = 0;
      }
      return;
    }
    const target = state.currentIndex - 1 >= 0 ? state.currentIndex - 1 : state.queue.length - 1;
    playIndex(target);
  }

  function seekToRatio(ratio) {
    const r = Math.max(0, Math.min(1, Number(ratio) || 0));
    if (HAS_ANDROID_NATIVE_AUDIO) {
      const dur = nativeDur || currentTrack()?.duration || 0;
      if (dur <= 0) return;
      nativePos = r * dur;
      try { window.AureliaAndroid.nativeAudioSeek(nativePos); } catch {}
      emit("time", { currentTime: nativePos, duration: dur });
      return;
    }
    if (state.wasapiExclusive) {
      const dur = mpvDuration || currentTrack()?.duration || 0;
      if (dur <= 0) return;
      const sec = r * dur;
      mpvTimePos = sec;
      window.AureliaAPI.mpvControl("seek", sec).catch(() => {});
      emit("time", { currentTime: sec, duration: dur });
      return;
    }
    if (!audioEl || !isFinite(audioEl.duration) || audioEl.duration <= 0) return;
    const b = getCueBounds(currentTrack());
    if (b.isCue) {
      const segEnd = b.end > b.start ? Math.min(audioEl.duration, b.end) : audioEl.duration;
      audioEl.currentTime = b.start + r * Math.max(0, segEnd - b.start);
    } else {
      audioEl.currentTime = Math.max(0, Math.min(audioEl.duration, r * audioEl.duration));
    }
  }

  function seekToSec(relSec) {
    const target = Math.max(0, Number(relSec) || 0);
    if (state.wasapiExclusive) {
      mpvTimePos = target;
      window.AureliaAPI.mpvControl("seek", target).catch(() => {});
      emit("time", { currentTime: target, duration: mpvDuration || currentTrack()?.duration || 0 });
      return;
    }
    if (!audioEl || !isFinite(audioEl.duration) || audioEl.duration <= 0) return;
    const b = getCueBounds(currentTrack());
    const absSec = b.isCue ? b.start + target : target;
    audioEl.currentTime = Math.max(b.start, Math.min(b.isCue && b.end > b.start ? b.end : audioEl.duration, absSec));
  }

  function seekBy(deltaSec) {
    if (state.wasapiExclusive) {
      const dur = mpvDuration || currentTrack()?.duration || 0;
      const sec = Math.max(0, dur > 0 ? Math.min(dur, mpvTimePos + deltaSec) : mpvTimePos + deltaSec);
      mpvTimePos = sec;
      window.AureliaAPI.mpvControl("seek", sec).catch(() => {});
      emit("time", { currentTime: sec, duration: dur });
      return;
    }
    if (!audioEl || !isFinite(audioEl.duration)) return;
    const b = getCueBounds(currentTrack());
    const minT = b.isCue ? b.start : 0;
    const maxT = b.isCue && b.end > b.start ? Math.min(audioEl.duration, b.end) : audioEl.duration;
    audioEl.currentTime = Math.max(minT, Math.min(maxT, audioEl.currentTime + deltaSec));
  }

  function setVolume(val) {
    state.volume = Math.max(0, Math.min(1, Number(val)));
    state.muted = state.volume === 0;
    if (HAS_ANDROID_NATIVE_AUDIO) {
      try { window.AureliaAndroid.nativeAudioSetVolume(state.muted ? 0 : state.volume); } catch {}
    }
    if (audioEl) {
      audioEl.volume = state.volume;
      audioEl.muted = state.muted;
    }
    if (state.wasapiExclusive && state.mpvLive?.running) {
      clearTimeout(mpvVolTimer);
      mpvVolTimer = setTimeout(() => {
        window.AureliaAPI.mpvControl("volume", Math.round(state.volume * 100)).catch(() => {});
        window.AureliaAPI.mpvControl("mute", state.muted).catch(() => {});
      }, 45);
    }
    emit("volume", { volume: state.volume, muted: state.muted });
  }

  function toggleMute() {
    state.muted = !state.muted;
    if (audioEl) audioEl.muted = state.muted;
    if (state.wasapiExclusive && state.mpvLive?.running) {
      window.AureliaAPI.mpvControl("mute", state.muted).catch(() => {});
    }
    emit("volume", { volume: state.volume, muted: state.muted });
  }

  function toggleShuffle() {
    state.shuffle = !state.shuffle;
    emit("modes", { shuffle: state.shuffle, repeat: state.repeat });
  }

  function cycleRepeat() {
    const order = ["off", "all", "one"];
    state.repeat = order[(order.indexOf(state.repeat) + 1) % order.length];
    emit("modes", { shuffle: state.shuffle, repeat: state.repeat });
  }

  function setEqEnabled(enabled) {
    state.eqEnabled = !!enabled;
    filters.forEach((f, i) => {
      f.gain.value = state.eqEnabled ? state.eqGains[i] : 0;
    });
    emit("eq", { enabled: state.eqEnabled, gains: [...state.eqGains] });
  }

  function setEqBand(idx, db) {
    state.eqGains[idx] = Math.max(-12, Math.min(12, Number(db)));
    if (filters[idx] && state.eqEnabled) {
      filters[idx].gain.value = state.eqGains[idx];
    }
    emit("eq", { enabled: state.eqEnabled, gains: [...state.eqGains] });
  }

  function applyEqPreset(name) {
    const preset = EQ_PRESETS[name];
    if (!preset) return;
    state.eqGains = [...preset];
    filters.forEach((f, i) => {
      f.gain.value = state.eqEnabled ? state.eqGains[i] : 0;
    });
    emit("eq", { enabled: state.eqEnabled, gains: [...state.eqGains], preset: name });
  }

  function setVinylCrackle(enabled) {
    state.vinylCrackle = !!enabled;
    updateCrackleGain();
    emit("crackle", { enabled: state.vinylCrackle });
  }

  function setPlaybackRate(rate) {
    const r = Math.max(0.88, Math.min(1.12, Number(rate) || 1.0));
    state.playbackRate = r;
    if (audioEl) {
      audioEl.playbackRate = r;
    }
    emit("rate", { playbackRate: r });
  }

  function playOnly() {
    if (!state.isPlaying) togglePlay();
  }

  function pauseOnly() {
    if (state.isPlaying) togglePlay();
  }

  function getSpectrum() {
    if (!state.isPlaying) return null;
    if (state.wasapiExclusive || !analyserMaster || !freqData) {
      // Reactive smooth Hi-Fi spectrum when playing via direct Android AudioTrack or WASAPI Exclusive
      const t = performance.now() * 0.0042;
      const gain = state.muted ? 0 : Math.max(0.25, state.volume);
      for (let i = 0; i < synthFreqBuf.length; i++) {
        const rolloff = Math.max(0.18, 1 - i / (synthFreqBuf.length * 1.15));
        const wave = 0.5 + 0.32 * Math.sin(t + i * 0.31) + 0.18 * Math.cos(t * 1.7 - i * 0.19);
        synthFreqBuf[i] = Math.round(Math.max(10, Math.min(230, wave * rolloff * 210 * gain)));
      }
      return synthFreqBuf;
    }
    analyserMaster.getByteFrequencyData(freqData);
    return freqData;
  }

  function getStereoLevels() {
    if (!state.isPlaying) return { left: 0, right: 0 };
    if (state.wasapiExclusive || !analyserL || !analyserR) {
      const t = performance.now() * 0.0055;
      const gain = state.muted ? 0 : Math.max(0.25, state.volume);
      return {
        left: Math.min(0.88, Math.max(0.16, (0.48 + 0.24 * Math.sin(t) + 0.12 * Math.sin(t * 2.3)) * gain)),
        right: Math.min(0.88, Math.max(0.16, (0.46 + 0.24 * Math.cos(t * 0.92) + 0.12 * Math.sin(t * 2.1)) * gain)),
      };
    }
    analyserL.getFloatTimeDomainData(timeDataL);
    analyserR.getFloatTimeDomainData(timeDataR);
    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < timeDataL.length; i++) {
      sumL += timeDataL[i] * timeDataL[i];
      sumR += timeDataR[i] * timeDataR[i];
    }
    const rmsL = Math.sqrt(sumL / timeDataL.length);
    const rmsR = Math.sqrt(sumR / timeDataR.length);
    return {
      left: Math.min(1, rmsL * 3.4),
      right: Math.min(1, rmsR * 3.4),
    };
  }

  return {
    EQ_FREQS,
    EQ_PRESETS,
    state,
    init,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    on: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    currentTrack,
    setWasapiExclusive,
    setQueueAndPlay,
    restoreQueue,
    addToQueue,
    playNextInQueue,
    removeFromQueue,
    moveQueueItem,
    clearQueue,
    playIndex,
    togglePlay,
    playOnly,
    pauseOnly,
    stop,
    next,
    prev,
    seekToRatio,
    seekToSec,
    seekBy,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    setEqEnabled,
    setEqBand,
    applyEqPreset,
    setVinylCrackle,
    setPlaybackRate,
    setPreloadCount,
    getPreloadCount: () => preloadCount,
    triggerPreloadNow: () => schedulePlaylistPreload(50),
    getSpectrum,
    getStereoLevels,
    getTiming: () => {
      const tr = currentTrack();
      if (state.wasapiExclusive) {
        return { currentTime: mpvTimePos, duration: mpvDuration || tr?.duration || 0 };
      }
      const b = getCueBounds(tr);
      const rawT = audioEl ? audioEl.currentTime || 0 : 0;
      const rawD = (audioEl && isFinite(audioEl.duration) && audioEl.duration) || tr?.duration || 0;
      if (b.isCue) {
        return {
          currentTime: Math.max(0, rawT - b.start),
          duration: b.end > b.start ? b.end - b.start : Math.max(0, rawD - b.start),
        };
      }
      return { currentTime: rawT, duration: rawD };
    },
  };
})();
