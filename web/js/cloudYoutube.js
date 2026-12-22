/* YouTube IFrame Player + Simple Local Sync Google Drive/OneDrive with Live Real-Time Scan Progress */

window.AureliaCloudYouTube = (() => {
  const { esc, fmtBytes, fmtQualityBadge, toast } = window.AureliaUtils;
  let activeYoutubeId = "";
  let activeYoutubeTitle = "";
  let activeYoutubeChannel = "";
  let ytLastQuery = "";
  let ytSearchResults = [];
  let ytSearching = false;
  let ytSearchError = "";
  let gdriveBrowsePath = (() => {
    try { return localStorage.getItem("hotplayer_gdrive_folder") || ""; } catch { return ""; }
  })();
  let gdriveIncludeSub = (() => {
    try { return localStorage.getItem("hotplayer_gdrive_sub") !== "0"; } catch { return true; }
  })();
  let oauthPollTimer = null;
  let scanPollTimer = null;

  const lastScanReport = {
    gdrive: null,
    onedrive: null,
  };

  function stopOAuthPoll() {
    if (oauthPollTimer) {
      clearInterval(oauthPollTimer);
      oauthPollTimer = null;
    }
  }

  function stopScanPoll() {
    if (scanPollTimer) {
      clearInterval(scanPollTimer);
      scanPollTimer = null;
    }
  }

  function nowClock() {
    const d = new Date();
    return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function extractYoutubeId(input) {
    const s = String(input || "").trim();
    if (!s) return "";
    if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
    const patterns = [
      /[?&]v=([a-zA-Z0-9_-]{11})/,
      /youtu\.be\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
    ];
    for (const p of patterns) {
      const m = s.match(p);
      if (m) return m[1];
    }
    return "";
  }

  async function renderYouTube(container) {
    stopOAuthPoll();
    stopScanPoll();
    const { items } = await window.AureliaAPI.listYouTube();

    const isAndroid = Boolean(window.AureliaAndroid && window.AureliaAndroid.openYouTubePlayer);
    const savedIds = new Set((items || []).map((it) => it.video_id));
    const embedHtml = activeYoutubeId
      ? isAndroid
        ? `<div class="yt-placeholder" id="btnAndOpenYtOverlay" style="cursor:pointer;position:relative;overflow:hidden;padding:0;">
            <img src="https://i.ytimg.com/vi/${esc(activeYoutubeId)}/hqdefault.jpg" alt="" style="width:100%;height:100%;object-fit:cover;opacity:0.45;" />
            <div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:16px;text-align:center;">
              <button class="btn btn-primary" style="height:44px;padding:0 22px;font-size:14px;">▶ Mở trình phát YouTube</button>
              <div style="font-size:13px;font-weight:600;color:#fff;text-shadow:0 2px 8px #000;">${esc(activeYoutubeTitle || activeYoutubeId)}</div>
            </div>
          </div>`
        : `<iframe
          src="https://www.youtube-nocookie.com/embed/${esc(activeYoutubeId)}?autoplay=1&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3"
          title="${esc(activeYoutubeTitle || "YouTube Player")}"
          referrerpolicy="strict-origin-when-cross-origin"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowfullscreen
        ></iframe>`
      : `<div class="yt-placeholder">
          <div style="font-size:32px;color:var(--accent);">▶</div>
          <div style="font-size:15.5px;font-weight:650;color:var(--text-primary);">Tìm kiếm &amp; Phát YouTube ngay trong HotPlayer</div>
          <div style="max-width:460px;font-size:13px;">Nhập tên bài hát, ca sĩ hoặc dán trực tiếp đường dẫn YouTube vào ô tìm kiếm phía trên. Kết quả tìm được hiển thị ngay ở cột bên phải để chọn phát hoặc lưu lại xem sau.</div>
        </div>`;

    const quickTags = [
      "Audiophile Jazz Hi-Fi",
      "Nhạc Trữ Tình Hải Ngoại",
      "Acoustic Guitar Live",
      "Nhạc Không Lời Piano",
      "Classical Symphony Live",
    ];

    // Right Column beside Player: displays Search Results (replaces the old Link/ID form!)
    const rightResultsHtml = ytSearching
      ? `<div style="text-align:center;padding:34px 14px;">
          <div style="font-size:13.5px;font-weight:600;color:var(--accent);">Đang tìm kiếm "${esc(ytLastQuery)}" trên YouTube...</div>
          <div class="scan-progress-track" style="max-width:260px;margin:12px auto 0;"><div class="scan-progress-bar"></div></div>
        </div>`
      : ytSearchError
        ? `<div style="padding:14px;border-radius:10px;border:1px solid rgba(239,111,108,0.35);background:rgba(239,111,108,0.06);">
            <strong style="color:#ef6f6c;font-size:13px;">Không tìm kiếm được YouTube</strong>
            <div class="muted" style="font-size:12px;margin-top:4px;">${esc(ytSearchError)}</div>
          </div>`
        : ytSearchResults.length
          ? `<div class="yt-results-scroll">
              ${ytSearchResults
                .map((r, idx) => {
                  const isSaved = savedIds.has(r.video_id);
                  return `
                  <div class="yt-result-row ${activeYoutubeId === r.video_id ? "active" : ""}" data-ytsplay="${idx}">
                    <div class="yt-result-thumb">
                      <img src="${esc(r.thumbnail || `https://i.ytimg.com/vi/${r.video_id}/hqdefault.jpg`)}" alt="" loading="lazy" />
                      ${r.duration ? `<span class="yt-result-dur">${esc(r.duration)}</span>` : ""}
                    </div>
                    <div class="yt-result-info">
                      <div class="yt-result-title" title="${esc(r.title)}">${esc(r.title)}</div>
                      <div class="yt-result-sub">${esc(r.channel || "YouTube")}${r.views ? ` · ${esc(r.views)}` : ""}</div>
                    </div>
                    <button class="btn ${isSaved ? "btn-primary" : "btn-subtle"}" style="height:26px;padding:0 9px;font-size:11px;flex-shrink:0;" data-ytssave="${idx}" title="Lưu vào danh sách YouTube đã lưu">${isSaved ? "✓ Đã lưu" : "+ Lưu"}</button>
                  </div>`;
                })
                .join("")}
            </div>`
          : ytLastQuery
            ? `<div class="muted" style="padding:24px 10px;text-align:center;font-size:12.5px;">Không tìm thấy video nào cho từ khóa "<strong>${esc(ytLastQuery)}</strong>". Hãy thử từ khóa khác.</div>`
            : `<div class="muted" style="padding:26px 12px;text-align:center;font-size:12.5px;line-height:1.6;">
                <div style="font-size:24px;margin-bottom:6px;opacity:0.75;">🔍</div>
                Chưa có kết quả tìm kiếm.<br/>Nhập tên bài hát / ca sĩ hoặc bấm một gợi ý nhanh ở trên để hiển thị danh sách video tại đây.
              </div>`;

    const listHtml = items.length
      ? items
          .map(
            (it) => `
          <div class="media-card ${activeYoutubeId === it.video_id ? "active-yt-card" : ""}" data-ytplay="${esc(it.video_id)}" data-yttitle="${esc(it.title)}" data-ytchan="${esc(it.channel || "YouTube")}">
            <div class="media-cover video-ratio">
              <img src="${esc(it.thumbnail || `https://i.ytimg.com/vi/${it.video_id}/hqdefault.jpg`)}" alt="${esc(it.title)}" loading="lazy" />
              <span class="badge video cover-badge">${esc(it.playlist_name || it.category || "Saved Videos")}</span>
            </div>
            <div class="card-title" title="${esc(it.title)}">${esc(it.title)}</div>
            <div class="card-meta" style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:6px;">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.channel || "YouTube")}</span>
              <button class="icon-btn" style="width:24px;height:24px;font-size:11px;flex-shrink:0;" data-ytdel="${it.id}" title="Xóa khỏi danh sách">✕</button>
            </div>
          </div>`
          )
          .join("")
      : `<div class="empty-box"><h3>Chưa có video YouTube nào được lưu</h3><p>Tìm kiếm video hoặc dán link YouTube vào thanh phía trên rồi bấm <strong>+ Lưu</strong> để xem lại bất cứ lúc nào.</p></div>`;

    const currentSaved = Boolean(activeYoutubeId && savedIds.has(activeYoutubeId));

    container.innerHTML = `
      <!-- Top Unified YouTube Search & Direct Link Bar -->
      <div class="panel-card" style="margin-bottom:14px;padding:14px 16px;">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <input class="input-field" id="ytSearchInput" value="${esc(ytLastQuery)}" placeholder="Tìm kiếm bài hát, ca sĩ hoặc dán trực tiếp đường dẫn / Video ID YouTube..." style="flex:1;min-width:240px;height:40px;font-size:13.5px;" />
          <button class="btn btn-primary" id="btnYtSearch" style="height:40px;padding:0 18px;font-size:13px;">Tìm / Phát</button>
          <button class="btn btn-subtle" id="btnYtSaveInputLink" style="height:40px;padding:0 14px;font-size:12.5px;" title="Lưu đường dẫn YouTube đang dán vào danh sách xem lại">+ Lưu link</button>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:9px;align-items:center;">
          <span class="muted" style="font-size:11.5px;margin-right:4px;">Gợi ý nhanh:</span>
          ${quickTags.map((t) => `<button class="chip" data-ytquick="${esc(t)}">${esc(t)}</button>`).join("")}
        </div>
      </div>

      <!-- Left: YouTube Video Player (expanded wide!) | Right: Search Results (narrow compact column) -->
      <div class="panel-grid yt-main-split" style="grid-template-columns:minmax(0, 1fr) 300px;gap:14px;margin-bottom:20px;align-items:start;">
        <div>
          <div class="yt-stage" style="margin-bottom:10px;">${embedHtml}</div>
          ${
            activeYoutubeId
              ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-radius:12px;background:var(--bg-surface);border:1px solid var(--border-subtle);flex-wrap:wrap;">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:650;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(activeYoutubeTitle)}</div>
                    <div class="muted" style="font-size:12px;">${esc(activeYoutubeChannel || "YouTube")} · ID: <code>${esc(activeYoutubeId)}</code></div>
                  </div>
                  <div style="display:flex;gap:6px;flex-shrink:0;">
                    <button class="btn ${currentSaved ? "btn-primary" : "btn-subtle"}" id="btnYtSaveCurrent" style="height:32px;font-size:12px;padding:0 12px;">${currentSaved ? "✓ Đã lưu" : "+ Lưu video này"}</button>
                  </div>
                </div>`
              : ""
          }
        </div>

        <div class="panel-card yt-results-panel" style="padding:12px 13px;">
          <div class="section-head" style="margin-bottom:10px;">
            <h3 style="margin:0;font-size:14px;">${ytSearchResults.length ? `Video tìm được (${ytSearchResults.length})` : "Video đã tìm được"}</h3>
            ${ytSearchResults.length ? `<button class="btn btn-subtle" id="btnYtClearSearch" style="height:26px;font-size:11px;padding:0 9px;">Xóa</button>` : ""}
          </div>
          ${rightResultsHtml}
        </div>
      </div>

      <div class="section-head">
        <h2>Danh sách YouTube đã lưu (${items.length})</h2>
      </div>
      <div class="card-grid">${listHtml}</div>
    `;

    async function saveVideoToList(videoId, title, channel, thumbnail, playlistName = "Saved Videos") {
      const cleanId = extractYoutubeId(videoId);
      if (!cleanId) {
        toast("Link hoặc Video ID YouTube không hợp lệ.", "err");
        return false;
      }
      await window.AureliaAPI.saveYouTube({
        video_id: cleanId,
        title: (title || "").trim() || `YouTube (${cleanId})`,
        channel: (channel || "").trim() || "YouTube",
        thumbnail: thumbnail || `https://i.ytimg.com/vi/${cleanId}/hqdefault.jpg`,
        playlist_name: playlistName,
      });
      return true;
    }

    async function runYoutubeSearch(rawQuery) {
      const q = String(rawQuery || "").trim();
      if (!q) {
        toast("Hãy nhập từ khóa hoặc dán link YouTube.", "info");
        return;
      }
      // If user pasted a direct YouTube URL / 11-char ID into the unified search box -> play & auto-save!
      const directVid = extractYoutubeId(q);
      if (directVid) {
        window.AureliaAudio.stop();
        activeYoutubeId = directVid;
        activeYoutubeTitle = `YouTube (${directVid})`;
        activeYoutubeChannel = "YouTube";
        try {
          await saveVideoToList(directVid, activeYoutubeTitle, "YouTube", "", "Saved Videos");
          toast("Đã phát & lưu đường dẫn YouTube vào danh sách.", "ok");
        } catch (err) {
          toast(err.message || "Không thể lưu video.", "err");
        }
        renderYouTube(container);
        if (isAndroid) {
          window.AureliaAndroid.openYouTubePlayer(directVid, activeYoutubeTitle);
        }
        return;
      }

      ytLastQuery = q;
      ytSearching = true;
      ytSearchError = "";
      renderYouTube(container);
      try {
        const res = await window.AureliaAPI.searchYouTube(q, 16);
        ytSearchResults = res.results || [];
        ytSearching = false;
        renderYouTube(container);
      } catch (err) {
        ytSearching = false;
        ytSearchResults = [];
        ytSearchError = err.message || "Không thể kết nối tới YouTube.";
        toast(ytSearchError, "err");
        renderYouTube(container);
      }
    }

    const searchInput = container.querySelector("#ytSearchInput");
    const searchBtn = container.querySelector("#btnYtSearch");
    const saveLinkBtn = container.querySelector("#btnYtSaveInputLink");
    if (searchBtn) {
      searchBtn.addEventListener("click", () => runYoutubeSearch(searchInput.value));
    }
    if (saveLinkBtn) {
      saveLinkBtn.addEventListener("click", async () => {
        const raw = (searchInput && searchInput.value ? searchInput.value : "").trim() || activeYoutubeId;
        const vid = extractYoutubeId(raw);
        if (!vid) {
          toast("Hãy dán đường dẫn YouTube hoặc chọn 1 video đang phát để lưu.", "info");
          return;
        }
        try {
          const ttl = vid === activeYoutubeId && activeYoutubeTitle ? activeYoutubeTitle : `YouTube (${vid})`;
          const ch = vid === activeYoutubeId && activeYoutubeChannel ? activeYoutubeChannel : "YouTube";
          await saveVideoToList(vid, ttl, ch, "", "Saved Videos");
          toast("Đã lưu đường dẫn YouTube vào danh sách xem lại.", "ok");
          renderYouTube(container);
        } catch (err) {
          toast(err.message || "Không thể lưu video YouTube.", "err");
        }
      });
    }
    if (searchInput) {
      searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          runYoutubeSearch(searchInput.value);
        }
      });
    }
    container.querySelectorAll("[data-ytquick]").forEach((chip) => {
      chip.addEventListener("click", () => runYoutubeSearch(chip.dataset.ytquick));
    });

    const clearSearchBtn = container.querySelector("#btnYtClearSearch");
    if (clearSearchBtn) {
      clearSearchBtn.addEventListener("click", () => {
        ytLastQuery = "";
        ytSearchResults = [];
        ytSearchError = "";
        renderYouTube(container);
      });
    }

    const openAndroidOverlayBtn = container.querySelector("#btnAndOpenYtOverlay");
    if (openAndroidOverlayBtn && activeYoutubeId && isAndroid) {
      openAndroidOverlayBtn.addEventListener("click", () => {
        window.AureliaAudio.stop();
        window.AureliaAndroid.openYouTubePlayer(activeYoutubeId, activeYoutubeTitle || "YouTube");
      });
    }

    container.querySelectorAll("[data-ytsplay]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-ytssave]")) return;
        const item = ytSearchResults[Number(card.dataset.ytsplay)];
        if (!item) return;
        window.AureliaAudio.stop();
        activeYoutubeId = item.video_id;
        activeYoutubeTitle = item.title;
        activeYoutubeChannel = item.channel || "YouTube";
        renderYouTube(container);
        if (isAndroid) {
          window.AureliaAndroid.openYouTubePlayer(activeYoutubeId, activeYoutubeTitle);
        } else {
          container.scrollTo({ top: 0, behavior: "smooth" });
        }
      });
    });

    container.querySelectorAll("[data-ytssave]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const item = ytSearchResults[Number(btn.dataset.ytssave)];
        if (!item) return;
        try {
          await saveVideoToList(item.video_id, item.title, item.channel, item.thumbnail, "Saved Videos");
          toast(`Đã lưu "${item.title}" vào danh sách YouTube.`, "ok");
          renderYouTube(container);
        } catch (err) {
          toast(err.message, "err");
        }
      });
    });

    const saveCurrentBtn = container.querySelector("#btnYtSaveCurrent");
    if (saveCurrentBtn && activeYoutubeId) {
      saveCurrentBtn.addEventListener("click", async () => {
        try {
          await saveVideoToList(activeYoutubeId, activeYoutubeTitle, activeYoutubeChannel, "", "Saved Videos");
          toast("Đã lưu video đang phát vào danh sách YouTube.", "ok");
          renderYouTube(container);
        } catch (err) {
          toast(err.message, "err");
        }
      });
    }

    container.querySelectorAll("[data-ytplay]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-ytdel]")) return;
        window.AureliaAudio.stop();
        activeYoutubeId = card.dataset.ytplay;
        activeYoutubeTitle = card.dataset.yttitle;
        activeYoutubeChannel = card.dataset.ytchan || "YouTube";
        renderYouTube(container);
        if (isAndroid) {
          window.AureliaAndroid.openYouTubePlayer(activeYoutubeId, activeYoutubeTitle);
        } else {
          container.scrollTo({ top: 0, behavior: "smooth" });
        }
      });
    });

    container.querySelectorAll("[data-ytdel]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        await window.AureliaAPI.deleteYouTube(Number(btn.dataset.ytdel));
        toast("Đã xóa video khỏi danh sách YouTube.", "info");
        renderYouTube(container);
      });
    });
  }

  function renderScanReportBanner(report) {
    if (!report) return "";

    const fmtPills = Object.entries(report.formats || {})
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<span class="badge hires">${esc(k)}: ${v}</span>`)
      .join(" ");

    if (report.scanning) {
      const recentHtml = (report.recent_found || []).length
        ? `<div class="scan-recent-list">
            <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.06em;">Vừa phát hiện:</div>
            ${report.recent_found
              .map(
                (r) => `
              <div class="scan-recent-row">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">♪ ${esc(r.title)}</span>
                <span class="badge ${r.media_type === "video" ? "video" : "hires"}">${esc(r.format)}</span>
              </div>`
              )
              .join("")}
          </div>`
        : "";

      return `
        <div style="padding:15px 16px;border-radius:12px;background:rgba(226,183,110,0.09);border:1px solid rgba(226,183,110,0.34);margin-bottom:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
            <div style="display:flex;align-items:center;gap:9px;">
              <span class="dot live" style="background:var(--accent);"></span>
              <strong style="font-size:13.5px;">${esc(report.title || "Đang quét thư mục...")}</strong>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="time-mono">${report.elapsed_sec != null ? `${report.elapsed_sec}s` : "..."}</span>
              ${
                report.job_id
                  ? `<button class="btn btn-danger" id="btnCancelLiveScan" data-jobid="${esc(report.job_id)}" style="height:26px;padding:0 10px;font-size:11.5px;">Dừng quét</button>`
                  : ""
              }
            </div>
          </div>

          <div class="scan-progress-track"><div class="scan-progress-bar"></div></div>

          <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:12px;margin-bottom:6px;">
            <span>Đã duyệt: <strong class="time-mono">${report.files_visited || 0}</strong> file (${report.folders_visited || 0} thư mục)</span>
            <span>Tìm thấy: <strong style="color:var(--success);">${report.scanned || 0}</strong> media (${report.audio || 0} nhạc · ${report.video || 0} video)</span>
          </div>

          ${
            report.current_folder
              ? `<div class="muted" style="font-size:11.5px;font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(report.current_folder)}">Thư mục: ${esc(report.current_folder)}</div>`
              : ""
          }
          ${
            report.current_file
              ? `<div class="muted" style="font-size:11.5px;font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Đang đọc: ${esc(report.current_file)}</div>`
              : ""
          }
          ${fmtPills ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">${fmtPills}</div>` : ""}
          ${recentHtml}
        </div>
      `;
    }

    const borderColor = report.error
      ? "rgba(239,111,108,0.35)"
      : report.scanned > 0
      ? "rgba(82,209,155,0.32)"
      : "rgba(226,183,110,0.3)";
    const bgColor = report.error
      ? "rgba(239,111,108,0.08)"
      : report.scanned > 0
      ? "rgba(82,209,155,0.08)"
      : "rgba(226,183,110,0.08)";

    return `
      <div style="padding:14px 16px;border-radius:12px;background:${bgColor};border:1px solid ${borderColor};margin-bottom:14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <div>
            <strong style="font-size:13.5px;">${esc(report.title)}</strong>
            <div class="muted" style="font-size:12px;margin-top:2px;">${esc(report.summary)}</div>
          </div>
          <span class="time-mono" style="font-size:11px;">${esc(report.time || "")}</span>
        </div>
        ${
          report.target
            ? `<div class="muted" style="font-size:11.5px;font-family:var(--font-mono);margin-top:6px;word-break:break-all;">Nguồn: ${esc(report.target)}</div>`
            : ""
        }
        ${fmtPills ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">${fmtPills}</div>` : ""}
      </div>
    `;
  }

  function renderCloudTracksTable(items, emptyLabel) {
    if (!items.length) {
      return `<div class="empty-box"><h3>Chưa có file media nào trong ${emptyLabel}</h3><p>Nhấn <strong>Quét ngay</strong> hoặc <strong>Chọn thư mục ${emptyLabel} trên máy tính</strong> ở cột bên trái — diễn tiến quét và toàn bộ bài hát tìm được sẽ hiển thị trực tiếp tại đây.</p></div>`;
    }
    return `
      <div class="track-table-wrap">
        <table class="track-table">
          <thead>
            <tr>
              <th>Tên file</th>
              <th>Thư mục / Album</th>
              <th>Nguồn &amp; Định dạng</th>
              <th>Dung lượng</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((it, idx) => {
                const isLocalSync = it.source === "gdrive_local" || it.source === "onedrive_local";
                const srcTag = isLocalSync ? "SYNC" : "CLOUD";
                const qClass = it.media_type === "video" ? "video" : it.is_dsd ? "dsd" : it.is_hires ? "hires" : "cloud";
                return `
                <tr class="track-row" data-cidx="${idx}">
                  <td>
                    <div class="tr-title-cell">
                      <div class="tr-thumb">${esc(it.format.slice(0, 3))}</div>
                      <div>
                        <div class="tr-name">${esc(it.title)}</div>
                        <div class="tr-sub">${esc(it.artist)}</div>
                      </div>
                    </div>
                  </td>
                  <td class="muted">${esc(it.album)}</td>
                  <td>
                    <span class="badge ${qClass}">${esc(fmtQualityBadge(it))}</span>
                    <span class="badge" style="margin-left:4px;">${srcTag}</span>
                  </td>
                  <td class="time-mono">${fmtBytes(it.file_size)}</td>
                  <td style="text-align:right;white-space:nowrap;">
                    ${
                      it.media_type !== "video"
                        ? `<button class="btn btn-subtle" data-caddq="${idx}" style="height:30px;padding:0 9px;font-size:11.5px;margin-right:4px;" title="Thêm vào danh sách đang phát">+ Hàng đợi</button>`
                        : ""
                    }
                    <button class="btn btn-subtle" style="height:30px;padding:0 12px;font-size:12px;">Phát</button>
                  </td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderPrimaryLocalSyncCard(detectedDirs, label) {
    return `
      <div class="panel-card" style="border-color:rgba(82,209,155,0.28);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
          <h3 style="margin:0;">Stream trực tiếp từ ổ ${label}</h3>
          <span class="badge hires" style="color:var(--success);border-color:rgba(82,209,155,0.4);">0 MB TẢI TẠM · STREAM TRỰC TIẾP</span>
        </div>
        <p class="muted" style="font-size:12px;margin:0 0 12px;line-height:1.55;">
          AURELIA tự động nhận diện thư mục ${label} (chế độ <em>Stream files</em>), quét siêu tốc chỉ đọc danh sách tệp (<strong>không tải tệp về ổ cứng</strong>) và <strong>stream trực tiếp từng gói nhỏ qua bộ đệm RAM</strong> khi phát — hỗ trợ DSD / FLAC / WAV / APE / Video và WASAPI Exclusive.
        </p>
        ${
          detectedDirs.length
            ? detectedDirs
                .map(
                  (d) => `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;background:var(--bg-canvas);border-radius:10px;margin-bottom:8px;border:1px solid rgba(82,209,155,0.24);">
                  <span style="font-size:12px;font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;" title="${esc(d)}">☁ ${esc(d)}</span>
                  <button class="btn btn-primary" style="height:32px;padding:0 13px;font-size:12px;flex-shrink:0;" data-scanlocal="${esc(d)}">Quét nhanh (0 MB)</button>
                </div>`
                )
                .join("")
            : `<div class="muted" style="font-size:12px;margin-bottom:10px;">Chưa thấy ổ ${label} tự động — cài <strong>Google Drive for Desktop</strong> (chọn chế độ <em>Stream files</em>) hoặc bấm chọn thư mục bên dưới:</div>`
        }
        <button class="btn ${detectedDirs.length ? "btn-subtle" : "btn-primary"}" id="btnPickLocalCloudDir" style="width:100%;justify-content:center;height:38px;font-size:13px;">
          Chọn thư mục ${label} trên máy tính...
        </button>
      </div>
    `;
  }

  function bindLiveLocalSyncScan(container, provider, syncLabel, localSource, items, onPlayTracks, onRefresh, rerender) {
    const playAllBtn = container.querySelector("#btnPlayAllCloud");
    if (playAllBtn && items.length) {
      playAllBtn.addEventListener("click", () => onPlayTracks(items, 0));
    }

    function updateReportSlot() {
      const slot = container.querySelector("#cloudReportSlot");
      if (!slot) return;
      slot.innerHTML = renderScanReportBanner(lastScanReport[provider]);
      const cancelBtn = slot.querySelector("#btnCancelLiveScan");
      if (cancelBtn) {
        cancelBtn.addEventListener("click", async () => {
          await window.AureliaAPI.cancelScanJob(cancelBtn.dataset.jobid);
          toast("Đang dừng quét...", "info");
        });
      }
    }

    async function startLiveLocalSyncScan(dir) {
      stopScanPoll();
      lastScanReport[provider] = {
        scanning: true,
        title: `Đang quét ${syncLabel}...`,
        current_folder: dir,
        current_file: "Đang khởi tạo...",
        files_visited: 0,
        folders_visited: 0,
        scanned: 0,
        audio: 0,
        video: 0,
        formats: {},
        recent_found: [],
        elapsed_sec: 0,
      };
      updateReportSlot();

      try {
        const started = await window.AureliaAPI.startScanJob(dir, syncLabel, localSource);
        const jobId = started.job_id;
        lastScanReport[provider].job_id = jobId;
        updateReportSlot();

        scanPollTimer = setInterval(async () => {
          try {
            const p = await window.AureliaAPI.getScanProgress(jobId);
            if (p.status === "running") {
              lastScanReport[provider] = {
                scanning: true,
                job_id: jobId,
                title: `Đang quét ${syncLabel}...`,
                current_folder: p.current_folder,
                current_file: p.current_file,
                files_visited: p.files_visited,
                folders_visited: p.folders_visited,
                scanned: p.scanned,
                audio: p.audio,
                video: p.video,
                formats: p.formats || {},
                recent_found: p.recent_found || [],
                elapsed_sec: p.elapsed_sec,
              };
              updateReportSlot();
            } else {
              stopScanPoll();
              const isErr = p.status === "error";
              const isCancel = p.status === "cancelled";
              lastScanReport[provider] = {
                scanning: false,
                error: isErr,
                scanned: p.scanned || 0,
                title: isErr
                  ? "Lỗi khi quét thư mục đồng bộ"
                  : isCancel
                  ? `Đã dừng quét — lưu được ${p.scanned} file media (${p.audio} nhạc, ${p.video} video)`
                  : p.scanned > 0
                  ? `Quét hoàn tất: ${p.scanned} file media (${p.audio} nhạc, ${p.video} video)`
                  : "Quét xong — không tìm thấy file nhạc/video hỗ trợ",
                summary: isErr
                  ? p.error_message || "Không thể đọc thư mục."
                  : `Đã duyệt ${p.files_visited} file trong ${p.folders_visited} thư mục (${p.elapsed_sec} giây).${p.errors ? ` Bỏ qua ${p.errors} file lỗi.` : ""}`,
                target: p.folder || dir,
                formats: p.formats || {},
                time: nowClock(),
              };
              toast(
                isErr ? p.error_message : `Quét xong: ${p.scanned} file (${p.audio} nhạc, ${p.video} video).`,
                isErr ? "err" : p.scanned > 0 ? "ok" : "info"
              );
              await onRefresh();
              rerender();
            }
          } catch (err) {
            stopScanPoll();
            toast(err.message, "err");
          }
        }, 350);
      } catch (err) {
        lastScanReport[provider] = {
          scanning: false,
          error: true,
          scanned: 0,
          title: "Không thể bắt đầu quét",
          summary: err.message,
          target: dir,
          time: nowClock(),
        };
        updateReportSlot();
        toast(err.message, "err");
      }
    }

    container.querySelectorAll("[data-scanlocal]").forEach((btn) => {
      btn.addEventListener("click", () => startLiveLocalSyncScan(btn.dataset.scanlocal));
    });

    const pickBtn = container.querySelector("#btnPickLocalCloudDir");
    if (pickBtn) {
      pickBtn.addEventListener("click", async () => {
        try {
          const { folder } = await window.AureliaAPI.pickFolder();
          if (folder) await startLiveLocalSyncScan(folder);
        } catch (err) {
          toast(err.message, "err");
        }
      });
    }

    container.querySelectorAll("[data-caddq]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const tr = items[Number(btn.dataset.caddq)];
        if (tr) {
          window.AureliaAudio.addToQueue(tr, false);
          toast(`Đã thêm "${tr.title}" vào danh sách đang phát.`, "ok");
        }
      });
    });

    container.querySelectorAll("[data-cidx]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-caddq]")) return;
        onPlayTracks(items, Number(row.dataset.cidx));
      });
    });

    // Ensure cancel button works if re-rendered while a scan is active
    updateReportSlot();
  }

  async function renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings) {
    stopOAuthPoll();
    const cfg = (appState.cloud && appState.cloud.gdrive) || {};
    if (!gdriveBrowsePath && appState.settings && appState.settings.gdrive_default_folder) {
      gdriveBrowsePath = appState.settings.gdrive_default_folder;
    }
    const detectedDirs = (appState.detected_cloud_dirs && appState.detected_cloud_dirs.gdrive) || [];
    const [{ items }, browse] = await Promise.all([
      window.AureliaAPI.listMedia({ source: "gdrive" }),
      window.AureliaAPI.browseLocalCloud(gdriveBrowsePath, "gdrive").catch(() => ({
        ok: false,
        detected_roots: detectedDirs,
        current_path: "",
        parent_path: "",
        folders: [],
        files: [],
      })),
    ]);
    if (browse.ok && browse.current_path) {
      gdriveBrowsePath = browse.current_path;
    }
    const isAuthorized = Boolean(cfg.has_token || cfg.has_refresh_token);
    const activeRoots = (browse.detected_roots && browse.detected_roots.length ? browse.detected_roots : detectedDirs) || [];

    const GOOGLE_G_SVG = `<svg width="16" height="16" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/></svg>`;

    const savedFolderDisplay = gdriveBrowsePath || browse.current_path || "";

    // Column 1 (1/4 width): Folder picker + saved folder path + quick Drive roots + optional OAuth
    const leftColHtml = `
      <div class="gd-col-left" style="display:flex;flex-direction:column;gap:12px;min-width:0;">
        <div class="panel-card" style="padding:14px;border-color:rgba(82,209,155,0.28);">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
            ${GOOGLE_G_SVG}
            <strong style="font-size:13.5px;">Thư mục Google Drive</strong>
          </div>
          <button class="btn btn-primary" id="btnGdBrowseCustomFolder" style="width:100%;justify-content:center;height:36px;font-size:12.5px;margin-bottom:10px;">
            📁 Chọn thư mục Drive trên máy...
          </button>
          <div style="padding:9px 10px;border-radius:9px;background:var(--bg-canvas);border:1px solid var(--border-subtle);margin-bottom:10px;">
            <div class="muted" style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:4px;">Đã chọn &amp; lưu tự động</div>
            <div style="font-family:var(--font-mono);font-size:11.5px;color:${savedFolderDisplay ? "var(--success)" : "var(--text-muted)"};word-break:break-all;line-height:1.4;" title="${esc(savedFolderDisplay)}">
              ${savedFolderDisplay ? esc(savedFolderDisplay) : "Chưa chọn thư mục Google Drive"}
            </div>
          </div>
          ${
            activeRoots.length
              ? `<div style="display:flex;flex-direction:column;gap:5px;">
                  <div class="muted" style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.05em;">Ổ đồng bộ phát hiện</div>
                  ${activeRoots
                    .map(
                      (r) =>
                        `<button class="btn ${savedFolderDisplay.toLowerCase().startsWith(r.toLowerCase()) ? "btn-primary" : "btn-subtle"}" style="height:30px;justify-content:flex-start;padding:0 10px;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" data-gdroot="${esc(r)}" title="${esc(r)}">☁ ${esc(r)}</button>`
                    )
                    .join("")}
                </div>`
              : `<div class="muted" style="font-size:11.5px;line-height:1.45;">Hãy mở Google Drive for Desktop (ổ <code>G:\\</code>) hoặc bấm nút chọn thư mục ở trên.</div>`
          }
        </div>

        <div class="panel-card" style="padding:12px 14px;">
          <details ${isAuthorized ? "open" : ""}>
            <summary style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <span style="font-weight:600;font-size:12.5px;display:inline-flex;align-items:center;gap:6px;">${GOOGLE_G_SVG} <span>Cloud API (OAuth)</span></span>
              <span class="badge ${isAuthorized ? "cloud" : ""}" style="font-size:10px;">${isAuthorized ? "Đã nối" : "Tùy chọn"}</span>
            </summary>
            <div style="margin-top:10px;">
              <p class="muted" style="font-size:11.5px;margin:0 0 10px;line-height:1.45;">
                ${isAuthorized ? `Đang kết nối: <strong>${esc(cfg.account_email || cfg.account_label || "Google Drive")}</strong>.` : "Dùng khi không có ổ Drive đồng bộ trên Windows."}
              </p>
              <button class="btn-google-signin" id="btnGoogleOneClickAuth" style="width:100%;font-size:12px;margin-bottom:8px;">
                ${GOOGLE_G_SVG}
                <span>${isAuthorized ? "Đổi tài khoản" : "Đăng nhập Google"}</span>
              </button>
              ${!cfg.client_id ? `<button class="btn btn-subtle" id="btnImportGdJsonView" style="width:100%;justify-content:center;height:30px;font-size:11px;">+ Nạp client_secret.json</button>` : ""}
              <div id="gdOAuthStatusLine" class="muted" style="font-size:11px;margin-top:6px;"></div>
              ${
                isAuthorized
                  ? `<div style="border-top:1px solid var(--border-subtle);padding-top:8px;margin-top:8px;">
                      <div class="form-group">
                        <label>Folder ID</label>
                        <div style="display:flex;gap:5px;">
                          <input class="input-field" id="clFolder" value="${esc(cfg.folder_id || "root")}" style="height:32px;font-size:11.5px;" />
                          <button class="btn btn-subtle" id="btnBrowseGdFolders" style="height:32px;padding:0 9px;font-size:11.5px;">Duyệt</button>
                        </div>
                      </div>
                      <div id="gdFolderBrowser" class="hidden" style="margin-bottom:8px;max-height:130px;overflow-y:auto;padding:6px;border-radius:7px;background:var(--bg-canvas);border:1px solid var(--border-subtle);"></div>
                      <label class="switch-label" style="margin-bottom:8px;">
                        <input type="checkbox" id="gdRecursive" checked />
                        <span style="font-size:11.5px;">Quét thư mục con</span>
                      </label>
                      <div style="display:flex;gap:6px;">
                        <button class="btn btn-primary" id="btnSmartScanGDrive" style="flex:1;justify-content:center;height:30px;font-size:11.5px;">Quét API</button>
                        ${items.length ? `<button class="btn btn-danger" id="btnCloudClear" style="height:30px;font-size:11.5px;">Xóa</button>` : ""}
                      </div>
                    </div>`
                  : `<div style="display:none;"><input id="clFolder" value="root"/><input type="checkbox" id="gdRecursive" checked/><div id="gdFolderBrowser"></div><button id="btnSmartScanGDrive"></button></div>`
              }
              ${onOpenSettings ? `<div style="margin-top:6px;text-align:right;"><button class="btn btn-subtle" id="btnGoSettingsGd" style="height:26px;font-size:11px;padding:0 9px;">Cài đặt OAuth</button></div>` : ""}
            </div>
          </details>
        </div>
      </div>
    `;

    // Column 2 (1/4 width): Folder Tree with auto-scan on click & subfolder checkbox
    const midColHtml = `
      <div class="panel-card gd-col-tree" style="display:flex;flex-direction:column;gap:8px;padding:12px;min-width:0;max-height:600px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <strong style="font-size:13px;">Cây thư mục</strong>
          ${browse.ok && browse.parent_path ? `<button class="btn btn-subtle" id="btnGdBrowseUp" style="height:26px;padding:0 8px;font-size:11px;">⬆ Lên</button>` : ""}
        </div>
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text-secondary);cursor:pointer;padding:6px 8px;border-radius:7px;background:var(--bg-canvas);border:1px solid var(--border-subtle);" title="Tự động quét cả các thư mục con bên trong khi chọn thư mục">
          <input type="checkbox" id="chkGdIncludeSub" ${gdriveIncludeSub ? "checked" : ""} />
          <span>Quét thư mục con</span>
        </label>
        <div style="flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:4px;min-height:180px;">
          ${
            browse.ok && browse.folders.length
              ? browse.folders
                  .map((f) => {
                    const isActive = (browse.current_path || "").toLowerCase() === (f.path || "").toLowerCase();
                    return `
                    <button class="btn ${isActive ? "btn-primary" : "btn-subtle"}" data-gddir="${esc(f.path)}" title="${esc(f.path)}" style="width:100%;justify-content:flex-start;gap:7px;padding:7px 9px;height:auto;min-height:34px;text-align:left;">
                      ${
                        f.thumb_url
                          ? `<img src="${esc(f.thumb_url)}" alt="" style="width:22px;height:22px;border-radius:4px;object-fit:cover;flex-shrink:0;" />`
                          : `<span style="font-size:14px;flex-shrink:0;">📁</span>`
                      }
                      <span style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">${esc(f.name)}</span>
                    </button>`;
                  })
                  .join("")
              : `<div class="muted" style="font-size:12px;padding:12px 6px;line-height:1.45;">
                  ${browse.ok ? "Thư mục này không có thư mục con." : "Hãy chọn thư mục Google Drive ở cột bên trái để hiển thị cây thư mục."}
                </div>`
          }
        </div>
        ${
          browse.ok && browse.current_path
            ? `<button class="btn btn-subtle" id="btnGdScanCurrentDir" style="width:100%;justify-content:center;height:30px;font-size:11.5px;">↻ Quét vào thư viện</button>`
            : ""
        }
      </div>
    `;

    // Column 3 (1/2 width): Media files inside the selected folder (click to auto-stream immediately!)
    const rightColHtml = `
      <div class="panel-card gd-col-files" style="display:flex;flex-direction:column;gap:10px;padding:12px 14px;min-width:0;max-height:600px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="min-width:0;flex:1;">
            <strong style="font-size:13.5px;">File media trong thư mục (${browse.ok ? browse.files.length : 0})</strong>
            <div class="muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(browse.current_path || "")}">
              ${browse.current_path ? esc(browse.current_path) : "Bấm chọn file để tự động Stream trực tiếp"}
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            ${browse.ok && browse.files.length ? `<button class="btn btn-primary" id="btnGdPlayDirNow" style="height:30px;font-size:12px;padding:0 12px;">▶ Stream cả thư mục</button>` : ""}
            <button class="btn btn-subtle" id="btnGdPickFilesDirect" style="height:30px;font-size:11.5px;padding:0 10px;">Chọn file...</button>
          </div>
        </div>
        <div id="cloudReportSlot">${renderScanReportBanner(lastScanReport.gdrive)}</div>
        ${
          browse.ok && browse.files.length
            ? `<div class="track-table-wrap" style="flex:1;overflow-y:auto;">
                <table class="track-table">
                  <thead>
                    <tr>
                      <th>Tệp media (nhấn để Stream trực tiếp)</th>
                      <th style="width:74px;">Định dạng</th>
                      <th style="width:82px;">Dung lượng</th>
                      <th style="width:82px;"></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${browse.files
                      .map(
                        (f, idx) => `
                      <tr class="track-row" data-gdfidx="${idx}" title="Nhấn để Stream trực tiếp từ Google Drive">
                        <td>
                          <div class="tr-title-cell">
                            <div class="tr-thumb">${esc(f.format.slice(0, 3))}</div>
                            <div class="tr-name">${esc(f.name)}</div>
                          </div>
                        </td>
                        <td><span class="badge ${f.media_type === "video" ? "video" : f.is_dsd ? "dsd" : "hires"}">${esc(f.format)}</span></td>
                        <td class="time-mono" style="white-space:nowrap;">${fmtBytes(f.file_size)}</td>
                        <td style="text-align:right;white-space:nowrap;">
                          <button class="btn btn-primary" style="height:26px;padding:0 10px;font-size:11px;">▶ Stream</button>
                        </td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
            : `<div class="muted" style="font-size:12.5px;padding:24px 8px;text-align:center;">
                ${browse.ok ? "Chọn một thư mục ở cột giữa để xem &amp; stream file media bên trong." : "Chưa kết nối thư mục Google Drive. Bấm nút Chọn thư mục Drive ở cột trái."}
              </div>`
        }
      </div>
    `;

    const isAndroid = Boolean(window.AureliaAndroid);
    const androidRangeCardHtml = isAndroid
      ? `
      <div class="panel-card" style="margin-bottom:14px;padding:14px 16px;border-color:rgba(234,88,12,0.5);background:linear-gradient(135deg,rgba(234,88,12,0.10),rgba(15,23,42,0.38));">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:8px;">
            ${GOOGLE_G_SVG}
            <strong style="font-size:14px;">Stream Google Drive Siêu Tốc (HTTP 206 Range · 8 MiB/khối)</strong>
          </div>
          <span class="badge hires" style="color:#fb923c;border-color:rgba(251,146,60,0.45);">ExoPlayer + LibVLC HW · Không tải 100%</span>
        </div>

        <div style="padding:10px 12px;border-radius:10px;background:rgba(15,23,42,0.45);border:1px solid rgba(82,209,155,0.3);margin-bottom:10px;">
          <div style="font-size:12.5px;font-weight:650;color:#4ade80;margin-bottom:4px;">★ CÁCH 1 — TIỆN NHẤT (Không cần đăng nhập, không cần Token!)</div>
          <div class="muted" style="font-size:11.8px;line-height:1.45;margin-bottom:8px;">
            Mở app <strong>Google Drive</strong> → bật <em>"Bất kỳ ai có đường liên kết"</em> cho <strong>Thư mục</strong> hoặc <strong>File</strong> → bấm <strong>Chia sẻ → HotPlayer</strong> (tự mở luôn!) hoặc sao chép link rồi bấm <strong>📋 Dán</strong> ở đây:
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <input class="input-field" id="andGdPublicUrl" placeholder="Dán link THƯ MỤC (folders/...) hoặc link FILE (file/d/...)" style="flex:1;min-width:190px;height:38px;font-size:12.5px;" />
            <button class="btn btn-subtle" id="btnAndGdPasteLink" style="height:38px;padding:0 12px;font-size:12px;">📋 Dán</button>
            <button class="btn btn-primary" id="btnAndGdAddLink" style="height:38px;padding:0 14px;font-size:12.5px;">▶ Quét / Phát ngay</button>
          </div>
        </div>

        <details ${isAuthorized ? "open" : ""}>
          <summary style="cursor:pointer;font-size:12.5px;font-weight:600;color:var(--accent);">🔐 CÁCH 2 — Thư mục riêng tư (Đăng nhập Google 1 chạm hoặc Lấy Token nhanh 30s) ${isAuthorized ? "· ✓ Đã kết nối" : ""}</summary>
          <div style="margin-top:10px;display:flex;flex-direction:column;gap:10px;">
            <div style="padding:10px 12px;border-radius:9px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
              <div style="font-size:12px;font-weight:600;margin-bottom:6px;">
                ${isAuthorized ? `✓ Đang kết nối: <span style="color:#4ade80;">${esc(cfg.account_email || cfg.account_label || "Google Drive API")}</span> (tự làm mới Token)` : "Đăng nhập 1 chạm (tự làm mới Refresh Token vĩnh viễn)"}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <input type="file" id="andGdJsonFileInput" accept=".json,application/json" style="display:none;" />
                <button class="btn btn-subtle" id="btnAndGdPickJson" style="height:34px;padding:0 12px;font-size:12px;">📄 Chọn client_secret.json</button>
                <button class="btn btn-primary" id="btnAndGdOneTapLogin" style="height:34px;padding:0 14px;font-size:12px;">${GOOGLE_G_SVG} <span>${isAuthorized ? "Đăng nhập lại Google" : "Đăng nhập Google (1 chạm)"}</span></button>
                <button class="btn btn-subtle" id="btnAndGdOpenPlayground" style="height:34px;padding:0 12px;font-size:12px;">⚡ Lấy Token nhanh 30s</button>
              </div>
              <div id="andGdOAuthMsg" class="muted" style="font-size:11.5px;margin-top:6px;"></div>
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <input class="input-field" id="andGdAccessToken" placeholder="Dán Access Token nhanh (ya29....) — bỏ trống nếu đã đăng nhập ở trên" style="flex:1;min-width:190px;height:34px;font-size:12px;" />
              <button class="btn btn-subtle" id="btnAndGdPasteToken" style="height:34px;padding:0 10px;font-size:11.5px;">📋 Dán Token</button>
              <input class="input-field" id="andGdFolderId" placeholder="Folder ID (mặc định: root)" value="${esc(cfg.folder_id || "root")}" style="width:150px;height:34px;font-size:12px;" />
              <button class="btn btn-primary" id="btnAndGdApiScan" style="height:34px;padding:0 14px;font-size:12px;">🔍 Quét Drive API</button>
            </div>
          </div>
        </details>
      </div>`
      : "";

    container.innerHTML = `
      ${androidRangeCardHtml}
      <div class="gd-3col-layout" style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,2fr);gap:12px;margin-bottom:18px;align-items:stretch;">
        ${leftColHtml}
        ${midColHtml}
        ${rightColHtml}
      </div>

      <div class="section-head">
        <h2>Đã lưu trong thư viện từ Google Drive (${items.length})</h2>
        <div style="display:flex;align-items:center;gap:8px;">
          ${items.length ? `<button class="btn btn-primary" id="btnPlayAllCloud" style="height:32px;font-size:12px;">Phát tất cả</button>` : ""}
          <span class="badge cloud">GOOGLE DRIVE STREAM</span>
        </div>
      </div>
      ${renderCloudTracksTable(items, "Google Drive")}
    `;

    // Android Direct HTTP 206 Range Link (File OR Folder!) + 1-Tap OAuth handlers
    const btnAndPasteLink = container.querySelector("#btnAndGdPasteLink");
    if (btnAndPasteLink) {
      btnAndPasteLink.addEventListener("click", () => {
        const clip = window.AureliaAndroid?.readClipboardText ? String(window.AureliaAndroid.readClipboardText() || "").trim() : "";
        const inp = container.querySelector("#andGdPublicUrl");
        if (clip && inp) {
          inp.value = clip;
          toast("Đã dán link từ Clipboard!", "ok");
        } else {
          toast("Clipboard đang trống — hãy sao chép link Google Drive trước.", "info");
        }
      });
    }

    const btnAndAddLink = container.querySelector("#btnAndGdAddLink");
    if (btnAndAddLink) {
      btnAndAddLink.addEventListener("click", async () => {
        const url = (container.querySelector("#andGdPublicUrl")?.value || "").trim();
        if (!url) {
          toast("Hãy dán link thư mục hoặc link file Google Drive.", "err");
          return;
        }
        btnAndAddLink.disabled = true;
        btnAndAddLink.textContent = "Đang quét...";
        try {
          const res = await window.AureliaAPI.addGDriveLink({ url, title: "", format: "" });
          if (res.is_folder) {
            toast(`Đã quét thành công ${res.added} file từ thư mục Google Drive (HTTP 206 Range)!`, "ok");
            await onRefresh();
            renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
          } else {
            toast("Đã thêm link Google Drive (HTTP 206 Range 8 MiB)!", "ok");
            await onRefresh();
            if (res.item) onPlayTracks([res.item], 0);
            renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
          }
        } catch (err) {
          toast(err.message || "Không thể quét link Google Drive.", "err");
        } finally {
          btnAndAddLink.disabled = false;
          btnAndAddLink.textContent = "▶ Quét / Phát ngay";
        }
      });
    }

    const andOAuthMsg = container.querySelector("#andGdOAuthMsg");
    const openExternalOnAndroid = (u) => {
      if (window.AureliaAndroid?.openExternalUrl) {
        window.AureliaAndroid.openExternalUrl(u);
      } else {
        window.open(u, "_blank");
      }
    };

    const btnAndOpenPlayground = container.querySelector("#btnAndGdOpenPlayground");
    if (btnAndOpenPlayground) {
      btnAndOpenPlayground.addEventListener("click", () => {
        openExternalOnAndroid("https://developers.google.com/oauthplayground/#step1&scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.readonly");
        toast("Đã mở trang lấy Token Google (chọn Authorize APIs → Exchange → Copy Access token).", "info");
      });
    }

    const btnAndPasteToken = container.querySelector("#btnAndGdPasteToken");
    if (btnAndPasteToken) {
      btnAndPasteToken.addEventListener("click", () => {
        const clip = window.AureliaAndroid?.readClipboardText ? String(window.AureliaAndroid.readClipboardText() || "").trim() : "";
        const inp = container.querySelector("#andGdAccessToken");
        if (clip && inp) {
          inp.value = clip;
          toast("Đã dán Access Token! Bấm 'Quét Drive API' để quét.", "ok");
        } else {
          toast("Clipboard đang trống.", "info");
        }
      });
    }

    const jsonFileInput = container.querySelector("#andGdJsonFileInput");
    const btnAndPickJson = container.querySelector("#btnAndGdPickJson");
    if (btnAndPickJson && jsonFileInput) {
      btnAndPickJson.addEventListener("click", () => jsonFileInput.click());
      jsonFileInput.addEventListener("change", async () => {
        const f = jsonFileInput.files && jsonFileInput.files[0];
        if (!f) return;
        try {
          const txt = await f.text();
          const res = await window.AureliaAPI.importGDriveJson({ json_text: txt });
          if (andOAuthMsg) andOAuthMsg.innerHTML = "Đã nạp <strong>client_secret.json</strong>! Đang mở trình duyệt Đăng nhập Google...";
          toast("Đã nạp client_secret.json — đang mở trình duyệt đăng nhập Google!", "ok");
          if (res.auth_url) openExternalOnAndroid(res.auth_url);
          startPollingGoogleOAuth(andOAuthMsg);
        } catch (err) {
          if (andOAuthMsg) andOAuthMsg.innerHTML = `<span style="color:#ef6f6c;">${esc(err.message)}</span>`;
          toast(err.message || "File client_secret.json không hợp lệ.", "err");
        }
      });
    }

    const btnAndOneTapLogin = container.querySelector("#btnAndGdOneTapLogin");
    if (btnAndOneTapLogin) {
      btnAndOneTapLogin.addEventListener("click", async () => {
        try {
          const res = await window.AureliaAPI.startGDriveOAuth({});
          if (andOAuthMsg) andOAuthMsg.innerHTML = "Đã mở trình duyệt <strong>Đăng nhập Google</strong>. Sau khi bấm Allow, hãy quay lại HotPlayer!";
          if (res.auth_url) openExternalOnAndroid(res.auth_url);
          startPollingGoogleOAuth(andOAuthMsg);
        } catch (err) {
          if (andOAuthMsg) andOAuthMsg.innerHTML = `<span style="color:#fb923c;">${esc(err.message)}</span>`;
          toast(err.message, "info");
        }
      });
    }

    const btnAndApiScan = container.querySelector("#btnAndGdApiScan");
    if (btnAndApiScan) {
      btnAndApiScan.addEventListener("click", async () => {
        const access_token = (container.querySelector("#andGdAccessToken")?.value || "").trim();
        const folder_id = (container.querySelector("#andGdFolderId")?.value || "root").trim() || "root";
        btnAndApiScan.disabled = true;
        btnAndApiScan.textContent = "Đang quét...";
        try {
          const res = await window.AureliaAPI.scanGDrive({
            access_token,
            folder_id,
            recursive: true,
          });
          toast(`Quét Google Drive API hoàn tất: ${res.added ?? res.scanned ?? 0} file media!`, "ok");
          await onRefresh();
          renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
        } catch (err) {
          toast(err.message || "Lỗi quét Google Drive API.", "err");
        } finally {
          btnAndApiScan.disabled = false;
          btnAndApiScan.textContent = "🔍 Quét Drive API";
        }
      });
    }

    function saveGdrivePath(p) {
      gdriveBrowsePath = p || "";
      try { localStorage.setItem("hotplayer_gdrive_folder", gdriveBrowsePath); } catch {}
      if (gdriveBrowsePath && window.AureliaAPI.updateSettings) {
        window.AureliaAPI.updateSettings({ gdrive_default_folder: gdriveBrowsePath }).catch(() => {});
      }
    }

    function autoScanDriveFolder(dirPath) {
      if (!dirPath) return;
      saveGdrivePath(dirPath);
      if (window.AureliaAPI.scanFolder) {
        window.AureliaAPI.scanFolder(dirPath, gdriveIncludeSub).then(() => {
          onRefresh().catch(() => {});
        }).catch(() => {});
      }
    }

    const chkSub = container.querySelector("#chkGdIncludeSub");
    if (chkSub) {
      chkSub.addEventListener("change", () => {
        gdriveIncludeSub = chkSub.checked;
        try { localStorage.setItem("hotplayer_gdrive_sub", gdriveIncludeSub ? "1" : "0"); } catch {}
      });
    }

    // Bind live Google Drive explorer controls
    const upBtn = container.querySelector("#btnGdBrowseUp");
    if (upBtn && browse.parent_path) {
      upBtn.addEventListener("click", () => {
        saveGdrivePath(browse.parent_path);
        renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
      });
    }
    container.querySelectorAll("[data-gdroot]").forEach((btn) => {
      btn.addEventListener("click", () => {
        saveGdrivePath(btn.dataset.gdroot);
        renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
      });
    });
    container.querySelectorAll("[data-gddir]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextDir = btn.dataset.gddir;
        saveGdrivePath(nextDir);
        autoScanDriveFolder(nextDir);
        renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
      });
    });

    async function streamDriveFileAtIndex(idx) {
      const f = browse.files[idx];
      if (!f) return;
      const audioSiblings = browse.files.filter((x) => x.media_type === f.media_type).map((x) => x.path);
      try {
        const res = await window.AureliaAPI.playLocalCloudFile(f.path, audioSiblings, "gdrive_local");
        if (res.items && res.items.length) {
          onPlayTracks(res.items, res.start_index || 0);
          toast(`Đang stream trực tiếp từ Google Drive: ${f.name}`, "ok");
          onRefresh().catch(() => {});
        }
      } catch (err) {
        toast(err.message, "err");
      }
    }

    container.querySelectorAll("[data-gdfidx]").forEach((row) => {
      row.addEventListener("click", () => streamDriveFileAtIndex(Number(row.dataset.gdfidx)));
    });

    const playDirBtn = container.querySelector("#btnGdPlayDirNow");
    if (playDirBtn && browse.files.length) {
      playDirBtn.addEventListener("click", () => streamDriveFileAtIndex(0));
    }

    const pickFilesDirectBtn = container.querySelector("#btnGdPickFilesDirect");
    if (pickFilesDirectBtn) {
      pickFilesDirectBtn.addEventListener("click", async () => {
        try {
          const initDir = browse.current_path || activeRoots[0] || "G:\\";
          const res = await window.AureliaAPI.pickFiles(initDir, "gdrive_local");
          if (res.items && res.items.length) {
            onPlayTracks(res.items, 0);
            toast(`Đang stream ${res.items.length} file chọn từ Google Drive.`, "ok");
            await onRefresh();
            renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
          }
        } catch (err) {
          toast(err.message, "err");
        }
      });
    }

    const browseCustomBtn = container.querySelector("#btnGdBrowseCustomFolder");
    if (browseCustomBtn) {
      browseCustomBtn.addEventListener("click", async () => {
        try {
          const initDir = gdriveBrowsePath || browse.current_path || activeRoots[0] || "";
          const { folder } = await window.AureliaAPI.pickFolder(initDir);
          if (folder) {
            saveGdrivePath(folder);
            autoScanDriveFolder(folder);
            toast(`Đã lưu & đang quét thư mục Google Drive: ${folder}`, "ok");
            renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
          }
        } catch (err) {
          toast(err.message, "err");
        }
      });
    }

    const scanCurrentDirBtn = container.querySelector("#btnGdScanCurrentDir");
    if (scanCurrentDirBtn && browse.current_path) {
      scanCurrentDirBtn.addEventListener("click", () => {
        const hiddenScan = container.querySelector(`[data-scanlocal="${CSS.escape(browse.current_path)}"]`);
        if (hiddenScan) {
          hiddenScan.click();
        } else {
          // Trigger live scan on current browsed Drive directory
          window.AureliaAPI.startScanJob(browse.current_path, "Google Drive Stream", "gdrive_local")
            .then(() => {
              toast(`Đang quét nhanh (0 MB): ${browse.current_path}`, "info");
              setTimeout(() => onRefresh().then(() => renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings)), 1200);
            })
            .catch((e) => toast(e.message, "err"));
        }
      });
    }

    const setBtn = container.querySelector("#btnGoSettingsGd");
    if (setBtn && onOpenSettings) setBtn.addEventListener("click", onOpenSettings);

    function startPollingGoogleOAuth(statusLine) {
      stopOAuthPoll();
      let ticks = 0;
      oauthPollTimer = setInterval(async () => {
        ticks++;
        if (ticks > 150) {
          stopOAuthPoll();
          return;
        }
        try {
          const st = await window.AureliaAPI.getGDriveOAuthStatus();
          if (st.oauth && st.oauth.status === "success") {
            stopOAuthPoll();
            toast(st.oauth.message || "Đăng nhập Google thành công!", "ok");
            await onRefresh();
            renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
          } else if (st.oauth && st.oauth.status === "error") {
            stopOAuthPoll();
            if (statusLine) statusLine.textContent = st.oauth.message;
            toast(st.oauth.message, "err");
          }
        } catch {}
      }, 1100);
    }

    const oneClickBtn = container.querySelector("#btnGoogleOneClickAuth");
    if (oneClickBtn) {
      oneClickBtn.addEventListener("click", async () => {
        const statusLine = container.querySelector("#gdOAuthStatusLine");
        try {
          const res = await window.AureliaAPI.startGDriveOAuth({});
          statusLine.innerHTML = `Đã mở cửa sổ <strong>Đăng nhập bằng Google</strong> trên trình duyệt. <a href="${esc(res.auth_url)}" target="_blank" style="color:var(--accent);">Mở lại nếu trình duyệt chưa hiện</a>`;
          toast("Đã mở trang Đăng nhập bằng Google trên trình duyệt.", "info");
          startPollingGoogleOAuth(statusLine);
        } catch (err) {
          statusLine.innerHTML = `<span style="color:var(--accent);">${esc(err.message)}</span>`;
          toast(err.message, "info");
        }
      });
    }

    const importJsonBtn = container.querySelector("#btnImportGdJsonView");
    if (importJsonBtn) {
      importJsonBtn.addEventListener("click", async () => {
        const statusLine = container.querySelector("#gdOAuthStatusLine");
        try {
          const res = await window.AureliaAPI.importGDriveJson({ start_oauth: true, open_browser: true });
          if (res.cancelled) return;
          statusLine.innerHTML = `Đã nạp tệp JSON và mở trang <strong>Đăng nhập bằng Google</strong>! <a href="${esc(res.auth_url || "#")}" target="_blank" style="color:var(--accent);">Mở lại</a>`;
          toast("Đã nạp OAuth JSON & gửi yêu cầu Đăng nhập bằng Google!", "ok");
          startPollingGoogleOAuth(statusLine);
        } catch (err) {
          statusLine.innerHTML = `<span style="color:#ef6f6c;">${esc(err.message)}</span>`;
          toast(err.message, "err");
        }
      });
    }

    async function executeCloudApiScan() {
      const folder_id = container.querySelector("#clFolder").value.trim() || "root";
      const folderBrowser = container.querySelector("#gdFolderBrowser");
      const folder_name = folderBrowser.dataset.selectedName || (folder_id === "root" ? "Google Drive" : folder_id);
      const recursive = container.querySelector("#gdRecursive").checked;

      lastScanReport.gdrive = {
        scanning: true,
        title: "Đang quét Google Drive Cloud API...",
        current_folder: `Google Drive / ${folder_name}`,
        current_file: "Đang tải danh sách từ Google...",
      };
      container.querySelector("#cloudReportSlot").innerHTML = renderScanReportBanner(lastScanReport.gdrive);

      try {
        const res = await window.AureliaAPI.scanGDrive({ folder_id, folder_name, recursive });
        lastScanReport.gdrive = {
          scanning: false,
          scanned: res.scanned,
          title: `Quét Google Drive Cloud hoàn tất: ${res.scanned} file media`,
          summary: `Đã duyệt ${res.folders_scanned || 1} thư mục (tổng ${res.total_in_folder || 0} mục).`,
          target: `Google Drive / ${folder_name}`,
          formats: res.formats || {},
          time: nowClock(),
        };
        toast(`Đã quét được ${res.scanned} file media trên Google Drive.`, "ok");
        await onRefresh();
        renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
      } catch (err) {
        lastScanReport.gdrive = {
          scanning: false,
          error: true,
          scanned: 0,
          title: "Quét Google Drive Cloud chưa thành công",
          summary: err.message,
          time: nowClock(),
        };
        container.querySelector("#cloudReportSlot").innerHTML = renderScanReportBanner(lastScanReport.gdrive);
        toast(err.message, "err");
      }
    }

    const smartScanBtn = container.querySelector("#btnSmartScanGDrive");
    if (smartScanBtn) {
      smartScanBtn.addEventListener("click", async () => {
        if (isAuthorized) {
          await executeCloudApiScan();
        } else if (cfg.client_id) {
          try {
            const res = await window.AureliaAPI.startGDriveOAuth({});
            container.querySelector("#gdOAuthStatusLine").innerHTML = `Đã mở trình duyệt cấp quyền Google. <a href="${esc(res.auth_url)}" target="_blank" style="color:var(--accent);">Mở lại</a>`;
            stopOAuthPoll();
            oauthPollTimer = setInterval(async () => {
              const st = await window.AureliaAPI.getGDriveOAuthStatus();
              if (st.oauth?.status === "success") {
                stopOAuthPoll();
                await onRefresh();
                await executeCloudApiScan();
              } else if (st.oauth?.status === "error") {
                stopOAuthPoll();
                toast(st.oauth.message, "err");
              }
            }, 1200);
          } catch (err) {
            toast(err.message, "err");
          }
        } else if (onOpenSettings) {
          toast("Chưa cài đặt Google OAuth Client ID — chuyển sang Cài đặt hệ thống.", "info");
          onOpenSettings();
        }
      });
    }

    const folderBrowser = container.querySelector("#gdFolderBrowser");
    const browseGdBtn = container.querySelector("#btnBrowseGdFolders");
    if (browseGdBtn && folderBrowser) {
      browseGdBtn.addEventListener("click", async () => {
        if (!isAuthorized) {
          toast("Hãy cấp quyền Google Drive trong Cài đặt hệ thống trước.", "info");
          if (onOpenSettings) onOpenSettings();
          return;
        }
        folderBrowser.classList.remove("hidden");
        folderBrowser.innerHTML = `<div class="muted" style="font-size:12px;">Đang tải thư mục...</div>`;
        try {
          const res = await window.AureliaAPI.listGDriveFolders(container.querySelector("#clFolder").value.trim() || "root");
          const folders = res.folders || [];
          folderBrowser.innerHTML = folders.length
            ? folders
                .map(
                  (f) => `<div style="display:flex;justify-content:space-between;padding:4px 6px;"><span style="font-size:12px;">📁 ${esc(f.name)}</span><button class="btn btn-subtle" style="height:24px;padding:0 8px;font-size:11px;" data-pickf="${esc(f.id)}" data-fname="${esc(f.name)}">Chọn</button></div>`
                )
                .join("")
            : `<div class="muted" style="font-size:12px;">Không có thư mục con.</div>`;
          folderBrowser.querySelectorAll("[data-pickf]").forEach((b) => {
            b.addEventListener("click", () => {
              container.querySelector("#clFolder").value = b.dataset.pickf;
              folderBrowser.dataset.selectedName = b.dataset.fname;
              folderBrowser.classList.add("hidden");
            });
          });
        } catch (err) {
          folderBrowser.innerHTML = `<div style="font-size:12px;color:var(--danger);">${esc(err.message)}</div>`;
        }
      });
    }

    const clearBtn = container.querySelector("#btnCloudClear");
    if (clearBtn) {
      clearBtn.addEventListener("click", async () => {
        await window.AureliaAPI.clearCloud("gdrive");
        lastScanReport.gdrive = null;
        toast("Đã xóa danh sách Google Drive.", "info");
        await onRefresh();
        renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
      });
    }

    bindLiveLocalSyncScan(
      container,
      "gdrive",
      "Google Drive Sync",
      "gdrive_local",
      items,
      onPlayTracks,
      onRefresh,
      () => renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings)
    );
  }

  async function renderOneDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings) {
    stopOAuthPoll();
    const cfg = (appState.cloud && appState.cloud.onedrive) || {};
    const detectedDirs = (appState.detected_cloud_dirs && appState.detected_cloud_dirs.onedrive) || [];
    const { items } = await window.AureliaAPI.listMedia({ source: "onedrive" });
    const isAuthorized = Boolean(cfg.has_token || cfg.has_refresh_token);

    container.innerHTML = `
      <div class="panel-grid">
        <div>
          ${renderPrimaryLocalSyncCard(detectedDirs, "OneDrive")}

          <div class="panel-card" style="margin-top:14px;">
            <details ${isAuthorized ? "open" : ""}>
              <summary style="cursor:pointer;font-size:13px;font-weight:600;color:var(--text-primary);display:flex;align-items:center;justify-content:space-between;">
                <span>Tùy chọn nâng cao: OneDrive Cloud API</span>
                <span class="badge ${isAuthorized ? "cloud" : ""}">${isAuthorized ? "Đã cấp quyền" : "Chưa kết nối"}</span>
              </summary>
              <div style="margin-top:12px;">
                <div class="form-group">
                  <label>Thư mục OneDrive (<code>root</code> hoặc <code>/Music</code>)</label>
                  <input class="input-field" id="clFolder" value="${esc(cfg.folder_id || "root")}" />
                </div>
                <label class="switch-label" style="margin-bottom:10px;">
                  <input type="checkbox" id="odRecursive" checked />
                  <span style="font-size:12px;">Quét cả thư mục con (tối đa 3 cấp)</span>
                </label>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <button class="btn btn-primary" id="btnSmartScanOneDrive" style="flex:1;justify-content:center;">Quét Cloud API</button>
                  ${onOpenSettings ? `<button class="btn btn-subtle" id="btnGoSettingsOd">Cài đặt OAuth</button>` : ""}
                  ${isAuthorized || items.length ? `<button class="btn btn-danger" id="btnCloudClear">Xóa danh sách</button>` : ""}
                </div>
              </div>
            </details>
          </div>
        </div>

        <div>
          <div class="section-head">
            <h2>Tệp OneDrive (${items.length})</h2>
            <div style="display:flex;align-items:center;gap:8px;">
              ${items.length ? `<button class="btn btn-primary" id="btnPlayAllCloud" style="height:32px;font-size:12px;">Phát tất cả</button>` : ""}
              <span class="badge cloud">ONEDRIVE</span>
            </div>
          </div>
          <div id="cloudReportSlot">${renderScanReportBanner(lastScanReport.onedrive)}</div>
          ${renderCloudTracksTable(items, "OneDrive")}
        </div>
      </div>
    `;

    const setBtn = container.querySelector("#btnGoSettingsOd");
    if (setBtn && onOpenSettings) setBtn.addEventListener("click", onOpenSettings);

    container.querySelector("#btnSmartScanOneDrive").addEventListener("click", async () => {
      if (!isAuthorized) {
        if (cfg.client_id) {
          const res = await window.AureliaAPI.startOneDriveOAuth({});
          toast("Đã mở trình duyệt cấp quyền OneDrive.", "info");
          stopOAuthPoll();
          oauthPollTimer = setInterval(async () => {
            const st = await window.AureliaAPI.getOneDriveOAuthStatus();
            if (st.oauth?.status === "success") {
              stopOAuthPoll();
              await onRefresh();
              renderOneDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
            }
          }, 1200);
          return;
        }
        toast("Chưa cài đặt OneDrive OAuth — chuyển sang Cài đặt hệ thống.", "info");
        if (onOpenSettings) onOpenSettings();
        return;
      }
      const folder_id = container.querySelector("#clFolder").value.trim() || "root";
      const recursive = container.querySelector("#odRecursive").checked;
      lastScanReport.onedrive = { scanning: true, title: "Đang quét OneDrive Cloud API...", current_folder: folder_id };
      container.querySelector("#cloudReportSlot").innerHTML = renderScanReportBanner(lastScanReport.onedrive);
      try {
        const res = await window.AureliaAPI.scanOneDrive({ folder_id, recursive });
        lastScanReport.onedrive = {
          scanning: false,
          scanned: res.scanned,
          title: `Quét OneDrive Cloud hoàn tất: ${res.scanned} file media`,
          summary: `Đã duyệt ${res.folders_scanned || 1} thư mục.`,
          target: `OneDrive / ${folder_id}`,
          formats: res.formats || {},
          time: nowClock(),
        };
        await onRefresh();
        renderOneDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
      } catch (err) {
        toast(err.message, "err");
      }
    });

    const clearBtn = container.querySelector("#btnCloudClear");
    if (clearBtn) {
      clearBtn.addEventListener("click", async () => {
        await window.AureliaAPI.clearCloud("onedrive");
        lastScanReport.onedrive = null;
        toast("Đã xóa danh sách OneDrive.", "info");
        await onRefresh();
        renderOneDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
      });
    }

    bindLiveLocalSyncScan(
      container,
      "onedrive",
      "OneDrive Sync",
      "onedrive_local",
      items,
      onPlayTracks,
      onRefresh,
      () => renderOneDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings)
    );
  }

  async function renderAndroidCloudView(container, provider, appState, onPlayTracks, onRefresh) {
    stopOAuthPoll();
    stopScanPoll();
    const isGDrive = provider === "gdrive";
    const label = isGDrive ? "Google Drive" : "OneDrive";
    const cfg = (appState.cloud && appState.cloud[provider]) || {};
    const isAuthorized = Boolean(cfg.has_token || cfg.has_refresh_token || cfg.connected);
    const { items } = await window.AureliaAPI.listMedia({ source: provider });

    const GOOGLE_G_SVG = `<svg width="16" height="16" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/></svg>`;

    const listHtml = items.length
      ? items
          .map(
            (t, idx) => `
          <div class="queue-item" data-acidx="${idx}" style="padding:10px;background:var(--bg-surface);border:1px solid var(--border-subtle);margin-bottom:6px;border-radius:10px;">
            <span class="queue-idx">${t.media_type === "video" ? "🎬" : String(idx + 1).padStart(2, "0")}</span>
            <div class="queue-info">
              <div class="queue-name">${esc(t.title)}</div>
              <div class="queue-artist">${esc(t.format)}${t.album ? " · " + esc(t.album) : ""}${t.file_size ? " · " + fmtBytes(t.file_size) : ""}</div>
            </div>
            ${
              t.media_type === "video"
                ? `<span class="badge video" style="flex-shrink:0;">▶ PHÁT</span>`
                : `<button class="btn btn-subtle" data-acaddq="${idx}" style="height:28px;padding:0 9px;font-size:11px;flex-shrink:0;">+ Hàng đợi</button>`
            }
          </div>`
          )
          .join("")
      : `<div class="empty-box" style="padding:18px 14px;">
          <h3>Chưa có file ${label} nào</h3>
          <p style="font-size:12.5px;">${
            isGDrive
              ? "Dán <strong>Link Thư mục</strong> hoặc <strong>Link File</strong> Google Drive ở khung cam phía trên rồi bấm <strong>▶ Quét / Phát ngay</strong> — phát siêu tốc HTTP 206 Range 8 MiB!"
              : `Bấm nút <strong>Chọn nhạc / video từ ${label}</strong> ở trên để chọn file phát trực tiếp.`
          }</p>
        </div>`;

    const gdriveTopHtml = isGDrive
      ? `
      <div class="panel-card" style="margin-bottom:12px;padding:14px;border-color:rgba(234,88,12,0.55);background:linear-gradient(135deg,rgba(234,88,12,0.12),rgba(15,23,42,0.45));">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:7px;">
            ${GOOGLE_G_SVG}
            <strong style="font-size:14.5px;">Stream Google Drive Siêu Tốc (HTTP 206 Range)</strong>
          </div>
          <span class="badge hires" style="color:#fb923c;border-color:rgba(251,146,60,0.45);">8 MiB · LibVLC + ExoPlayer HW</span>
        </div>

        <div style="padding:10px 11px;border-radius:10px;background:rgba(15,23,42,0.55);border:1px solid rgba(82,209,155,0.34);margin-bottom:10px;">
          <div style="font-size:12.5px;font-weight:700;color:#4ade80;margin-bottom:4px;">★ CÁCH 1 — TIỆN NHẤT (Không cần Token · Quét cả thư mục!)</div>
          <p class="muted" style="font-size:11.8px;margin:0 0 8px;line-height:1.45;">
            Trong app Google Drive, bật <em>"Bất kỳ ai có đường liên kết"</em> → chọn <strong>Sao chép đường liên kết</strong> (cả <strong>Thư mục</strong> hoặc <strong>File lẻ</strong>) → bấm <strong>📋 Dán</strong> rồi bấm <strong>▶ Quét / Phát ngay</strong>:
          </p>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <div style="display:flex;gap:6px;">
              <input class="input-field" id="andGdLink" placeholder="https://drive.google.com/drive/folders/... hoặc /file/d/..." style="flex:1;height:40px;font-size:12.5px;" />
              <button class="btn btn-subtle" id="btnAndGdPasteLink" style="height:40px;padding:0 12px;font-size:12px;flex-shrink:0;">📋 Dán</button>
            </div>
            <button class="btn btn-primary" id="btnAndroidAddGdLink" style="width:100%;justify-content:center;height:40px;font-size:13px;font-weight:650;">
              ▶ Quét Thư Mục / Phát Ngay (HTTP 206 Range 8 MiB)
            </button>
            <div id="andGdLinkStatus" class="muted" style="font-size:11.8px;min-height:14px;"></div>
          </div>
        </div>

        <details ${isAuthorized ? "open" : ""} style="margin-bottom:8px;">
          <summary style="cursor:pointer;font-size:12.5px;font-weight:600;color:var(--accent);padding:4px 0;">
            🔐 CÁCH 2 — Thư mục riêng tư (Đăng nhập Google 1 chạm / Token 30s) ${isAuthorized ? "· ✓ Đã nối" : ""}
          </summary>
          <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">
            <div style="padding:9px 10px;border-radius:9px;background:var(--bg-canvas);border:1px solid var(--border-subtle);">
              <div style="font-size:12px;margin-bottom:6px;">
                ${isAuthorized ? `✓ Đang kết nối: <strong style="color:#4ade80;">${esc(cfg.account_email || cfg.account_label || "Google Drive API")}</strong>` : "Kết nối Google Drive API (tự làm mới Token):"}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <input type="file" id="andGdJsonFileInput" accept=".json,application/json,*/*" style="display:none;" />
                <button class="btn btn-subtle" id="btnAndGdPickJson" style="height:34px;padding:0 10px;font-size:11.5px;">📄 Chọn client_secret.json</button>
                <button class="btn btn-subtle" id="btnAndGdPasteJson" style="height:34px;padding:0 10px;font-size:11.5px;">📋 Dán JSON</button>
                <button class="btn btn-primary" id="btnAndGdOneTapLogin" style="height:34px;padding:0 12px;font-size:11.5px;">${GOOGLE_G_SVG} <span>Đăng nhập Google</span></button>
                <button class="btn btn-subtle" id="btnAndGdOpenPlayground" style="height:34px;padding:0 10px;font-size:11.5px;">⚡ Lấy Token 30s</button>
              </div>
              <div id="andGdOAuthMsg" class="muted" style="font-size:11.5px;margin-top:5px;"></div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <input class="input-field" id="andGdAccessToken" placeholder="Access Token (ya29....)" style="flex:1;min-width:150px;height:36px;font-size:12px;" />
              <button class="btn btn-subtle" id="btnAndGdPasteToken" style="height:36px;padding:0 10px;font-size:11.5px;">📋 Dán</button>
            </div>
            <div style="display:flex;gap:6px;">
              <input class="input-field" id="andGdFolderId" placeholder="Folder ID (mặc định: root)" value="${esc(cfg.folder_id || "root")}" style="flex:1;height:36px;font-size:12px;" />
              <button class="btn btn-primary" id="btnAndGdApiScan" style="height:36px;padding:0 14px;font-size:12px;">🔍 Quét API</button>
            </div>
          </div>
        </details>

        <details>
          <summary style="cursor:pointer;font-size:11.5px;color:var(--text-muted);padding:2px 0;">
            📁 Tùy chọn phụ: Chọn tệp qua Android SAF (lưu ý: app Drive sẽ tải 100% file trước khi phát)
          </summary>
          <div style="margin-top:8px;">
            <button class="btn btn-subtle" id="btnAndroidPickCloud" style="width:100%;justify-content:center;height:36px;font-size:12px;">
              ☁ Chọn nhạc / video từ Google Drive (SAF)
            </button>
          </div>
        </details>
      </div>`
      : `
      <div class="panel-card" style="margin-bottom:12px;border-color:rgba(82,209,155,0.34);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
          <h3 style="margin:0;font-size:15px;">☁ Phát trực tiếp ${label} trên Android</h3>
          <span class="badge hires" style="color:var(--success);border-color:rgba(82,209,155,0.4);">KHÔNG CẦN OAUTH</span>
        </div>
        <button class="btn btn-primary" id="btnAndroidPickCloud" style="width:100%;justify-content:center;height:40px;font-size:13px;">
          ☁ Chọn nhạc / video từ ${label} (Android)
        </button>
      </div>`;

    container.innerHTML = `
      ${gdriveTopHtml}
      <div class="section-head" style="margin-bottom:8px;">
        <h2 style="font-size:14.5px;">Danh sách ${label} (${items.length})</h2>
        <div style="display:flex;gap:6px;">
          ${items.length ? `<button class="btn btn-primary" id="btnAndPlayAllCloud" style="height:30px;font-size:11.5px;padding:0 12px;">▶ Phát tất cả</button>` : ""}
          ${items.length ? `<button class="btn btn-danger" id="btnAndClearCloud" style="height:30px;font-size:11.5px;padding:0 10px;">Xóa</button>` : ""}
        </div>
      </div>
      <div>${listHtml}</div>
    `;

    // Auto-fill Google Drive link from clipboard if user just copied one!
    const linkInput = container.querySelector("#andGdLink");
    const linkStatus = container.querySelector("#andGdLinkStatus");
    if (linkInput && window.AureliaAndroid?.readClipboardText) {
      try {
        const clip = String(window.AureliaAndroid.readClipboardText() || "").trim();
        if (clip.includes("drive.google.com/")) {
          linkInput.value = clip;
          if (linkStatus) linkStatus.innerHTML = `<span style="color:#4ade80;">✓ Đã tự động phát hiện link Google Drive từ Clipboard! Bấm nút cam phía trên để quét/phát ngay.</span>`;
        }
      } catch {}
    }

    const pasteLinkBtn = container.querySelector("#btnAndGdPasteLink");
    if (pasteLinkBtn && linkInput) {
      pasteLinkBtn.addEventListener("click", () => {
        const clip = window.AureliaAndroid?.readClipboardText ? String(window.AureliaAndroid.readClipboardText() || "").trim() : "";
        if (clip) {
          linkInput.value = clip;
          toast("Đã dán link từ Clipboard!", "ok");
        } else {
          toast("Clipboard đang trống — hãy bấm 'Sao chép đường liên kết' trong app Google Drive trước.", "info");
        }
      });
    }

    const pickBtn = container.querySelector("#btnAndroidPickCloud");
    if (pickBtn) {
      pickBtn.addEventListener("click", async () => {
        try {
          toast(`Mở trình chọn tệp Android — chọn ☰ → ${label}`, "info");
          const res = await window.AureliaAPI.pickFiles("", provider);
          if (res.items && res.items.length) {
            toast(`Đã thêm ${res.items.length} file từ ${label}!`, "ok");
            await onRefresh();
            onPlayTracks(res.items, 0);
            renderAndroidCloudView(container, provider, appState, onPlayTracks, onRefresh);
          }
        } catch (err) {
          toast(err.message || "Không thể mở trình chọn tệp.", "err");
        }
      });
    }

    const addLinkBtn = container.querySelector("#btnAndroidAddGdLink");
    if (addLinkBtn) {
      addLinkBtn.addEventListener("click", async () => {
        const url = (container.querySelector("#andGdLink")?.value || "").trim();
        if (!url) {
          toast("Hãy dán link thư mục hoặc link file Google Drive.", "err");
          return;
        }
        addLinkBtn.disabled = true;
        addLinkBtn.textContent = "⏳ Đang quét Google Drive...";
        if (linkStatus) linkStatus.textContent = "Đang kết nối Google Drive để đọc danh sách file...";
        try {
          const res = await window.AureliaAPI.addGDriveLink({ url, title: "", format: "" });
          if (res.is_folder) {
            toast(`✓ Đã quét xong ${res.added} file từ thư mục Google Drive!`, "ok");
            await onRefresh();
            renderAndroidCloudView(container, provider, appState, onPlayTracks, onRefresh);
          } else {
            toast("✓ Đã thêm link Google Drive — đang phát Range 206!", "ok");
            await onRefresh();
            if (res.item) onPlayTracks([res.item], 0);
            renderAndroidCloudView(container, provider, appState, onPlayTracks, onRefresh);
          }
        } catch (err) {
          const msg = err.message || "Không thể đọc link Google Drive.";
          if (linkStatus) linkStatus.innerHTML = `<span style="color:#f87171;">❌ ${esc(msg)}</span>`;
          toast(msg, "err");
        } finally {
          addLinkBtn.disabled = false;
          addLinkBtn.textContent = "▶ Quét Thư Mục / Phát Ngay (HTTP 206 Range 8 MiB)";
        }
      });
    }

    // Android Cách 2: 1-Tap OAuth & Quick Token handlers
    const andOAuthMsg = container.querySelector("#andGdOAuthMsg");
    const openExt = (u) => {
      if (window.AureliaAndroid?.openExternalUrl) window.AureliaAndroid.openExternalUrl(u);
      else window.open(u, "_blank");
    };
    const startAndOAuthPoll = () => {
      stopOAuthPoll();
      let ticks = 0;
      oauthPollTimer = setInterval(async () => {
        if (++ticks > 150) { stopOAuthPoll(); return; }
        try {
          const st = await window.AureliaAPI.getGDriveOAuthStatus();
          if (st.oauth?.status === "success") {
            stopOAuthPoll();
            toast(st.oauth.message || "Đăng nhập Google thành công!", "ok");
            await onRefresh();
            renderAndroidCloudView(container, provider, appState, onPlayTracks, onRefresh);
          } else if (st.oauth?.status === "error") {
            stopOAuthPoll();
            if (andOAuthMsg) andOAuthMsg.innerHTML = `<span style="color:#f87171;">${esc(st.oauth.message)}</span>`;
            toast(st.oauth.message, "err");
          }
        } catch {}
      }, 1200);
    };

    const btnOpenPg = container.querySelector("#btnAndGdOpenPlayground");
    if (btnOpenPg) {
      btnOpenPg.addEventListener("click", () => {
        openExt("https://developers.google.com/oauthplayground/#step1&scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.readonly");
        toast("Chọn Authorize APIs → Exchange → Copy Access token rồi quay lại bấm 📋 Dán.", "info");
      });
    }
    const btnPasteTok = container.querySelector("#btnAndGdPasteToken");
    if (btnPasteTok) {
      btnPasteTok.addEventListener("click", () => {
        const clip = window.AureliaAndroid?.readClipboardText ? String(window.AureliaAndroid.readClipboardText() || "").trim() : "";
        const inp = container.querySelector("#andGdAccessToken");
        if (clip && inp) { inp.value = clip; toast("Đã dán Access Token!", "ok"); }
        else toast("Clipboard đang trống.", "info");
      });
    }
    const jsonInp = container.querySelector("#andGdJsonFileInput");
    const btnPickJson = container.querySelector("#btnAndGdPickJson");
    if (btnPickJson && jsonInp) {
      btnPickJson.addEventListener("click", () => jsonInp.click());
      jsonInp.addEventListener("change", async () => {
        const f = jsonInp.files && jsonInp.files[0];
        if (!f) return;
        try {
          const res = await window.AureliaAPI.importGDriveJson({ json_text: await f.text() });
          if (andOAuthMsg) andOAuthMsg.innerHTML = "Đã nạp JSON — đang mở trình duyệt đăng nhập Google...";
          if (res.auth_url) openExt(res.auth_url);
          startAndOAuthPoll();
        } catch (err) {
          toast(err.message || "File client_secret.json không hợp lệ.", "err");
        }
      });
    }
    const btnPasteJson = container.querySelector("#btnAndGdPasteJson");
    if (btnPasteJson) {
      btnPasteJson.addEventListener("click", async () => {
        const clip = window.AureliaAndroid?.readClipboardText ? String(window.AureliaAndroid.readClipboardText() || "").trim() : "";
        if (!clip || (!clip.includes("client_id") && !clip.includes("apps.googleusercontent.com"))) {
          toast("Hãy sao chép nội dung file client_secret.json trước khi bấm 📋 Dán JSON.", "info");
          return;
        }
        try {
          const payload = clip.startsWith("{") ? { json_text: clip } : { client_id: clip };
          const res = await window.AureliaAPI.importGDriveJson(payload);
          if (andOAuthMsg) andOAuthMsg.innerHTML = "Đã nạp Client ID từ Clipboard — đang mở trình duyệt đăng nhập Google...";
          if (res.auth_url) openExt(res.auth_url);
          startAndOAuthPoll();
        } catch (err) {
          toast(err.message || "Nội dung JSON / Client ID không hợp lệ.", "err");
        }
      });
    }
    const btnOneTap = container.querySelector("#btnAndGdOneTapLogin");
    if (btnOneTap) {
      btnOneTap.addEventListener("click", async () => {
        try {
          const res = await window.AureliaAPI.startGDriveOAuth({});
          if (andOAuthMsg) andOAuthMsg.innerHTML = "Đã mở trình duyệt Đăng nhập Google — sau khi bấm Allow hãy quay lại HotPlayer!";
          if (res.auth_url) openExt(res.auth_url);
          startAndOAuthPoll();
        } catch (err) {
          if (andOAuthMsg) andOAuthMsg.innerHTML = `<span style="color:#fb923c;">${esc(err.message)}</span>`;
          toast(err.message, "info");
        }
      });
    }
    const btnApiScan = container.querySelector("#btnAndGdApiScan");
    if (btnApiScan) {
      btnApiScan.addEventListener("click", async () => {
        const access_token = (container.querySelector("#andGdAccessToken")?.value || "").trim();
        const folder_id = (container.querySelector("#andGdFolderId")?.value || "root").trim() || "root";
        btnApiScan.disabled = true;
        btnApiScan.textContent = "Đang quét...";
        try {
          const res = await window.AureliaAPI.scanGDrive({ access_token, folder_id, recursive: true });
          toast(`✓ Quét Google Drive API xong: ${res.added ?? res.scanned ?? 0} file!`, "ok");
          await onRefresh();
          renderAndroidCloudView(container, provider, appState, onPlayTracks, onRefresh);
        } catch (err) {
          toast(err.message || "Lỗi quét Google Drive API.", "err");
        } finally {
          btnApiScan.disabled = false;
          btnApiScan.textContent = "🔍 Quét API";
        }
      });
    }

    const playAll = container.querySelector("#btnAndPlayAllCloud");
    if (playAll && items.length) {
      playAll.addEventListener("click", () => onPlayTracks(items, 0));
    }
    const clearBtn = container.querySelector("#btnAndClearCloud");
    if (clearBtn) {
      clearBtn.addEventListener("click", async () => {
        await window.AureliaAPI.clearCloud(provider);
        toast(`Đã xóa danh sách ${label}.`, "info");
        await onRefresh();
        renderAndroidCloudView(container, provider, appState, onPlayTracks, onRefresh);
      });
    }
    container.querySelectorAll("[data-acaddq]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const tr = items[Number(btn.dataset.acaddq)];
        if (tr) {
          window.AureliaAudio.addToQueue(tr, false);
          toast(`Đã thêm "${tr.title}" vào Hàng đợi.`, "ok");
        }
      });
    });
    container.querySelectorAll("[data-acidx]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        onPlayTracks(items, Number(row.dataset.acidx));
      });
    });
  }

  async function renderCloudView(container, provider, appState, onPlayTracks, onRefresh, onOpenSettings) {
    if (window.AureliaAndroid) {
      return renderAndroidCloudView(container, provider, appState, onPlayTracks, onRefresh);
    }
    if (provider === "gdrive") {
      return renderGoogleDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
    }
    return renderOneDriveView(container, appState, onPlayTracks, onRefresh, onOpenSettings);
  }

  return { renderYouTube, renderCloudView };
})();
