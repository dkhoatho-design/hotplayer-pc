/* 4 Switchable Museum-Grade Hi-Fi Player Interfaces:
   1. Modern Minimal
   2. Reloop RP-7000 MK2 Gold Limited Edition Vinyl Turntable (Picture Disc / Classic Vinyl)
   3. AKAI GX-635D Brushed-Silver & Rosewood Reel-to-Reel Studio Master Deck
   4. Maxell Brushed-Silver Perforated-Hub Cassette Deck
   With 60fps physics-based inertial motion, dynamic tape packs, and compact Focus/Zen HUD. */

window.AureliaPlayers = (() => {
  const { esc, fmtTime, fmtSampleRate, fmtQualityBadge, artUrl, monogram } = window.AureliaUtils;

  const MODE_LABELS = {
    modern: "Modern",
    vinyl: "Vinyl",
    reel: "Reel-to-Reel",
    cassette: "Cassette",
  };

  let currentMode = "reel";
  let cassetteTheme = "denon"; // Default: DENON DX1/90 (TYPE I) smoked acrylic matching reference!
  let vinylRpm = 33; // 33 or 45
  let vinylReverse = false;
  let vinylPictureDisc = false; // Default: Classic jet-black LP with spinning Album Cover Art in center!
  let reelSpeedIps = 19; // 9.5 (3-3/4 IPS) or 19 (7-1/2 IPS)
  let reelSizeInch = 10.5; // 10.5" or 7" reel size selector
  let reelPlayDir = 1; // 1 = Forward Play (▶), -1 = Reverse Play (◀)
  let akaiPitchPct = 0; // -6% .. +6% real playback speed pitch control
  let akaiCounterOffset = 0; // mechanical 4-digit counter reset offset
  let akaiTapeSelect = "wide"; // "wide" | "low" (Warm Analog vs Flat Reference)
  let akaiToneLevel = 0.5; // 0..1 right machined knob (Tone / EQ preamp)
  let akaiShuttleBurst = 0; // -1..+1 temporary fast REW/FF reel velocity burst
  let rtDimmer = false;
  let rtPeakMode = true;
  let chassisFinish = localStorage.getItem("aurelia_chassis_finish") || "auto"; // auto | champagne | silver | black
  let hw3dEnabled = localStorage.getItem("aurelia_hw_3d") !== "false";
  let deckZoom = Number(localStorage.getItem("aurelia_deck_zoom") || "1.0") || 1.0;
  deckZoom = Math.max(0.65, Math.min(1.5, deckZoom));
  let stageSwipePage = 0; // 0=Player, 1=Lyric, 2=Artist Bio, 3=Metadata (circular!)
  const SWIPE_PAGE_COUNT = 4;

  function setSwipePage(nextIdx, dir = 0) {
    const prev = stageSwipePage;
    stageSwipePage = ((Number(nextIdx) || 0) % SWIPE_PAGE_COUNT + SWIPE_PAGE_COUNT) % SWIPE_PAGE_COUNT;
    const shell = document.getElementById("stageDeckShell");
    if (!shell) return stageSwipePage;
    shell.dataset.activePage = String(stageSwipePage);

    shell.querySelectorAll(".stage-swipe-pill").forEach((pill) => {
      const active = Number(pill.dataset.spage) === stageSwipePage;
      pill.classList.toggle("active", active);
      pill.setAttribute("aria-selected", active ? "true" : "false");
    });

    const animClass = dir > 0 ? "swipe-in-from-right" : dir < 0 ? "swipe-in-from-left" : "";
    shell.querySelectorAll(".stage-swipe-page").forEach((pg) => {
      const isAct = Number(pg.dataset.spage) === stageSwipePage;
      pg.classList.remove("swipe-in-from-right", "swipe-in-from-left");
      pg.style.transform = "";
      pg.classList.toggle("active", isAct);
      if (isAct && animClass && prev !== stageSwipePage) {
        void pg.offsetWidth;
        pg.classList.add(animClass);
      }
    });

    if (stageSwipePage >= 1 && window.AureliaLyrics) {
      if (window.AureliaLyrics.renderSwipePages) window.AureliaLyrics.renderSwipePages();
      if (stageSwipePage === 1 && window.AureliaLyrics.scrollToCurrentNow) {
        window.AureliaLyrics.scrollToCurrentNow(false);
      }
      if (stageSwipePage === 2 && window.AureliaLyrics.ensureArtistBioLoaded) {
        window.AureliaLyrics.ensureArtistBioLoaded();
      }
    }
    return stageSwipePage;
  }

  function bindStageSwipe(shell) {
    if (!shell) return;
    shell.querySelectorAll(".stage-swipe-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        const target = Number(pill.dataset.spage) || 0;
        const dir = target === stageSwipePage ? 0 : (target > stageSwipePage ? 1 : -1);
        setSwipePage(target, dir);
      });
    });

    const viewport = shell.querySelector("#stageSwipeViewport");
    if (!viewport) return;

    const IGNORE_SEL =
      "input, textarea, select, button, a, .akai-big-knob-ring, .akai-knob-body, .ctf-big-knob, .ctf-big-knob-ring, .sl1200-pitch-well, .sl1200-pitch-thumb, .seek-slider, .vol-slider";

    // 1. Native Touch Swipe (Android / iOS / Touchscreens) with live horizontal drag feel
    let tStartX = 0;
    let tStartY = 0;
    let tActive = false;
    let tLockedHoriz = false;
    let tLockedVert = false;

    viewport.addEventListener(
      "touchstart",
      (e) => {
        if (!e.touches || e.touches.length !== 1) return;
        if (e.target && e.target.closest && e.target.closest(IGNORE_SEL)) return;
        tStartX = e.touches[0].clientX;
        tStartY = e.touches[0].clientY;
        tActive = true;
        tLockedHoriz = false;
        tLockedVert = false;
      },
      { passive: true }
    );

    viewport.addEventListener(
      "touchmove",
      (e) => {
        if (!tActive || !e.touches || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - tStartX;
        const dy = e.touches[0].clientY - tStartY;
        if (!tLockedHoriz && !tLockedVert) {
          if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.25) {
            tLockedHoriz = true;
          } else if (Math.abs(dy) > 12) {
            tLockedVert = true;
            return;
          }
        }
        if (tLockedHoriz) {
          const activePg = viewport.querySelector(".stage-swipe-page.active");
          if (activePg) {
            const clamped = Math.max(-90, Math.min(90, dx * 0.42));
            activePg.style.transform = `translate3d(${clamped.toFixed(1)}px, 0, 0)`;
          }
        }
      },
      { passive: true }
    );

    const endTouchSwipe = (e) => {
      if (!tActive) return;
      tActive = false;
      const activePg = viewport.querySelector(".stage-swipe-page.active");
      if (activePg) activePg.style.transform = "";
      if (tLockedVert) return;
      const touch = (e.changedTouches && e.changedTouches[0]) || null;
      if (!touch) return;
      const dx = touch.clientX - tStartX;
      const dy = touch.clientY - tStartY;
      if (Math.abs(dx) >= 46 && Math.abs(dx) > Math.abs(dy) * 1.35) {
        if (dx < 0) setSwipePage(stageSwipePage + 1, 1); // Swipe Left: Player -> Lyric -> Artist -> Metadata -> Player
        else setSwipePage(stageSwipePage - 1, -1); // Swipe Right: reverse cycle
      }
    };

    viewport.addEventListener("touchend", endTouchSwipe, { passive: true });
    viewport.addEventListener("touchcancel", () => {
      tActive = false;
      const activePg = viewport.querySelector(".stage-swipe-page.active");
      if (activePg) activePg.style.transform = "";
    }, { passive: true });

    // 2. Desktop Mouse Horizontal Drag Swipe (optional quick gesture on PC too)
    let mStartX = 0;
    let mStartY = 0;
    let mDown = false;
    viewport.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest(IGNORE_SEL)) return;
      // Don't hijack text selection inside Lyrics/Bio/Metadata unless user drags horizontally fast
      if (stageSwipePage !== 0 && e.target && e.target.closest && e.target.closest(".lyrics-view-body, .artist-bio-text, .meta-path-val")) return;
      mStartX = e.clientX;
      mStartY = e.clientY;
      mDown = true;
    });
    viewport.addEventListener("mouseup", (e) => {
      if (!mDown) return;
      mDown = false;
      const dx = e.clientX - mStartX;
      const dy = e.clientY - mStartY;
      if (Math.abs(dx) >= 68 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        if (dx < 0) setSwipePage(stageSwipePage + 1, 1);
        else setSwipePage(stageSwipePage - 1, -1);
      }
    });
    viewport.addEventListener("mouseleave", () => { mDown = false; });
  }

  /* ---------- Procedural Anisotropic Brushed-Aluminum Micro-Grain Textures ---------- */
  const metalTexCache = {};
  const spriteCache = {};

  function createBrushedMetalCanvas(baseR, baseG, baseB, variance, streakAlpha) {
    const size = 256;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    const img = ctx.createImageData(size, size);
    const data = img.data;
    // Deterministic fast PRNG so grain is crisp and uniform across restarts
    let seed = (baseR * 73856093) ^ (baseG * 19349663) ^ (baseB * 83492791);
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    // Row-coherent horizontal anisotropic hairline grain (real CNC-brushed aluminum!)
    for (let y = 0; y < size; y++) {
      const rowBias = (rand() - 0.5) * variance * 1.45;
      let run = rowBias;
      for (let x = 0; x < size; x++) {
        // Horizontal correlation gives natural micro-brushed streaks instead of TV static
        run = run * 0.86 + ((rand() - 0.5) * variance * 0.9);
        const fine = (rand() - 0.5) * (variance * 0.35);
        const d = run + fine;
        const idx = (y * size + x) * 4;
        data[idx] = Math.max(0, Math.min(255, Math.round(baseR + d)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(baseG + d)));
        data[idx + 2] = Math.max(0, Math.min(255, Math.round(baseB + d)));
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Subtle fine machined horizontal hairline specular scratches
    for (let i = 0; i < 180; i++) {
      const y = Math.floor(rand() * size) + 0.5;
      const x = rand() * size;
      const len = 36 + rand() * 140;
      const light = rand() > 0.45;
      ctx.strokeStyle = light
        ? `rgba(255,255,255,${(streakAlpha * (0.4 + rand() * 0.6)).toFixed(3)})`
        : `rgba(0,0,0,${(streakAlpha * 0.7 * (0.3 + rand() * 0.7)).toFixed(3)})`;
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + len, y);
      ctx.stroke();
      if (x + len > size) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(x + len - size, y);
        ctx.stroke();
      }
    }
    return c;
  }

  function initBrushedMetalTextures() {
    if (metalTexCache.silver) return;
    metalTexCache.silver = createBrushedMetalCanvas(212, 216, 223, 22, 0.14);
    metalTexCache.champagne = createBrushedMetalCanvas(220, 208, 184, 20, 0.12);
    metalTexCache.black = createBrushedMetalCanvas(24, 27, 33, 12, 0.08);
    try {
      const root = document.documentElement.style;
      root.setProperty("--tex-metal-silver", `url(${metalTexCache.silver.toDataURL("image/png")})`);
      root.setProperty("--tex-metal-champagne", `url(${metalTexCache.champagne.toDataURL("image/png")})`);
      root.setProperty("--tex-metal-black", `url(${metalTexCache.black.toDataURL("image/png")})`);
    } catch {}
  }

  function applyBrushedMetalOverlay(ctx, fin, alpha = 0.42) {
    initBrushedMetalTextures();
    const src = metalTexCache[fin] || metalTexCache.silver;
    const pat = ctx.createPattern(src, "repeat");
    if (!pat) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = pat;
    ctx.fill();
    ctx.restore();
  }

  initBrushedMetalTextures();

  /* ---------- Pre-Rendered High-DPI Tape Pack & Molded Cassette Hub Sprites (Locked 60fps Silk) ---------- */
  function getTapePackSprite(kind) {
    if (spriteCache["pack_" + kind]) return spriteCache["pack_" + kind];
    const sz = 400;
    const c = document.createElement("canvas");
    c.width = sz;
    c.height = sz;
    const ctx = c.getContext("2d");
    const cx = sz / 2;
    const cy = sz / 2;
    const R = 194;

    const g = ctx.createRadialGradient(cx, cy, 38, cx, cy, R);
    if (kind === "cassette") {
      // Deep rich dark-brown ferric-oxide cassette tape pack
      g.addColorStop(0, "#170b05");
      g.addColorStop(0.28, "#311a0c");
      g.addColorStop(0.58, "#241208");
      g.addColorStop(0.84, "#3b2010");
      g.addColorStop(1, "#180b05");
    } else {
      // Deep rich dark espresso-brown 1/4" master ferric-oxide reel tape pack (matches AKAI photo!)
      g.addColorStop(0, "#150a05");
      g.addColorStop(0.32, "#2b170b");
      g.addColorStop(0.62, "#201007");
      g.addColorStop(0.88, "#331c0e");
      g.addColorStop(1, "#140904");
    }
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();

    // Silky ultra-fine wound deep-brown oxide micro-rings (rendered once into sprite -> zero per-frame jank!)
    for (let rr = 42; rr < R; rr += 1.9) {
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.strokeStyle =
        Math.round(rr) % 5 === 0
          ? "rgba(116, 72, 42, 0.22)"
          : "rgba(8, 3, 1, 0.38)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    // Subtle satin specular reflection across wound dark-brown magnetic tape pack
    const sheenPack = ctx.createLinearGradient(0, cy - R, 0, cy + R);
    sheenPack.addColorStop(0.0, "rgba(0,0,0,0.22)");
    sheenPack.addColorStop(0.42, "rgba(128,82,48,0.14)");
    sheenPack.addColorStop(0.55, "rgba(0,0,0,0.18)");
    sheenPack.addColorStop(1.0, "rgba(96,58,32,0.10)");
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = sheenPack;
    ctx.fill();

    // Subtle rotating satin oxide sheen sectors so pack motion reads gracefully & smoothly
    const sheen = ctx.createConicGradient ? ctx.createConicGradient(0.4, cx, cy) : null;
    if (sheen) {
      sheen.addColorStop(0.0, "rgba(255,232,202,0.00)");
      sheen.addColorStop(0.12, "rgba(255,232,202,0.09)");
      sheen.addColorStop(0.24, "rgba(255,232,202,0.00)");
      sheen.addColorStop(0.5, "rgba(255,232,202,0.00)");
      sheen.addColorStop(0.62, "rgba(255,232,202,0.08)");
      sheen.addColorStop(0.74, "rgba(255,232,202,0.00)");
      sheen.addColorStop(1.0, "rgba(255,232,202,0.00)");
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fillStyle = sheen;
      ctx.fill();
    }

    spriteCache["pack_" + kind] = c;
    return c;
  }

  function getCassHubSprite() {
    if (spriteCache.cassHub) return spriteCache.cassHub;
    const sz = 220;
    const c = document.createElement("canvas");
    c.width = sz;
    c.height = sz;
    const ctx = c.getContext("2d");
    const cx = sz / 2;
    const cy = sz / 2;

    // 1. Soft cast shadow behind molded hub flange
    ctx.beginPath();
    ctx.arc(cx, cy, 98, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(8, 10, 12, 0.55)";
    ctx.fill();

    // 2. Outer notched/scalloped molded ivory-white cassette reel flange (matches DENON DX1/90 photo!)
    const flangeGrad = ctx.createRadialGradient(cx - 18, cy - 18, 18, cx, cy, 95);
    flangeGrad.addColorStop(0, "#f5f4ef");
    flangeGrad.addColorStop(0.58, "#dbd9d0");
    flangeGrad.addColorStop(0.86, "#b4b1a6");
    flangeGrad.addColorStop(1, "#7b786e");
    ctx.beginPath();
    ctx.arc(cx, cy, 94, 0, Math.PI * 2);
    ctx.fillStyle = flangeGrad;
    ctx.fill();
    ctx.strokeStyle = "rgba(38, 36, 32, 0.72)";
    ctx.lineWidth = 3;
    ctx.stroke();

    // Fine radial molded ribs & tape-clamp clip recess around outer white ring
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 76, cy + Math.sin(a) * 76);
      ctx.lineTo(cx + Math.cos(a) * 91, cy + Math.sin(a) * 91);
      ctx.strokeStyle = i % 2 === 0 ? "rgba(255,255,255,0.45)" : "rgba(42,40,36,0.22)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    // Iconic tiny tape-leader clamp clip wedge on outer hub rim
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.42);
    ctx.fillStyle = "#524c42";
    ctx.fillRect(72, -8, 21, 16);
    ctx.fillStyle = "#c9c4b8";
    ctx.fillRect(75, -5, 14, 10);
    ctx.restore();

    // 3. Recessed molded inner ring collar
    ctx.beginPath();
    ctx.arc(cx, cy, 74, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(40, 38, 35, 0.55)";
    ctx.lineWidth = 3;
    ctx.stroke();

    // 4. Deep dark spindle well inside hub
    const wellGrad = ctx.createRadialGradient(cx, cy, 12, cx, cy, 68);
    wellGrad.addColorStop(0, "#101216");
    wellGrad.addColorStop(0.75, "#191c22");
    wellGrad.addColorStop(1, "#0b0d10");
    ctx.beginPath();
    ctx.arc(cx, cy, 68, 0, Math.PI * 2);
    ctx.fillStyle = wellGrad;
    ctx.fill();

    // 5. 6 Precision-Molded Tapered Trapezoidal White Drive Teeth with 3D Bevel Shading
    for (let i = 0; i < 6; i++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((i * Math.PI) / 3);

      // Subtle tooth shadow
      ctx.fillStyle = "rgba(0,0,0,0.65)";
      ctx.beginPath();
      ctx.moveTo(-11, -67);
      ctx.lineTo(11, -67);
      ctx.lineTo(8, -42);
      ctx.lineTo(-8, -42);
      ctx.closePath();
      ctx.fill();

      // Molded ivory-silver tapered spline tooth
      const tg = ctx.createLinearGradient(-9, -68, 9, -44);
      tg.addColorStop(0, "#ffffff");
      tg.addColorStop(0.55, "#dedcd4");
      tg.addColorStop(1, "#9b988e");
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.moveTo(-9.5, -68);
      ctx.lineTo(9.5, -68);
      ctx.lineTo(6.5, -45);
      ctx.lineTo(-6.5, -45);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 6. Machined Stainless-Steel Deck Capstan Spindle Hub + 3 Catch Fins
    const spGrad = ctx.createRadialGradient(cx - 8, cy - 8, 3, cx, cy, 34);
    spGrad.addColorStop(0, "#ffffff");
    spGrad.addColorStop(0.45, "#c5ccd8");
    spGrad.addColorStop(0.85, "#676f7e");
    spGrad.addColorStop(1, "#2a2f38");
    ctx.beginPath();
    ctx.arc(cx, cy, 32, 0, Math.PI * 2);
    ctx.fillStyle = spGrad;
    ctx.fill();
    ctx.strokeStyle = "#1a1e24";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Center spindle bore hole
    ctx.beginPath();
    ctx.arc(cx, cy, 13, 0, Math.PI * 2);
    ctx.fillStyle = "#16191f";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    spriteCache.cassHub = c;
    return c;
  }

  function effectiveFinish(mode = currentMode) {
    if (chassisFinish !== "auto") return chassisFinish;
    if (mode === "vinyl") return "silver";
    if (mode === "reel") return "silver";
    return "silver";
  }

  /* ---------- High-DPI Crisp Canvas Backing Helper (Zero Upscaling Blur + Mobile 60fps Fast!) ---------- */
  function prepareCrispCanvas(canvas, logicalW, logicalH) {
    const isMobile = Boolean(window.AureliaAndroid) || Math.min(window.innerWidth, window.innerHeight) <= 600;
    const cssW = isMobile
      ? Math.max(120, canvas.clientWidth || Math.min(logicalW, 420))
      : Math.max(logicalW, canvas.clientWidth || logicalW);
    const cssH = isMobile
      ? Math.max(48, canvas.clientHeight || Math.round(cssW * (logicalH / logicalW)))
      : Math.max(logicalH, canvas.clientHeight || logicalH);
    const dpr = Math.min(2.0, Math.max(1.5, window.devicePixelRatio || 1.5));
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (Math.abs(canvas.width - targetW) > 2 || Math.abs(canvas.height - targetH) > 2) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = isMobile ? "medium" : "high";
    ctx.scale(targetW / logicalW, targetH / logicalH);
    ctx.clearRect(0, 0, logicalW, logicalH);
    return ctx;
  }

  /* ---------- Exact Circle-to-Circle External Tangent Helper (Zero Kinks!) ---------- */
  function outerCircleTangent(x1, y1, r1, x2, y2, r2, side) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const d = Math.max(0.001, Math.hypot(dx, dy));
    const base = Math.atan2(dy, dx);
    const cosA = Math.max(-1, Math.min(1, (r1 - r2) / d));
    const ang = base + side * Math.acos(cosA);
    return {
      ang,
      x1: x1 + Math.cos(ang) * r1,
      y1: y1 + Math.sin(ang) * r1,
      x2: x2 + Math.cos(ang) * r2,
      y2: y2 + Math.sin(ang) * r2,
    };
  }

  /* ---------- Hair-Fine (-60% Thickness) Silky-Smooth Photorealistic Magnetic Tape ---------- */
  function drawPhotorealisticMagneticTape(ctx, buildPath, width, linearOffset, spanStartX = 0, spanEndX = 500) {
    ctx.save();
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;

    // 1. Hair-thin contact shadow just 0.55px beneath the taut ribbon
    ctx.save();
    ctx.translate(0, 0.55);
    buildPath();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.42)";
    ctx.lineWidth = width + 0.3;
    ctx.stroke();
    ctx.restore();

    // 2. Razor-crisp deep espresso-brown outer silhouette
    buildPath();
    ctx.strokeStyle = "#160a04";
    ctx.lineWidth = width + 0.35;
    ctx.stroke();

    // 3. Smooth continuous glossy deep dark-brown ferric oxide core with seamless cosine sheen
    const period = 84;
    const shift = ((linearOffset % period) + period) % period;
    const gStart = spanStartX - period + shift;
    const gEnd = spanEndX + period + shift;
    const totalSpan = Math.max(period, gEnd - gStart);
    const cycles = Math.max(3, Math.round(totalSpan / period));
    const samples = cycles * 8;
    const g = ctx.createLinearGradient(gStart, 0, gEnd, 0);
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const wave = 0.5 + 0.5 * Math.cos((i / 8) * Math.PI * 2);
      const r = Math.round(40 + wave * 42);
      const gr = Math.round(22 + wave * 24);
      const b = Math.round(11 + wave * 13);
      g.addColorStop(t, `rgb(${r},${gr},${b})`);
    }
    buildPath();
    ctx.strokeStyle = g;
    ctx.lineWidth = Math.max(1.05, width);
    ctx.stroke();

    // 4. Delicate 0.45px studio specular glint gliding smoothly along the top edge
    ctx.save();
    ctx.translate(0, -Math.max(0.18, width * 0.2));
    const gHi = ctx.createLinearGradient(gStart, 0, gEnd, 0);
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const peak = Math.pow(0.5 + 0.5 * Math.cos((i / 8) * Math.PI * 2 + 0.4), 3);
      const alpha = (0.08 + peak * 0.44).toFixed(3);
      gHi.addColorStop(t, `rgba(235, 194, 154, ${alpha})`);
    }
    buildPath();
    ctx.strokeStyle = gHi;
    ctx.lineWidth = Math.max(0.42, width * 0.34);
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }

  // Smooth 60fps/120fps physics animation state with jitter-filtered frame delta
  let rafId = null;
  let lastFrameTs = 0;
  let smoothDt = 0.0166;
  let motorSpeed = 0; // 0..1 inertial angular velocity
  let vinylAngle = 0;
  let vinylArmAngle = 0;
  let reelAngleL = 0;
  let reelAngleR = 0;
  let rollerAngle = 0;
  let pinchAngle = 0;
  let tapeLinearPos = 0; // Linear pixel offset driving the visible moving magnetic tape ribbon!
  let cassAngleL = 0;
  let cassAngleR = 0;
  let cassRollerAngle = 0;
  let cassTapePos = 0;
  let smoothL = 0;
  let smoothR = 0;
  let fluroPeakL = 0;
  let fluroPeakR = 0;
  let peakHold = new Float32Array(64);
  const pr101ReelCache = {};

  function setMode(mode) {
    if (!MODE_LABELS[mode]) return;
    currentMode = mode;
    document.querySelectorAll("#barModeSwitcher .mode-pill, #stageModeTabs .stage-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === mode);
    });
    const barLabel = document.getElementById("barModeLabel");
    if (barLabel) barLabel.textContent = MODE_LABELS[mode];
    const stageLabel = document.getElementById("stageModeLabel");
    if (stageLabel) stageLabel.textContent = MODE_LABELS[mode];
    const navBadge = document.getElementById("navPlayerBadge");
    if (navBadge) navBadge.textContent = MODE_LABELS[mode];
    window.AureliaAPI.updateSettings({ player_mode: mode }).catch(() => {});
  }

  function getMode() {
    return currentMode;
  }

  function setCassetteTheme(theme) {
    cassetteTheme = theme || "denon";
    window.AureliaAPI.updateSettings({ cassette_theme: cassetteTheme }).catch(() => {});
  }

  function stopAnim() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastFrameTs = 0;
  }

  /* ---------- Authentic Cream-Dial AKAI Vintage Analog VU Meter ---------- */
  function drawAnalogVU(canvas, level, channelLabel, creamStyle = false) {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 160;
    const h = canvas.clientHeight || 72;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (creamStyle) {
      const bg = ctx.createRadialGradient(w * 0.5, h * 0.9, 6, w * 0.5, h * 0.45, w * 0.72);
      bg.addColorStop(0, "#fff8e0");
      bg.addColorStop(0.65, "#efe1ba");
      bg.addColorStop(1, "#c7b488");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
    } else {
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.92, 6, w * 0.5, h * 0.52, w * 0.62);
      grad.addColorStop(0, "rgba(255, 206, 120, 0.32)");
      grad.addColorStop(1, "rgba(18, 14, 9, 0.08)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    const cx = w / 2;
    const cy = h + 16;
    const radius = Math.min(w * 0.44, h * 0.96);
    const startAng = -Math.PI * 0.78;
    const endAng = -Math.PI * 0.22;
    const span = endAng - startAng;

    // Safe scale arc
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAng, startAng + span * 0.68);
    ctx.strokeStyle = creamStyle ? "#242019" : "rgba(242, 219, 174, 0.7)";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Red +dB peak arc
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAng + span * 0.68, endAng);
    ctx.strokeStyle = "#c9352b";
    ctx.lineWidth = 2.6;
    ctx.stroke();

    const ticks = ["20", "10", "7", "5", "3", "0", "3", "5"];
    ticks.forEach((lbl, idx) => {
      const frac = idx / (ticks.length - 1);
      const ang = startAng + span * frac;
      const isRed = frac >= 0.68;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * (radius - 5.5), cy + Math.sin(ang) * (radius - 5.5));
      ctx.lineTo(cx + Math.cos(ang) * (radius + 2.5), cy + Math.sin(ang) * (radius + 2.5));
      ctx.strokeStyle = isRed ? "#c9352b" : creamStyle ? "#242019" : "rgba(248,232,198,0.85)";
      ctx.lineWidth = 1.1;
      ctx.stroke();

      const lx = cx + Math.cos(ang) * (radius - 13);
      const ly = cy + Math.sin(ang) * (radius - 13);
      ctx.fillStyle = isRed ? "#c9352b" : creamStyle ? "#242019" : "rgba(242,224,188,0.88)";
      ctx.font = "700 8px Consolas, monospace";
      ctx.textAlign = "center";
      ctx.fillText(lbl, lx, ly + 3);
    });

    ctx.fillStyle = creamStyle ? "#2d261b" : "rgba(232, 194, 126, 0.9)";
    ctx.font = "700 10px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(channelLabel ? `VU` : "VU", cx, h - 10);

    const clamped = Math.max(0, Math.min(1, level));
    const needleAng = startAng + span * clamped;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(needleAng) * (radius + 2), cy + Math.sin(needleAng) * (radius + 2));
    ctx.strokeStyle = creamStyle ? "#181512" : "#fff5dc";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Subtle glass top bevel shadow
    const topShade = ctx.createLinearGradient(0, 0, 0, h * 0.25);
    topShade.addColorStop(0, "rgba(0,0,0,0.28)");
    topShade.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = topShade;
    ctx.fillRect(0, 0, w, h * 0.25);
    ctx.restore();
  }

  function drawModernSpectrum(canvas) {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 500;
    const h = canvas.clientHeight || 116;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = "rgba(255, 255, 255, 0.045)";
    ctx.lineWidth = 1;
    for (let g = 1; g <= 3; g++) {
      const gy = Math.round((h / 4) * g) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    const data = window.AureliaAudio.getSpectrum();
    const bars = 64;
    const gap = 2.5;
    const barW = Math.max(2, (w - gap * (bars - 1)) / bars);

    for (let i = 0; i < bars; i++) {
      let norm = 0.03;
      if (data) {
        const idx = Math.floor((i / bars) * (data.length * 0.78));
        norm = Math.max(0.03, data[idx] / 255);
      }
      peakHold[i] = norm > peakHold[i] ? norm : Math.max(norm, peakHold[i] - 0.0085);

      const bh = norm * (h - 10);
      const x = i * (barW + gap);
      const y = h - bh;

      const grad = ctx.createLinearGradient(0, y, 0, h);
      grad.addColorStop(0, "#f2cf8c");
      grad.addColorStop(0.55, "#d8a452");
      grad.addColorStop(1, "rgba(104, 197, 232, 0.22)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, bh, 2.5);
      ctx.fill();

      const py = h - peakHold[i] * (h - 10) - 3;
      ctx.fillStyle = "rgba(255, 236, 196, 0.92)";
      ctx.fillRect(x, Math.max(1, py), barW, 2);
    }
    ctx.restore();
  }

  function computePlaylistProgress(currentTime, duration) {
    const aud = window.AureliaAudio && window.AureliaAudio.state;
    const queue = (aud && Array.isArray(aud.queue)) ? aud.queue : [];
    const curIdx = (aud && typeof aud.currentIndex === "number") ? aud.currentIndex : -1;
    const trackProg = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
    if (!queue.length || curIdx < 0) return trackProg;
    if (queue.length === 1) return trackProg;

    let totalSec = 0;
    let elapsedSec = 0;
    for (let i = 0; i < queue.length; i++) {
      const tr = queue[i];
      const d = (i === curIdx && duration > 0)
        ? duration
        : (Number(tr && tr.duration) > 0 ? Number(tr.duration) : 210);
      totalSec += d;
      if (i < curIdx) elapsedSec += d;
      else if (i === curIdx) elapsedSec += Math.min(d, Math.max(0, currentTime));
    }
    return totalSec > 0 ? Math.max(0, Math.min(1, elapsedSec / totalSec)) : trackProg;
  }

  function computeVinylTargetArmDeg(isPlaying, currentTime, duration) {
    const aud = window.AureliaAudio && window.AureliaAudio.state;
    const hasTrack = Boolean(aud && aud.queue && aud.queue.length && aud.currentIndex >= 0);
    if (!hasTrack) return 0;
    if (!isPlaying && currentTime <= 0.05 && aud.currentIndex <= 0) return 0;
    const lpProg = computePlaylistProgress(currentTime, duration);
    // Lengthened (+10%) SL-1200 tonearm exact geometry:
    // 24.5 deg = outer black LP lead-in groove (r = 26.72)
    // 41.5 deg = inner run-out groove tight beside center album cover label (r = 10.68)
    return 24.5 + lpProg * 17.0;
  }

  function startAnimLoop() {
    stopAnim();
    function tick(now) {
      const rawDt = lastFrameTs ? Math.min(0.1, Math.max(0.004, (now - lastFrameTs) / 1000)) : 0.0166;
      lastFrameTs = now;
      // Exponentially filter DWM frame-time micro-jitter without slowing down real-time rotation
      smoothDt += (rawDt - smoothDt) * 0.32;
      const dt = smoothDt;

      const isPlaying = window.AureliaAudio.state.isPlaying;
      const targetMotor = isPlaying ? 1 : 0;
      motorSpeed += (targetMotor - motorSpeed) * (isPlaying ? Math.min(1, dt * 3.4) : Math.min(1, dt * 2.2));
      if (motorSpeed < 0.0015 && !isPlaying) motorSpeed = 0;

      const levels = window.AureliaAudio.getStereoLevels();
      smoothL += (levels.left - smoothL) * (levels.left > smoothL ? 0.34 : 0.16);
      smoothR += (levels.right - smoothR) * (levels.right > smoothR ? 0.34 : 0.16);

      const { currentTime, duration } = window.AureliaAudio.getTiming();
      const playlistProgress = computePlaylistProgress(currentTime, duration);

      if (currentMode === "modern") {
        drawModernSpectrum(document.getElementById("modernSpectrumCanvas"));
      } else if (currentMode === "vinyl") {
        const rpmScale = vinylRpm === 45 ? 1.35 : 1.0;
        const dir = vinylReverse ? -1 : 1;
        // Authentic 33 1/3 RPM = 200 deg/s? Visual hi-fi 78 deg/s is silky smooth without strobing
        vinylAngle = (vinylAngle + dir * dt * 84 * rpmScale * motorSpeed + 360) % 360;
        const disc = document.getElementById("vinylDiscEl");
        if (disc) disc.style.transform = `rotate3d(0, 0, 1, ${vinylAngle.toFixed(3)}deg)`;
        const strobe = document.getElementById("vinylStrobeRim");
        if (strobe) strobe.style.transform = `rotate3d(0, 0, 1, ${vinylAngle.toFixed(3)}deg)`;

        const arm = document.getElementById("vinylArmEl");
        if (arm) {
          const targetDeg = computeVinylTargetArmDeg(isPlaying, currentTime, duration);
          vinylArmAngle += (targetDeg - vinylArmAngle) * Math.min(1, dt * 6.0);
          if (Math.abs(targetDeg - vinylArmAngle) < 0.02) vinylArmAngle = targetDeg;
          arm.style.transform = `rotate(${vinylArmAngle.toFixed(2)}deg)`;
        }

        // Sync Vinyl vertical Volume Fader with live volume state
        const vAud = window.AureliaAudio.state;
        const vLvl = vAud.muted ? 0 : Math.max(0, Math.min(1, Number(vAud.volume) || 0));
        const topPct = (90 - vLvl * 80).toFixed(1) + "%";
        const vCap = document.getElementById("vinylVolCap");
        if (vCap) vCap.style.top = topPct;
        const vLed = document.getElementById("vinylVolLed");
        if (vLed) {
          vLed.style.top = topPct;
          vLed.classList.toggle("muted", vLvl <= 0.001);
        }
        const vFill = document.getElementById("vinylVolFill");
        if (vFill) vFill.style.height = (vLvl * 84).toFixed(1) + "%";
        const vPctEl = document.getElementById("vinylVolPct");
        if (vPctEl) vPctEl.textContent = vLvl <= 0.001 ? "MUTE" : `${Math.round(vLvl * 100)}%`;
      } else if (currentMode === "reel") {
        const pitchMul = 1 + akaiPitchPct / 100;
        const speedMul = (reelSpeedIps === 19 ? 1.28 : 0.78) * pitchMul;
        const sizeMul = reelSizeInch === 7 ? 1.24 : 1.0;
        if (Math.abs(akaiShuttleBurst) > 0.01) {
          akaiShuttleBurst *= Math.pow(0.08, dt);
        } else {
          akaiShuttleBurst = 0;
        }
        const effVel = reelPlayDir * motorSpeed + akaiShuttleBurst * 4.2;
        // Authentic directional tape-area conservation across the entire playlist:
        // - Forward Play (reelPlayDir = +1): Left starts full -> unwinds to Right (tapeProgress = playlistProgress)
        // - Reverse Play (reelPlayDir = -1): Right starts full -> unwinds to Left (tapeProgress = 1 - playlistProgress)
        const effectiveTapeProg = reelPlayDir === 1 ? playlistProgress : (1 - playlistProgress);
        const rMinN = 0.37, rMaxN = 1.0;
        const rL = Math.sqrt(rMinN * rMinN + (1 - effectiveTapeProg) * (rMaxN * rMaxN - rMinN * rMinN));
        const rR = Math.sqrt(rMinN * rMinN + effectiveTapeProg * (rMaxN * rMaxN - rMinN * rMinN));
        // Authentic AKAI GX-635D bidirectional rigid-body kinematics:
        // - Forward (+1): Reels & tension rollers spin CCW (-), pinch roller CW (+), tape moves L -> R (+)
        // - Reverse (-1): Reels & tension rollers spin CW (+), pinch roller CCW (-), tape moves R -> L (-)
        reelAngleL = (reelAngleL - dt * (62 / rL) * speedMul * sizeMul * effVel + 720) % 360;
        reelAngleR = (reelAngleR - dt * (62 / rR) * speedMul * sizeMul * effVel + 720) % 360;
        rollerAngle = (rollerAngle - dt * 185 * speedMul * effVel + 720) % 360;
        pinchAngle = (pinchAngle + dt * 240 * speedMul * effVel + 720) % 360;
        tapeLinearPos = (tapeLinearPos + dt * 112 * speedMul * effVel + 4800) % 4800;

        drawAkaiGX635UpperDeck(
          document.getElementById("akaiUpperCanvas"),
          effectiveTapeProg,
          currentTime,
          isPlaying
        );
        drawAkaiAmberVU(document.getElementById("akaiVuL"), smoothL, "L");
        drawAkaiAmberVU(document.getElementById("akaiVuR"), smoothR, "R");

        // Sync OUTPUT rotary volume knob pointer angle (-135deg to +135deg)
        const volKnob = document.getElementById("akaiOutKnobRot");
        if (volKnob) {
          const v = window.AureliaAudio.state.muted ? 0 : window.AureliaAudio.state.volume;
          volKnob.style.transform = `rotate(${(-135 + v * 270).toFixed(1)}deg)`;
        }
        const toneKnob = document.getElementById("akaiToneKnobRot");
        if (toneKnob) {
          toneKnob.style.transform = `rotate(${(-135 + akaiToneLevel * 270).toFixed(1)}deg)`;
        }
      } else if (currentMode === "cassette") {
        // Conservation of cassette tape area across entire playlist (Left full -> Right empty -> swaps smoothly)
        const cMinN = 0.45, cMaxN = 1.0;
        const cL = Math.sqrt(cMinN * cMinN + (1 - playlistProgress) * (cMaxN * cMaxN - cMinN * cMinN));
        const cR = Math.sqrt(cMinN * cMinN + playlistProgress * (cMaxN * cMaxN - cMinN * cMinN));
        // Exact cassette kinematics (tape runs Left -> Right along bottom bridge & under rollers):
        // - Left Supply & Right Take-Up Hubs: left rim DOWN / right rim UP => CCW (-)
        // - Corner Guide Rollers & Head-Window Pinch Rollers: tape contacts bottom rim L->R => CCW (-)
        cassAngleL = (cassAngleL - dt * (48 / cL) * motorSpeed + 360) % 360;
        cassAngleR = (cassAngleR - dt * (48 / cR) * motorSpeed + 360) % 360;
        cassRollerAngle = (cassRollerAngle - dt * 155 * motorSpeed + 360) % 360;
        cassTapePos = (cassTapePos + dt * 58 * motorSpeed) % 4800;

        drawCTF1000CassetteBay(
          document.getElementById("ctf1000CassCanvas"),
          playlistProgress,
          window.AureliaAudio.currentTrack(),
          isPlaying
        );

        // Update 3-digit mechanical counter (000..999)
        const c3 = document.getElementById("ctfDrumCounter");
        if (c3) {
          const val = String(Math.min(999, Math.max(0, Math.floor(currentTime)))).padStart(3, "0");
          c3.innerHTML = `<span>${val[0]}</span><span>${val[1]}</span><span>${val[2]}</span>`;
        }

        // Sync VOLUME rotary knob angle (-135deg to +135deg)
        const cVol = document.getElementById("ctfVolKnob");
        if (cVol) {
          const v = window.AureliaAudio.state.muted ? 0 : window.AureliaAudio.state.volume;
          cVol.style.transform = `rotate(${(-135 + v * 270).toFixed(1)}deg)`;
        }

        // Live Peak +5 dB Red Jewel LED
        const peakLed = document.getElementById("ctfPeakLed");
        if (peakLed) {
          peakLed.classList.toggle("red-on", Math.max(smoothL, smoothR) > 0.72);
        }

        drawPioneerCTVU(document.getElementById("ctfVuL"), smoothL);
        drawPioneerCTVU(document.getElementById("ctfVuR"), smoothR);
      }

      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
  }

  /* ---------- Compact Single-Line Technical Signal Strip ---------- */
  function renderSignalStrip(track) {
    const fmt = track ? track.format : "—";
    const sr = track ? fmtSampleRate(track.sample_rate, track.is_dsd) : "—";
    const bd = track ? (track.is_dsd ? "1-bit DSD" : track.bit_depth ? `${track.bit_depth}-bit` : "—") : "—";
    const isExt = window.AureliaAudio.state.wasapiExclusive;
    const live = window.AureliaAudio.state.mpvLive;
    const outLabel = isExt
      ? (live?.device_name || window.AureliaAudio.state.outputLabel || "WASAPI Exclusive")
      : "Web Audio Hi-Fi DSP";
    return `
      <div class="signal-strip">
        <div class="sig-cell"><div class="sig-k">Định dạng</div><div class="sig-v accent">${esc(fmt)}</div></div>
        <div class="sig-cell"><div class="sig-k">Sample Rate</div><div class="sig-v">${esc(sr)}</div></div>
        <div class="sig-cell"><div class="sig-k">Bit Depth</div><div class="sig-v">${esc(bd)}</div></div>
        <div class="sig-cell"><div class="sig-k">Đầu ra</div><div class="sig-v" style="${isExt ? "color:var(--success);" : ""}" title="${esc(outLabel)}">${esc(outLabel)}</div></div>
      </div>
    `;
  }

  /* ---------- Slim Compact HUD Strip below Photorealistic Hardware ---------- */
  function renderCompactHud(track, isPlaying, extraHtml = "") {
    const title = track ? track.title : "Chưa chọn bản nhạc";
    const artist = track ? `${track.artist}${track.album ? " · " + track.album : ""}` : "Chọn bài từ Thư viện hoặc nhấn Play";
    const badge = track ? fmtQualityBadge(track) : "HI-RES";
    return `
      <div class="compact-hud-bar">
        <div class="compact-hud-info">
          <span class="badge ${track?.is_dsd ? "dsd" : "hires"}" style="flex-shrink:0;">${esc(badge)}</span>
          <span class="compact-hud-title" title="${esc(title)}">${esc(title)}</span>
          <span class="compact-hud-artist" title="${esc(artist)}">${esc(artist)}</span>
        </div>
        <div class="compact-hud-actions">
          ${extraHtml}
          <button class="hud-mini-btn" data-transport="prev" title="Bài trước">⏮</button>
          <button class="hud-mini-btn ${isPlaying ? "active" : ""}" data-transport="toggle" title="Phát / Tạm dừng">${isPlaying ? "❚❚" : "▶"}</button>
          <button class="hud-mini-btn" data-transport="stop" title="Dừng">■</button>
          <button class="hud-mini-btn" data-transport="next" title="Bài kế">⏭</button>
        </div>
      </div>
    `;
  }

  /* ==========================================================================
     DECK 1: MODERN MINIMAL
     ========================================================================== */
  function renderModernDeck(track, isPlaying) {
    const art = artUrl(track);
    const title = track ? track.title : "Sẵn sàng thưởng thức Hi-Fi";
    const artist = track ? `${track.artist} · ${track.album}` : "Chọn bản nhạc từ Thư viện hoặc nhấn Play";
    const badge = track ? fmtQualityBadge(track) : "HI-RES AUDIO";

    return `
      ${art ? `<div class="deck-ambient-glow" style="background-image:url('${art}')"></div>` : ""}
      <div class="modern-layout">
        <div class="modern-artwork ${isPlaying ? "playing" : ""}">
          ${art ? `<img src="${art}" alt="${esc(title)}" />` : `<div class="art-fallback">${esc(monogram(title))}</div>`}
          <div class="artwork-glass-rim"></div>
        </div>
        <div class="modern-info">
          <span class="badge ${track?.is_dsd ? "dsd" : "hires"}">${esc(badge)}</span>
          <h2>${esc(title)}</h2>
          <div class="modern-artist">${esc(artist)}</div>
          <div class="spectrum-box"><canvas id="modernSpectrumCanvas"></canvas></div>
        </div>
      </div>
    `;
  }

  /* ==========================================================================
     DECK 2: TECHNICS SL-1200M7GL GOLD LIMITED EDITION VINYL TURNTABLE
     Brushed champagne-gold chassis + Jet-black LP with spinning center cover art
     ========================================================================== */
  function buildGoldStrobeSvg(finish) {
    let dots = "";
    const cx = 250;
    const cy = 250;
    const isChamp = finish === "champagne";
    const dotFill = isChamp ? "#fbf5e6" : "#f4f7fc";
    const dotStroke = isChamp ? "#7c6b4d" : "#4b5362";
    // Keep all rings & bevel stroke strictly inside viewBox 0..500 (outermost r <= 248) so platter is 100% round, never clipped!
    const rings = [
      { r: 242.5, n: 108, rad: 1.45, op: 0.9 },
      { r: 236.0, n: 72, rad: 2.45, op: 0.98 },
      { r: 229.0, n: 108, rad: 1.4, op: 0.88 },
    ];
    rings.forEach((ring) => {
      for (let i = 0; i < ring.n; i++) {
        const a = (i / ring.n) * Math.PI * 2;
        const x = (cx + Math.cos(a) * ring.r).toFixed(1);
        const y = (cy + Math.sin(a) * ring.r).toFixed(1);
        dots += `<circle cx="${x}" cy="${y}" r="${ring.rad}" fill="${dotFill}" stroke="${dotStroke}" stroke-width="0.4" opacity="${ring.op}"/>`;
      }
    });
    const stops = isChamp
      ? `<stop offset="86%" stop-color="#9e8e70"/><stop offset="92%" stop-color="#e5dac2"/><stop offset="96%" stop-color="#bcae91"/><stop offset="100%" stop-color="#6d6048"/>`
      : `<stop offset="86%" stop-color="#7c8492"/><stop offset="92%" stop-color="#e4e9f2"/><stop offset="96%" stop-color="#aeb6c4"/><stop offset="100%" stop-color="#484f5c"/>`;
    return `
      <svg class="sl1200-strobe-svg" viewBox="0 0 500 500" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <radialGradient id="slRim_${finish}" cx="50%" cy="50%" r="50%">${stops}</radialGradient>
        </defs>
        <circle cx="250" cy="250" r="236" fill="none" stroke="url(#slRim_${finish})" stroke-width="24"/>
        <circle cx="250" cy="250" r="223.5" fill="none" stroke="#3c372d" stroke-width="2"/>
        ${dots}
      </svg>
    `;
  }

  function sl1200GoldTonearmSvg(isPlaying, finish) {
    const isChamp = finish === "champagne";
    const isBlack = finish === "black";

    // Palette matched faithfully to the active player chassis (Champagne / Brushed Silver / Satin Black)
    const tubeStops = isChamp
      ? `<stop offset="0%" stop-color="#917d5a"/><stop offset="28%" stop-color="#f7efe0"/><stop offset="56%" stop-color="#dcc9a4"/><stop offset="82%" stop-color="#fffaf0"/><stop offset="100%" stop-color="#7c6848"/>`
      : isBlack
      ? `<stop offset="0%" stop-color="#2c303a"/><stop offset="28%" stop-color="#9ca4b4"/><stop offset="56%" stop-color="#535a68"/><stop offset="82%" stop-color="#b8c0ce"/><stop offset="100%" stop-color="#22262e"/>`
      : `<stop offset="0%" stop-color="#767e8c"/><stop offset="28%" stop-color="#ffffff"/><stop offset="56%" stop-color="#c6cdd8"/><stop offset="82%" stop-color="#f4f7fc"/><stop offset="100%" stop-color="#606775"/>`;

    const cwStops = isChamp
      ? `<stop offset="0%" stop-color="#877352"/><stop offset="32%" stop-color="#f6eedc"/><stop offset="68%" stop-color="#c8b48e"/><stop offset="100%" stop-color="#6e5b3d"/>`
      : isBlack
      ? `<stop offset="0%" stop-color="#282c34"/><stop offset="32%" stop-color="#8a92a2"/><stop offset="68%" stop-color="#484f5c"/><stop offset="100%" stop-color="#1e222a"/>`
      : `<stop offset="0%" stop-color="#6b7380"/><stop offset="32%" stop-color="#f6f9fe"/><stop offset="68%" stop-color="#b4bcc8"/><stop offset="100%" stop-color="#555c68"/>`;

    const bridgeStops = isChamp
      ? `<stop offset="0%" stop-color="#f5ecd8"/><stop offset="50%" stop-color="#d4c19c"/><stop offset="100%" stop-color="#a5906a"/>`
      : isBlack
      ? `<stop offset="0%" stop-color="#7e8694"/><stop offset="50%" stop-color="#4a505d"/><stop offset="100%" stop-color="#2b2f38"/>`
      : `<stop offset="0%" stop-color="#eef2f8"/><stop offset="50%" stop-color="#c2c9d4"/><stop offset="100%" stop-color="#8a92a0"/>`;

    const headFill = isChamp ? "#1d1812" : "#15171c";
    const headStroke = isChamp ? "#8a7554" : "#444a56";
    const headText = isChamp ? "#f3dfba" : "#e6ebf5";
    const screwFill = isChamp ? "#ebd9b4" : "#dfe5ef";
    const fingerStroke = isChamp ? "#2c2419" : "#232730";
    const knurlBg = isChamp ? "#241d14" : "#181a20";
    const strokeCol = isChamp ? "#5a4b32" : isBlack ? "#14161c" : "#434a56";

    return `
      <svg class="sl1200-arm-svg" viewBox="0 0 180 550" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="slTube_${finish}" x1="0" y1="0" x2="1" y2="0">${tubeStops}</linearGradient>
          <linearGradient id="slCW_${finish}" x1="0" y1="0" x2="1" y2="0">${cwStops}</linearGradient>
          <linearGradient id="slBr_${finish}" x1="0" y1="0" x2="1" y2="1">${bridgeStops}</linearGradient>
          <pattern id="slKnurl_${finish}" width="4" height="4" patternUnits="userSpaceOnUse">
            <rect width="4" height="4" fill="${knurlBg}"/>
            <path d="M0 0L4 4M4 0L0 4" stroke="rgba(255,255,255,0.22)" stroke-width="0.9"/>
          </pattern>
        </defs>

        <!-- 1. Rear Shaft Stub + Iconic Technics Knurled Counterweight Cylinder -->
        <rect x="97" y="1" width="14" height="10" rx="2" fill="url(#slTube_${finish})" stroke="${strokeCol}" stroke-width="1"/>
        <rect x="82" y="9" width="44" height="11" rx="3" fill="url(#slKnurl_${finish})" stroke="${strokeCol}" stroke-width="1.2"/>
        <rect x="83" y="19" width="42" height="20" fill="url(#slCW_${finish})" stroke="${strokeCol}" stroke-width="1.2"/>
        <rect x="84" y="38" width="40" height="8" rx="2" fill="url(#slKnurl_${finish})" stroke="${strokeCol}" stroke-width="1.1"/>
        <path d="M87 46 L121 46 L114 55 L94 55 Z" fill="url(#slCW_${finish})" stroke="${strokeCol}" stroke-width="1.1"/>
        <rect x="97" y="54" width="14" height="32" fill="url(#slTube_${finish})" stroke="${strokeCol}" stroke-width="1.1"/>

        <!-- 2. Iconic Diagonal Beveled Gimbal Suspension Bridge + Slotted Pivot Screw -->
        <g transform="rotate(33 104 82)">
          <rect x="65" y="71" width="78" height="22" rx="4" fill="url(#slBr_${finish})" stroke="${strokeCol}" stroke-width="1.5"/>
          <rect x="68" y="73.5" width="72" height="3.5" rx="1.5" fill="rgba(255,255,255,0.42)"/>
          <circle cx="104" cy="82" r="8.5" fill="url(#slCW_${finish})" stroke="${strokeCol}" stroke-width="1.4"/>
          <circle cx="104" cy="82" r="5" fill="none" stroke="${strokeCol}" stroke-width="1"/>
          <line x1="100" y1="79" x2="108" y2="85" stroke="${strokeCol}" stroke-width="1.4" stroke-linecap="round"/>
        </g>

        <!-- Tapered Arm Collar + Small Left Rest Clip -->
        <path d="M95 93 L113 93 L110 122 L98 122 Z" fill="url(#slTube_${finish})" stroke="${strokeCol}" stroke-width="1.2"/>
        <path d="M82 117 L98 117 L98 121 L82 121 Z" fill="url(#slBr_${finish})" stroke="${strokeCol}" stroke-width="0.9"/>
        <circle cx="81" cy="119" r="3.4" fill="url(#slCW_${finish})" stroke="${strokeCol}" stroke-width="1"/>

        <!-- 3. Authentic Classic Technics S-Shaped Sculpted Tubular Tonearm! -->
        <path d="M104 120 C102 184, 121 244, 118 308 C115 364, 90 402, 50 438"
              stroke="rgba(0,0,0,0.34)" stroke-width="14.5" stroke-linecap="round"/>
        <path d="M104 120 C102 184, 121 244, 118 308 C115 364, 90 402, 50 438"
              stroke="url(#slTube_${finish})" stroke-width="12.2" stroke-linecap="round"/>
        <path d="M104 120 C102 184, 121 244, 118 308 C115 364, 90 402, 50 438"
              stroke="rgba(255,254,250,0.72)" stroke-width="2.6" stroke-linecap="round"/>

        <!-- 4. Knurled SME Bayonet Locking Collar -->
        <g transform="translate(50, 438) rotate(38)">
          <rect x="-8.5" y="-10" width="17" height="17" rx="2" fill="url(#slCW_${finish})" stroke="${strokeCol}" stroke-width="1.2"/>
          <line x1="-5" y1="-9" x2="-5" y2="6" stroke="rgba(0,0,0,0.32)" stroke-width="1"/>
          <line x1="-1.5" y1="-9" x2="-1.5" y2="6" stroke="rgba(0,0,0,0.32)" stroke-width="1"/>
          <line x1="2" y1="-9" x2="2" y2="6" stroke="rgba(0,0,0,0.32)" stroke-width="1"/>
          <line x1="5.5" y1="-9" x2="5.5" y2="6" stroke="rgba(0,0,0,0.32)" stroke-width="1"/>
          <rect x="-8" y="6.5" width="16" height="4" fill="#14161b"/>
        </g>

        <!-- 5. Iconic Matte-Black Perforated Technics Headshell + 3 Cutouts + 2 Chrome Screws + Crimson Stylus! -->
        <g transform="translate(41, 449) rotate(36)">
          <path d="M10 34 Q24 44 36 48" stroke="${fingerStroke}" stroke-width="2.6" stroke-linecap="round" fill="none"/>
          <path d="M10 34 Q24 44 36 48" stroke="rgba(255,255,255,0.28)" stroke-width="0.8" stroke-linecap="round" fill="none"/>

          <rect x="-13" y="0" width="26" height="62" rx="3.2" fill="${headFill}" stroke="${headStroke}" stroke-width="1.4"/>
          <rect x="-11" y="2" width="22" height="58" rx="2" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="0.8"/>

          <circle cx="0" cy="12" r="5.6" fill="#07080a" stroke="rgba(255,255,255,0.14)" stroke-width="0.9"/>
          <circle cx="0" cy="24.5" r="5.6" fill="#07080a" stroke="rgba(255,255,255,0.14)" stroke-width="0.9"/>
          <circle cx="0" cy="37" r="5.6" fill="#07080a" stroke="rgba(255,255,255,0.14)" stroke-width="0.9"/>

          <circle cx="-6.8" cy="48" r="2.8" fill="${screwFill}" stroke="#222" stroke-width="0.8"/>
          <line x1="-8.6" y1="47.4" x2="-5.0" y2="48.6" stroke="#1e222a" stroke-width="0.9"/>
          <circle cx="6.8" cy="48" r="2.8" fill="${screwFill}" stroke="#222" stroke-width="0.8"/>
          <line x1="5.0" y1="48.6" x2="8.6" y2="47.4" stroke="#1e222a" stroke-width="0.9"/>

          <text x="0" y="58.2" text-anchor="middle" fill="${headText}" font-family="Georgia, serif" font-weight="900" font-size="6.1" letter-spacing="0.03em">Technics</text>

          <path d="M-6 62 L6 62 C7 69, 3.5 72.5, 0 72.5 C-3.5 72.5, -7 69, -6 62 Z" fill="#c9291e" stroke="#5e120d" stroke-width="1"/>
          <ellipse cx="-1.5" cy="66.5" rx="2.2" ry="1.4" fill="rgba(255,190,175,0.45)"/>
          ${isPlaying ? `<circle cx="0" cy="70.5" r="2.2" fill="#ffd9a0" opacity="0.85"/>` : ""}
        </g>
      </svg>
    `;
  }

  function renderVinylDeck(track, isPlaying) {
    const art = artUrl(track);
    const title = track ? track.title : "HOTPLAYER HI-FI";
    const artist = track ? track.artist : "DIRECT DRIVE";
    const crackleOn = window.AureliaAudio.state.vinylCrackle;
    const fin = effectiveFinish("vinyl");

    const extraHud = `
      <button class="hud-chip ${!vinylPictureDisc ? "active" : ""}" id="btnTogglePicDisc" title="Chuyển giữa Đĩa đen + Bìa ở giữa (chuẩn) và Picture Disc phủ toàn đĩa">
        ${vinylPictureDisc ? "Picture Disc" : "Đĩa đen · Bìa giữa"}
      </button>
      <button class="hud-chip ${crackleOn ? "active" : ""}" id="btnToggleCrackle" title="Bật / Tắt tiếng kim đĩa than analog">
        Kim Vinyl: ${crackleOn ? "BẬT" : "TẮT"}
      </button>
    `;

    return `
      ${art ? `<div class="deck-ambient-glow" style="background-image:url('${art}')"></div>` : ""}
      <div class="hw-hero-shell ${hw3dEnabled ? "hw-3d-on" : ""}">
        <div class="hw-3d-stage">
          <div class="sl1200-gold-plinth hw-3d-body chassis-${fin}">
            <div class="hw-3d-sheen"></div>
            <div class="sl1200-ep-adapter" title="45 RPM EP Adapter"></div>

            <div class="sl1200-platter-well">
              <div class="sl1200-strobe-wrap" id="vinylStrobeRim">${buildGoldStrobeSvg(fin)}</div>
              <div class="sl1200-red-glow ${isPlaying ? "lit" : ""}" id="slRedGlow"></div>
              <div class="sl1200-blue-glow ${isPlaying ? "lit" : ""}" id="slBlueGlow"></div>

              <div class="sl1200-vinyl-disc ${vinylPictureDisc && art ? "picture-disc" : "classic-black"} ${!art ? "slipmat-mode" : ""}" id="vinylDiscEl">
                ${
                  vinylPictureDisc && art
                    ? `<img class="picture-disc-img" src="${art}" alt="" />`
                    : art
                    ? `<div class="sl1200-center-cover">
                        <img src="${art}" alt="${esc(title)}" />
                      </div>`
                    : `<div class="sl1200-slipmat-art">
                        <span class="sl1200-slipmat-word top">Technics</span>
                        <span class="sl1200-slipmat-word bot">Technics</span>
                      </div>`
                }
                <div class="sl1200-grooves"></div>
                <div class="sl1200-sheen"></div>
                <div class="sl1200-spindle"></div>
              </div>
            </div>

            <div class="sl1200-power-knob ${isPlaying ? "lit" : ""}" data-transport="toggle" title="Power / Red Strobe Lamp">
              <span class="power-dot"></span>
              <span class="power-lbl">POWER</span>
            </div>
            <div class="sl1200-strobe-scale">
              <div>+6.4</div>
              <div>+3.3</div>
              <div>0 %</div>
              <div>−3.3</div>
            </div>

            <button class="sl1200-start-btn ${isPlaying ? "lit" : ""}" data-transport="toggle" title="Start / Stop">START · STOP</button>

            <div class="sl1200-speed-row">
              <button class="sl1200-speed-btn ${vinylRpm === 33 ? "active" : ""}" data-rpm="33" title="33⅓ RPM">
                <span>33</span><span class="sl1200-speed-led"></span>
              </button>
              <button class="sl1200-speed-btn ${vinylRpm === 45 ? "active" : ""}" data-rpm="45" title="45 RPM">
                <span>45</span><span class="sl1200-speed-led"></span>
              </button>
            </div>

            <div class="sl1200-target-light ${isPlaying ? "lit" : ""}" id="slTargetLight" title="Stylus Target Illuminator">
              <span class="sl1200-target-cap"></span>
              <span class="sl1200-target-beam"></span>
            </div>

            <div class="sl1200-gimbal-well">
              <div class="sl1200-height-ring">
                <div class="sl1200-antiskate" title="Anti-Skating 0–3"></div>
              </div>
              <div class="sl1200-arm-pivot" id="vinylArmEl" style="transform:rotate(${computeVinylTargetArmDeg(isPlaying, window.AureliaAudio.getTiming().currentTime, window.AureliaAudio.getTiming().duration).toFixed(2)}deg);">
                ${sl1200GoldTonearmSvg(isPlaying, fin)}
              </div>
            </div>

            <div class="sl1200-pitch-x2" id="vinylVolPct" title="Mức âm lượng hiện tại">${window.AureliaAudio.state.muted || window.AureliaAudio.state.volume <= 0.001 ? "MUTE" : `${Math.round(window.AureliaAudio.state.volume * 100)}%`}</div>
            <div class="sl1200-pitch-reset">
              <button class="sl1200-reset-dot" id="btnVinylMute" title="Bật / Tắt tiếng (Mute)"></button>
              <span>MUTE</span>
            </div>
            <div class="sl1200-pitch-well" id="vinylVolFader" title="Kéo lên / xuống hoặc cuộn chuột để tăng giảm âm lượng (nhấp đúp đặt 50%)">
              <span class="sl1200-vol-sign top">+</span>
              <span class="sl1200-vol-fill" id="vinylVolFill" style="height:${((window.AureliaAudio.state.muted ? 0 : window.AureliaAudio.state.volume) * 84).toFixed(1)}%;"></span>
              <span class="sl1200-pitch-led ${window.AureliaAudio.state.muted || window.AureliaAudio.state.volume <= 0.001 ? "muted" : ""}" id="vinylVolLed" style="top:${(90 - (window.AureliaAudio.state.muted ? 0 : window.AureliaAudio.state.volume) * 80).toFixed(1)}%;"></span>
              <div class="sl1200-pitch-cap" id="vinylVolCap" style="top:${(90 - (window.AureliaAudio.state.muted ? 0 : window.AureliaAudio.state.volume) * 80).toFixed(1)}%;"></div>
              <span class="sl1200-vol-sign bot">−</span>
            </div>
            <div class="sl1200-pitch-lbl">VOLUME</div>

            <div class="sl1200-brand-mark">
              <b>Technics</b>
              <span>DIRECT DRIVE TURNTABLE SYSTEM  SL-1200MK7</span>
            </div>
            ${
              fin === "silver"
                ? ""
                : `<div class="sl1200-gold-plaque">
                    <div class="gp-title">${fin === "black" ? "Black Edition" : "Champagne"}</div>
                    <div class="gp-sub">PRODUCT LIMITED No.</div>
                  </div>`
            }
          </div>
        </div>
      </div>
    `;
  }

  /* ==========================================================================
     DECK 3: AKAI GX-635D STUDIO MASTER REEL-TO-REEL TAPE DECK (PHOTOREALISTIC)
     Modeled faithfully on reference photo:
     - Natural Walnut Wood Side Cheeks + Brushed Aluminum Faceplate (3 Finishes)
     - Twin 10.5" Silver Maxell NAB Reels with opposing "m" & rectangular cutouts
     - Center Pitch Control Knob + 4-Digit Mechanical Odometer Counter & Reset
     - Signature V-Shaped Swept Brushed-Silver Tension Bridge & GX 6-Head Block
     - Visible Hair-Fine Moving Brown Magnetic Tape & Accurate Roller Kinematics
     - Iconic 4-over-3 Cream Feather-Touch Transport Buttons + Status LEDs
     - Twin Warm Honey-Amber Backlit VU Meters + Twin Large Concentric Metal Knobs
     ========================================================================== */
  function getMaxellReelCanvas(reelNum, finish = "silver") {
    const cacheKey = `maxell_${reelNum}_${finish}`;
    if (pr101ReelCache[cacheKey]) return pr101ReelCache[cacheKey];

    const sz = 460;
    const scale = 2;
    const c = document.createElement("canvas");
    c.width = sz * scale;
    c.height = sz * scale;
    const ctx = c.getContext("2d");
    ctx.scale(scale, scale);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const cx = sz / 2;
    const cy = sz / 2;
    const R = 216;

    // 1. Bead-Blasted Matte Satin-Silver Aluminum AKAI 10.5" Metal Flange (exact match to reference photo!)
    const baseGrad = ctx.createLinearGradient(cx - R * 0.7, cy - R * 0.85, cx + R * 0.7, cy + R * 0.85);
    if (finish === "champagne") {
      baseGrad.addColorStop(0, "#ebe1cc");
      baseGrad.addColorStop(0.5, "#d8cab0");
      baseGrad.addColorStop(1, "#bfb093");
    } else if (finish === "black") {
      baseGrad.addColorStop(0, "#31353e");
      baseGrad.addColorStop(0.5, "#21242b");
      baseGrad.addColorStop(1, "#16181e");
    } else {
      baseGrad.addColorStop(0, "#dcdedf");
      baseGrad.addColorStop(0.5, "#cccfd4");
      baseGrad.addColorStop(1, "#b8bcc3");
    }

    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = baseGrad;
    ctx.fill();

    // Ultra-fine matte bead-blasted aluminum micro-grain (clean satin finish like photo, no harsh CD wedges!)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();
    applyBrushedMetalOverlay(ctx, finish, finish === "black" ? 0.16 : 0.22);
    ctx.restore();

    // 2. Punch out exact AKAI 10.5" 3-WINDOW ROUNDED TRAPEZOID CUTOUTS (matching uploaded photo!)
    //    - 3 symmetrical rounded trapezoids at 90 deg (bottom), 210 deg (upper-left), 330 deg (upper-right)
    //    - Straight radial side walls, curved outer perimeter arc, smoothly filleted corners (~11px)
    //    - Leaves 3 wide solid aluminum spokes at 0 deg (top), 120 deg (bottom-right), 240 deg (bottom-left)
    const traceAkaiWindow = (ctx2, ang) => {
      ctx2.save();
      ctx2.translate(cx, cy);
      ctx2.rotate(ang - Math.PI / 2); // Local frame: window points straight DOWN along +Y
      const yIn = 84;
      const yOut = 186;
      const xIn = 26;  // Inner half-width (~52px wide inner edge)
      const xOut = 64; // Outer half-width (~128px wide outer edge -> ~40 deg span, wide spokes!)
      const cr = 11;   // Smooth industrial rounded corners
      ctx2.beginPath();
      ctx2.moveTo(-xIn + cr, yIn);
      ctx2.lineTo(xIn - cr, yIn);
      ctx2.quadraticCurveTo(xIn + 2, yIn, xIn + 5, yIn + cr);
      ctx2.lineTo(xOut - 4, yOut - cr - 2);
      ctx2.quadraticCurveTo(xOut, yOut - 1, xOut - cr - 2, yOut + 3);
      // Gently curved outer edge concentric with reel rim
      ctx2.quadraticCurveTo(0, yOut + 12, -(xOut - cr - 2), yOut + 3);
      ctx2.quadraticCurveTo(-xOut, yOut - 1, -(xOut - 4), yOut - cr - 2);
      ctx2.lineTo(-(xIn + 5), yIn + cr);
      ctx2.quadraticCurveTo(-(xIn + 2), yIn, -xIn + cr, yIn);
      ctx2.closePath();
      ctx2.restore();
    };

    const winAngles = [Math.PI * 0.5, Math.PI * (7 / 6), Math.PI * (11 / 6)]; // bottom, upper-left, upper-right

    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    winAngles.forEach((ang) => {
      traceAkaiWindow(ctx, ang);
      ctx.fill();
    });
    ctx.restore();

    // Realistic 2.5mm machined aluminum edge depth (dark inner bevel + bright outer rim catchlight)
    const cutDark = finish === "black" ? "rgba(0,0,0,0.72)" : "rgba(44, 48, 56, 0.44)";
    const cutLight = finish === "black" ? "rgba(255,255,255,0.16)" : "rgba(255, 255, 255, 0.72)";
    winAngles.forEach((ang) => {
      ctx.save();
      ctx.translate(1.2, 1.4);
      traceAkaiWindow(ctx, ang);
      ctx.strokeStyle = cutLight;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();

      traceAkaiWindow(ctx, ang);
      ctx.strokeStyle = cutDark;
      ctx.lineWidth = 2.0;
      ctx.stroke();
    });

    // 3 Bold Wide Charcoal "AKAI" Slab-Serif Logos stamped cleanly on the 3 solid spokes (top, lower-right, lower-left!)
    const inkColor = finish === "black" ? "rgba(232, 236, 244, 0.9)" : "rgba(52, 55, 62, 0.9)";
    [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3].forEach((ang) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      ctx.scale(1.16, 1.0);
      ctx.fillStyle = inkColor;
      ctx.font = "900 23.5px Georgia, 'Times New Roman', serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("AKAI", 0, -158);
      ctx.restore();
    });

    // 3 Small Recessed Stainless Flange Mounting Screws aligned with the 3 AKAI spokes around the NAB hub
    [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3].forEach((ang) => {
      const sx = cx + Math.cos(ang - Math.PI / 2) * 72;
      const sy = cy + Math.sin(ang - Math.PI / 2) * 72;
      drawPhillipsScrew(ctx, sx, sy, 4.4);
    });

    // Crisp beveled outer machined metallic rim
    ctx.beginPath();
    ctx.arc(cx, cy, R - 1, 0, Math.PI * 2);
    ctx.strokeStyle = finish === "black" ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.82)";
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, R - 2.6, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(42, 46, 54, 0.28)";
    ctx.lineWidth = 1.0;
    ctx.stroke();

    // 3. Authentic Scalloped 12-Lobe Matte-Black AKAI NAB Hub Adapter (exact match to photo!)
    // Soft cast shadow onto aluminum flange
    ctx.beginPath();
    ctx.arc(cx, cy + 4, 62, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0, 0, 0, 0.36)";
    ctx.fill();

    // 12-scallop fluted matte-black rubberized outer NAB grip collar
    ctx.beginPath();
    const lobes = 12;
    for (let i = 0; i <= lobes * 8; i++) {
      const a = (i / (lobes * 8)) * Math.PI * 2;
      const rad = 58.5 + Math.cos(a * lobes) * 3.0;
      const px = cx + Math.cos(a) * rad;
      const py = cy + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    const nabBase = ctx.createRadialGradient(cx - 14, cy - 16, 6, cx, cy, 62);
    nabBase.addColorStop(0, "#2f3239");
    nabBase.addColorStop(0.55, "#17191e");
    nabBase.addColorStop(0.9, "#0c0d10");
    nabBase.addColorStop(1, "#22252c");
    ctx.fillStyle = nabBase;
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Stepped matte-black concentric NAB rings & inner clamping ridges (matching photo!)
    [
      [48, "#25282f", "#111317"],
      [37, "#1a1c21", "#0b0c0f"],
      [26, "#24272e", "#0a0b0d"],
    ].forEach(([rad, c0, c1]) => {
      const rg = ctx.createRadialGradient(cx - 6, cy - 6, 2, cx, cy, rad);
      rg.addColorStop(0, c0);
      rg.addColorStop(1, c1);
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fillStyle = rg;
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.13)";
      ctx.lineWidth = 1.1;
      ctx.stroke();
    });

    // Deep matte-black center spindle bore
    ctx.beginPath();
    ctx.arc(cx, cy, 15, 0, Math.PI * 2);
    ctx.fillStyle = "#07080a";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1.0;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = "#1c1f25";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = "#050608";
    ctx.fill();

    pr101ReelCache[cacheKey] = c;
    return c;
  }

  function drawWalnutSideCheek(ctx, x, y, w, h, isRight, fin) {
    ctx.save();
    const wg = ctx.createLinearGradient(x, y, x + w, y);
    if (fin === "black") {
      wg.addColorStop(0, isRight ? "#2c1d13" : "#4a3222");
      wg.addColorStop(0.5, "#3a2619");
      wg.addColorStop(1, isRight ? "#4f3624" : "#22160e");
    } else {
      wg.addColorStop(0, isRight ? "#6d482b" : "#9c6d45");
      wg.addColorStop(0.45, "#875c38");
      wg.addColorStop(0.85, "#744c2d");
      wg.addColorStop(1, isRight ? "#a6764c" : "#51341e");
    }
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, isRight ? [0, 5, 0, 0] : [5, 0, 0, 0]);
    ctx.fill();

    // Subtle vertical natural walnut grain streaks
    ctx.strokeStyle = "rgba(38, 22, 10, 0.24)";
    ctx.lineWidth = 1.1;
    for (let gx = x + 3; gx < x + w - 2; gx += 4.5) {
      ctx.beginPath();
      ctx.moveTo(gx, y);
      ctx.lineTo(gx + (isRight ? -1 : 1), y + h);
      ctx.stroke();
    }
    // Crisp top/inner wood edge bevel highlight
    ctx.strokeStyle = "rgba(255, 224, 184, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(isRight ? x + 0.5 : x + w - 0.5, y);
    ctx.lineTo(isRight ? x + 0.5 : x + w - 0.5, y + h);
    ctx.stroke();
    ctx.restore();
  }

  function drawAkaiTensionRoller(ctx, x, y, r, angleDeg) {
    ctx.save();
    ctx.translate(x, y);

    // Outer recessed dark well ring
    ctx.beginPath();
    ctx.arc(0, 0, r + 9, 0, Math.PI * 2);
    const wellG = ctx.createRadialGradient(-6, -6, r * 0.5, 0, 0, r + 9);
    wellG.addColorStop(0, "#1c2028");
    wellG.addColorStop(0.7, "#0e1015");
    wellG.addColorStop(1, "#050608");
    ctx.fillStyle = wellG;
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Rotating machined chrome-aluminum drum
    ctx.save();
    ctx.rotate((angleDeg * Math.PI) / 180);
    const rimGrad = ctx.createRadialGradient(-r * 0.3, -r * 0.3, 3, 0, 0, r);
    rimGrad.addColorStop(0, "#ffffff");
    rimGrad.addColorStop(0.55, "#c5ccd8");
    rimGrad.addColorStop(0.86, "#838b99");
    rimGrad.addColorStop(1, "#3b414d");
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = rimGrad;
    ctx.fill();

    // Fine lathe index grooves so rotation reads clearly at 60fps
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (r * 0.36), Math.sin(a) * (r * 0.36));
      ctx.lineTo(Math.cos(a) * (r * 0.88), Math.sin(a) * (r * 0.88));
      ctx.strokeStyle = i % 2 === 0 ? "rgba(255,255,255,0.52)" : "rgba(24,28,36,0.3)";
      ctx.lineWidth = i === 0 ? 2.2 : 1.3;
      ctx.stroke();
    }

    // Center brushed cap
    const capGrad = ctx.createRadialGradient(-3, -4, 1, 0, 0, r * 0.52);
    capGrad.addColorStop(0, "#ffffff");
    capGrad.addColorStop(0.65, "#c9d0dc");
    capGrad.addColorStop(1, "#666e7c");
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.5, 0, Math.PI * 2);
    ctx.fillStyle = capGrad;
    ctx.fill();
    ctx.strokeStyle = "rgba(28,32,40,0.45)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Precision rotation index pin
    ctx.beginPath();
    ctx.arc(0, -r * 0.3, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = "#2b303a";
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  function drawAkaiPinchRoller(ctx, x, y, r, angleDeg) {
    ctx.save();
    ctx.translate(x, y);
    // Matte-black neoprene rubber tire
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = "#14161a";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Spinning chrome hub cap with index bar
    ctx.save();
    ctx.rotate((angleDeg * Math.PI) / 180);
    const cg = ctx.createRadialGradient(-3, -3, 1, 0, 0, r * 0.64);
    cg.addColorStop(0, "#ffffff");
    cg.addColorStop(0.6, "#bfc6d4");
    cg.addColorStop(1, "#555c69");
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = cg;
    ctx.fill();
    ctx.strokeStyle = "#1a1e24";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-r * 0.45, 0);
    ctx.lineTo(r * 0.45, 0);
    ctx.stroke();
    ctx.restore();

    // Center stainless screw
    ctx.beginPath();
    ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "#282c34";
    ctx.fill();
    ctx.restore();
  }

  function drawAkaiMovingTape(ctx, lx, ly, packRL, rx, ry, packRR) {
    // Authentic AKAI GX-635D V-shaped tape path:
    // Left Maxell Pack -> Left Tension Roller (186, 434) -> V-sweep down across open GX Head/Capstan Valley (y=516)
    // -> V-sweep up to Right Tension Roller (734, 434) -> Right Maxell Take-Up Pack
    const tLx = 186, tLy = 434, rt = 37;
    const tRx = 734, tRy = 434;
    const gLx = 352, gLy = 516;
    const gRx = 568, gRy = 516;

    const tanL = outerCircleTangent(lx, ly, packRL - 1.5, tLx, tLy, rt, 1);
    const tanR = outerCircleTangent(tRx, tRy, rt, rx, ry, packRR - 1.5, 1);

    const buildTapePath = () => {
      ctx.beginPath();
      ctx.moveTo(tanL.x1, tanL.y1);
      ctx.lineTo(tanL.x2, tanL.y2);
      ctx.arc(tLx, tLy, rt, tanL.ang, Math.PI * 0.62, true);
      ctx.lineTo(gLx, gLy);
      ctx.lineTo(gRx, gRy);
      ctx.lineTo(tRx + Math.cos(Math.PI * 0.38) * rt, tRy + Math.sin(Math.PI * 0.38) * rt);
      ctx.arc(tRx, tRy, rt, Math.PI * 0.38, tanR.ang, true);
      ctx.lineTo(tanR.x2, tanR.y2);
    };

    // Hair-fine realistic glossy brown 1/4" master tape ribbon with smooth travel shimmer
    drawPhotorealisticMagneticTape(ctx, buildTapePath, 1.55, tapeLinearPos, 130, 790);
  }

  function drawAkaiGX635UpperDeck(canvas, progress, currentTime, isPlaying) {
    if (!canvas) return;
    const W = 920;
    const H = 556;
    const ctx = prepareCrispCanvas(canvas, W, H);
    const fin = effectiveFinish("reel");

    // 1. Natural Walnut Wood Side Cheeks (matching AKAI GX-635D photo!)
    drawWalnutSideCheek(ctx, 68, 154, 28, H - 154, false, fin);
    drawWalnutSideCheek(ctx, 824, 154, 28, H - 154, true, fin);

    // 2. Main Brushed Aluminum Upper Faceplate
    const plateGrad = ctx.createLinearGradient(96, 150, 96, H);
    if (fin === "champagne") {
      plateGrad.addColorStop(0, "#eee4d1");
      plateGrad.addColorStop(0.48, "#ded0b7");
      plateGrad.addColorStop(1, "#cbb99a");
    } else if (fin === "black") {
      plateGrad.addColorStop(0, "#1d2027");
      plateGrad.addColorStop(0.5, "#14161c");
      plateGrad.addColorStop(1, "#0f1116");
    } else {
      plateGrad.addColorStop(0, "#eaedf2");
      plateGrad.addColorStop(0.48, "#d5dae2");
      plateGrad.addColorStop(1, "#c2c8d3");
    }
    ctx.fillStyle = plateGrad;
    ctx.beginPath();
    ctx.roundRect(96, 150, 728, H - 150, [4, 4, 0, 0]);
    ctx.fill();
    applyBrushedMetalOverlay(ctx, fin, fin === "black" ? 0.34 : 0.46);
    ctx.strokeStyle = fin === "black" ? "rgba(255,255,255,0.12)" : "rgba(40,46,56,0.28)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Subtle horizontal faceplate panel seam line (authentic AKAI two-piece upper aluminum deck!)
    ctx.strokeStyle = fin === "black" ? "rgba(255,255,255,0.08)" : "rgba(28,32,40,0.22)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(98, 368);
    ctx.lineTo(822, 368);
    ctx.stroke();
    ctx.strokeStyle = fin === "black" ? "rgba(0,0,0,0.45)" : "rgba(255,255,255,0.68)";
    ctx.beginPath();
    ctx.moveTo(98, 369.5);
    ctx.lineTo(822, 369.5);
    ctx.stroke();

    // 4 Machined corner faceplate screws
    [
      [114, 386],
      [806, 386],
      [114, 536],
      [806, 536],
    ].forEach(([sx, sy]) => drawPhillipsScrew(ctx, sx, sy, 4.2));

    // 3. Dynamic Rotating Rich Dark-Brown Magnetic Oxide Tape Packs (exact playlist progress + area conservation!)
    // Carefully spaced 10.5" reels (reelScale=0.905 -> R=192px, gap=56px) so reels NEVER touch each other,
    // tension rollers, V-bridge, Pitch Control, or Tape Counter!
    const lx = 240, ly = 198;
    const rx = 680, ry = 198;
    const reelScale = reelSizeInch === 7 ? 0.78 : 0.905;
    const rMin = 68;  // Bare hub (empty take-up reel at 0% -> matches right reel in reference photo!)
    const rMax = 186; // Full supply pack filling the 3 AKAI windows (matches left reel in reference photo!)
    const packRL = Math.sqrt(rMin * rMin + (1 - progress) * (rMax * rMax - rMin * rMin)) * reelScale;
    const packRR = Math.sqrt(rMin * rMin + progress * (rMax * rMax - rMin * rMin)) * reelScale;
    const reelPackSprite = getTapePackSprite("reel");

    // Soft 3D drop shadow cast by both reels onto the aluminum faceplate (drawn UNDER back-flange & tape pack!)
    const reelDrawR = 212 * reelScale;
    const drawBackFlange = (cx, cy) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy + 7, reelDrawR + 1, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(0, 0, 0, 0.34)";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, reelDrawR - 2, 0, Math.PI * 2);
      const bf = ctx.createRadialGradient(cx - 28, cy - 28, 18, cx, cy, reelDrawR);
      if (fin === "black") {
        bf.addColorStop(0, "#242830");
        bf.addColorStop(1, "#14171c");
      } else if (fin === "champagne") {
        bf.addColorStop(0, "#dad0bc");
        bf.addColorStop(1, "#b4a78f");
      } else {
        bf.addColorStop(0, "#d8dce2");
        bf.addColorStop(1, "#b5bbc5");
      }
      ctx.fillStyle = bf;
      ctx.fill();
      ctx.restore();
    };
    drawBackFlange(lx, ly);
    drawBackFlange(rx, ry);

    const drawTapePack = (cx, cy, pr, rotDeg) => {
      if (pr <= rMin * reelScale + 1.5) return; // Empty reel shows bare aluminum back flange through windows!
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((rotDeg * Math.PI) / 180);
      ctx.drawImage(reelPackSprite, -pr, -pr, pr * 2, pr * 2);
      ctx.restore();
    };
    drawTapePack(lx, ly, packRL, reelAngleL);
    drawTapePack(rx, ry, packRR, reelAngleR);

    // 4. Recessed Dark Tape-Path Valley Behind Open Moving Tape Ribbon
    ctx.save();
    ctx.fillStyle = "#161920";
    ctx.beginPath();
    ctx.moveTo(160, 424);
    ctx.lineTo(760, 424);
    ctx.lineTo(718, 492);
    ctx.lineTo(582, 540);
    ctx.lineTo(338, 540);
    ctx.lineTo(202, 492);
    ctx.closePath();
    ctx.fill();

    // Warm brushed steel tape guide backing strip in lower open capstan valley (high contrast behind brown tape!)
    const valleyGrad = ctx.createLinearGradient(320, 504, 600, 536);
    valleyGrad.addColorStop(0, "#3a404c");
    valleyGrad.addColorStop(0.5, "#8790a0");
    valleyGrad.addColorStop(1, "#3a404c");
    ctx.fillStyle = valleyGrad;
    ctx.beginPath();
    ctx.roundRect(334, 502, 252, 32, 8);
    ctx.fill();
    ctx.restore();

    // 5. DRAW THE CLEARLY VISIBLE MOVING BROWN MAGNETIC TAPE RIBBON!
    drawAkaiMovingTape(ctx, lx, ly, packRL, rx, ry, packRR);

    // 6. Twin Iconic 10.5" Brushed-Silver AKAI 3-Window Aluminum NAB Reels Spinning Over Brown Tape Packs!
    const drawReel = (cx, cy, angleDeg, num) => {
      const sprite = getMaxellReelCanvas(num, fin);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((angleDeg * Math.PI) / 180);
      ctx.drawImage(sprite, -reelDrawR, -reelDrawR, reelDrawR * 2, reelDrawR * 2);
      ctx.restore();
    };
    drawReel(lx, ly, reelAngleL, 1);
    drawReel(rx, ry, reelAngleR, 2);

    // 7. Lower-Center Open Space Hardware: PITCH CONTROL Rotary Knob + 4-Digit Mechanical Odometer Counter!
    // Positioned cleanly below the narrow gap between the two reels (y=272..374), zero collision with reels or V-bridge!
    const ink = fin === "black" ? "#e0e6f2" : "#181d26";
    const subInk = fin === "black" ? "#a6b0c4" : "#3a414f";

    // PITCH CONTROL label + scale ticks + brushed rotary knob (x=460, y=298)
    ctx.fillStyle = ink;
    ctx.font = "800 8px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("PITCH CONTROL", 460, 268);
    for (let i = -4; i <= 4; i++) {
      const a = ((-90 + i * 28) * Math.PI) / 180;
      ctx.strokeStyle = i === 0 ? "#c8382e" : subInk;
      ctx.lineWidth = i === 0 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(460 + Math.cos(a) * 18, 298 + Math.sin(a) * 18);
      ctx.lineTo(460 + Math.cos(a) * 22, 298 + Math.sin(a) * 22);
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(460, 298);
    ctx.beginPath();
    ctx.arc(0, 2, 15, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(0,0,0,0.34)";
    ctx.fill();
    const pkG = ctx.createRadialGradient(-4, -4, 2, 0, 0, 14.5);
    pkG.addColorStop(0, "#ffffff");
    pkG.addColorStop(0.55, "#c5ccd8");
    pkG.addColorStop(1, "#5d6574");
    ctx.beginPath();
    ctx.arc(0, 0, 14.5, 0, Math.PI * 2);
    ctx.fillStyle = pkG;
    ctx.fill();
    ctx.strokeStyle = "#262b34";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    // Pointer line reflecting live akaiPitchPct (-6% .. +6%)
    ctx.rotate(((akaiPitchPct / 6) * 112 * Math.PI) / 180);
    ctx.strokeStyle = "#c83228";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -3);
    ctx.lineTo(0, -12);
    ctx.stroke();
    ctx.restore();
    if (akaiPitchPct !== 0) {
      ctx.fillStyle = "#c83228";
      ctx.font = "700 8px Consolas, monospace";
      ctx.fillText(`${akaiPitchPct > 0 ? "+" : ""}${akaiPitchPct.toFixed(1)}%`, 460, 323);
    }

    // 4-Digit Mechanical Drum Tape Counter (x=416..504, y=344..372) + Chrome RESET Button
    ctx.fillStyle = ink;
    ctx.font = "800 7.8px 'Segoe UI', sans-serif";
    ctx.fillText("TAPE COUNTER", 460, 337);

    ctx.fillStyle = "#0b0d11";
    ctx.strokeStyle = fin === "black" ? "#454c5c" : "#3a404c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(416, 344, 88, 28, 3);
    ctx.fill();
    ctx.stroke();

    const relSec = Math.max(0, Math.floor(currentTime) - akaiCounterOffset);
    const digits = String(Math.min(9999, relSec)).padStart(4, "0");
    for (let i = 0; i < 4; i++) {
      const dx = 423 + i * 19.5;
      const dg = ctx.createLinearGradient(0, 347, 0, 369);
      dg.addColorStop(0, "#12151a");
      dg.addColorStop(0.45, "#252a34");
      dg.addColorStop(1, "#0c0e12");
      ctx.fillStyle = dg;
      ctx.fillRect(dx, 348, 16, 20);
      ctx.fillStyle = "#f4f6fa";
      ctx.font = "700 13.5px Consolas, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(digits[i], dx + 8, 358.5);
    }

    // Small chrome RESET push-button right beside counter
    const rstG = ctx.createRadialGradient(517, 356, 1, 519, 358, 6.5);
    rstG.addColorStop(0, "#ffffff");
    rstG.addColorStop(0.65, "#adb5c4");
    rstG.addColorStop(1, "#454c5a");
    ctx.beginPath();
    ctx.arc(519, 358, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = rstG;
    ctx.fill();
    ctx.strokeStyle = "#22262e";
    ctx.lineWidth = 1;
    ctx.stroke();

    // 8. SIGNATURE AKAI GX-635D V-SHAPED SWEPT BRUSHED-ALUMINUM TENSION BRIDGE & GX 6-HEAD SHIELD!
    // (The unmistakable silhouette from the user's reference photo!)
    // Twin Spinning Chrome Tension Rollers inside recessed wells
    drawAkaiTensionRoller(ctx, 186, 434, 34, rollerAngle);
    drawAkaiTensionRoller(ctx, 734, 434, 34, rollerAngle);

    // Swept brushed-aluminum left & right tension arm wings framing the rollers into the V-headblock
    ctx.save();
    ctx.beginPath();
    // Left arm outer arc wrapping left tension roller -> sweeping down to central headblock -> right tension roller
    ctx.moveTo(186, 405);
    ctx.lineTo(318, 422);
    ctx.lineTo(602, 422);
    ctx.lineTo(734, 405);
    ctx.arc(734, 434, 29, -Math.PI / 2, Math.PI / 2, false);
    ctx.lineTo(606, 496);
    ctx.lineTo(314, 496);
    ctx.lineTo(186, 463);
    ctx.arc(186, 434, 29, Math.PI / 2, -Math.PI / 2, false);
    ctx.closePath();

    const bridgeGrad = ctx.createLinearGradient(0, 404, 0, 500);
    if (fin === "champagne") {
      bridgeGrad.addColorStop(0, "#f5eee0");
      bridgeGrad.addColorStop(0.45, "#dfd1b7");
      bridgeGrad.addColorStop(0.85, "#bfa985");
      bridgeGrad.addColorStop(1, "#9a8563");
    } else if (fin === "black") {
      bridgeGrad.addColorStop(0, "#343944");
      bridgeGrad.addColorStop(0.48, "#22262f");
      bridgeGrad.addColorStop(1, "#12151b");
    } else {
      bridgeGrad.addColorStop(0, "#f5f7fa");
      bridgeGrad.addColorStop(0.45, "#d8dde6");
      bridgeGrad.addColorStop(0.84, "#b2bac8");
      bridgeGrad.addColorStop(1, "#8d95a4");
    }
    ctx.fillStyle = bridgeGrad;
    ctx.fill();
    applyBrushedMetalOverlay(ctx, fin, fin === "black" ? 0.34 : 0.48);
    ctx.strokeStyle = fin === "black" ? "rgba(255,255,255,0.2)" : "rgba(38,44,54,0.52)";
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Crisp top metallic specular bevel along V-bridge
    ctx.strokeStyle = fin === "black" ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.88)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(192, 407);
    ctx.lineTo(318, 423.5);
    ctx.lineTo(602, 423.5);
    ctx.lineTo(728, 407);
    ctx.stroke();

    // Sculpted dark trapezoidal cutout dividers framing the central GX head cover plate (matches photo!)
    ctx.strokeStyle = fin === "black" ? "rgba(255,255,255,0.16)" : "rgba(24,28,36,0.62)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(324, 422);
    ctx.lineTo(312, 496);
    ctx.moveTo(596, 422);
    ctx.lineTo(608, 496);
    ctx.stroke();

    // Central AKAI 4-Track Head Shield Plate Silkscreen (exact visual match to reference photo!)
    ctx.save();
    ctx.fillStyle = ink;
    ctx.font = "900 18px Georgia, 'Times New Roman', serif";
    ctx.textAlign = "right";
    ctx.fillText("AKAI", 418, 464);
    ctx.textAlign = "left";
    ctx.font = "800 9.2px 'Segoe UI', sans-serif";
    ctx.fillText("4 - TRACK STEREO TAPE DECK", 434, 456);
    ctx.fillStyle = subInk;
    ctx.font = "700 8.5px 'Segoe UI', sans-serif";
    ctx.fillText("GLASS & X'TAL FERRITE HEAD", 434, 468);
    ctx.restore();
    ctx.restore();

    // 9. Lower Center Sculpted Pinch Roller & Capstan Shaft (engaged smoothly against moving tape!)
    // Spinning pinch roller sits directly beneath the moving tape at y=528
    drawAkaiPinchRoller(ctx, 460, 529, 15.5, pinchAngle);
    // Tiny gleaming stainless steel capstan shaft kissing top of tape
    ctx.beginPath();
    ctx.arc(460, 509, 3.6, 0, Math.PI * 2);
    ctx.fillStyle = "#f2f6fc";
    ctx.fill();
    ctx.strokeStyle = "#20242c";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Small chrome lower impedance rollers flanking capstan
    [352, 568].forEach((gx) => {
      ctx.save();
      ctx.translate(gx, 522);
      ctx.rotate((pinchAngle * Math.PI) / 180);
      ctx.beginPath();
      ctx.arc(0, 0, 7.5, 0, Math.PI * 2);
      ctx.fillStyle = "#cfd5e0";
      ctx.fill();
      ctx.strokeStyle = "#22262e";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-4, 0);
      ctx.lineTo(4, 0);
      ctx.stroke();
      ctx.restore();
    });

    ctx.restore();
  }

  /* ---------- Authentic AKAI GX-635D Warm Honey-Amber Backlit Analog VU Meter ---------- */
  function drawAkaiAmberVU(canvas, level, channelLabel) {
    if (!canvas) return;
    const w = canvas.clientWidth || 164;
    const h = canvas.clientHeight || 74;
    const ctx = prepareCrispCanvas(canvas, w, h);

    // Warm luxury Champagne backlit VU dial glow
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.88, 6, w * 0.5, h * 0.42, w * 0.72);
    bg.addColorStop(0, "#fdf8ea");
    bg.addColorStop(0.48, "#efe0c2");
    bg.addColorStop(0.84, "#d6c198");
    bg.addColorStop(1, "#a89268");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle upper incandescent Champagne lamp bloom
    const lamp = ctx.createRadialGradient(w * 0.5, 4, 2, w * 0.5, 6, w * 0.42);
    lamp.addColorStop(0, "rgba(255, 252, 242, 0.56)");
    lamp.addColorStop(1, "rgba(235, 218, 182, 0)");
    ctx.fillStyle = lamp;
    ctx.fillRect(0, 0, w, h * 0.48);

    const cx = w / 2;
    const startAng = -Math.PI * 0.75;
    const endAng = -Math.PI * 0.25;
    const span = endAng - startAng;
    const zeroFrac = 0.68;

    // Aspect-ratio-safe VU geometry: pins the scale arc cleanly in the upper-middle of the amber frame
    // so numbers, arc, "VU", channel label, and needle stay balanced with ZERO overlap at any width/height!
    const numFont = Math.max(6.2, Math.min(9.0, Math.min(w * 0.088, h * 0.135)));
    const labelOff = Math.max(7.2, Math.min(11.0, numFont * 1.18));
    const maxRx = Math.max(20, (w * 0.5 - 7) / Math.SQRT1_2 - labelOff);
    const maxRy = h * 0.96;
    const radius = Math.min(maxRx, maxRy);
    const arcTopY = Math.max(labelOff + numFont * 0.65 + 2.5, h * 0.37);
    const cy = arcTopY + radius;

    // Safe black dB scale arc (-20 .. 0)
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAng, startAng + span * zeroFrac);
    ctx.strokeStyle = "#1d140a";
    ctx.lineWidth = Math.max(1.25, Math.min(1.8, h * 0.024));
    ctx.stroke();

    // Red +dB peak overload arc (0 .. +3)
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAng + span * zeroFrac, endAng);
    ctx.strokeStyle = "#bf1d14";
    ctx.lineWidth = Math.max(2.6, Math.min(4.0, h * 0.055));
    ctx.stroke();

    const tickIn = Math.max(3.2, Math.min(4.8, h * 0.068));
    const tickOut = Math.max(2.0, Math.min(2.8, h * 0.038));

    const marks = [
      { f: 0.0, t: "20" },
      { f: 0.16, t: "10" },
      { f: 0.30, t: "7" },
      { f: 0.42, t: "5" },
      { f: 0.55, t: "3" },
      { f: 0.68, t: "0", red: true },
      { f: 0.84, t: "1", red: true },
      { f: 1.0, t: "3", red: true },
    ];
    marks.forEach((m) => {
      const ang = startAng + span * m.f;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * (radius - tickIn), cy + Math.sin(ang) * (radius - tickIn));
      ctx.lineTo(cx + Math.cos(ang) * (radius + tickOut), cy + Math.sin(ang) * (radius + tickOut));
      ctx.strokeStyle = m.red ? "#b81a12" : "#1d140a";
      ctx.lineWidth = m.red ? 1.35 : 1.05;
      ctx.stroke();

      const lx = cx + Math.cos(ang) * (radius + labelOff);
      const ly = cy + Math.sin(ang) * (radius + labelOff);
      ctx.fillStyle = m.red ? "#a8140d" : "#1c1208";
      ctx.font = `800 ${numFont.toFixed(1)}px 'Segoe UI', sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.t, lx, ly);
    });

    // Classic VU + channel label positioned cleanly below the arc (zero collision!)
    const vuFont = Math.max(8.2, Math.min(12.2, h * 0.18));
    const chFont = Math.max(5.8, Math.min(8.0, h * 0.115));
    const vuY = Math.max(arcTopY + tickIn + vuFont * 0.72, h * 0.66);
    const chY = Math.min(h - chFont * 0.65 - 1.5, Math.max(vuY + vuFont * 0.72, h * 0.86));

    ctx.fillStyle = "#221508";
    ctx.font = `900 ${vuFont.toFixed(1)}px Georgia, serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("VU", cx, vuY);
    ctx.font = `800 ${chFont.toFixed(1)}px Consolas, monospace`;
    ctx.fillStyle = "rgba(38, 22, 8, 0.82)";
    ctx.fillText(channelLabel === "L" ? "LEFT" : "RIGHT", cx, chY);

    // Crisp damped black needle with soft cast shadow
    const clamped = Math.max(0, Math.min(1, level));
    const needleAng = startAng + span * clamped;
    const needleTip = radius + tickOut + 1.5;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx + 1.4, cy + 1.4);
    ctx.lineTo(cx + 1.4 + Math.cos(needleAng) * needleTip, cy + 1.4 + Math.sin(needleAng) * needleTip);
    ctx.strokeStyle = "rgba(42, 20, 4, 0.28)";
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(needleAng) * needleTip, cy + Math.sin(needleAng) * needleTip);
    ctx.strokeStyle = "#140e08";
    ctx.lineWidth = 1.55;
    ctx.stroke();

    // Recessed dark bezel top shadow
    const topSh = ctx.createLinearGradient(0, 0, 0, h * 0.20);
    topSh.addColorStop(0, "rgba(0,0,0,0.36)");
    topSh.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = topSh;
    ctx.fillRect(0, 0, w, h * 0.20);

    ctx.restore();
  }

  function renderReelDeck(track, isPlaying) {
    const art = artUrl(track);
    const aud = window.AureliaAudio.state;
    const fin = effectiveFinish("reel");
    const volAngle = (-135 + (aud.muted ? 0 : aud.volume) * 270).toFixed(1);
    const toneAngle = (-135 + akaiToneLevel * 270).toFixed(1);
    const isFav = Boolean(track && track.is_favorite);
    const repLabel = aud.repeat === "one" ? "1" : aud.repeat === "all" ? "⇄" : "OFF";

    return `
      ${art ? `<div class="deck-ambient-glow" style="background-image:url('${art}')"></div>` : ""}
      <div class="hw-hero-shell ${hw3dEnabled ? "hw-3d-on" : ""}">
        <div class="hw-3d-stage">
          <div class="akai-gx635-unit hw-3d-body chassis-${fin}">
            <div class="hw-3d-sheen"></div>

            <!-- Upper Mechanical Transport: Twin 10.5" Maxell Reels + Pitch + Counter + V-Shaped GX 6-Head Bridge -->
            <div class="akai-upper-wrap">
              <canvas id="akaiUpperCanvas"></canvas>
              <!-- Interactive hit target over the upper Pitch Control knob -->
              <button class="akai-canvas-hit akai-hit-pitch" id="btnAkaiPitchHit" title="Pitch Control (${akaiPitchPct > 0 ? "+" : ""}${akaiPitchPct.toFixed(1)}%) — Cuộn chuột hoặc bấm để chỉnh tốc độ phát (bấm đúp đặt về 0%)"></button>
              <!-- Interactive hit target over the Counter Reset button -->
              <button class="akai-canvas-hit akai-hit-reset" id="btnAkaiCounterHit" title="Đặt lại bộ đếm băng về 0000"></button>
            </div>

            <!-- Lower Brushed-Aluminum Control Faceplate framed by Natural Walnut Side Cheeks -->
            <div class="akai-lower-shell">
              <div class="akai-wood-cheek left"></div>
              <div class="akai-lower-plate">

                <!-- ROW 1: Left Mode Switches + Brand Engraving | Right Iconic 4-over-3 Cream Feather-Touch Transport -->
                <div class="akai-mid-strip">
                  <div class="akai-mid-left">
                    <div class="akai-switch-row">
                      <div class="akai-sw-col">
                        <span class="akai-silk">POWER</span>
                        <button class="akai-chrome-btn ${!aud.muted ? "lit-amber" : ""}" id="btnAkaiPower" title="Bật / Tắt tiếng (Power Standby)"></button>
                      </div>
                      <div class="akai-sw-col">
                        <span class="akai-silk">REEL ${reelSizeInch === 10.5 ? "10.5" : "7"}"</span>
                        <button class="akai-dial-mini ${reelSizeInch === 10.5 ? "pos-b" : "pos-a"}" id="btnAkaiReelSize" title="Chọn cỡ cuộn băng 7 inch / 10.5 inch"><i></i></button>
                      </div>
                      <div class="akai-sw-col">
                        <span class="akai-silk">SPEED ${reelSpeedIps === 19 ? "7½" : "3¾"}</span>
                        <button class="akai-chrome-btn ${reelSpeedIps === 19 ? "lit-green" : ""}" id="btnAkaiSpeed" title="Đổi tốc độ băng 3¾ / 7½ IPS"></button>
                      </div>
                      <div class="akai-sw-col">
                        <span class="akai-silk">REV ${repLabel}</span>
                        <button class="akai-chrome-btn ${aud.repeat !== "off" ? "lit-green" : ""}" id="btnAkaiReverse" title="Chế độ lặp băng (OFF / Auto-Reverse ALL / 1 bài)"></button>
                      </div>
                      <div class="akai-sw-col">
                        <span class="akai-silk">REC ♥</span>
                        <button class="akai-orange-tab ${isFav ? "active" : ""}" id="btnAkaiFav" title="Đánh dấu yêu thích bài đang phát"></button>
                      </div>
                    </div>

                    <div class="akai-brand-row">
                      <span class="akai-logo-word">AKAI</span>
                      <span class="akai-model-spec">4-TRACK STEREO TAPE DECK &nbsp;·&nbsp; MODEL GX-635D</span>
                    </div>
                  </div>

                  <!-- Iconic AKAI 4-over-3 Illuminated Cream Feather-Touch Transport Matrix -->
                  <div class="akai-transport-matrix">
                    <div class="akai-led-bar">
                      <span class="akai-led-item"><i class="akai-led ${(isPlaying && reelPlayDir === -1) || akaiShuttleBurst < -0.05 ? "green" : ""}" id="akaiLedRev"></i>REV</span>
                      <span class="akai-led-item"><i class="akai-led ${isPlaying && reelPlayDir === 1 ? "green" : ""}" id="akaiLedPlay"></i>PLAY</span>
                      <span class="akai-led-item"><i class="akai-led ${!isPlaying && track ? "amber" : ""}" id="akaiLedPause"></i>PAUSE</span>
                      <span class="akai-led-item"><i class="akai-led ${isFav ? "red" : ""}"></i>REC</span>
                    </div>
                    <div class="akai-ft-row akai-ft-top">
                      <button class="akai-ft-key ${isPlaying && reelPlayDir === -1 ? "active-play" : ""}" id="btnAkaiRevPlay" title="Phát ngược chiều (Reverse Play — Cuộn băng quay ngược)">◀</button>
                      <button class="akai-ft-key" id="btnAkaiRew" title="Tua lùi nhanh -10 giây (Rewind)">◀◀</button>
                      <button class="akai-ft-key" id="btnAkaiFf" title="Tua tới nhanh +10 giây (Fast Forward)">▶▶</button>
                      <button class="akai-ft-key ${isPlaying && reelPlayDir === 1 ? "active-play" : ""}" id="btnAkaiPlay" title="Phát thuận chiều (Forward Play)">▶</button>
                    </div>
                    <div class="akai-ft-row akai-ft-bot">
                      <button class="akai-ft-key ${!isPlaying && track ? "active-pause" : ""}" id="btnAkaiPause" title="Tạm dừng (Pause)">❚❚</button>
                      <button class="akai-ft-key" data-transport="stop" title="Dừng hẳn & trả về 00:00 (Stop)">■</button>
                      <button class="akai-ft-key" data-transport="next" title="Chuyển bài tiếp theo (Next)">⏭</button>
                    </div>
                  </div>
                </div>

                <!-- ROW 2: Twin Warm Amber VU Meters Left | Twin Large Machined Concentric Metal Knobs Right -->
                <div class="akai-main-bay">
                  <div class="akai-vu-cluster">
                    <div class="akai-vu-housing">
                      <div class="akai-vu-pane"><canvas id="akaiVuL"></canvas></div>
                      <div class="akai-vu-pane"><canvas id="akaiVuR"></canvas></div>
                    </div>
                  </div>

                  <div class="akai-knobs-cluster">
                    <div class="akai-big-knobs">
                      <div class="akai-knob-unit" title="OUTPUT LEVEL — Kéo lên/xuống hoặc cuộn chuột để chỉnh âm lượng">
                        <span class="akai-silk">OUTPUT LEVEL</span>
                        <div class="akai-big-knob-ring" id="akaiOutKnobWrap">
                          ${buildPioneerKnobScaleSvg("vol", fin)}
                          <div class="akai-big-knob" id="akaiOutKnobRot" style="transform:rotate(${volAngle}deg);">
                            <div class="akai-big-knob-inner"><span class="akai-big-knob-ptr"></span></div>
                          </div>
                        </div>
                      </div>

                      <div class="akai-knob-unit" title="TONE / EQ GAIN — Cuộn chuột để tăng/giảm độ ấm analog, bấm đúp mở 10-Band EQ">
                        <span class="akai-silk">TONE / GAIN</span>
                        <div class="akai-big-knob-ring" id="akaiToneKnobWrap">
                          ${buildPioneerKnobScaleSvg("balance", fin)}
                          <div class="akai-big-knob" id="akaiToneKnobRot" style="transform:rotate(${toneAngle}deg);">
                            <div class="akai-big-knob-inner"><span class="akai-big-knob-ptr"></span></div>
                          </div>
                        </div>
                      </div>
                    </div>
                    <div class="akai-mic-jacks">
                      <span class="akai-silk">MIC</span>
                      <span class="akai-jack-chrome" title="Mic L Input"></span>
                      <span class="akai-jack-chrome" title="Mic R Input"></span>
                    </div>
                  </div>
                </div>

                <!-- ROW 3: Bottom Edge Miniature Chrome Switches & Headphone Jack -->
                <div class="akai-bottom-strip">
                  <div class="akai-bot-item">
                    <span class="akai-silk">PHONES</span>
                    <span class="akai-jack-chrome big" title="Headphone 6.3mm Output"></span>
                  </div>
                  <div class="akai-bot-item">
                    <span class="akai-silk">MUTE</span>
                    <button class="akai-mini-knob ${aud.muted ? "active" : ""}" id="btnAkaiMute" title="Bật / Tắt tiếng"><i></i></button>
                  </div>
                  <div class="akai-bot-item">
                    <span class="akai-silk">MONITOR</span>
                    <button class="akai-bat-switch ${aud.eqEnabled ? "on" : ""}" id="btnAkaiMonitor" title="Monitor TAPE / SOURCE (Bật/Tắt Equalizer DSP)"><span></span></button>
                  </div>
                  <div class="akai-bot-item">
                    <span class="akai-silk">TAPE ${akaiTapeSelect === "wide" ? "WIDE" : "LN"}</span>
                    <button class="akai-bat-switch ${akaiTapeSelect === "low" ? "on" : ""}" id="btnAkaiTapeSel" title="Đổi chất âm Wide Range (Flat) / Low Noise (Analog Warm)"><span></span></button>
                  </div>
                  <div class="akai-bot-item">
                    <span class="akai-silk">SHUFFLE</span>
                    <button class="akai-bat-switch ${aud.shuffle ? "on" : ""}" id="btnAkaiRand" title="Phát ngẫu nhiên (Shuffle)"><span></span></button>
                  </div>
                  <div class="akai-bot-item">
                    <span class="akai-silk">COUNTER</span>
                    <button class="akai-chrome-btn" id="btnAkaiResetCnt" title="Đặt bộ đếm băng về 0000"></button>
                  </div>
                  <div class="akai-bot-item">
                    <span class="akai-silk">10-EQ</span>
                    <button class="akai-chrome-btn ${aud.eqEnabled ? "lit-amber" : ""}" id="btnAkaiEq" title="Mở bộ cân bằng 10-Band Hi-Fi EQ"></button>
                  </div>
                </div>

              </div>
              <div class="akai-wood-cheek right"></div>
            </div>
            <div class="akai-rubber-feet"><span></span><span></span></div>
          </div>
        </div>
      </div>
    `;
  }

  /* ==========================================================================
     DECK 4: PIONEER CT-F1000 BRUSHED-SILVER STEREO CASSETTE TAPE DECK
     Open-load Clear BASF Chrome 90 Cassette + Clearly Visible Moving Tape
     Ribbon + Dual Capstan Head Inspection Window + Authentic Cream VU Meters
     ========================================================================== */
  function drawPioneerCTVU(canvas, level) {
    if (!canvas) return;
    const w = canvas.clientWidth || 210;
    const h = canvas.clientHeight || 88;
    const ctx = prepareCrispCanvas(canvas, w, h);

    // Warm backlit Pioneer cream-ivory dial glow
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.88, 6, w * 0.5, h * 0.45, w * 0.68);
    bg.addColorStop(0, "#fffbe8");
    bg.addColorStop(0.58, "#f7e6b8");
    bg.addColorStop(1, "#dfc282");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const cx = w / 2;
    const startAng = -Math.PI * 0.75;
    const endAng = -Math.PI * 0.25;
    const span = endAng - startAng;
    const zeroFrac = 0.62;

    const numFont = Math.max(6.2, Math.min(9.0, Math.min(w * 0.068, h * 0.125)));
    const labelOff = Math.max(7.5, Math.min(11.5, numFont * 1.24));
    const maxRx = Math.max(22, (w * 0.5 - 8) / Math.SQRT1_2 - labelOff);
    const maxRy = h * 0.98;
    const radius = Math.min(maxRx, maxRy);
    const arcTopY = Math.max(labelOff + numFont * 0.65 + 2.5, h * 0.36);
    const cy = arcTopY + radius;

    // Black safe scale arc (-40..0 dB)
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAng, startAng + span * zeroFrac);
    ctx.strokeStyle = "#1b1916";
    ctx.lineWidth = Math.max(1.3, Math.min(1.8, h * 0.022));
    ctx.stroke();

    // Bold Red overload arc (0..+5 dB)
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAng + span * zeroFrac, endAng);
    ctx.strokeStyle = "#e0241c";
    ctx.lineWidth = Math.max(3.2, Math.min(5.2, h * 0.06));
    ctx.stroke();

    const tickIn = Math.max(3.4, Math.min(5.0, h * 0.065));
    const tickOut = Math.max(2.0, Math.min(3.0, h * 0.038));

    // Scale ticks & numbers matching Pioneer CT-F1000
    const marks = [
      { f: 0.0, t: "40" },
      { f: 0.11, t: "30" },
      { f: 0.22, t: "20" },
      { f: 0.35, t: "10" },
      { f: 0.44, t: "7" },
      { f: 0.51, t: "5" },
      { f: 0.57, t: "3" },
      { f: 0.62, t: "0", red: true },
      { f: 0.81, t: "3", red: true },
      { f: 1.0, t: "5", red: true },
    ];
    marks.forEach((m) => {
      const ang = startAng + span * m.f;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * (radius - tickIn), cy + Math.sin(ang) * (radius - tickIn));
      ctx.lineTo(cx + Math.cos(ang) * (radius + tickOut), cy + Math.sin(ang) * (radius + tickOut));
      ctx.strokeStyle = m.red ? "#d92018" : "#1d1b18";
      ctx.lineWidth = m.red ? 1.4 : 1.05;
      ctx.stroke();

      const lx = cx + Math.cos(ang) * (radius + labelOff);
      const ly = cy + Math.sin(ang) * (radius + labelOff);
      ctx.fillStyle = m.red ? "#cc1a12" : "#11100d";
      ctx.font = `800 ${numFont.toFixed(1)}px 'Segoe UI', sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.t, lx, ly);
    });

    // Crisp separated sub-labels (zero overlap with arc ticks!)
    const signFont = Math.max(7.5, Math.min(10, h * 0.125));
    ctx.fillStyle = "#11100d";
    ctx.font = `800 ${signFont.toFixed(1)}px Consolas, monospace`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("−", 7, Math.max(8, h * 0.14));
    ctx.fillStyle = "#cc1a12";
    ctx.textAlign = "right";
    ctx.fillText("+", w - 7, Math.max(8, h * 0.14));

    const subFont = Math.max(5.8, Math.min(7.5, h * 0.095));
    const dbFont = Math.max(7.8, Math.min(10.5, h * 0.135));
    const pctY = Math.max(arcTopY + tickIn + subFont * 0.85, h * 0.62);
    const dbY = Math.max(pctY + dbFont * 0.9, h * 0.77);

    ctx.fillStyle = "#221d15";
    ctx.font = `700 ${subFont.toFixed(1)}px 'Segoe UI', sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText("10   50   100%  [DO]", cx, pctY);
    ctx.fillStyle = "#110f0c";
    ctx.font = `800 ${dbFont.toFixed(1)}px 'Segoe UI', sans-serif`;
    ctx.fillText("dB", cx, dbY);
    if (h >= 58) {
      ctx.font = `700 ${Math.max(5.5, subFont * 0.92).toFixed(1)}px 'Segoe UI', sans-serif`;
      ctx.fillStyle = "#29231a";
      ctx.fillText("PIONEER ELECTRONIC CORP.", cx, h - 5.5);
    }

    // Crisp black needle
    const clamped = Math.max(0, Math.min(1, level));
    const needleAng = startAng + span * clamped;
    const needleTip = radius + tickOut + 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(needleAng) * needleTip, cy + Math.sin(needleAng) * needleTip);
    ctx.strokeStyle = "#141210";
    ctx.lineWidth = 1.55;
    ctx.stroke();

    // Top inner glass shadow
    const topSh = ctx.createLinearGradient(0, 0, 0, h * 0.24);
    topSh.addColorStop(0, "rgba(0,0,0,0.22)");
    topSh.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = topSh;
    ctx.fillRect(0, 0, w, h * 0.24);

    ctx.restore();
  }

  function drawPhillipsScrew(ctx, x, y, r = 4.6) {
    ctx.save();
    ctx.translate(x, y);
    // Recessed dark screw boss well
    ctx.beginPath();
    ctx.arc(0, 0, r + 1.8, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(12, 14, 16, 0.72)";
    ctx.fill();
    // Machined metallic screw head
    const sg = ctx.createRadialGradient(-r * 0.3, -r * 0.3, 0.5, 0, 0, r);
    sg.addColorStop(0, "#cfd4dc");
    sg.addColorStop(0.65, "#787f8a");
    sg.addColorStop(1, "#383d46");
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = sg;
    ctx.fill();
    // Tiny Phillips cross slot
    ctx.strokeStyle = "#1c1f24";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-r * 0.52, 0);
    ctx.lineTo(r * 0.52, 0);
    ctx.moveTo(0, -r * 0.52);
    ctx.lineTo(0, r * 0.52);
    ctx.stroke();
    ctx.restore();
  }

  function buildPioneerKnobScaleSvg(kind, finish) {
    const strokeCol = finish === "black" ? "#c8d0de" : "#1c2028";
    const textCol = finish === "black" ? "#e4eaf6" : "#161a22";
    const labels =
      kind === "balance"
        ? ["5", "4", "3", "2", "1", "0", "1", "2", "3", "4", "5"]
        : ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
    let ticks = "";
    const cx = 36;
    const cy = 36;
    const totalSub = 20;
    for (let i = 0; i <= totalSub; i++) {
      const frac = i / totalSub;
      const deg = -135 + frac * 270;
      const rad = ((deg - 90) * Math.PI) / 180;
      const isMajor = i % 2 === 0;
      const rIn = isMajor ? 25.5 : 26.5;
      const rOut = isMajor ? 29.8 : 28.6;
      const x1 = (cx + Math.cos(rad) * rIn).toFixed(1);
      const y1 = (cy + Math.sin(rad) * rIn).toFixed(1);
      const x2 = (cx + Math.cos(rad) * rOut).toFixed(1);
      const y2 = (cy + Math.sin(rad) * rOut).toFixed(1);
      ticks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${strokeCol}" stroke-width="${isMajor ? "1.1" : "0.7"}" opacity="${isMajor ? "0.9" : "0.55"}"/>`;
      if (isMajor) {
        const lbl = labels[i / 2];
        const lx = (cx + Math.cos(rad) * 33.2).toFixed(1);
        const ly = (cy + Math.sin(rad) * 33.2 + 2.2).toFixed(1);
        ticks += `<text x="${lx}" y="${ly}" text-anchor="middle" fill="${textCol}" font-family="Segoe UI, sans-serif" font-size="6.2" font-weight="800">${lbl}</text>`;
      }
    }
    return `<svg class="ctf-knob-scale-svg" viewBox="0 0 72 72" xmlns="http://www.w3.org/2000/svg">${ticks}</svg>`;
  }

  function drawCTF1000CassetteBay(canvas, progress, track, isPlaying) {
    if (!canvas) return;
    const W = 440;
    const H = 310;
    const ctx = prepareCrispCanvas(canvas, W, H);
    const fin = effectiveFinish("cassette");

    // 1. Top Brushed-Aluminum Clamping Bar with genuine horizontal grain & cast drop shadow
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.34)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 5;
    const topBarGrad = ctx.createLinearGradient(0, 4, 0, 56);
    if (fin === "champagne") {
      topBarGrad.addColorStop(0, "#f5eee0");
      topBarGrad.addColorStop(0.45, "#e0d3bb");
      topBarGrad.addColorStop(1, "#bfa985");
    } else if (fin === "black") {
      topBarGrad.addColorStop(0, "#2c303a");
      topBarGrad.addColorStop(0.5, "#1a1d24");
      topBarGrad.addColorStop(1, "#101217");
    } else {
      topBarGrad.addColorStop(0, "#eff2f6");
      topBarGrad.addColorStop(0.42, "#d6dae2");
      topBarGrad.addColorStop(1, "#b2b8c4");
    }
    ctx.fillStyle = topBarGrad;
    ctx.beginPath();
    ctx.roundRect(6, 4, W - 12, 52, 4);
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.roundRect(6, 4, W - 12, 52, 4);
    applyBrushedMetalOverlay(ctx, fin, fin === "black" ? 0.32 : 0.44);
    ctx.strokeStyle = fin === "black" ? "#3c424f" : "#3a404c";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Crisp top chamfer specular rim on clamping bar
    ctx.strokeStyle = fin === "black" ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.85)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(8, 5.5);
    ctx.lineTo(W - 8, 5.5);
    ctx.stroke();

    // Recessed dark cassette insertion slot beneath clamping bar
    ctx.fillStyle = "#111318";
    ctx.fillRect(54, 42, W - 108, 16);

    // 2 Machined socket mounting screws on left/right of clamping bar
    [32, W - 32].forEach((sx) => {
      ctx.beginPath();
      ctx.arc(sx, 30, 8.2, 0, Math.PI * 2);
      const scg = ctx.createRadialGradient(sx - 2, 28, 1, sx, 30, 8.2);
      scg.addColorStop(0, fin === "champagne" ? "#e6d8be" : "#e2e6ee");
      scg.addColorStop(0.7, fin === "champagne" ? "#a69576" : "#8e95a3");
      scg.addColorStop(1, "#3d4350");
      ctx.fillStyle = scg;
      ctx.fill();
      ctx.strokeStyle = "#2b303a";
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sx, 30, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = "#1c2028";
      ctx.fill();
    });

    ctx.fillStyle = fin === "black" ? "#eef3fc" : "#141820";
    ctx.font = "800 9.5px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("AUTOMATIC CrO2 TAPE SELECTOR", W / 2, 31);

    // 2. Cassette Bay Recessed Shadow Cavity & Side Mechanical Clamp Brackets
    ctx.save();
    ctx.fillStyle = "#14171c";
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 12;
    ctx.shadowOffsetX = 3;
    ctx.shadowOffsetY = 6;
    ctx.beginPath();
    ctx.roundRect(54, 48, W - 108, 178, 5);
    ctx.fill();
    ctx.restore();

    // Subtle metallic side mounting rails flanking cassette (seen in Pioneer CT-F1000 photo!)
    ctx.fillStyle = fin === "black" ? "#262a33" : "#b8beca";
    ctx.fillRect(46, 56, 8, 34);
    ctx.fillRect(W - 54, 56, 8, 34);

    // 3. PHOTOREALISTIC MOLDED SMOKED-ACRYLIC DENON DX1/90 (TYPE I) CASSETTE SHELL!
    // Exact playlist-progress area-conserving brown magnetic tape packs (Left full -> Right empty at start!)
    const cxL = 148, cyS = 122;
    const cxR = 292;
    const cMin = 28;
    const cMax = 62;
    const packRL = Math.sqrt(cMin * cMin + (1 - progress) * (cMax * cMax - cMin * cMin));
    const packRR = Math.sqrt(cMin * cMin + progress * (cMax * cMax - cMin * cMin));

    const modeKey = cassetteTheme === "silver" ? "denon" : cassetteTheme;
    const shellPalettes = {
      denon: {
        top: "rgba(96, 102, 98, 0.72)",
        mid: "rgba(62, 66, 63, 0.80)",
        bot: "rgba(44, 48, 46, 0.88)",
        rim: "rgba(218, 224, 220, 0.52)",
        bandL: "#5c2724",
        bandMid: "#a62a26",
        brand: "DENON",
        type: "(TYPE I)",
        model: "DX1",
        len: "/90",
      },
      obsidian: {
        top: "rgba(42, 46, 56, 0.82)",
        mid: "rgba(24, 27, 34, 0.88)",
        bot: "rgba(16, 18, 24, 0.92)",
        rim: "rgba(190, 200, 218, 0.36)",
        bandL: "#2b2f3a",
        bandMid: "#b58d3d",
        brand: "TDK",
        type: "(TYPE IV)",
        model: "MA-R",
        len: "/90",
      },
      amber: {
        top: "rgba(112, 92, 66, 0.72)",
        mid: "rgba(76, 60, 42, 0.80)",
        bot: "rgba(50, 39, 28, 0.88)",
        rim: "rgba(240, 218, 178, 0.48)",
        bandL: "#5a3d1c",
        bandMid: "#9c6d2c",
        brand: "MAXELL",
        type: "(TYPE II)",
        model: "XLII-S",
        len: "/90",
      },
      frosted: {
        top: "rgba(116, 134, 152, 0.64)",
        mid: "rgba(74, 88, 104, 0.72)",
        bot: "rgba(52, 62, 74, 0.82)",
        rim: "rgba(226, 238, 250, 0.56)",
        bandL: "#263f66",
        bandMid: "#2c569c",
        brand: "BASF",
        type: "(CrO2)",
        model: "CR-E",
        len: "/90",
      },
    };
    const pal = shellPalettes[modeKey] || shellPalettes.denon;

    // Back translucent smoked polycarbonate shell base
    const shellGrad = ctx.createLinearGradient(58, 50, 382, 222);
    shellGrad.addColorStop(0, pal.top);
    shellGrad.addColorStop(0.5, pal.mid);
    shellGrad.addColorStop(1, pal.bot);
    ctx.fillStyle = shellGrad;
    ctx.beginPath();
    ctx.roundRect(58, 50, 324, 173, 6);
    ctx.fill();

    // Molded translucent internal frosted acrylic cavity liner & corner ribs
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(64, 56, 312, 161, 4);
    ctx.stroke();

    // Internal smoked plastic reel window recess
    ctx.fillStyle = "rgba(18, 20, 19, 0.36)";
    ctx.beginPath();
    ctx.roundRect(74, 62, 292, 118, 4);
    ctx.fill();
    ctx.restore();

    // 4. Rotating Pre-Rendered Hi-DPI Dark-Umber Magnetic Oxide Tape Packs (Locked 60fps Silk!)
    const cassPackSprite = getTapePackSprite("cassette");
    const drawPack = (cx, cy, rPack, rotDeg) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((rotDeg * Math.PI) / 180);
      ctx.drawImage(cassPackSprite, -rPack, -rPack, rPack * 2, rPack * 2);
      ctx.restore();
    };
    drawPack(cxL, cyS, packRL, cassAngleL);
    drawPack(cxR, cyS, packRR, cassAngleR);

    // 5. Hair-Thin (-60% thickness = 1.0px) Exact-Tangent Magnetic Tape inside Clear Shell!
    const gLx = 86, gLy = 205, gR = 7.4;
    const gRx = 354, gRy = 205;
    const cTanL = outerCircleTangent(cxL, cyS, packRL - 1.0, gLx, gLy, gR, 1);
    const cTanR = outerCircleTangent(gRx, gRy, gR, cxR, cyS, packRR - 1.0, 1);

    const buildInnerCassTape = () => {
      ctx.beginPath();
      ctx.moveTo(cTanL.x1, cTanL.y1);
      ctx.lineTo(cTanL.x2, cTanL.y2);
      ctx.arc(gLx, gLy, gR, cTanL.ang, Math.PI / 2, true);
      ctx.lineTo(gRx, gRy + gR);
      ctx.arc(gRx, gRy, gR, Math.PI / 2, cTanR.ang, true);
      ctx.lineTo(cTanR.x2, cTanR.y2);
    };
    drawPhotorealisticMagneticTape(ctx, buildInnerCassTape, 1.0, cassTapePos, 78, 362);

    // Spinning translucent nylon corner guide rollers
    [
      [gLx, gLy],
      [gRx, gRy],
    ].forEach(([gx, gy]) => {
      ctx.save();
      ctx.translate(gx, gy);
      ctx.rotate((cassRollerAngle * Math.PI) / 180);
      ctx.beginPath();
      ctx.arc(0, 0, 6.2, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(218, 222, 226, 0.78)";
      ctx.fill();
      ctx.strokeStyle = "rgba(40, 44, 52, 0.85)";
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = "#3a3f4a";
      ctx.fill();
      ctx.restore();
    });

    // 6. Center Vertical Tape-Remaining Graduation Gauge (Orange-Amber & White Scale like Photo!)
    ctx.save();
    ctx.fillStyle = "rgba(22, 24, 23, 0.56)";
    ctx.beginPath();
    ctx.roundRect(199, 98, 42, 46, 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // Warm orange/amber indicator bar on left half of center window (iconic DENON detail!)
    const gaugeGrad = ctx.createLinearGradient(204, 102, 204, 140);
    gaugeGrad.addColorStop(0, "rgba(232, 134, 42, 0.88)");
    gaugeGrad.addColorStop(0.55, "rgba(214, 108, 32, 0.85)");
    gaugeGrad.addColorStop(1, "rgba(186, 82, 24, 0.82)");
    ctx.fillStyle = gaugeGrad;
    ctx.fillRect(206, 104, 12, 34);

    // Fine white horizontal graduation ticks across center gauge
    ctx.strokeStyle = "rgba(244, 246, 250, 0.78)";
    ctx.lineWidth = 0.85;
    for (let t = 0; t <= 5; t++) {
      const ty = 105 + t * 6.4;
      ctx.beginPath();
      ctx.moveTo(203, ty);
      ctx.lineTo(237, ty);
      ctx.stroke();
    }
    ctx.restore();

    // 7. Pre-Rendered Photorealistic Molded 6-Tooth Cassette Hubs (Silky-Smooth Rotation!)
    const hubSprite = getCassHubSprite();
    const drawRealHub = (cx, cy, rotDeg) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((rotDeg * Math.PI) / 180);
      ctx.drawImage(hubSprite, -26.5, -26.5, 53, 53);
      ctx.restore();
    };
    drawRealHub(cxL, cyS, cassAngleL);
    drawRealHub(cxR, cyS, cassAngleR);

    // 8. Authentic DENON DX1/90 Silkscreen Graphics Printed Over Smoked Translucent Acrylic
    ctx.save();
    // Bold DENON wordmark top-center + iconic crimson double-chevron ribbon mark underneath
    ctx.fillStyle = "rgba(242, 244, 246, 0.94)";
    ctx.font = "900 18px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(pal.brand, W / 2, 74);

    // Iconic crimson-red diagonal double-chevron graphic under DENON (matches photo!)
    ctx.fillStyle = modeKey === "denon" ? "rgba(176, 36, 34, 0.88)" : pal.bandMid;
    ctx.beginPath();
    ctx.moveTo(190, 78);
    ctx.lineTo(214, 78);
    ctx.lineTo(224, 92);
    ctx.lineTo(212, 92);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(218, 78);
    ctx.lineTo(248, 78);
    ctx.lineTo(234, 94);
    ctx.lineTo(222, 94);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(210, 93);
    ctx.lineTo(233, 93);
    ctx.lineTo(222, 105);
    ctx.closePath();
    ctx.fill();

    // Upper-left crisp "HEAD CLEANING LEADER" micro-lettering
    ctx.fillStyle = "rgba(232, 236, 240, 0.78)";
    ctx.font = "700 7.2px 'Segoe UI', sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("HEAD CLEANING LEADER", 78, 92);

    // Italic "A" side indicator on right acrylic window
    ctx.fillStyle = "rgba(244, 246, 248, 0.88)";
    ctx.font = "italic 600 22px Georgia, 'Times New Roman', serif";
    ctx.textAlign = "center";
    ctx.fillText("A", 354, 130);

    // Lower Iconic Red/Crimson + Silver Label Band ("NORMAL POSITION | (TYPE I) | DX1 /90")
    // Left dark red-tinted strip
    ctx.fillStyle = "rgba(128, 34, 30, 0.78)";
    ctx.fillRect(66, 150, 94, 20);
    // Center bright crimson-red strip
    const redBand = ctx.createLinearGradient(160, 150, 268, 170);
    redBand.addColorStop(0, pal.bandMid);
    redBand.addColorStop(0.5, modeKey === "denon" ? "#be342f" : pal.bandMid);
    redBand.addColorStop(1, pal.bandL);
    ctx.fillStyle = redBand;
    ctx.fillRect(160, 150, 110, 20);
    // Right brushed-silver metallic DX1/90 badge
    const dxGrad = ctx.createLinearGradient(270, 150, 374, 170);
    dxGrad.addColorStop(0, "rgba(182, 188, 194, 0.92)");
    dxGrad.addColorStop(0.5, "rgba(226, 230, 234, 0.95)");
    dxGrad.addColorStop(1, "rgba(154, 160, 168, 0.90)");
    ctx.fillStyle = dxGrad;
    ctx.fillRect(270, 150, 104, 20);

    // Band typography
    ctx.fillStyle = "rgba(244, 244, 242, 0.92)";
    ctx.font = "700 7.4px 'Segoe UI', sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("NORMAL POSITION", 73, 163);

    ctx.fillStyle = "#161110";
    ctx.font = "800 8.5px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(pal.type, 215, 163);

    ctx.fillStyle = "#1a1e24";
    ctx.font = "italic 900 13.5px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(pal.model, 279, 165);
    ctx.font = "700 11px 'Segoe UI', sans-serif";
    ctx.fillText(pal.len, 326, 164);

    // Subtle track title micro-print neatly above the trapezoidal bridge
    if (track && track.title) {
      ctx.fillStyle = "rgba(232, 236, 242, 0.62)";
      ctx.font = "600 7px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(track.title.slice(0, 36).toUpperCase(), W / 2, 184);
    }

    // 9. Molded Trapezoidal Lower Head-Bridge (Realistic Smoked Plastic with Guide & Capstan Holes!)
    ctx.beginPath();
    ctx.moveTo(92, 222);
    ctx.lineTo(106, 187);
    ctx.lineTo(334, 187);
    ctx.lineTo(348, 222);
    ctx.closePath();
    const brGrad = ctx.createLinearGradient(0, 187, 0, 222);
    brGrad.addColorStop(0, "rgba(56, 60, 58, 0.86)");
    brGrad.addColorStop(0.5, "rgba(38, 41, 40, 0.92)");
    brGrad.addColorStop(1, "rgba(28, 30, 30, 0.96)");
    ctx.fillStyle = brGrad;
    ctx.fill();
    ctx.strokeStyle = "rgba(215, 222, 218, 0.34)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // 2 Circular capstan alignment holes + 2 rectangular locator slots on bridge (exact photo details!)
    [136, 304].forEach((hx) => {
      ctx.beginPath();
      ctx.arc(hx, 206, 6.2, 0, Math.PI * 2);
      ctx.fillStyle = "#101215";
      ctx.fill();
      ctx.strokeStyle = "rgba(200, 206, 212, 0.35)";
      ctx.lineWidth = 1;
      ctx.stroke();
    });
    [172, 260].forEach((rx2) => {
      ctx.fillStyle = "#111316";
      ctx.fillRect(rx2, 201, 10, 10);
      ctx.strokeStyle = "rgba(200, 206, 212, 0.28)";
      ctx.lineWidth = 0.9;
      ctx.strokeRect(rx2, 201, 10, 10);
    });

    // 4 Corner Phillips Screws + 1 Bottom-Center Bridge Screw
    drawPhillipsScrew(ctx, 68, 60, 4.2);
    drawPhillipsScrew(ctx, 372, 60, 4.2);
    drawPhillipsScrew(ctx, 68, 212, 4.2);
    drawPhillipsScrew(ctx, 372, 212, 4.2);
    drawPhillipsScrew(ctx, 220, 204, 3.8);

    // Smoked acrylic outer molded bevel & subtle diagonal glass reflection
    ctx.strokeStyle = pal.rim;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(58, 50, 324, 173, 6);
    ctx.stroke();

    const glassRefl = ctx.createLinearGradient(58, 50, 260, 210);
    glassRefl.addColorStop(0, "rgba(255, 255, 255, 0.20)");
    glassRefl.addColorStop(0.28, "rgba(255, 255, 255, 0.05)");
    glassRefl.addColorStop(0.55, "rgba(255, 255, 255, 0.00)");
    glassRefl.addColorStop(1, "rgba(255, 255, 255, 0.04)");
    ctx.fillStyle = glassRefl;
    ctx.beginPath();
    ctx.roundRect(58, 50, 324, 173, 6);
    ctx.fill();
    ctx.restore();

    // 10. LOWER BRUSHED-ALUMINUM HEAD COVER (Real Grain + Bent-Metal Crease Ridge + Head Window!)
    const headCoverGrad = ctx.createLinearGradient(0, 224, 0, H);
    if (fin === "champagne") {
      headCoverGrad.addColorStop(0, "#f2eadb");
      headCoverGrad.addColorStop(0.62, "#d8cab0");
      headCoverGrad.addColorStop(0.66, "#b4a384");
      headCoverGrad.addColorStop(1, "#9b8a6b");
    } else if (fin === "black") {
      headCoverGrad.addColorStop(0, "#292d36");
      headCoverGrad.addColorStop(0.62, "#191c23");
      headCoverGrad.addColorStop(0.66, "#0d0f14");
      headCoverGrad.addColorStop(1, "#12151b");
    } else {
      headCoverGrad.addColorStop(0, "#eceff4");
      headCoverGrad.addColorStop(0.62, "#cfd4dd");
      headCoverGrad.addColorStop(0.66, "#9aa1ae");
      headCoverGrad.addColorStop(1, "#828996");
    }
    ctx.fillStyle = headCoverGrad;
    ctx.beginPath();
    ctx.roundRect(6, 224, W - 12, H - 224, [4, 4, 0, 0]);
    ctx.fill();
    applyBrushedMetalOverlay(ctx, fin, fin === "black" ? 0.34 : 0.48);
    ctx.strokeStyle = fin === "black" ? "#3a404d" : "#424956";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Bright top lip specular highlight + iconic CT-F1000 bent-aluminum horizontal ridge line
    ctx.strokeStyle = fin === "black" ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.88)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(8, 225.5);
    ctx.lineTo(W - 8, 225.5);
    ctx.stroke();

    ctx.strokeStyle = fin === "black" ? "rgba(0,0,0,0.65)" : "rgba(42, 48, 58, 0.45)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(7, 279);
    ctx.lineTo(W - 7, 279);
    ctx.stroke();

    // Illuminated Dual-Capstan Head Inspection Window
    const winGrad = ctx.createLinearGradient(86, 231, 86, 275);
    winGrad.addColorStop(0, "#15130f");
    winGrad.addColorStop(0.45, "#3a3225");
    winGrad.addColorStop(1, "#181510");
    ctx.fillStyle = winGrad;
    ctx.beginPath();
    ctx.roundRect(86, 231, 268, 44, 3);
    ctx.fill();
    ctx.strokeStyle = "#262b34";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Center Brushed-Steel PIONEER 3-Head Assembly inside window
    const phGrad = ctx.createLinearGradient(186, 233, 254, 273);
    phGrad.addColorStop(0, "#d2d7e0");
    phGrad.addColorStop(0.5, "#8b93a2");
    phGrad.addColorStop(1, "#484e5a");
    ctx.fillStyle = phGrad;
    ctx.fillRect(186, 234, 68, 38);
    ctx.fillStyle = "#14171c";
    ctx.fillRect(218.5, 234, 2.2, 38);
    ctx.fillStyle = "#161a21";
    ctx.font = "800 7.5px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("PIONEER", 220, 249);

    // Left & Right spinning rubber capstan pinch rollers inside window (CCW, bottom rim kisses tape at y=265!)
    [128, 312].forEach((px) => {
      ctx.save();
      ctx.translate(px, 252);
      ctx.rotate((cassRollerAngle * Math.PI) / 180);
      ctx.beginPath();
      ctx.arc(0, 0, 13, 0, Math.PI * 2);
      ctx.fillStyle = "#181a1f";
      ctx.fill();
      ctx.strokeStyle = "#484e5c";
      ctx.lineWidth = 1.3;
      ctx.stroke();
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 5, Math.sin(a) * 5);
        ctx.lineTo(Math.cos(a) * 11.2, Math.sin(a) * 11.2);
        ctx.strokeStyle = "rgba(210, 218, 232, 0.28)";
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#d8dfe9";
      ctx.fill();
      ctx.restore();
    });

    // Hair-thin (-60% thickness = 1.35px) taut glossy dark-brown tape gliding smoothly across head gap!
    drawPhotorealisticMagneticTape(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(88, 265);
        ctx.lineTo(352, 265);
      },
      1.35,
      cassTapePos,
      88,
      352
    );

    // Subtle glass top overhang shadow + specular glare on window
    const winTopShadow = ctx.createLinearGradient(86, 231, 86, 242);
    winTopShadow.addColorStop(0, "rgba(0,0,0,0.58)");
    winTopShadow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = winTopShadow;
    ctx.fillRect(86, 231, 268, 11);

    const winGlare = ctx.createLinearGradient(86, 231, 195, 275);
    winGlare.addColorStop(0, "rgba(255, 255, 255, 0.14)");
    winGlare.addColorStop(0.45, "rgba(255, 255, 255, 0.02)");
    winGlare.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = winGlare;
    ctx.fillRect(86, 231, 268, 44);

    // Crisp embossed lower skirt label
    ctx.fillStyle = fin === "black" ? "#dce3ef" : "#242934";
    ctx.font = "800 9px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("3-HEAD / 2-MOTOR / CLOSED DUAL CAPSTAN", W / 2, 297);

    ctx.restore();
  }

  function renderCassetteDeck(track, isPlaying) {
    const art = artUrl(track);
    const aud = window.AureliaAudio.state;
    const fin = effectiveFinish("cassette");
    const { currentTime } = window.AureliaAudio.getTiming();
    const cStr = String(Math.min(999, Math.max(0, Math.floor(currentTime)))).padStart(3, "0");
    const volAngle = (-135 + (aud.muted ? 0 : aud.volume) * 270).toFixed(1);

    const extraHud = `
      <div class="cassette-themes" title="Đổi mẫu cuộn băng cassette">
        <button class="swatch ${cassetteTheme === "denon" || cassetteTheme === "silver" ? "active" : ""}" data-ctheme="denon" style="background:linear-gradient(135deg,#666b68,#a62a26)" title="DENON DX1/90 (Type I)"></button>
        <button class="swatch ${cassetteTheme === "obsidian" ? "active" : ""}" data-ctheme="obsidian" style="background:linear-gradient(135deg,#232836,#b58d3d)" title="TDK MA-R Metal"></button>
        <button class="swatch ${cassetteTheme === "amber" ? "active" : ""}" data-ctheme="amber" style="background:linear-gradient(135deg,#6b5539,#b8853c)" title="Maxell XLII-S"></button>
        <button class="swatch ${cassetteTheme === "frosted" ? "active" : ""}" data-ctheme="frosted" style="background:linear-gradient(135deg,#7a8ea3,#2c569c)" title="BASF CrO2 Chrome"></button>
      </div>
    `;

    return `
      ${art ? `<div class="deck-ambient-glow" style="background-image:url('${art}')"></div>` : ""}
      <div class="hw-hero-shell ${hw3dEnabled ? "hw-3d-on" : ""}">
        <div class="hw-3d-stage">
          <div class="ctf1000-unit hw-3d-body chassis-${fin}">
            <div class="hw-3d-sheen"></div>
          <!-- LEFT HALF: Far-left Pitch/Power + Open-Load BASF Cassette Canvas + Silver Piano Keys -->
          <div class="ctf-left-col">
            <div class="ctf-far-left">
              <div class="ctf-mini-knob-unit">
                <span class="ctf-silk">PITCH</span>
                <div class="ctf-mini-knob" title="Pitch Control"><i></i></div>
              </div>
              <div class="ctf-lever-unit">
                <span class="ctf-silk">POWER</span>
                <div class="ctf-lever-wrap">
                  <div class="ctf-lever-labels"><span>ON</span><span>OFF</span></div>
                  <button class="ctf-lever-slot ${isPlaying ? "on" : ""}" data-transport="toggle" title="Power / Play">
                    <span class="ctf-lever-bat"></span>
                  </button>
                </div>
              </div>
            </div>

            <div class="ctf-bay-col">
              <div class="ctf-cass-canvas-wrap">
                <canvas id="ctf1000CassCanvas"></canvas>
              </div>
              <div class="ctf-piano-bank">
                <div class="ctf-piano-labels">
                  <span class="ctf-silk">REW</span>
                  <span class="ctf-silk">FF</span>
                  <span class="ctf-silk">STOP</span>
                  <span class="ctf-silk">PLAY</span>
                  <span class="ctf-silk rec-lbl">REC</span>
                </div>
                <div class="ctf-piano-keys">
                  <button class="ctf-pkey" data-transport="rew" title="Tua lùi -10s">◀◀</button>
                  <button class="ctf-pkey" data-transport="ff" title="Tua nhanh +10s">▶▶</button>
                  <button class="ctf-pkey" data-transport="stop" title="Dừng">■</button>
                  <button class="ctf-pkey ${isPlaying ? "active" : ""}" data-transport="toggle" title="Phát / Tạm dừng">▶</button>
                  <button class="ctf-pkey rec-key" data-transport="next" title="Bài kế tiếp">○</button>
                </div>
              </div>
            </div>
          </div>

          <!-- RIGHT HALF: Dual Cream VU Meters + 4 LEDs + Counter + 3 Silver Knobs + Toggles -->
          <div class="ctf-right-col">
            <div class="ctf-meters-row">
              <div class="ctf-vu-bezel"><canvas id="ctfVuL"></canvas></div>

              <div class="ctf-led-stack">
                <div class="ctf-led-item">
                  <span class="ctf-silk" style="color:#c22822;">PEAK</span>
                  <span class="ctf-jewel" id="ctfPeakLed"></span>
                </div>
                <div class="ctf-led-item">
                  <span class="ctf-silk" style="color:#b82822;">REC</span>
                  <span class="ctf-jewel"></span>
                </div>
                <div class="ctf-led-item">
                  <span class="ctf-silk">PLAY</span>
                  <span class="ctf-jewel ${isPlaying ? "green-on" : "green-off"}"></span>
                </div>
                <div class="ctf-led-item">
                  <span class="ctf-silk">CrO2</span>
                  <span class="ctf-jewel green-on"></span>
                </div>
              </div>

              <div class="ctf-vu-bezel"><canvas id="ctfVuR"></canvas></div>
            </div>

            <div class="ctf-mid-row">
              <div class="ctf-counter-block">
                <span class="ctf-silk">MEMORY STOP/PLAY</span>
                <div class="ctf-counter-controls">
                  <div class="ctf-drum-3" id="ctfDrumCounter">
                    <span>${cStr[0]}</span><span>${cStr[1]}</span><span>${cStr[2]}</span>
                  </div>
                  <button class="ctf-tiny-push" data-transport="stop" title="Reset Counter / Stop"></button>
                </div>
              </div>

              <div class="ctf-big-knobs-row">
                <div class="ctf-big-knob-unit" title="Mở bộ cân bằng 10-Band EQ">
                  <span class="ctf-silk">ENHANCER</span>
                  <div class="ctf-big-knob-ring">
                    ${buildPioneerKnobScaleSvg("linear", fin)}
                    <div class="ctf-big-knob interactive" id="ctfEqKnob">
                      <div class="ctf-big-knob-rot" style="transform:rotate(${aud.eqEnabled ? "35deg" : "-35deg"});"><span class="ctf-big-knob-ptr"></span></div>
                    </div>
                  </div>
                </div>
                <div class="ctf-big-knob-unit">
                  <span class="ctf-silk">BALANCE</span>
                  <div class="ctf-big-knob-ring">
                    ${buildPioneerKnobScaleSvg("balance", fin)}
                    <div class="ctf-big-knob">
                      <div class="ctf-big-knob-rot" style="transform:rotate(0deg);"><span class="ctf-big-knob-ptr"></span></div>
                    </div>
                  </div>
                </div>
                <div class="ctf-big-knob-unit" title="Cuộn chuột để chỉnh âm lượng">
                  <span class="ctf-silk">VOLUME</span>
                  <div class="ctf-big-knob-ring">
                    ${buildPioneerKnobScaleSvg("linear", fin)}
                    <div class="ctf-big-knob interactive" id="ctfVolKnobWrap">
                      <div class="ctf-big-knob-rot" id="ctfVolKnob" style="transform:rotate(${volAngle}deg);"><span class="ctf-big-knob-ptr"></span></div>
                    </div>
                  </div>
                </div>
              </div>

              <div class="ctf-mic-jacks">
                <div class="ctf-led-item"><span class="ctf-silk">L</span><span class="ctf-jack-chrome"></span></div>
                <div class="ctf-led-item"><span class="ctf-silk">R</span><span class="ctf-jack-chrome"></span></div>
              </div>
            </div>

            <div>
              <div class="ctf-bottom-row">
                <div class="ctf-toggles-strip">
                  <div class="ctf-lever-unit">
                    <span class="ctf-silk">PAUSE</span>
                    <button class="ctf-lever-slot ${!isPlaying ? "on" : ""}" data-transport="toggle" title="Tạm dừng"><span class="ctf-lever-bat"></span></button>
                  </div>
                  <div class="ctf-lever-unit">
                    <span class="ctf-silk">LOOP</span>
                    <button class="ctf-lever-slot ${aud.repeat !== "off" ? "on" : ""}" id="btnAkaiLoop" title="Lặp lại"><span class="ctf-lever-bat"></span></button>
                  </div>
                  <div class="ctf-lever-unit">
                    <span class="ctf-silk">RAND</span>
                    <button class="ctf-lever-slot ${aud.shuffle ? "on" : ""}" id="btnAkaiRand" title="Ngẫu nhiên"><span class="ctf-lever-bat"></span></button>
                  </div>
                  <div class="ctf-lever-unit">
                    <span class="ctf-silk">EQ</span>
                    <button class="ctf-lever-slot ${aud.eqEnabled ? "on" : ""}" id="btnAkaiEq" title="Equalizer"><span class="ctf-lever-bat"></span></button>
                  </div>
                  <div class="ctf-mini-knob-unit">
                    <span class="ctf-silk">FLANGER</span>
                    <div class="ctf-mini-knob"><i></i></div>
                  </div>
                  <div class="ctf-mini-knob-unit">
                    <span class="ctf-silk">CHORUS</span>
                    <div class="ctf-mini-knob"><i></i></div>
                  </div>
                  <div class="ctf-lever-unit">
                    <span class="ctf-silk">MONITOR</span>
                    <button class="ctf-lever-slot ${aud.muted ? "on" : ""}" id="btnAkaiMute" title="Bật / Tắt tiếng"><span class="ctf-lever-bat"></span></button>
                  </div>
                </div>
                <div class="ctf-led-item">
                  <span class="ctf-silk">PHONES</span>
                  <span class="ctf-jack-chrome"></span>
                </div>
              </div>

              <div class="ctf-brand-footer">
                <span class="ctf-silk">[DO] DOLBY SYSTEM</span>
                <span class="ctf-brand-pioneer">PIONEER</span>
                <span class="ctf-silk">STEREO CASSETTE DECK</span>
                <span class="ctf-brand-model">CT-F1000</span>
              </div>
            </div>
          </div>
        </div>
        </div>
      </div>
    `;
  }

  /* ---------- Queue Panel Helpers ---------- */
  function renderQueueItemsHtml(queue, curIdx) {
    if (!queue.length) {
      return `<div class="muted" style="padding:20px 8px;font-size:13px;text-align:center;">
        Danh sách đang phát đang trống.<br/>
        Bấm <strong>+ Mở file</strong> hoặc <strong>+ Từ thư viện</strong> ở trên để thêm nhạc ngay.
      </div>`;
    }
    return queue
      .map(
        (q, i) => `
      <div class="queue-item ${i === curIdx ? "active" : ""}" data-qidx="${i}">
        <span class="queue-idx">${i === curIdx ? "▶" : String(i + 1).padStart(2, "0")}</span>
        <div class="queue-info">
          <div class="queue-name">${esc(q.title)}</div>
          <div class="queue-artist">${esc(q.artist)} · ${esc(q.format)} · ${fmtTime(q.duration)}</div>
        </div>
        <div class="queue-item-actions">
          <button class="q-mini-btn" data-qup="${i}" title="Đưa lên" ${i === 0 ? "disabled style='opacity:0.3'" : ""}>↑</button>
          <button class="q-mini-btn" data-qdown="${i}" title="Đưa xuống" ${i === queue.length - 1 ? "disabled style='opacity:0.3'" : ""}>↓</button>
          <button class="q-mini-btn del" data-qdel="${i}" title="Xóa khỏi danh sách đang phát">✕</button>
        </div>
      </div>`
      )
      .join("");
  }

  function bindQueueItemEvents(root) {
    root.querySelectorAll("[data-qidx]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        window.AureliaAudio.playIndex(Number(row.dataset.qidx));
      });
    });
    root.querySelectorAll("[data-qup]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = Number(btn.dataset.qup);
        window.AureliaAudio.moveQueueItem(i, i - 1);
      });
    });
    root.querySelectorAll("[data-qdown]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = Number(btn.dataset.qdown);
        window.AureliaAudio.moveQueueItem(i, i + 1);
      });
    });
    root.querySelectorAll("[data-qdel]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        window.AureliaAudio.removeFromQueue(Number(btn.dataset.qdel));
      });
    });
  }

  function renderStage(container, engineStatus, queueActions = {}) {
    try {
      chassisFinish = localStorage.getItem("aurelia_chassis_finish") || "auto";
      hw3dEnabled = localStorage.getItem("aurelia_hw_3d") !== "false";
    } catch {}
    const track = window.AureliaAudio.currentTrack();
    const isPlaying = window.AureliaAudio.state.isPlaying;
    const queue = window.AureliaAudio.state.queue;
    const curIdx = window.AureliaAudio.state.currentIndex;
    const uiPrefs = queueActions.uiPrefs || {};

    let deckHtml = "";
    if (currentMode === "vinyl") deckHtml = renderVinylDeck(track, isPlaying);
    else if (currentMode === "reel") deckHtml = renderReelDeck(track, isPlaying);
    else if (currentMode === "cassette") deckHtml = renderCassetteDeck(track, isPlaying);
    else deckHtml = renderModernDeck(track, isPlaying);

    const queueHtml = renderQueueItemsHtml(queue, curIdx);
    const outLabel = window.AureliaAudio.state.wasapiExclusive
      ? (window.AureliaAudio.state.outputLabel || "WASAPI Exclusive")
      : "Web Audio Hi-Fi";

    const expanded = Boolean(uiPrefs.hideQueue || uiPrefs.hideSidebar || uiPrefs.zenMode);
    const stageClasses = [
      "stage-wrap",
      uiPrefs.hideQueue ? "stage-hide-queue" : "",
      uiPrefs.hideSignal ? "stage-hide-signal" : "",
      uiPrefs.zenMode ? "stage-zen" : "",
      expanded ? "stage-expanded" : "",
    ]
      .filter(Boolean)
      .join(" ");

    let queueBoxCollapsed = false;
    let lyricsBoxCollapsed = false;
    let queueSplitPct = 50;
    try {
      queueBoxCollapsed = localStorage.getItem("hotplayer_q_collapsed") === "true";
      lyricsBoxCollapsed = localStorage.getItem("hotplayer_l_collapsed") === "true";
      const sp = Number(localStorage.getItem("hotplayer_q_split") || "50");
      if (isFinite(sp) && sp >= 15 && sp <= 85) queueSplitPct = sp;
    } catch {}

    const panelClasses = [
      "stage-queue-panel",
      queueBoxCollapsed ? "q-collapsed" : "",
      lyricsBoxCollapsed ? "l-collapsed" : "",
    ].filter(Boolean).join(" ");

    const isLandPhone = window.innerHeight <= 540 && window.innerWidth > window.innerHeight;
    container.innerHTML = `
      <div class="${stageClasses}" style="--deck-zoom:${deckZoom.toFixed(2)};--queue-split-pct:${queueSplitPct}%;">
        <div class="stage-toolbar">
          <div class="stage-mode-tabs-wrap">
            <button class="stage-mobile-menu-btn" id="btnStageMobMenu" title="Mở menu điều hướng">☰</button>
            <div class="mode-dropdown stage-mode-dropdown" id="stageModeDropdown" title="Trỏ chuột để chọn giao diện máy phát (Modern / Vinyl / Reel-to-Reel / Cassette)">
              <button class="mode-dropdown-trigger" id="stageModeTrigger" type="button" aria-haspopup="true">
                <span class="mode-trigger-dot"></span>
                <span class="mode-trigger-label" id="stageModeLabel">${esc(MODE_LABELS[currentMode] || "Vinyl")}</span>
                <span class="mode-trigger-caret">▾</span>
              </button>
              <div class="mode-dropdown-menu" id="stageModeTabs" role="menu">
                <button class="stage-tab ${currentMode === "modern" ? "active" : ""}" data-mode="modern">Modern</button>
                <button class="stage-tab ${currentMode === "vinyl" ? "active" : ""}" data-mode="vinyl">Vinyl</button>
                <button class="stage-tab ${currentMode === "reel" ? "active" : ""}" data-mode="reel">Reel-to-Reel</button>
                <button class="stage-tab ${currentMode === "cassette" ? "active" : ""}" data-mode="cassette">Cassette</button>
              </div>
            </div>
          </div>

          <div class="stage-extras">
            ${
              currentMode !== "modern"
                ? `<div class="finish-picker" title="Đổi màu chất liệu vỏ máy (Vàng Champagne / Bạc Nhôm Phay / Đen) & Hiệu ứng 3D">
                    <button class="finish-pill ${effectiveFinish() === "champagne" ? "active" : ""}" data-finish="champagne"><i class="finish-dot" style="background:#dfd2bc"></i>Champagne</button>
                    <button class="finish-pill ${effectiveFinish() === "silver" ? "active" : ""}" data-finish="silver"><i class="finish-dot" style="background:#d8dde6"></i>Nhôm Bạc</button>
                    <button class="finish-pill ${effectiveFinish() === "black" ? "active" : ""}" data-finish="black"><i class="finish-dot" style="background:#1c1f26"></i>Đen</button>
                    <button class="finish-pill ${hw3dEnabled ? "active" : ""}" id="btnToggle3d" title="Bật / Tắt hiệu ứng 3D thực tế tăng tốc GPU">3D</button>
                  </div>`
                : ""
            }
            <button class="mobile-rotate-pill" id="btnStageRotate" title="Chuyển nhanh giữa giao diện Dọc và Ngang">⟳ ${isLandPhone ? "Dọc" : "Ngang"}</button>
            <div class="stage-zoom-controls" title="Phóng to / Thu nhỏ máy phát nhạc (65% – 150%)">
              <button class="layout-pill zoom-step-btn" id="btnZoomOut" title="Thu nhỏ máy phát">−</button>
              <button class="layout-pill zoom-pct-btn" id="btnZoomReset" title="Đặt lại kích thước chuẩn 100%">${Math.round(deckZoom * 100)}%</button>
              <button class="layout-pill zoom-step-btn" id="btnZoomIn" title="Phóng to máy phát">+</button>
            </div>

            <div class="stage-layout-toggles" title="Ẩn / Hiện các thành phần để phóng to máy phát nhạc">
              <button class="layout-pill ${uiPrefs.hideSidebar ? "active" : ""}" data-uitoggle="hideSidebar">Sidebar</button>
              <button class="layout-pill ${uiPrefs.hideQueue ? "active" : ""}" data-uitoggle="hideQueue">Hàng đợi</button>
              <button class="layout-pill zen-btn ${uiPrefs.zenMode ? "active" : ""}" data-uitoggle="zenMode" title="Phóng to toàn màn hình (Phím F)">
                ${uiPrefs.zenMode ? "⤡ Thu gọn" : "⤢ Phóng to"}
              </button>
            </div>
          </div>
        </div>

        <div class="stage-main-grid">
          <div class="stage-deck-shell" id="stageDeckShell" data-active-page="${stageSwipePage}">
            <div class="stage-swipe-bar" id="stageSwipeBar" role="tablist" aria-label="Quét ngang để chuyển màn hình">
              <button class="stage-swipe-pill ${stageSwipePage === 0 ? "active" : ""}" data-spage="0" role="tab" aria-selected="${stageSwipePage === 0}">◉ Player</button>
              <button class="stage-swipe-pill ${stageSwipePage === 1 ? "active" : ""}" data-spage="1" role="tab" aria-selected="${stageSwipePage === 1}">🎤 Lyric</button>
              <button class="stage-swipe-pill ${stageSwipePage === 2 ? "active" : ""}" data-spage="2" role="tab" aria-selected="${stageSwipePage === 2}">👤 Ca sĩ</button>
              <button class="stage-swipe-pill ${stageSwipePage === 3 ? "active" : ""}" data-spage="3" role="tab" aria-selected="${stageSwipePage === 3}">ⓘ Metadata</button>
            </div>
            <div class="stage-swipe-viewport" id="stageSwipeViewport">
              <div class="stage-swipe-page stage-swipe-player ${stageSwipePage === 0 ? "active" : ""} ${deckZoom > 1.02 ? "is-zoomed-in" : ""}" data-spage="0">
                <div class="stage-deck-zoom-wrap" id="stageDeckZoomWrap">${deckHtml}</div>
              </div>
              <div class="stage-swipe-page stage-swipe-info ${stageSwipePage === 1 ? "active" : ""}" data-spage="1">
                <div id="stageSwipeLyrics" class="stage-swipe-card"></div>
              </div>
              <div class="stage-swipe-page stage-swipe-info ${stageSwipePage === 2 ? "active" : ""}" data-spage="2">
                <div id="stageSwipeArtist" class="stage-swipe-card"></div>
              </div>
              <div class="stage-swipe-page stage-swipe-info ${stageSwipePage === 3 ? "active" : ""}" data-spage="3">
                <div id="stageSwipeMeta" class="stage-swipe-card"></div>
              </div>
            </div>
          </div>
          <aside class="${panelClasses}" id="stageRightPanel">
            <div class="stage-queue-top" id="stageQueueBox">
              <div class="stage-box-head">
                <button class="stage-box-toggle" id="btnToggleQueueBox" title="${queueBoxCollapsed ? "Hiện hộp Danh sách phát" : "Ẩn gọn hộp Danh sách phát"}">
                  <span class="stage-box-arrow">${queueBoxCollapsed ? "▸" : "▾"}</span>
                  <span class="stage-box-title">Danh sách phát</span>
                  <span class="badge">${queue.length}</span>
                </button>
                <div class="stage-box-mini-actions">
                  <button class="btn btn-primary" id="btnStageOpenFiles" style="height:22px;font-size:10.5px;padding:0 7px;" title="Mở file nhạc">+ File</button>
                  <button class="btn btn-subtle" id="btnStagePickLib" style="height:22px;font-size:10.5px;padding:0 7px;" title="Chọn từ thư viện">+ TV</button>
                  ${queue.length ? `<button class="btn btn-danger" id="btnStageClearQ" style="height:22px;font-size:10.5px;padding:0 6px;" title="Xóa hết danh sách">✕</button>` : ""}
                </div>
              </div>
              <div class="stage-box-body">
                <div class="queue-list" id="stageQueueList">${queueHtml}</div>
              </div>
            </div>

            <div class="stage-panel-splitter" id="stagePanelSplitter" title="Kéo lên / xuống để chỉnh chiều cao 2 hộp (nhấp đúp để chia đều 50/50)">
              <span class="splitter-grip"></span>
            </div>

            <div class="stage-info-bottom" id="stageLyricsBox">
              <div class="stage-box-head">
                <button class="stage-box-toggle" id="btnToggleLyricsBox" title="${lyricsBoxCollapsed ? "Hiện hộp Lời bài hát & Thông tin" : "Ẩn gọn hộp Lời bài hát & Thông tin"}">
                  <span class="stage-box-arrow">${lyricsBoxCollapsed ? "▸" : "▾"}</span>
                  <span class="stage-box-title">Lời bài hát &amp; Thông tin</span>
                </button>
              </div>
              <div class="stage-box-body">
                <div id="stageTrackInfoMount" class="stage-info-mount"></div>
              </div>
            </div>
          </aside>
        </div>
      </div>
    `;

    const stageModeDd = container.querySelector("#stageModeDropdown");
    const stageModeTrig = container.querySelector("#stageModeTrigger");
    if (stageModeTrig && stageModeDd) {
      stageModeTrig.addEventListener("click", (e) => {
        e.stopPropagation();
        stageModeDd.classList.toggle("open");
      });
    }
    container.querySelectorAll("#stageModeTabs .stage-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (stageModeDd) stageModeDd.classList.remove("open");
        stageSwipePage = 0;
        setMode(btn.dataset.mode);
        renderStage(container, engineStatus, queueActions);
      });
    });

    const stageMobMenu = container.querySelector("#btnStageMobMenu");
    if (stageMobMenu) {
      stageMobMenu.addEventListener("click", () => document.body.classList.toggle("mobile-nav-open"));
    }
    const stageRotateBtn = container.querySelector("#btnStageRotate");
    if (stageRotateBtn) {
      stageRotateBtn.addEventListener("click", () => {
        if (window.AureliaAndroid && window.AureliaAndroid.toggleOrientation) {
          window.AureliaAndroid.toggleOrientation();
        } else if (screen.orientation && screen.orientation.lock) {
          const next = window.innerWidth > window.innerHeight ? "portrait" : "landscape";
          screen.orientation.lock(next).catch(() => {});
        }
      });
    }

    // Hardware Finish Picker (Champagne / Silver / Black) + GPU 3D Studio Lighting Toggle
    container.querySelectorAll("[data-finish]").forEach((btn) => {
      btn.addEventListener("click", () => {
        chassisFinish = btn.dataset.finish;
        try { localStorage.setItem("aurelia_chassis_finish", chassisFinish); } catch {}
        renderStage(container, engineStatus, queueActions);
      });
    });
    const btn3d = container.querySelector("#btnToggle3d");
    if (btn3d) {
      btn3d.addEventListener("click", () => {
        hw3dEnabled = !hw3dEnabled;
        try { localStorage.setItem("aurelia_hw_3d", String(hw3dEnabled)); } catch {}
        renderStage(container, engineStatus, queueActions);
      });
    }
    if (hw3dEnabled) {
      const stage3d = container.querySelector(".hw-3d-stage");
      const body3d = container.querySelector(".hw-3d-body");
      if (stage3d && body3d) {
        stage3d.addEventListener("mousemove", (e) => {
          const rect = body3d.getBoundingClientRect();
          const nx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
          const ny = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
          // Shift studio specular sheen & directional 3D cast shadow without warping text!
          body3d.style.setProperty("--sh-x", `${(-nx * 24).toFixed(1)}px`);
          body3d.style.setProperty("--sh-y", `${(24 - ny * 16).toFixed(1)}px`);
          body3d.style.setProperty("--light-x", `${Math.round((nx + 0.5) * 100)}%`);
          body3d.style.setProperty("--light-y", `${Math.round((ny + 0.5) * 100)}%`);
        });
        stage3d.addEventListener("mouseleave", () => {
          body3d.style.setProperty("--sh-x", "0px");
          body3d.style.setProperty("--sh-y", "24px");
          body3d.style.setProperty("--light-x", "32%");
          body3d.style.setProperty("--light-y", "24%");
        });
      }
    }

    container.querySelectorAll("[data-uitoggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (queueActions.onToggleUiPref) queueActions.onToggleUiPref(btn.dataset.uitoggle);
      });
    });

    const applyZoom = (nextZ) => {
      deckZoom = Math.max(0.65, Math.min(1.5, Math.round(nextZ * 100) / 100));
      try { localStorage.setItem("aurelia_deck_zoom", String(deckZoom)); } catch {}
      const wrap = container.querySelector(".stage-wrap");
      if (wrap) wrap.style.setProperty("--deck-zoom", deckZoom.toFixed(2));
      const zLbl = container.querySelector("#btnZoomReset");
      if (zLbl) zLbl.textContent = `${Math.round(deckZoom * 100)}%`;
      const sp0 = container.querySelector('.stage-swipe-page[data-spage="0"]');
      if (sp0) sp0.classList.toggle("is-zoomed-in", deckZoom > 1.02);
    };
    const zOut = container.querySelector("#btnZoomOut");
    const zIn = container.querySelector("#btnZoomIn");
    const zReset = container.querySelector("#btnZoomReset");
    if (zOut) zOut.addEventListener("click", (e) => { e.stopPropagation(); applyZoom(deckZoom - 0.1); });
    if (zIn) zIn.addEventListener("click", (e) => { e.stopPropagation(); applyZoom(deckZoom + 0.1); });
    if (zReset) zReset.addEventListener("click", (e) => { e.stopPropagation(); applyZoom(1.0); });

    const outPickBtn = container.querySelector("#btnStageOutputPick");
    if (outPickBtn && queueActions.onOpenOutputPicker) {
      outPickBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        queueActions.onOpenOutputPicker(outPickBtn);
      });
    }

    // Vinyl controls
    container.querySelectorAll("[data-rpm]").forEach((btn) => {
      btn.addEventListener("click", () => {
        vinylRpm = Number(btn.dataset.rpm) === 45 ? 45 : 33;
        renderStage(container, engineStatus, queueActions);
      });
    });
    const revBtn = container.querySelector("#btnVinylReverse");
    if (revBtn) {
      revBtn.addEventListener("click", () => {
        vinylReverse = !vinylReverse;
        renderStage(container, engineStatus, queueActions);
      });
    }
    const vinylMuteBtn = container.querySelector("#btnVinylMute");
    if (vinylMuteBtn) {
      vinylMuteBtn.addEventListener("click", () => {
        window.AureliaAudio.toggleMute();
      });
    }
    const vinylVolFader = container.querySelector("#vinylVolFader");
    if (vinylVolFader) {
      const applyVolFromPointer = (clientY) => {
        const rect = vinylVolFader.getBoundingClientRect();
        if (rect.height <= 4) return;
        const pad = rect.height * 0.08;
        const ratio = 1 - (clientY - (rect.top + pad)) / Math.max(1, rect.height - pad * 2);
        const clamped = Math.max(0, Math.min(1, ratio));
        window.AureliaAudio.setVolume(Math.round(clamped * 100) / 100);
      };
      let draggingVol = false;
      vinylVolFader.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        draggingVol = true;
        try { vinylVolFader.setPointerCapture(e.pointerId); } catch {}
        applyVolFromPointer(e.clientY);
      });
      vinylVolFader.addEventListener("pointermove", (e) => {
        if (!draggingVol) return;
        e.preventDefault();
        applyVolFromPointer(e.clientY);
      });
      const stopDragVol = () => { draggingVol = false; };
      vinylVolFader.addEventListener("pointerup", stopDragVol);
      vinylVolFader.addEventListener("pointercancel", stopDragVol);
      vinylVolFader.addEventListener("wheel", (e) => {
        e.preventDefault();
        const cur = window.AureliaAudio.state.muted ? 0 : window.AureliaAudio.state.volume;
        const delta = e.deltaY < 0 ? 0.05 : -0.05;
        window.AureliaAudio.setVolume(Math.max(0, Math.min(1, Math.round((cur + delta) * 100) / 100)));
      });
      vinylVolFader.addEventListener("dblclick", () => {
        window.AureliaAudio.setVolume(0.5);
      });
    }
    const picBtn = container.querySelector("#btnTogglePicDisc");
    if (picBtn) {
      picBtn.addEventListener("click", () => {
        vinylPictureDisc = !vinylPictureDisc;
        renderStage(container, engineStatus, queueActions);
      });
    }
    const crackleBtn = container.querySelector("#btnToggleCrackle");
    if (crackleBtn) {
      crackleBtn.addEventListener("click", () => {
        const nextVal = !window.AureliaAudio.state.vinylCrackle;
        window.AureliaAudio.setVinylCrackle(nextVal);
        window.AureliaAPI.updateSettings({ vinyl_crackle: nextVal }).catch(() => {});
        renderStage(container, engineStatus, queueActions);
      });
    }

    // AKAI GX-635D Reel-to-Reel Authentic Hardware Controls
    const bindRotaryControl = (el, onDelta, onDblClick) => {
      if (!el) return;
      el.addEventListener("wheel", (e) => {
        e.preventDefault();
        onDelta(e.deltaY < 0 ? 1 : -1);
      });
      let dragY = null;
      el.addEventListener("pointerdown", (e) => {
        dragY = e.clientY;
        try { el.setPointerCapture(e.pointerId); } catch {}
      });
      el.addEventListener("pointermove", (e) => {
        if (dragY === null) return;
        const dy = dragY - e.clientY;
        if (Math.abs(dy) >= 5) {
          onDelta(dy > 0 ? 1 : -1);
          dragY = e.clientY;
        }
      });
      el.addEventListener("pointerup", () => { dragY = null; });
      el.addEventListener("pointercancel", () => { dragY = null; });
      if (onDblClick) el.addEventListener("dblclick", onDblClick);
    };

    const akaiRevPlayBtn = container.querySelector("#btnAkaiRevPlay");
    if (akaiRevPlayBtn) {
      akaiRevPlayBtn.addEventListener("click", () => {
        reelPlayDir = -1;
        if (window.AureliaAudio.playOnly) window.AureliaAudio.playOnly();
        else if (!window.AureliaAudio.state.isPlaying) window.AureliaAudio.togglePlay();
        syncPlayStateVisuals(window.AureliaAudio.state.isPlaying);
      });
    }
    const akaiPlayBtn = container.querySelector("#btnAkaiPlay");
    if (akaiPlayBtn) {
      akaiPlayBtn.addEventListener("click", () => {
        reelPlayDir = 1;
        if (window.AureliaAudio.playOnly) window.AureliaAudio.playOnly();
        else if (!window.AureliaAudio.state.isPlaying) window.AureliaAudio.togglePlay();
        syncPlayStateVisuals(window.AureliaAudio.state.isPlaying);
      });
    }
    const akaiPauseBtn = container.querySelector("#btnAkaiPause");
    if (akaiPauseBtn) {
      akaiPauseBtn.addEventListener("click", () => {
        window.AureliaAudio.pauseOnly ? window.AureliaAudio.pauseOnly() : window.AureliaAudio.togglePlay();
      });
    }
    const akaiRewBtn = container.querySelector("#btnAkaiRew");
    if (akaiRewBtn) {
      akaiRewBtn.addEventListener("click", () => {
        akaiShuttleBurst = -1.0;
        window.AureliaAudio.seekBy(-10);
      });
    }
    const akaiFfBtn = container.querySelector("#btnAkaiFf");
    if (akaiFfBtn) {
      akaiFfBtn.addEventListener("click", () => {
        akaiShuttleBurst = 1.0;
        window.AureliaAudio.seekBy(10);
      });
    }
    const akaiSpeedBtn = container.querySelector("#btnAkaiSpeed");
    if (akaiSpeedBtn) {
      akaiSpeedBtn.addEventListener("click", () => {
        reelSpeedIps = reelSpeedIps === 19 ? 9.5 : 19;
        window.AureliaUtils.toast(`Tốc độ băng AKAI: ${reelSpeedIps === 19 ? "7½ IPS (19 cm/s)" : "3¾ IPS (9.5 cm/s)"}`, "info");
        renderStage(container, engineStatus, queueActions);
      });
    }
    const akaiReelSizeBtn = container.querySelector("#btnAkaiReelSize");
    if (akaiReelSizeBtn) {
      akaiReelSizeBtn.addEventListener("click", () => {
        reelSizeInch = reelSizeInch === 10.5 ? 7 : 10.5;
        window.AureliaUtils.toast(`Cỡ cuộn băng: ${reelSizeInch}" NAB Reel`, "info");
        renderStage(container, engineStatus, queueActions);
      });
    }
    const akaiReverseBtn = container.querySelector("#btnAkaiReverse");
    if (akaiReverseBtn) {
      akaiReverseBtn.addEventListener("click", () => {
        window.AureliaAudio.cycleRepeat();
        renderStage(container, engineStatus, queueActions);
      });
    }
    const akaiPowerBtn = container.querySelector("#btnAkaiPower");
    if (akaiPowerBtn) {
      akaiPowerBtn.addEventListener("click", () => {
        window.AureliaAudio.toggleMute();
        renderStage(container, engineStatus, queueActions);
      });
    }
    const akaiFavBtn = container.querySelector("#btnAkaiFav");
    if (akaiFavBtn) {
      akaiFavBtn.addEventListener("click", async () => {
        const cur = window.AureliaAudio.currentTrack();
        if (!cur) return;
        try {
          const res = await window.AureliaAPI.toggleFavorite(cur.id);
          if (res && res.item) cur.is_favorite = res.item.is_favorite;
          else cur.is_favorite = !cur.is_favorite;
          window.AureliaUtils.toast(cur.is_favorite ? `Đã thêm "${cur.title}" vào Yêu thích ♥` : "Đã bỏ khỏi Yêu thích", "ok");
          renderStage(container, engineStatus, queueActions);
        } catch {}
      });
    }
    const resetCounter = () => {
      const { currentTime } = window.AureliaAudio.getTiming();
      akaiCounterOffset = Math.floor(currentTime || 0);
      window.AureliaUtils.toast("Đã đặt lại bộ đếm băng về 0000.", "info");
    };
    const akaiCntHit = container.querySelector("#btnAkaiCounterHit");
    if (akaiCntHit) akaiCntHit.addEventListener("click", resetCounter);
    const akaiResetCnt = container.querySelector("#btnAkaiResetCnt");
    if (akaiResetCnt) akaiResetCnt.addEventListener("click", resetCounter);

    const akaiPitchHit = container.querySelector("#btnAkaiPitchHit");
    bindRotaryControl(
      akaiPitchHit,
      (dir) => {
        akaiPitchPct = Math.max(-6, Math.min(6, Math.round((akaiPitchPct + dir * 0.5) * 10) / 10));
        if (window.AureliaAudio.setPlaybackRate) {
          window.AureliaAudio.setPlaybackRate(1 + akaiPitchPct / 100);
        }
      },
      () => {
        akaiPitchPct = 0;
        if (window.AureliaAudio.setPlaybackRate) window.AureliaAudio.setPlaybackRate(1.0);
        window.AureliaUtils.toast("Pitch Control đã đặt về 0.0% (chuẩn).", "info");
      }
    );
    if (akaiPitchHit) {
      akaiPitchHit.addEventListener("click", () => {
        // Clicking cycles gently: 0 -> +2% -> -2% -> 0 for touch/mobile convenience
        akaiPitchPct = akaiPitchPct === 0 ? 2 : akaiPitchPct > 0 ? -2 : 0;
        if (window.AureliaAudio.setPlaybackRate) window.AureliaAudio.setPlaybackRate(1 + akaiPitchPct / 100);
        window.AureliaUtils.toast(`Pitch Control: ${akaiPitchPct > 0 ? "+" : ""}${akaiPitchPct.toFixed(1)}%`, "info");
      });
    }

    bindRotaryControl(container.querySelector("#akaiOutKnobWrap"), (dir) => {
      window.AureliaAudio.setVolume(window.AureliaAudio.state.volume + dir * 0.04);
    });
    bindRotaryControl(
      container.querySelector("#akaiToneKnobWrap"),
      (dir) => {
        akaiToneLevel = Math.max(0, Math.min(1, akaiToneLevel + dir * 0.06));
        const db = (akaiToneLevel - 0.5) * 8; // -4..+4 dB warm analog tilt
        window.AureliaAudio.setEqEnabled(true);
        window.AureliaAudio.setEqBand(1, db);
        window.AureliaAudio.setEqBand(2, db * 0.65);
      },
      () => {
        const eqBack = document.getElementById("eqDrawerBackdrop");
        if (eqBack) eqBack.classList.remove("hidden");
      }
    );

    const akaiMonitorBtn = container.querySelector("#btnAkaiMonitor");
    if (akaiMonitorBtn) {
      akaiMonitorBtn.addEventListener("click", () => {
        const nextEq = !window.AureliaAudio.state.eqEnabled;
        window.AureliaAudio.setEqEnabled(nextEq);
        window.AureliaUtils.toast(nextEq ? "Monitor TAPE: Đã bật xử lý âm sắc EQ" : "Monitor SOURCE: Âm thanh nguyên bản (Direct)", "info");
        renderStage(container, engineStatus, queueActions);
      });
    }
    const akaiTapeBtn = container.querySelector("#btnAkaiTapeSel");
    if (akaiTapeBtn) {
      akaiTapeBtn.addEventListener("click", () => {
        akaiTapeSelect = akaiTapeSelect === "wide" ? "low" : "wide";
        window.AureliaAudio.setEqEnabled(true);
        window.AureliaAudio.applyEqPreset(akaiTapeSelect === "low" ? "Warm" : "Flat");
        window.AureliaUtils.toast(
          akaiTapeSelect === "low" ? "Tape Selector: Low Noise (Chất âm Analog Ấm)" : "Tape Selector: Wide Range (Chuẩn Studio Flat)",
          "info"
        );
        renderStage(container, engineStatus, queueActions);
      });
    }
    const akaiEq = container.querySelector("#btnAkaiEq");
    if (akaiEq) {
      akaiEq.addEventListener("click", () => {
        const eqBack = document.getElementById("eqDrawerBackdrop");
        if (eqBack) eqBack.classList.remove("hidden");
      });
    }
    const akaiRand = container.querySelector("#btnAkaiRand");
    if (akaiRand) {
      akaiRand.addEventListener("click", () => {
        window.AureliaAudio.toggleShuffle();
        renderStage(container, engineStatus, queueActions);
      });
    }
    const akaiMute = container.querySelector("#btnAkaiMute");
    if (akaiMute) {
      akaiMute.addEventListener("click", () => {
        window.AureliaAudio.toggleMute();
        renderStage(container, engineStatus, queueActions);
      });
    }

    // Cassette themes & Pioneer CT-F1000 interactive knobs
    container.querySelectorAll("[data-ctheme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setCassetteTheme(btn.dataset.ctheme);
        renderStage(container, engineStatus, queueActions);
      });
    });
    const ctfVol = container.querySelector("#ctfVolKnobWrap");
    if (ctfVol) {
      ctfVol.addEventListener("wheel", (e) => {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.05 : -0.05;
        window.AureliaAudio.setVolume(window.AureliaAudio.state.volume + delta);
      });
    }
    const ctfEqKnob = container.querySelector("#ctfEqKnob");
    if (ctfEqKnob) {
      ctfEqKnob.addEventListener("click", () => {
        const eqBack = document.getElementById("eqDrawerBackdrop");
        if (eqBack) eqBack.classList.remove("hidden");
      });
    }

    // Queue & Lyrics Right-Panel Collapse/Expand + Drag Vertical Height Resizer
    const rightPanel = container.querySelector("#stageRightPanel");
    const btnTogQ = container.querySelector("#btnToggleQueueBox");
    const btnTogL = container.querySelector("#btnToggleLyricsBox");
    const splitter = container.querySelector("#stagePanelSplitter");
    const stageWrapEl = container.querySelector(".stage-wrap");

    if (btnTogQ && rightPanel) {
      btnTogQ.addEventListener("click", () => {
        const next = !rightPanel.classList.contains("q-collapsed");
        rightPanel.classList.toggle("q-collapsed", next);
        const arrow = btnTogQ.querySelector(".stage-box-arrow");
        if (arrow) arrow.textContent = next ? "▸" : "▾";
        try { localStorage.setItem("hotplayer_q_collapsed", String(next)); } catch {}
        fitStageDeckToViewport(container);
      });
    }
    if (btnTogL && rightPanel) {
      btnTogL.addEventListener("click", () => {
        const next = !rightPanel.classList.contains("l-collapsed");
        rightPanel.classList.toggle("l-collapsed", next);
        const arrow = btnTogL.querySelector(".stage-box-arrow");
        if (arrow) arrow.textContent = next ? "▸" : "▾";
        try { localStorage.setItem("hotplayer_l_collapsed", String(next)); } catch {}
        fitStageDeckToViewport(container);
      });
    }
    if (splitter && rightPanel && stageWrapEl) {
      splitter.addEventListener("dblclick", () => {
        stageWrapEl.style.setProperty("--queue-split-pct", "50%");
        try { localStorage.setItem("hotplayer_q_split", "50"); } catch {}
      });
      splitter.addEventListener("pointerdown", (e) => {
        if (rightPanel.classList.contains("q-collapsed") || rightPanel.classList.contains("l-collapsed")) return;
        e.preventDefault();
        splitter.classList.add("dragging");
        const rect = rightPanel.getBoundingClientRect();
        const onMove = (ev) => {
          const y = ev.clientY - rect.top;
          const pct = Math.max(16, Math.min(84, Math.round((y / Math.max(120, rect.height)) * 100)));
          stageWrapEl.style.setProperty("--queue-split-pct", `${pct}%`);
          try { localStorage.setItem("hotplayer_q_split", String(pct)); } catch {}
        };
        const onUp = () => {
          splitter.classList.remove("dragging");
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }

    // Queue management
    const openFilesBtn = container.querySelector("#btnStageOpenFiles");
    if (openFilesBtn && queueActions.onOpenFiles) openFilesBtn.addEventListener("click", queueActions.onOpenFiles);
    const pickLibBtn = container.querySelector("#btnStagePickLib");
    if (pickLibBtn && queueActions.onPickLibrary) pickLibBtn.addEventListener("click", queueActions.onPickLibrary);
    const clearQBtn = container.querySelector("#btnStageClearQ");
    if (clearQBtn) {
      clearQBtn.addEventListener("click", () => {
        window.AureliaAudio.clearQueue();
        window.AureliaUtils.toast("Đã xóa danh sách đang phát.", "info");
      });
    }

    // All hardware + HUD transport buttons
    container.querySelectorAll("[data-transport]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.transport;
        if (act === "toggle") window.AureliaAudio.togglePlay();
        else if (act === "stop") window.AureliaAudio.stop();
        else if (act === "prev") window.AureliaAudio.prev();
        else if (act === "next") window.AureliaAudio.next();
        else if (act === "rew") window.AureliaAudio.seekBy(-10);
        else if (act === "ff") window.AureliaAudio.seekBy(10);
      });
    });

    bindStageSwipe(container.querySelector("#stageDeckShell"));
    bindQueueItemEvents(container);
    if (window.AureliaLyrics && window.AureliaLyrics.renderInline) {
      window.AureliaLyrics.renderInline();
    }
    bindAutoFitStage(container);
    startAnimLoop();
  }

  let stageResizeObs = null;
  let stageFitRaf = 0;

  function fitStageDeckToViewport(root) {
    const wrap = (root || document).querySelector(".stage-wrap");
    const vp = (root || document).querySelector("#stageSwipeViewport");
    const zoomWrap = (root || document).querySelector("#stageDeckZoomWrap");
    if (!wrap || !vp || !zoomWrap) return;
    const deck = zoomWrap.querySelector(".hw-3d-body, .modern-layout") || zoomWrap.firstElementChild;
    if (!deck) return;

    const isMini = document.body.classList.contains("mini-player-mode");
    const padX = isMini ? 6 : 12;
    const padY = isMini ? 6 : 10;
    const vpW = Math.max(100, vp.clientWidth - padX);
    const vpH = Math.max(100, vp.clientHeight - padY);
    const natW = deck.offsetWidth || zoomWrap.scrollWidth;
    const natH = deck.offsetHeight || zoomWrap.scrollHeight;
    if (!natW || !natH) return;

    // Exact uniform scale (scaleX === scaleY) fitting SNUGLY edge-to-edge inside the Player box with ZERO distortion!
    const rawFit = Math.min(vpW / natW, vpH / natH);
    const fit = Math.max(0.20, Math.min(2.4, rawFit));
    wrap.style.setProperty("--auto-fit-scale", fit.toFixed(4));
  }

  function bindAutoFitStage(container) {
    if (stageResizeObs) {
      try { stageResizeObs.disconnect(); } catch {}
      stageResizeObs = null;
    }
    const scheduleFit = () => {
      if (stageFitRaf) cancelAnimationFrame(stageFitRaf);
      stageFitRaf = requestAnimationFrame(() => {
        stageFitRaf = 0;
        fitStageDeckToViewport(container);
      });
    };
    scheduleFit();
    setTimeout(scheduleFit, 100);
    const vp = container.querySelector("#stageSwipeViewport");
    if (vp && typeof ResizeObserver !== "undefined") {
      // Observe ONLY the outer viewport (never the scaled child) to eliminate any resize-loop flicker!
      stageResizeObs = new ResizeObserver(scheduleFit);
      stageResizeObs.observe(vp);
    }
  }

  window.addEventListener("resize", () => fitStageDeckToViewport(document));

  function syncPlayStateVisuals(isPlaying) {
    document.querySelectorAll('[data-transport="toggle"]').forEach((btn) => {
      btn.classList.toggle("active", isPlaying);
      btn.classList.toggle("lit", isPlaying);
      if (btn.classList.contains("hud-mini-btn")) {
        btn.textContent = isPlaying ? "❚❚" : "▶";
      }
    });
    const pwr = document.querySelector(".sl1200-power-knob");
    if (pwr) pwr.classList.toggle("lit", isPlaying);
    ["slRedGlow", "slBlueGlow", "slTargetLight"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle("lit", isPlaying);
    });
    const art = document.querySelector(".modern-artwork");
    if (art) art.classList.toggle("playing", isPlaying);
    const akPlay = document.getElementById("btnAkaiPlay");
    const akRevPlay = document.getElementById("btnAkaiRevPlay");
    const akPause = document.getElementById("btnAkaiPause");
    const akLedPlay = document.getElementById("akaiLedPlay");
    const akLedRev = document.getElementById("akaiLedRev");
    const akLedPause = document.getElementById("akaiLedPause");
    if (akPlay) akPlay.classList.toggle("active-play", isPlaying && reelPlayDir === 1);
    if (akRevPlay) akRevPlay.classList.toggle("active-play", isPlaying && reelPlayDir === -1);
    if (akPause) akPause.classList.toggle("active-pause", !isPlaying);
    if (akLedPlay) akLedPlay.classList.toggle("green", isPlaying && reelPlayDir === 1);
    if (akLedRev) akLedRev.classList.toggle("green", isPlaying && reelPlayDir === -1);
    if (akLedPause) akLedPause.classList.toggle("amber", !isPlaying);
  }

  return {
    setMode,
    getMode,
    setSwipePage,
    getSwipePage: () => stageSwipePage,
    setCassetteTheme,
    renderStage,
    renderQueueItemsHtml,
    bindQueueItemEvents,
    syncPlayStateVisuals,
    fitStageDeckToViewport,
    stopAnim,
  };
})();
