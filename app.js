(() => {
  const isLocalHost = ["127.0.0.1", "localhost"].includes(window.location.hostname);
  const LIVE_POLL_MS = 20000;
  let chartInstance = null;
  let currentStats = null;
  let activeLiveBase = isLocalHost ? "" : null;
  let refreshInFlight = false;

  async function resolveLiveBase() {
    if (isLocalHost) return "";
    const params = new URLSearchParams(window.location.search);
    const paramUrl = params.get("live");
    if (paramUrl) {
      const cleaned = paramUrl.replace(/\/+$/, "");
      localStorage.setItem("ig_live_api_url", cleaned);
      return cleaned;
    }
    try {
      const epResp = await fetch(`./data/live_endpoint.json?t=${Date.now()}`, { cache: "no-store" });
      if (epResp.ok) {
        const ep = await epResp.json();
        if (ep.live_api_url) {
          return String(ep.live_api_url).replace(/\/+$/, "");
        }
      }
    } catch (_) {
      // Fallback gracefully to localStorage or static snapshot
    }
    return localStorage.getItem("ig_live_api_url") || null;
  }

  async function fetchStats(force = false) {
    if (activeLiveBase !== null) {
      const suffix = force ? "/api/live?force=true" : "/api/live";
      try {
        const resp = await fetch(`${activeLiveBase}${suffix}`, { cache: "no-store" });
        if (resp.ok) {
          return { data: await resp.json(), isLive: true };
        }
      } catch (_) {
        // Tunnel might be offline; fall back to static stats.json
      }
    }
    const resp = await fetch(`./data/stats.json?t=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`Failed loading stats (${resp.status})`);
    return { data: await resp.json(), isLive: false };
  }

  function formatIst(iso) {
    if (!iso) return "-";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
      timeZone: "Asia/Kolkata",
    });
  }

  function statusBadge(status) {
    if (status === "PUBLISHED") return '<span class="pill ok">Posted</span>';
    if (status === "PREPARED") return '<span class="pill warn">Queued</span>';
    if (status === "FAILED") return '<span class="pill bad">Failed</span>';
    return `<span class="pill off">${status}</span>`;
  }

  function renderKPIs(stats) {
    const s = stats.summary || {};
    const totalReach = (stats.timetable || []).reduce((acc, r) => acc + (r.reach_count || 0), 0)
      || (stats.accounts || []).reduce((acc, a) => acc + (a.reach_28d || 0), 0);
    const totalComments = (stats.timetable || []).reduce((acc, r) => acc + (r.comments_count || 0), 0);
    const cards = [
      { label: "Followers", val: (s.total_followers || 0).toLocaleString() },
      { label: "Total Reel Views", val: (s.total_views || 0).toLocaleString() },
      { label: "Total Reach", val: totalReach.toLocaleString() },
      { label: "Likes", val: (s.total_likes || 0).toLocaleString() },
      { label: "Comments", val: totalComments.toLocaleString() },
      { label: "Shares", val: (s.total_shares || 0).toLocaleString() },
      { label: "Saves", val: (s.total_saves || 0).toLocaleString() },
      { label: "Posted / Queued", val: `${s.total_published || 0} / ${s.total_prepared || 0}` },
      { label: "Duplicates Blocked", val: (s.duplicates_skipped || 0).toLocaleString() },
    ];
    document.getElementById("kpi-grid").innerHTML = cards
      .map((c) => `<div class="kpi"><div class="label">${c.label}</div><div class="val">${c.val}</div></div>`)
      .join("");
  }

  function populateAccountFilter(accounts) {
    const sel = document.getElementById("tt-account-filter");
    const prev = sel.value;
    sel.innerHTML = '<option value="all">All Pages</option>' + accounts
      .map((a) => `<option value="${a.key}">#${a.page_no} ${a.display_name}</option>`)
      .join("");
    if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  function renderTimetable(stats) {
    const acctFilter = document.getElementById("tt-account-filter").value;
    const statusFilter = document.getElementById("tt-status-filter").value;
    const rows = (stats.timetable || []).filter((r) => {
      if (acctFilter !== "all" && r.account_key !== acctFilter) return false;
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      return true;
    });

    const body = document.getElementById("timetable-body");
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="12" class="muted">No reels matching filter yet.</td></tr>';
      return;
    }

    body.innerHTML = rows
      .map((r) => {
        const linkCell = r.ig_permalink
          ? `<a class="btn primary sm" href="${r.ig_permalink}" target="_blank" rel="noopener">Watch Reel ↗</a>`
          : '<span class="muted">Pending</span>';
        return `<tr>
          <td data-label="Page">#${r.page_no} <strong>${r.display_name}</strong><br><span class="muted">${r.handle}</span></td>
          <td data-label="IST Time">${formatIst(r.scheduled_for_ist)}</td>
          <td data-label="Seq">#${r.seq_no || "-"}</td>
          <td data-label="Status">${statusBadge(r.status)}</td>
          <td data-label="Hook" class="hook-cell"><strong>${r.hook_text || "-"}</strong><br><span class="muted">${r.source_file_name || r.drive_file_id || ""}</span></td>
          <td data-label="Reel Link">${linkCell}</td>
          <td data-label="Views"><strong>${(r.views_count || 0).toLocaleString()}</strong></td>
          <td data-label="Reach">${(r.reach_count || 0).toLocaleString()}</td>
          <td data-label="Likes">${(r.likes_count || 0).toLocaleString()}</td>
          <td data-label="Shares">${(r.shares_count || 0).toLocaleString()}</td>
          <td data-label="Saves">${(r.saved_count || 0).toLocaleString()}</td>
          <td data-label="Avg Watch">${r.avg_watch_sec || 0}s</td>
        </tr>`;
      })
      .join("");
  }

  function renderStories(stats) {
    const grid = document.getElementById("story-grid");
    const items = stats.story_plan || [];
    if (!items.length) {
      grid.innerHTML = '<p class="muted">Enable an account to see daily Story tasks.</p>';
      return;
    }
    grid.innerHTML = items
      .map((s, idx) => {
        const linkBtn = s.reel_url
          ? `<a class="btn sm primary" href="${s.reel_url}" target="_blank" rel="noopener">Open Latest Reel ↗</a>`
          : "";
        return `<div class="story-card">
          <div class="story-head">
            <strong>${s.display_name} · ${s.story_time_ist} IST</strong>
            <span class="pill ok">${s.action_type}</span>
          </div>
          <span class="muted">After ${s.reel_slot_ist} IST Reel: share Reel to Story &amp; paste sticker/poll:</span>
          <div class="story-text">${s.suggested_sticker_text}</div>
          <div class="actions">
            <button class="btn sm copy-story" data-idx="${idx}">Copy Sticker Text</button>
            ${linkBtn}
          </div>
        </div>`;
      })
      .join("");

    grid.querySelectorAll(".copy-story").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = items[Number(btn.dataset.idx)];
        if (item && navigator.clipboard) {
          navigator.clipboard.writeText(item.suggested_sticker_text);
          btn.textContent = "Copied!";
          setTimeout(() => { btn.textContent = "Copy Sticker Text"; }, 1500);
        }
      });
    });
  }

  function renderAccounts(accounts, phaseFilter) {
    const filtered =
      phaseFilter === "all" ? accounts : accounts.filter((a) => String(a.phase) === phaseFilter);
    const body = document.getElementById("accounts-body");
    body.innerHTML = filtered
      .map((a) => {
        const statusPill = a.connected
          ? (a.enabled ? '<span class="pill ok">Live &amp; Active</span>' : '<span class="pill warn">Connected (Paused)</span>')
          : (a.enabled ? '<span class="pill warn">Needs OAuth</span>' : '<span class="pill off">Phase 2 Paused</span>');
        const pct = Math.min(100, Math.round((a.followers_count / 50000) * 100));
        return `<tr>
          <td data-label="Page #">#${a.page_no}</td>
          <td data-label="Page"><strong>${a.display_name}</strong><br><span class="muted">${a.handle} · ${a.category}</span></td>
          <td data-label="Status">${statusPill}</td>
          <td data-label="Followers">${a.followers_count.toLocaleString()} / 50K<div class="progress"><span style="width:${pct}%"></span></div></td>
          <td data-label="Total Views">${(a.total_views || 0).toLocaleString()}</td>
          <td data-label="Posted">${a.published_count}</td>
          <td data-label="Queued">${a.prepared_count}</td>
          <td data-label="Drive Left">${a.discovered_videos_left}</td>
          <td data-label="Dups Blocked">${a.duplicates_skipped || 0}</td>
          <td data-label="IST Slots">${(a.schedule_ist || []).join(", ")}</td>
        </tr>`;
      })
      .join("");
  }

  function renderChart(accounts) {
    if (typeof window.Chart === "undefined") return;
    const ctx = document.getElementById("followersChart");
    if (chartInstance) chartInstance.destroy();
    const active = accounts.filter((a) => a.connected || a.enabled || a.total_views > 0);
    const list = active.length ? active : accounts;
    chartInstance = new window.Chart(ctx, {
      type: "bar",
      data: {
        labels: list.map((a) => `#${a.page_no} ${a.display_name}`),
        datasets: [
          {
            label: "Total Reel Views",
            data: list.map((a) => a.total_views || 0),
            backgroundColor: "#38bdf8",
            borderRadius: 6,
          },
          {
            label: "Followers",
            data: list.map((a) => a.followers_count || 0),
            backgroundColor: "#22c55e",
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        animation: false,
        scales: {
          y: { beginAtZero: true, grid: { color: "#1f2937" }, ticks: { color: "#9ca3af" } },
          x: { grid: { display: false }, ticks: { color: "#9ca3af" } },
        },
      },
    });
  }

  async function runLocalAction(path) {
    const logEl = document.getElementById("action-log");
    logEl.classList.remove("hidden");
    logEl.textContent = `Running POST ${path} ...`;
    const resp = await fetch(path, { method: "POST" });
    const data = await resp.json();
    logEl.textContent = JSON.stringify(data, null, 2);
    await refreshAll(true);
  }

  async function refreshAll(force = false) {
    if (refreshInFlight) return;
    refreshInFlight = true;
    const btn = document.getElementById("btn-live-refresh");
    if (force && btn) btn.textContent = "Syncing...";
    try {
      if (activeLiveBase === null && !isLocalHost) {
        activeLiveBase = await resolveLiveBase();
      }
      const { data, isLive } = await fetchStats(force);
      currentStats = data;
      const badge = document.getElementById("mode-badge");
      if (isLive) {
        badge.classList.add("live");
        badge.textContent = "LIVE (20s Meta Direct)";
      } else {
        const ageMin = data.generated_at_ist
          ? (Date.now() - new Date(data.generated_at_ist).getTime()) / 60000
          : 999;
        if (ageMin <= 5) {
          badge.classList.add("live");
          badge.textContent = "LIVE Auto-Sync (20s)";
        } else {
          badge.classList.remove("live");
          badge.textContent = "Snapshot Mode (Laptop Offline)";
        }
      }
      document.getElementById("meta-stamp").textContent =
        `Synced: ${formatIst(data.generated_at_ist)} IST`;
      renderKPIs(data);
      populateAccountFilter(data.accounts);
      renderTimetable(data);
      renderStories(data);
      renderAccounts(data.accounts, document.getElementById("phase-filter").value);
      renderChart(data.accounts);
    } finally {
      refreshInFlight = false;
      if (btn) btn.textContent = "⚡ Refresh Live Now";
    }
  }

  if (isLocalHost) {
    document.getElementById("local-actions").classList.remove("hidden");
    document.getElementById("btn-prep").addEventListener("click", () => runLocalAction("/api/prep"));
    document.getElementById("btn-dry-pub").addEventListener("click", () => runLocalAction("/api/publish?dry_run=true"));
    document.getElementById("btn-insights").addEventListener("click", () => runLocalAction("/api/insights"));
  }

  document.getElementById("btn-live-refresh").addEventListener("click", () => {
    refreshAll(true).catch((err) => {
      document.getElementById("meta-stamp").textContent = `Error: ${err.message}`;
    });
  });

  document.getElementById("phase-filter").addEventListener("change", (e) => {
    if (currentStats) renderAccounts(currentStats.accounts, e.target.value);
  });
  document.getElementById("tt-account-filter").addEventListener("change", () => {
    if (currentStats) renderTimetable(currentStats);
  });
  document.getElementById("tt-status-filter").addEventListener("change", () => {
    if (currentStats) renderTimetable(currentStats);
  });

  refreshAll(false).catch((err) => {
    document.getElementById("meta-stamp").textContent = `Error: ${err.message}`;
  });

  setInterval(() => {
    if (!document.hidden) {
      refreshAll(false).catch(() => {});
    }
  }, LIVE_POLL_MS);
})();
