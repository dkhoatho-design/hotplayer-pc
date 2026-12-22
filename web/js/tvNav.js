/* HotPlayer Android TV / Remote D-pad Spatial Navigation Engine (v3.5.2) */
window.HotPlayerTV = (() => {
  const FOCUS_CLASS = "tv-focus";
  const FOCUS_SELECTOR = [
    "button",
    "a[href]",
    "select",
    "input",
    "textarea",
    "[role='button']",
    "[tabindex]:not([tabindex='-1'])",
    ".nav-item",
    ".track-row",
    ".album-card",
    ".folder-card",
    ".smart-card",
    ".mode-pill",
    ".player-tab",
    ".pill-btn",
    ".yt-result-item",
    ".gd-tree-item",
    ".gd-file-row",
    "[data-view]",
    "[data-mode]",
    "[data-track-id]",
    "[data-album-key]"
  ].join(",");

  let active = false;
  let currentEl = null;
  let lastMainEl = null;
  let editingInput = false;
  let hintShown = false;

  function setEditing(flag) {
    editingInput = Boolean(flag);
    try {
      if (window.AureliaAndroid && typeof window.AureliaAndroid.setTvEditing === "function") {
        window.AureliaAndroid.setTvEditing(editingInput);
      }
    } catch {}
  }

  function isVisibleFocusable(el) {
    if (!el || !el.isConnected) return false;
    if (el.disabled) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.classList.contains("hidden")) return false;
    if (el.type === "hidden") return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6) return false;
    // Skip elements completely hidden behind closed mobile sidebar drawer
    if (el.closest(".sidebar") && !document.body.classList.contains("mobile-nav-open")) {
      if (rect.right <= 2 || rect.left >= window.innerWidth - 2) return false;
    }
    return true;
  }

  function getActiveScope() {
    const modal = document.querySelector(".modal-backdrop:not(.hidden)");
    if (modal) return modal;
    const pop = document.querySelector(".output-popover:not(.hidden)");
    if (pop) return pop;
    if (document.body.classList.contains("mobile-nav-open")) {
      const sb = document.querySelector(".sidebar");
      if (sb) return sb;
    }
    return document.body;
  }

  function getCandidates(scope) {
    const root = scope || getActiveScope();
    const raw = Array.from(root.querySelectorAll(FOCUS_SELECTOR));
    const seen = new Set();
    const out = [];
    for (const el of raw) {
      if (seen.has(el)) continue;
      if (!isVisibleFocusable(el)) continue;
      // Avoid focusing both a container and a nested button only when the element itself is clearly a non-button wrapper
      seen.add(el);
      out.push(el);
    }
    return out;
  }

  function centerOf(rect) {
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  function setFocusEl(el, opts = {}) {
    if (!el || !el.isConnected) return false;
    if (currentEl && currentEl !== el) {
      currentEl.classList.remove(FOCUS_CLASS);
    }
    currentEl = el;
    el.classList.add(FOCUS_CLASS);
    document.body.classList.add("tv-mode");
    if (!el.closest(".sidebar") && !el.closest(".modal-backdrop") && !el.closest(".output-popover")) {
      lastMainEl = el;
    }
    if (opts.scroll !== false) {
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
      } catch {}
    }
    // Keep DOM focus off text inputs until user explicitly presses OK
    const tag = (el.tagName || "").toUpperCase();
    if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
      try {
        if (document.activeElement && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "TEXTAREA")) {
          document.activeElement.blur();
          setEditing(false);
        }
      } catch {}
    }
    return true;
  }

  function ensureFocus() {
    const scope = getActiveScope();
    if (currentEl && isVisibleFocusable(currentEl) && scope.contains(currentEl)) {
      currentEl.classList.add(FOCUS_CLASS);
      return currentEl;
    }
    const candidates = getCandidates(scope);
    if (!candidates.length) return null;
    // Prefer active nav item inside sidebar or menu button / primary play button in main view
    const preferred =
      scope.querySelector(".nav-item.active") ||
      scope.querySelector("#btnPlayPause, #btnPlay, .play-btn-main") ||
      scope.querySelector("#btnMobileMenu") ||
      candidates[0];
    const target = isVisibleFocusable(preferred) ? preferred : candidates[0];
    setFocusEl(target);
    return target;
  }

  function enable() {
    if (!active) {
      active = true;
      document.body.classList.add("tv-mode");
      if (!hintShown && window.AureliaUtils && typeof window.AureliaUtils.toast === "function") {
        hintShown = true;
        window.AureliaUtils.toast("Chế độ TV Remote: ↑↓←→ di chuyển · OK chọn · MENU mở menu · BACK quay lại", "info");
      }
    }
    ensureFocus();
  }

  function scoreCandidate(srcRect, candRect, dir) {
    const s = centerOf(srcRect);
    const c = centerOf(candRect);
    const dx = c.x - s.x;
    const dy = c.y - s.y;

    if (dir === "left" && dx >= -4) return Infinity;
    if (dir === "right" && dx <= 4) return Infinity;
    if (dir === "up" && dy >= -4) return Infinity;
    if (dir === "down" && dy <= 4) return Infinity;

    const primary = (dir === "left" || dir === "right") ? Math.abs(dx) : Math.abs(dy);
    const secondary = (dir === "left" || dir === "right") ? Math.abs(dy) : Math.abs(dx);

    // Check overlap along perpendicular axis so rows/columns move naturally
    let overlap = false;
    if (dir === "left" || dir === "right") {
      overlap = !(candRect.bottom < srcRect.top - 4 || candRect.top > srcRect.bottom + 4);
    } else {
      overlap = !(candRect.right < srcRect.left - 4 || candRect.left > srcRect.right + 4);
    }

    const perpWeight = overlap ? 1.2 : 3.2;
    return primary + secondary * perpWeight;
  }

  function move(dir) {
    enable();
    if (editingInput) return false;
    const scope = getActiveScope();
    const cur = ensureFocus();
    if (!cur) return false;

    const srcRect = cur.getBoundingClientRect();
    const candidates = getCandidates(scope);
    let best = null;
    let bestScore = Infinity;

    for (const el of candidates) {
      if (el === cur) continue;
      if (cur.contains(el) || el.contains(cur)) continue;
      const sc = scoreCandidate(srcRect, el.getBoundingClientRect(), dir);
      if (sc < bestScore) {
        bestScore = sc;
        best = el;
      }
    }

    if (best) {
      setFocusEl(best);
      return true;
    }

    // If no element found further up/down, scroll main container gently so new rows come into view
    const scroller = scope.querySelector(".main-content, .content-scroll, .view-scroll") || document.scrollingElement;
    if (scroller && (dir === "down" || dir === "up")) {
      scroller.scrollBy({ top: dir === "down" ? 180 : -180, behavior: "smooth" });
      return true;
    }
    // If pressing Left at the left edge on compact layout, open the navigation menu drawer!
    if (dir === "left" && !document.body.classList.contains("mobile-nav-open") && scope === document.body) {
      const mobBtn = document.getElementById("btnMobileMenu");
      if (mobBtn && isVisibleFocusable(mobBtn)) {
        openMenu();
        return true;
      }
    }
    return false;
  }

  function ok() {
    enable();
    const cur = ensureFocus();
    if (!cur) return false;
    const tag = (cur.tagName || "").toUpperCase();
    if (tag === "INPUT" && (cur.type === "text" || cur.type === "search" || cur.type === "url" || cur.type === "password" || !cur.type)) {
      setEditing(true);
      cur.focus();
      return true;
    }
    if (tag === "TEXTAREA") {
      setEditing(true);
      cur.focus();
      return true;
    }
    if (tag === "SELECT") {
      cur.focus();
      if (typeof cur.showPicker === "function") {
        try { cur.showPicker(); return true; } catch {}
      }
      // Fallback for WebView <select>: cycle to next option on OK
      if (cur.options && cur.options.length > 0) {
        cur.selectedIndex = (cur.selectedIndex + 1) % cur.options.length;
        cur.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return true;
    }
    cur.click();
    // If clicking opened a drawer or modal, shift focus into it after render
    setTimeout(() => ensureFocus(), 90);
    return true;
  }

  function openMenu() {
    enable();
    const sb = document.querySelector(".sidebar");
    const mobBtn = document.getElementById("btnMobileMenu");
    if (mobBtn && isVisibleFocusable(mobBtn)) {
      document.body.classList.add("mobile-nav-open");
    }
    setTimeout(() => {
      if (sb) {
        const first = sb.querySelector(".nav-item.active") || sb.querySelector(".nav-item");
        if (first && isVisibleFocusable(first)) {
          setFocusEl(first);
          return;
        }
      }
      ensureFocus();
    }, 60);
    return true;
  }

  function closeMenu() {
    if (document.body.classList.contains("mobile-nav-open")) {
      document.body.classList.remove("mobile-nav-open");
      setTimeout(() => {
        if (lastMainEl && isVisibleFocusable(lastMainEl)) setFocusEl(lastMainEl);
        else ensureFocus();
      }, 60);
      return true;
    }
    return false;
  }

  function toggleMenu() {
    enable();
    const mobBtn = document.getElementById("btnMobileMenu");
    if (mobBtn && isVisibleFocusable(mobBtn)) {
      if (document.body.classList.contains("mobile-nav-open")) return closeMenu();
      return openMenu();
    }
    // Wide TV layout where sidebar is already visible: jump focus straight into sidebar menu!
    const sb = document.querySelector(".sidebar");
    if (sb) {
      if (currentEl && sb.contains(currentEl) && lastMainEl && isVisibleFocusable(lastMainEl)) {
        setFocusEl(lastMainEl);
        return true;
      }
      const target = sb.querySelector(".nav-item.active") || sb.querySelector(".nav-item");
      if (target && isVisibleFocusable(target)) {
        setFocusEl(target);
        return true;
      }
    }
    return false;
  }

  function back() {
    if (editingInput) {
      if (document.activeElement) document.activeElement.blur();
      setEditing(false);
      return true;
    }
    const modal = document.querySelector(".modal-backdrop:not(.hidden)");
    if (modal) {
      const closeBtn = modal.querySelector(".btn-close, #btnCloseVideo, [data-close-modal], .icon-btn");
      if (closeBtn) closeBtn.click();
      else modal.classList.add("hidden");
      setTimeout(() => ensureFocus(), 80);
      return true;
    }
    const pop = document.querySelector(".output-popover:not(.hidden)");
    if (pop) {
      pop.classList.add("hidden");
      setTimeout(() => ensureFocus(), 80);
      return true;
    }
    if (closeMenu()) return true;
    return false;
  }

  // Clear edit state automatically when text field loses focus
  document.addEventListener("focusout", (e) => {
    const tag = (e.target && e.target.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA") setEditing(false);
  }, true);

  // Also support Bluetooth / USB keyboards and Android TV emulators sending browser keydown events
  document.addEventListener("keydown", (e) => {
    if (editingInput) {
      if (e.key === "Escape") {
        e.preventDefault();
        back();
      }
      return;
    }
    if (e.key === "ArrowUp") { e.preventDefault(); move("up"); }
    else if (e.key === "ArrowDown") { e.preventDefault(); move("down"); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); move("left"); }
    else if (e.key === "ArrowRight") { e.preventDefault(); move("right"); }
    else if (e.key === "Enter" && active) { e.preventDefault(); ok(); }
    else if (e.key === "ContextMenu") { e.preventDefault(); toggleMenu(); }
  });

  // Auto-enable immediately on Android TV devices
  window.addEventListener("DOMContentLoaded", () => {
    try {
      if (window.AureliaAndroid && typeof window.AureliaAndroid.isTvDevice === "function" && window.AureliaAndroid.isTvDevice()) {
        setTimeout(() => enable(), 450);
      }
    } catch {}
  });

  // Also hide highlight while user touches screen directly on phone/tablet
  document.addEventListener("touchstart", () => {
    if (currentEl) currentEl.classList.remove(FOCUS_CLASS);
  }, { passive: true });

  return {
    move,
    ok,
    back,
    openMenu,
    closeMenu,
    toggleMenu,
    enable,
    ensureFocus,
    isActive: () => active,
    setEditing
  };
})();
