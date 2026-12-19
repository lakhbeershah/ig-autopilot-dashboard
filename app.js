(() => {
  const isLocalHost = ["127.0.0.1", "localhost"].includes(window.location.hostname);
  const isStaticPagesHost = window.location.hostname.endsWith(".github.io");
  const LIVE_POLL_MS = 20000;
  const PIN_STORAGE_KEY = "ig_autopilot_admin_pin";

  let chartInstance = null;
  let currentStats = null;
  let activeLiveBase = isLocalHost ? "" : (!isStaticPagesHost ? "" : null);
  let refreshInFlight = false;
  let adminUnlocked = isLocalHost;

  function esc(val) {
    return String(val ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  }

  function getSavedPin() {
    return sessionStorage.getItem(PIN_STORAGE_KEY) || "";
  }

  function adminHeaders(extra = {}) {
    const headers = { ...extra };
    const pin = getSavedPin();
    if (pin) headers["X-Admin-Passcode"] = pin;
    return headers;
  }

  function logOutput(title, obj) {
    const logEl = document.getElementById("action-log");
    logEl.classList.remove("hidden");
    logEl.textContent = typeof obj === "string"
      ? `${title}\n${obj}`
      : `${title}\n${JSON.stringify(obj, null, 2)}`;
  }

  function showTopBanner(msg, tone = "info") {
    const el = document.getElementById("top-toast");
    if (!el) return;
    el.classList.remove("hidden", "ok", "bad");
    if (tone === "ok" || tone === "bad") el.classList.add(tone);
    el.textContent = msg;
  }

  async function resolveLiveBase() {
    if (isLocalHost || !isStaticPagesHost) return "";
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
        // Backend offline; fall back to static snapshot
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
    return `<span class="pill off">${esc(status)}</span>`;
  }

  function updateCloudDrawerUI(stats) {
    const cloud = (stats && stats.cloud) || {};
    const statusEl = document.getElementById("cloud-status-line");
    const dbText = cloud.cloud_db ? "Supabase Postgres 24/7 Connected" : "Local SQLite Mode";
    const ghText = cloud.workflow_dispatch_ready
      ? "GitHub Cloud Runner Ready"
      : "No GH Actions token configured (local/insights only)";
    statusEl.textContent = `${dbText} · ${ghText}`;

    const pinInput = document.getElementById("admin-pin-input");
    const unlockBtn = document.getElementById("btn-admin-unlock");
    const lockBtn = document.getElementById("btn-admin-lock");
    const actionsBar = document.getElementById("cloud-actions-bar");

    const hasSessionPin = Boolean(getSavedPin());
    if (isLocalHost && !cloud.pin_required) {
      adminUnlocked = true;
    } else if (hasSessionPin) {
      adminUnlocked = true;
    }

    if (adminUnlocked) {
      actionsBar.classList.remove("hidden");
      if (!isLocalHost || cloud.pin_required) {
        pinInput.classList.add("hidden");
        unlockBtn.classList.add("hidden");
        lockBtn.classList.remove("hidden");
      }
    } else {
      actionsBar.classList.add("hidden");
      pinInput.classList.remove("hidden");
      unlockBtn.classList.remove("hidden");
      lockBtn.classList.add("hidden");
    }

    const dis = !cloud.workflow_dispatch_ready;
    ["btn-cloud-prep", "btn-cloud-publish", "btn-cloud-dry"].forEach((id) => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = dis;
    });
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
      .map((c) => `<div class="kpi"><div class="label">${esc(c.label)}</div><div class="val">${esc(c.val)}</div></div>`)
      .join("");
  }

  function populateAccountSelects(accounts) {
    const filterSel = document.getElementById("tt-account-filter");
    const prevFilter = filterSel.value;
    filterSel.innerHTML = '<option value="all">All Pages</option>' + accounts
      .map((a) => `<option value="${esc(a.key)}">#${a.page_no} ${esc(a.display_name)}</option>`)
      .join("");
    if ([...filterSel.options].some((o) => o.value === prevFilter)) filterSel.value = prevFilter;

    const cloudSel = document.getElementById("cloud-account-select");
    const prevCloud = cloudSel.value;
    cloudSel.innerHTML = '<option value="">All Enabled Pages</option>' + accounts
      .map((a) => `<option value="${esc(a.key)}">#${a.page_no} ${esc(a.display_name)}</option>`)
      .join("");
    if ([...cloudSel.options].some((o) => o.value === prevCloud)) cloudSel.value = prevCloud;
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
          ? `<a class="btn primary sm" href="${esc(r.ig_permalink)}" target="_blank" rel="noopener">Watch Reel ↗</a>`
          : '<span class="muted">Pending</span>';
        return `<tr>
          <td data-label="Page">#${r.page_no} <strong>${esc(r.display_name)}</strong><br><span class="muted">${esc(r.handle)}</span></td>
          <td data-label="IST Time">${esc(formatIst(r.scheduled_for_ist))}</td>
          <td data-label="Seq">#${r.seq_no || "-"}</td>
          <td data-label="Status">${statusBadge(r.status)}</td>
          <td data-label="Hook" class="hook-cell"><strong>${esc(r.hook_text || "-")}</strong><br><span class="muted">${esc(r.source_file_name || r.drive_file_id || "")}</span></td>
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
          ? `<a class="btn sm primary" href="${esc(s.reel_url)}" target="_blank" rel="noopener">Open Latest Reel ↗</a>`
          : "";
        return `<div class="story-card">
          <div class="story-head">
            <strong>${esc(s.display_name)} · ${esc(s.story_time_ist)} IST</strong>
            <span class="pill ok">${esc(s.action_type)}</span>
          </div>
          <span class="muted">After ${esc(s.reel_slot_ist)} IST Reel: share Reel to Story &amp; paste sticker/poll:</span>
          <div class="story-text">${esc(s.suggested_sticker_text)}</div>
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

  function openAccountEditor(acct) {
    const card = document.getElementById("account-editor-card");
    document.getElementById("editor-title").textContent = `✏️ Edit #${acct.page_no} ${acct.display_name} (${acct.key})`;
    document.getElementById("edit-account-key").value = acct.key;
    document.getElementById("edit-enabled").value = String(Boolean(acct.enabled));
    document.getElementById("edit-schedule").value = (acct.schedule_ist || []).join(", ");
    document.getElementById("edit-hook-style").value = acct.hook_style || "";
    document.getElementById("edit-bio").value = acct.bio || "";
    card.classList.remove("hidden");
    card.scrollIntoView({ behavior: "smooth", block: "nearest" });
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
          <td data-label="Page"><strong>${esc(a.display_name)}</strong><br><span class="muted">${esc(a.handle)} · ${esc(a.category)}</span></td>
          <td data-label="Status">${statusPill}</td>
          <td data-label="Followers">${a.followers_count.toLocaleString()} / 50K<div class="progress"><span style="width:${pct}%"></span></div></td>
          <td data-label="Total Views">${(a.total_views || 0).toLocaleString()}</td>
          <td data-label="Posted">${a.published_count}</td>
          <td data-label="Queued">${a.prepared_count}</td>
          <td data-label="Drive Left">${a.discovered_videos_left}</td>
          <td data-label="Dups Blocked">${a.duplicates_skipped || 0}</td>
          <td data-label="IST Slots">${esc((a.schedule_ist || []).join(", "))}</td>
          <td data-label="Manage"><button class="btn sm edit-acct-btn" data-key="${esc(a.key)}">Edit</button></td>
        </tr>`;
      })
      .join("");

    body.querySelectorAll(".edit-acct-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const acct = accounts.find((x) => x.key === btn.dataset.key);
        if (acct) {
          document.getElementById("admin-drawer").classList.remove("hidden");
          openAccountEditor(acct);
        }
      });
    });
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

  async function apiCall(path, options = {}) {
    const base = activeLiveBase || "";
    const resp = await fetch(`${base}${path}`, {
      ...options,
      headers: adminHeaders(options.headers || {}),
    });
    const text = await resp.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = { raw: text };
    }
    if (!resp.ok) {
      throw new Error(data.detail || `Request failed (${resp.status})`);
    }
    return data;
  }

  async function runLocalAction(path) {
    try {
      logOutput(`Running POST ${path}...`, "");
      const data = await apiCall(path, { method: "POST" });
      logOutput(`Result (${path}):`, data);
      await refreshAll(true);
    } catch (err) {
      logOutput(`Error (${path}):`, err.message);
    }
  }

  async function runCloudTrigger(action) {
    const accountKey = document.getElementById("cloud-account-select").value;
    try {
      logOutput(`Dispatching cloud action '${action}'...`, "");
      const data = await apiCall("/api/cloud/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, account_key: accountKey, limit: 1 }),
      });
      logOutput("Cloud Workflow Dispatched (runs in ~30-90s on GitHub Actions):", data);
    } catch (err) {
      logOutput("Cloud Trigger Error:", err.message);
    }
  }

  async function ensureAdminUnlockedForAction() {
    if (adminUnlocked || (!isLocalHost && getSavedPin())) return true;
    const cloud = (currentStats && currentStats.cloud) || {};
    if (isLocalHost && !cloud.pin_required) return true;
    const entered = window.prompt("Enter Admin PIN to Post Next Reel Now:");
    if (!entered || !entered.trim()) return false;
    sessionStorage.setItem(PIN_STORAGE_KEY, entered.trim());
    try {
      const check = await apiCall("/api/admin/verify");
      adminUnlocked = Boolean(check.authorized);
      if (currentStats) updateCloudDrawerUI(currentStats);
      return adminUnlocked;
    } catch (err) {
      sessionStorage.removeItem(PIN_STORAGE_KEY);
      adminUnlocked = false;
      showTopBanner(`Invalid Admin PIN: ${err.message}`, "bad");
      return false;
    }
  }

  function applyStatsToPage(data, isLive) {
    currentStats = data;
    const badge = document.getElementById("mode-badge");
    if (isLive && data.cloud && data.cloud.cloud_db) {
      badge.classList.add("live");
      badge.textContent = "CLOUD 24/7 Live (20s)";
    } else if (isLive) {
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
        badge.textContent = "Snapshot Mode (Backend Offline)";
      }
    }
    document.getElementById("meta-stamp").textContent =
      `Synced: ${formatIst(data.generated_at_ist)} IST`;
    updateCloudDrawerUI(data);
    renderKPIs(data);
    populateAccountSelects(data.accounts);
    renderTimetable(data);
    renderStories(data);
    renderAccounts(data.accounts, document.getElementById("phase-filter").value);
    renderChart(data.accounts);
  }

  async function handlePostNow() {
    const btn = document.getElementById("btn-post-now");
    const ok = await ensureAdminUnlockedForAction();
    if (!ok) return;

    const accountSelect = document.getElementById("cloud-account-select");
    const chosenAcct = accountSelect ? accountSelect.value : "";
    const enabledAccts = (currentStats && currentStats.accounts || []).filter((a) => a.enabled);
    const targetAcct = chosenAcct || (enabledAccts[0] ? enabledAccts[0].key : "sanatan");

    const queued = ((currentStats && currentStats.timetable) || [])
      .filter((r) => r.status === "PREPARED" && (!targetAcct || r.account_key === targetAcct))
      .sort((a, b) => String(a.scheduled_for_ist).localeCompare(String(b.scheduled_for_ist)) || (a.id - b.id));

    let promptMsg = `Post next queued Reel for '${targetAcct}' right now?`;
    if (queued.length >= 2) {
      promptMsg =
        `Post this Reel RIGHT NOW & pull the remaining schedule forward?\n\n` +
        `• Publishing Now: #${queued[0].seq_no || queued[0].id} (${queued[0].hook_text || "Reel"}) from ${formatIst(queued[0].scheduled_for_ist)}\n` +
        `• Next slot pulled forward: #${queued[1].seq_no || queued[1].id} (${formatIst(queued[1].scheduled_for_ist)} → ${formatIst(queued[0].scheduled_for_ist)})`;
    } else if (queued.length === 1) {
      promptMsg =
        `Post Reel #${queued[0].seq_no || queued[0].id} (${queued[0].hook_text || "Reel"}) scheduled for ${formatIst(queued[0].scheduled_for_ist)} RIGHT NOW?`;
    } else {
      promptMsg = `No Reels currently in queue for '${targetAcct}'. Prep 1 new Reel from Drive and Post Now?`;
    }
    if (!window.confirm(promptMsg)) return;

    const prevText = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "⏳ Posting...";
    }
    try {
      showTopBanner("Promoting next Reel & dispatching Cloud upload...", "info");
      const data = await apiCall("/api/post-now", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_key: targetAcct }),
      });
      if (data.stats) applyStatsToPage(data.stats, true);

      const shiftedText = (data.shifted || []).length
        ? ` Shifted: ${formatIst(data.shifted[0].old_scheduled_for_ist)} → ${formatIst(data.shifted[0].new_scheduled_for_ist)}.`
        : "";
      if (data.mode === "cloud_dispatched") {
        showTopBanner(
          `✅ Post Now triggered! GitHub Cloud Runner is uploading to Instagram (~45–90s).${shiftedText}`,
          "ok"
        );
        [20000, 45000, 75000, 105000].forEach((delay) => {
          setTimeout(() => { refreshAll(true).catch(() => {}); }, delay);
        });
      } else {
        showTopBanner(`✅ Posted locally!${shiftedText}`, "ok");
      }
      logOutput("Post Now Result:", data);
    } catch (err) {
      showTopBanner(`❌ Post Now failed: ${err.message}`, "bad");
      logOutput("Post Now Error:", err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevText || "🚀 Post Now";
      }
    }
  }

  async function refreshAll(force = false) {
    if (refreshInFlight) return;
    refreshInFlight = true;
    const btn = document.getElementById("btn-live-refresh");
    if (force && btn) btn.textContent = "Syncing...";
    try {
      if (activeLiveBase === null && isStaticPagesHost) {
        activeLiveBase = await resolveLiveBase();
      }
      const { data, isLive } = await fetchStats(force);
      applyStatsToPage(data, isLive);
    } finally {
      refreshInFlight = false;
      if (btn) btn.textContent = "⚡ Refresh Live Now";
    }
  }

  if (isLocalHost) {
    document.getElementById("local-actions").classList.remove("hidden");
    document.getElementById("admin-drawer").classList.remove("hidden");
    document.getElementById("btn-prep").addEventListener("click", () => runLocalAction("/api/prep"));
    document.getElementById("btn-dry-pub").addEventListener("click", () => runLocalAction("/api/publish?dry_run=true"));
    document.getElementById("btn-insights").addEventListener("click", () => runLocalAction("/api/insights"));
  }

  document.getElementById("btn-toggle-admin").addEventListener("click", () => {
    document.getElementById("admin-drawer").classList.toggle("hidden");
  });

  document.getElementById("btn-admin-unlock").addEventListener("click", async () => {
    const val = document.getElementById("admin-pin-input").value.trim();
    if (!val) return;
    sessionStorage.setItem(PIN_STORAGE_KEY, val);
    try {
      const check = await apiCall("/api/admin/verify");
      adminUnlocked = Boolean(check.authorized);
      if (currentStats) updateCloudDrawerUI(currentStats);
      logOutput("Admin Unlocked:", check);
    } catch (err) {
      sessionStorage.removeItem(PIN_STORAGE_KEY);
      adminUnlocked = false;
      logOutput("Admin Unlock Failed:", err.message);
    }
  });

  document.getElementById("btn-admin-lock").addEventListener("click", () => {
    sessionStorage.removeItem(PIN_STORAGE_KEY);
    adminUnlocked = false;
    if (currentStats) updateCloudDrawerUI(currentStats);
  });

  document.getElementById("btn-cloud-prep").addEventListener("click", () => runCloudTrigger("prep"));
  document.getElementById("btn-cloud-publish").addEventListener("click", () => runCloudTrigger("publish"));
  document.getElementById("btn-cloud-dry").addEventListener("click", () => runCloudTrigger("dry_publish"));
  document.getElementById("btn-cloud-insights").addEventListener("click", () => runLocalAction("/api/insights"));

  document.getElementById("btn-editor-close").addEventListener("click", () => {
    document.getElementById("account-editor-card").classList.add("hidden");
  });

  document.getElementById("account-editor-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const key = document.getElementById("edit-account-key").value;
    const enabled = document.getElementById("edit-enabled").value === "true";
    const schedule = document.getElementById("edit-schedule").value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const hookStyle = document.getElementById("edit-hook-style").value.trim();
    const bio = document.getElementById("edit-bio").value.trim();

    try {
      const res = await apiCall(`/api/accounts/${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled,
          schedule_ist: schedule,
          hook_style: hookStyle,
          bio,
        }),
      });
      document.getElementById("account-editor-card").classList.add("hidden");
      logOutput(`Saved settings for ${key}:`, res.ok ? { account_key: key, enabled, schedule } : res);
      await refreshAll(false);
    } catch (err) {
      document.getElementById("admin-drawer").classList.remove("hidden");
      logOutput(`Failed updating ${key} (unlock Admin PIN first if remote):`, err.message);
    }
  });

  document.getElementById("btn-live-refresh").addEventListener("click", () => {
    refreshAll(true).catch((err) => {
      document.getElementById("meta-stamp").textContent = `Error: ${err.message}`;
    });
  });

  const postNowBtn = document.getElementById("btn-post-now");
  if (postNowBtn) {
    postNowBtn.addEventListener("click", () => {
      handlePostNow().catch((err) => {
        showTopBanner(`❌ Post Now error: ${err.message}`, "bad");
      });
    });
  }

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
