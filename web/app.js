"use strict";
/* Reference-layout rewrite of transmission-web-control.
   All RPC is native JSON-RPC 2.0 + snake_case (rpc-spec.md, Transmission >= 4.1.0).
   Methods used (spec section):
     torrent_get §3.3, torrent_add §3.4, torrent_remove §3.5, torrent_set_location §3.6,
     torrent_rename_path §3.7, torrent_start/stop/verify/reannounce §3.1, torrent_set §3.2,
     session_get §4.1.2, session_set §4.1.1, session_stats §4.2, blocklist_update §4.3,
     port_test §4.4, free_space §4.7, queue_move_* §4.6 */
var rpc = TrRpc.call, F = TrFormat;
var $ = function (s) { return document.querySelector(s); };
var STATUS = ["已暂停", "正在等待校验", "正在校验", "正在等待下载", "下载中", "等待做种", "做种中"]; // old zh_CN status-text // §3.3 status 0-6
var FIELDS = ["id","name","status","hash_string","total_size","percent_done","added_date",
  "tracker_stats","left_until_done","rate_download","rate_upload","recheck_progress",
  "peers_getting_from_us","peers_sending_to_us","upload_ratio","uploaded_ever","downloaded_ever",
  "download_dir","error","error_string","done_date","queue_position","activity_date","labels","eta",
  "creator","date_created","comment"];
var state = { torrents: {}, loaded: false, filter: { type: "status", value: "all" },
  search: "", sortKey: "added_date", sortAsc: false, page: 1, pageSize: 100,
  selected: {}, _selHash: {}, _cycle: 0, detailId: null, detailTab: "general", session: {}, timer: null,
  loginVisible: false, loginAttempt: false, hadCredentials: false };

function toast(msg) { var t = $("#toast"); t.textContent = msg; t.className = "show";
  setTimeout(function () { t.className = ""; }, 3200); }
function toastErr(prefix, e) { // 401 is handled by the login card, no toast on top
  if (e && e.unauthorized) return;
  toast(prefix + (e && e.message ? e.message : e));
}
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
  return { "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]; }); }
/* Old theme: name tip shows warning text (all trackers failed) and/or
   errorString; partial tracker failures show nothing. */
function warnOf(t) { // cached per torrent; invalidated on base-field merge
  if (t._warn === undefined) t._warn = F.warning(t);
  return t._warn;
}
function errText(t) {
  var msgs = [], w = warnOf(t);
  if (w) msgs.push(w);
  if (t.error_string && msgs.indexOf(t.error_string) < 0) msgs.push(t.error_string);
  return msgs.join("; ");
}
function trackerNames(t) {
  if (t._trackerNames) return t._trackerNames;
  var names = [];
  (t.tracker_stats || []).forEach(function (st) {
    var n = F.trackerName(st.host || st.announce || "");
    if (n && names.indexOf(n) < 0) names.push(n);
  });
  t._trackerNames = names;
  return names;
}
function searchText(t) {
  if (!t._searchText) {
    var hosts = (t.tracker_stats || []).map(function (st) {
      return st.host || st.announce || "";
    }).join(" ");
    t._searchText = (t.name + " " + (t.labels || []).join(" ") + " " +
      trackerNames(t).join(" ") + " " + hosts).toLowerCase();
  }
  return t._searchText;
}
function trackerHost(t) { return trackerNames(t).join(";"); }
function size1(v) { var t = F.size(v), m = t.match(/^(\d+\.\d)\d (\w+)$/);
  return m ? m[1] + " " + m[2] : t; }
function seeders(t) { return F.peerCounts(t).seeders; }
function leechers(t) { return F.peerCounts(t).leechers; }

/* ---------- data loading: full first, then recently_active (§3.1/§3.3) ---------- */
/* Incremental refresh uses slim fields (speed/status/progress only, no
   tracker_stats/name/dir): with thousands of torrents the full field set
   makes each refresh slow enough that speeds look frozen. Base fields are
   kept by merge; a brand-new torrent triggers one full reload. */
var FIELDS_ACTIVE = ["id","status","percent_done","left_until_done","rate_download","rate_upload",
  "recheck_progress","peers_getting_from_us","peers_sending_to_us","upload_ratio",
  "uploaded_ever","downloaded_ever","error","error_string","done_date","queue_position",
  "activity_date","eta"];
/* Incremental refresh never re-reads name/labels/dir/tracker_stats, so
   edits from other clients would stay stale forever: force a full
   reload every 12 cycles (60s at the fixed 5s interval). */
var FULL_EVERY = 12;
function validateSelection() {
  /* Torrent ids are not stable across daemon restarts (rpc-spec §3.1):
     after a full reload, drop selections whose id now points at a
     different hash, so a delete can never hit the wrong torrent. */
  Object.keys(state.selected).forEach(function (id) {
    var t = state.torrents[id];
    if (!t || (state._selHash[id] && t.hash_string &&
        state._selHash[id] !== t.hash_string)) {
      delete state.selected[id]; delete state._selHash[id];
    } else if (t.hash_string) state._selHash[id] = t.hash_string;
  });
  if (state.detailId) {
    var d = state.torrents[state.detailId];
    if (!d || (state._detailHash && d.hash_string &&
        state._detailHash !== d.hash_string)) {
      state.detailId = null; state._detailHash = null; state._detailCache = null;
    }
  }
}
function loadTorrents() {
  state._cycle++;
  var incremental = state.loaded && state._cycle % FULL_EVERY !== 0;
  var params = incremental ? { fields: FIELDS_ACTIVE, ids: "recently_active" } : { fields: FIELDS };
  return rpc("torrent_get", params).then(function (r) {
    var hasNew = incremental && (r.torrents || []).some(function (t) { return !state.torrents[t.id]; });
    if (!incremental) state.torrents = {}; // full reload replaces, drops ghosts
    F.mergeTorrents(state.torrents, r.torrents, r.removed, incremental);
    (r.removed || []).forEach(function (id) {
      delete state.selected[id]; delete state._selHash[id];
    });
    state.loaded = true;
    if (!incremental) validateSelection();
    render();
    if (hasNew) { state.loaded = false; return loadTorrents(); }
    /* Detail tabs (files/peers/trackers) refresh with the cycle too;
       render() above only replays the cached HTML. */
    if (state.detailId && state.detailTab !== "general" &&
        !$("#detail").classList.contains("collapsed")) renderDetail(true);
  }).catch(function (e) { toastErr("加载种子失败: ", e); });
}
function updateSubtitle() {
  var parts = [];
  if (state._stats) parts.push(state._stats.torrent_count.toLocaleString() + " 个种子");
  if (state._seeding != null) parts.push(state._seeding.toLocaleString() + " 做种");
  if (state._free) parts.push("可用空间 " + state._free);
  if (parts.length) $("#subtitle").textContent = parts.join(" · ");
}
function applySession(r) {
  state.session = r;
  if (!F.rpcCompatible(r.rpc_version_semver) && !state._rpcWarned) {
    state._rpcWarned = true;
    toast("Transmission RPC 版本 " + (r.rpc_version_semver || "未知") +
      " 过低，本界面需要 rpc_version_semver ≥ 6.0.0（Transmission 4.1.0）");
  }
  $("#btn-alt").classList.toggle("on", !!r.alt_speed_enabled);
  if (r.download_dir) rpc("free_space", { path: r.download_dir }).then(function (fs) {
    state._free = fs.size_bytes == null || fs.size_bytes < 0 ? "未知" : F.size(fs.size_bytes);
    updateSubtitle();
  }).catch(function () {});
}
function loadSession() { // resolves true on success, false on failure (incl. 401)
  return rpc("session_get", {}).then(function (r) {
    applySession(r);
    return true;
  }).catch(function (e) { toastErr("读取配置失败: ", e); return false; });
}
function loadStats() {
  return rpc("session_stats", {}).then(function (r) {
    /* Official web UI _updateStatusbar sums per-torrent rates;
       session_stats download_speed/upload_speed are not used. */
    var cum = r.cumulative_stats || {};
    if (state._sessionCount != null && cum.session_count != null &&
        cum.session_count !== state._sessionCount) {
      /* Daemon restarted: ids may have been reassigned. Drop the
         selection/detail and force a full reload next cycle. */
      state.selected = {}; state._selHash = {};
      state.detailId = null; state._detailHash = null; state._detailCache = null;
      state.loaded = false;
    }
    if (cum.session_count != null) state._sessionCount = cum.session_count;
    if (state.loaded && r.torrent_count != null &&
        r.torrent_count !== Object.keys(state.torrents).length)
      state.loaded = false; // count drift: full reload next cycle
    state._stats = r; updateSubtitle();
    renderStatistics(r);
  }).catch(function () {});
}
/* Old theme left-tree "数据统计" (system.js resetNavStatistics): cumulative +
   current session, each uploaded/downloaded/filesAdded/sessionCount/secondsActive.
   New protocol §4.2: cumulative_stats/current_stats snake_case fields. */
/* 累计/当前会话 are collapsible tree nodes like the old theme; the
   subtitle rows are re-rendered on every refresh, so clicks are handled
   by one delegated listener on the container (bound once below), and the
   collapsed state is persisted and re-applied on each render. */
var statCollapsed = { cumulative: false, current: true };
try {
  var savedStat = JSON.parse(localStorage.getItem("trwc-stat-collapsed-v2") || "{}");
  Object.keys(statCollapsed).forEach(function (k) {
    if (typeof savedStat[k] === "boolean") statCollapsed[k] = savedStat[k];
  });
} catch (e) {}
function renderStatistics(r) {
  state._stats = r;
  /* Old formatSize(0) shows "0.00" (no unit) in statistics. */
  function statSize(v) { return v === 0 ? "0.00" : size1(v); }
  function statDur(v) { return F.duration(v).replace(/ \d+s$/, ""); }
  function block(key, title, st) {
    st = st || {};
    var collapsed = !!statCollapsed[key];
    function row(label, value, last) {
      /* Leaf row: middle indent must be blank (t-blank). A bare t-indent
         shows sprite cell 0,0, a right-pointing triangle that looks
         clickable even though stat rows do not expand. The leftmost
         indent is blank too: 数据统计 is the last nav group, so no
         root-level tree line continues below it. */
      return '<div class="nav-item stat"><span class="t-indent t-blank"></span><span class="t-indent t-blank"></span>' +
        '<span class="t-indent ' + (last ? "t-joinbottom" : "t-join") + '"></span>' +
        '<span class="nm">' + label + '</span><span class="stat-val">' + value + "</span></div>";
    }
    return '<div class="nav-subtitle" data-stat="' + key + '" title="点击折叠/展开">' +
      '<span class="t-indent t-blank"></span><span class="t-hit' + (collapsed ? "" : " open") + ' last"></span>' +
      '<i class="iconfont tr-icon-folder"></i>' + title + "</div>" +
      '<div class="stat-rows" data-stat-rows="' + key + '"' + (collapsed ? ' style="display:none"' : "") + ">" +
      row(key === "cumulative" ? "累计上传" : "本次上传", statSize(st.uploaded_bytes)) +
      row(key === "cumulative" ? "累计下载" : "本次下载", statSize(st.downloaded_bytes)) +
      row("运行时间", statDur(st.seconds_active)) +
      row("会话次数", st.session_count == null ? "-" : st.session_count) +
      row("已添加文件", st.files_added == null ? "-" : st.files_added, true) + "</div>";
  }
  $("#nav-statistics").innerHTML =
    block("cumulative", "累计", r.cumulative_stats) + block("current", "当前会话", r.current_stats);
}
$("#nav-statistics").addEventListener("click", function (e) {
  var sub = e.target.closest ? e.target.closest(".nav-subtitle[data-stat]") : null;
  if (!sub) return;
  var key = sub.dataset.stat;
  statCollapsed[key] = !statCollapsed[key];
  try { localStorage.setItem("trwc-stat-collapsed-v2", JSON.stringify(statCollapsed)); } catch (err) {}
  if (state._stats) renderStatistics(state._stats);
});
function refresh() {
  if (state.refreshing) return state.refreshing; // no overlapping refreshes piling up
  state.refreshing = Promise.all([loadTorrents(), loadStats()]).then(
    function (r) { state.refreshing = null; return r; },
    function (e) { state.refreshing = null; throw e; });
  return state.refreshing;
}

/* ---------- filtering / nav ---------- */
function all() { return Object.keys(state.torrents).map(function (k) { return state.torrents[k]; }); }
function matchFilter(t) {
  var f = state.filter;
  if (state.search && searchText(t).indexOf(state.search) < 0) return false;
  if (f.type === "folder") return F.folderMatch(t.download_dir, f.value); // old theme: node includes subfolders
  if (f.type === "tracker") return trackerNames(t).indexOf(f.value) >= 0;
  if (f.type === "label") return (t.labels || []).indexOf(f.value) >= 0;
  switch (f.value) {
    case "all": return true;
    /* Old theme counts each status exactly; waiting states are child
       nodes （等待中） under downloading/seeding/checking, not merged in. */
    case "downloading": return t.status === 4;
    case "downloadwait": return t.status === 3;
    case "seeding": return t.status === 6;
    case "seedwait": return t.status === 5;
    case "paused": return t.status === 0;
    case "checking": return t.status === 2;
    case "checkwait": return t.status === 1;
    case "active": return (t.rate_download || 0) > 0 || (t.rate_upload || 0) > 0;
    case "error": return t.error !== 0;
    case "warning": return warnOf(t) !== null;
  }
  return true;
}
var NAV_ICONS = { all: "tr-icon-home", downloading: "tr-icon-download", paused: "tr-icon-pause2",
  seeding: "tr-icon-upload", checking: "tr-icon-data-check", active: "tr-icon-actively",
  error: "tr-icon-errors", warning: "tr-icon-warning" };
function navItem(type, value, label, count, title, icon, depth, last, free) {
  var on = state.filter.type === type && state.filter.value === value ? " on" : "";
  var ind = "";
  for (var i = 0; i < (depth || 0); i++)
    ind += '<span class="t-indent' + (i === depth - 1 ? (last ? " t-joinbottom" : " t-join") : " t-line") + '"></span>';
  return '<div class="nav-item' + on + '" data-type="' + type + '" data-value="' + esc(value) + '"' +
    (depth ? ' style="padding-left:' + (10 + depth * 18) + 'px"' : "") + ">" + ind +
    (icon ? '<i class="iconfont ' + icon + '"></i>' : "") +
    '<span class="nm" title="' + esc(title || label) + '">' + esc(label) + "</span>" +
    '<span class="cnt' + (value === "warning" && count > 0 ? " warn" : "") + '">' +
    Number(count).toLocaleString() + "</span>" +
    (free ? '<span class="free">[' + esc(free) + "]</span>" : "") + "</div>";
}
/* Download-directory tree, old theme口径: one node per path segment,
   ancestor counts include all descendants; selecting a node filters its
   whole subtree. Expansion persisted; single-child chains auto-expand so
   /media/downloads/... does not need clicking through every level. */
var folderExpanded = {};
try { folderExpanded = JSON.parse(localStorage.getItem("trwc-folder-expanded") || "{}"); } catch (e) {}
function isFolderExpanded(node) {
  if (typeof folderExpanded[node.path] === "boolean") return folderExpanded[node.path];
  return node.path.split("/").filter(Boolean).length <= 2;
}
function renderFolderNodes(children, depth) {
  return Object.keys(children).sort(function (a, b) { return a.localeCompare(b); }).map(function (k) {
    var node = children[k];
    var hasKids = Object.keys(node.children).length > 0;
    var open = hasKids && isFolderExpanded(node);
    var on = state.filter.type === "folder" && state.filter.value === node.path ? " on" : "";
    var keys = Object.keys(children), isLast = k === keys[keys.length - 1];
    var ind = "";
    for (var i = 0; i < depth; i++) ind += '<span class="t-indent t-line"></span>';
    ind += '<span class="t-indent ' + (isLast ? "t-joinbottom" : "t-join") + '"></span>';
    var hit = hasKids
      ? '<span class="t-hit tree-arrow' + (open ? " open" : "") + (isLast ? " last" : "") + '" data-path="' + esc(node.path) + '"></span>'
      : "";
    return '<div class="nav-item' + on + '" data-type="folder" data-value="' + esc(node.path) +
      '" style="padding-left:' + (10 + depth * 18) + 'px">' + ind + hit +
      '<i class="iconfont tr-icon-folder"></i><span class="nm" title="' + esc(node.path) + '">' +
      esc(node.name) + '</span><span class="cnt">' + node.count.toLocaleString() + "</span></div>" +
      (open ? renderFolderNodes(node.children, depth + 1) : "");
  }).join("");
}
/* Collapsible nav groups, defaults follow original theme tree:
   folders/servers state:"closed", labels open; state persisted like lastUIStatus. */
var NAV_GROUPS = { folders: "#nav-folders", trackers: "#nav-trackers", statistics: "#nav-statistics", labels: "#nav-labels" };
var navCollapsed = { folders: false, trackers: false, statistics: false, labels: false };
try {
  var savedNav = JSON.parse(localStorage.getItem("trwc-nav-collapsed-v3") || "{}");
  Object.keys(NAV_GROUPS).forEach(function (k) {
    if (typeof savedNav[k] === "boolean") navCollapsed[k] = savedNav[k];
  });
} catch (e) {}
function applyNavCollapsed() {
  Object.keys(NAV_GROUPS).forEach(function (k) {
    $(NAV_GROUPS[k]).style.display = navCollapsed[k] ? "none" : "";
    var title = document.querySelector('.nav-title[data-group="' + k + '"]');
    if (title) title.classList.toggle("collapsed", navCollapsed[k]);
  });
}
document.querySelectorAll(".nav-title[data-group]").forEach(function (title) {
  title.onclick = function () {
    var k = title.dataset.group;
    navCollapsed[k] = !navCollapsed[k];
    try { localStorage.setItem("trwc-nav-collapsed-v3", JSON.stringify(navCollapsed)); } catch (e) {}
    applyNavCollapsed();
  };
});
applyNavCollapsed();
/* Left width drag: old theme EasyUI layout region:'west',split:true
   (index.html #m_left_layout), width persisted like layoutResize.
   Bound once at top level (it was previously nested inside the nav-title
   click handler, so the split bar did nothing until a group title had
   been clicked, and re-bound on every such click). Double-click the
   split bar to collapse/expand the whole left column. */
(function () {
  var left = $("#left"), split = $("#left-split"), MIN = 160, MAX = 560;
  var saved = parseInt(localStorage.getItem("trwc-left-width-v2") || "", 10);
  if (saved >= MIN && saved <= MAX) left.style.width = saved + "px";
  function applyLeftCollapsed(c) {
    left.style.display = c ? "none" : "";
    split.title = c ? "双击展开左栏" : "拖动调整左栏宽度，双击收起";
    try { localStorage.setItem("trwc-left-collapsed", c ? "1" : "0"); } catch (e) {}
  }
  applyLeftCollapsed(localStorage.getItem("trwc-left-collapsed") === "1");
  split.addEventListener("dblclick", function () {
    applyLeftCollapsed(left.style.display !== "none");
  });
  split.addEventListener("pointerdown", function (e) {
    if (left.style.display === "none") return;
    e.preventDefault();
    var x0 = e.clientX, w0 = left.offsetWidth;
    document.body.classList.add("dragging");
    function move(ev) {
      var w = Math.min(MAX, Math.max(MIN, w0 + ev.clientX - x0));
      left.style.width = w + "px";
    }
    function up() {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.body.classList.remove("dragging");
      try { localStorage.setItem("trwc-left-width-v2", String(left.offsetWidth)); } catch (err) {}
    }
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });
})();
function renderNav(list) {
  var c = { all: list.length, downloading: 0, downloadwait: 0, seeding: 0, seedwait: 0,
    paused: 0, checking: 0, checkwait: 0, active: 0, error: 0, warning: 0 };
  var totalSize = 0;
  /* Null-prototype dictionaries: a tracker host or label literally
     named "__proto__" must count like any other key. */
  var folderDirs = [], trackers = Object.create(null), labels = Object.create(null);
  list.forEach(function (t) {
    totalSize += t.total_size || 0;
    if (t.status === 4) c.downloading++;
    if (t.status === 3) c.downloadwait++;
    if (t.status === 6) c.seeding++;
    if (t.status === 5) c.seedwait++;
    if (t.status === 0) c.paused++;
    if (t.status === 2) c.checking++;
    if (t.status === 1) c.checkwait++;
    if ((t.rate_download || 0) > 0 || (t.rate_upload || 0) > 0) c.active++;
    if (t.error !== 0) c.error++;
    if (warnOf(t) !== null) c.warning++; // old: overlaps error, not else-if
    if (t.download_dir) folderDirs.push({ dir: t.download_dir, size: t.total_size || 0 });
    trackerNames(t).forEach(function (h) {
      if (!trackers[h]) trackers[h] = { count: 0, size: 0, connected: true };
      trackers[h].count++; trackers[h].size += t.total_size || 0;
      (t.tracker_stats || []).forEach(function (st) {
        if (F.trackerName(st.host || st.announce || "") === h &&
            String(st.last_announce_result || "").toLowerCase() === "could not connect to tracker")
          trackers[h].connected = false;
      });
    });
    (t.labels || []).forEach(function (l) { labels[l] = (labels[l] || 0) + 1; });
  });
  /* Old order: downloading, paused, seeding, checking, active, error,
     warning; waiting child node appears only when its count > 0.
     全部 right side is total torrent size (showNodeMoreInfos), not free space. */
  state._seeding = c.seeding; updateSubtitle();
  /* v1.1.1 left nav: same names, order and always-visible items. */
  var stItems = [["downloading", "下载中", "downloadwait"], ["paused", "已暂停"],
    ["seeding", "正在做种", "seedwait"], ["checking", "正在校验", "checkwait"],
    ["active", "活动中"], ["error", "错误"], ["warning", "警告"]];
  $("#nav-status").innerHTML =
    navItem("status", "all", "全部", c.all, null, NAV_ICONS.all, 0, false,
      totalSize > 0 ? F.size(totalSize) : null) +
    stItems.map(function (it) {
      var html = navItem("status", it[0], it[1], c[it[0]], null, NAV_ICONS[it[0]], 0, false);
      if (it[2] && c[it[2]] > 0)
        html += navItem("status", it[2], "等待中", c[it[2]], null, "tr-icon-wait", 1, true);
      return html;
    }).join("");
  function group(el, obj, type) {
    var ks = Object.keys(obj).sort();
    $(el).innerHTML = ks.map(function (k, i) {
      if (type === "tracker") { // old: name (count) [total size], error icon if disconnected
        var tr = obj[k];
        return navItem(type, k, k, tr.count, null,
          tr.connected ? "tr-icon-server" : "tr-icon-server-error", 0, false,
          tr.size > 0 ? F.size(tr.size) : null);
      }
      return navItem(type, k, k, obj[k], null, "tr-icon-labels", 0, false);
    }).join("") || '<div class="nav-item"><span class="nm">-</span></div>';
  }
  $("#nav-folders").innerHTML = renderFolderNodes(F.folderTree(folderDirs).children, 0) ||
    '<div class="nav-item"><span class="nm">-</span></div>';
  group("#nav-trackers", trackers, "tracker");
  group("#nav-labels", labels, "label");
  if (!state._navBound) { // one delegated listener, not per-item rebinding
    state._navBound = true;
    $("#left").addEventListener("click", function (e) {
      var el = e.target.closest ? e.target.closest(".nav-item[data-type]") : null;
      if (!el) return;
      if (e.target.classList.contains("tree-arrow")) {
        var path = e.target.dataset.path;
        folderExpanded[path] = !e.target.classList.contains("open");
        try { localStorage.setItem("trwc-folder-expanded", JSON.stringify(folderExpanded)); } catch (err) {}
        render();
        return;
      }
      state.filter = { type: el.dataset.type, value: el.dataset.value }; state.page = 1; render();
    });
  }
}

/* ---------- table (columns reference original torrent-fields.json) ---------- */
var COLS = [
  { key: "_ck", w: 28, label: "", cls: "ctr" },
  { key: "name", w: 296, label: "名称" },
  { key: "total_size", w: 78, label: "大小", cls: "num", fmt: function (t) {
      return size1(t.total_size); } },
  { key: "percent_done", w: 136, label: "进度", fmt: function (t) {
      var p = (t.percent_done || 0) * 100;
      var cls = t.error !== 0 ? "bar-error" : warnOf(t) ? "bar-warning"
        : t.status === 0 ? "bar-stop" : (t.status === 1 || t.status === 2) ? "bar-check"
        : (t.status === 5 || t.status === 6) ? "bar-seed" : "bar-download";
      var text = Math.round(t.status === 2 ? (t.recheck_progress || 0) * 100 : p) + "%";
      return '<span class="bar ' + cls + '" title="' + p.toFixed(2) + '%"><i style="width:' + p + '%"></i><b class="bar-text">' + text + "</b></span>"; } },
  { key: "status", w: 78, label: "状态", fmt: function (t) {
      var map = { 0: ["已暂停", "paused"], 1: ["等待校验", "check"], 2: ["校验中", "check"],
        3: ["等待下载", "down"], 4: ["下载中", "down"], 5: ["等待做种", "seed"], 6: ["做种", "seed"] };
      var m = map[t.status] || [STATUS[t.status] || t.status, "paused"];
      if (t.error !== 0) m = ["错误", "error"];
      else if (warnOf(t)) m = ["警告", "warn"];
      return '<span class="status-pill ' + m[1] + '" title="' + esc(errText(t)) + '">' + m[0] + "</span>"; } },
  { key: "rate_download", w: 86, label: "下载速度", cls: "num", fmt: function (t) { return F.speed(t.rate_download); } },
  { key: "rate_upload", w: 86, label: "上传速度", cls: "num", fmt: function (t) { return F.speed(t.rate_upload); } },
  { key: "upload_ratio", w: 60, label: "分享率", cls: "num", fmt: function (t) {
      return F.ratio(F.ratioOf(t)); } },
  { key: "_remaining", w: 70, label: "剩余", cls: "num", fmt: function (t) {
      if (!t.left_until_done) return "—";
      if (!(t.rate_download > 0)) return "∞";
      var sec = Math.floor(t.left_until_done / t.rate_download);
      if (sec < 60) return sec + " 秒";
      if (sec < 3600) return Math.round(sec / 60) + " 分钟";
      if (sec < 86400) return (sec / 3600).toFixed(1).replace(/\.0$/, "") + " 小时";
      return (sec / 86400).toFixed(1).replace(/\.0$/, "") + " 天"; } },
  { key: "_peers", w: 82, label: "种子 / 用户", cls: "num", fmt: function (t) {
      return seeders(t).toLocaleString() + " / " + leechers(t).toLocaleString(); } },
  { key: "_tracker", w: 132, label: "TRACKER", cls: "muted-cell", fmt: function (t) {
      var hosts = [];
      (t.tracker_stats || []).forEach(function (st) {
        var h = String(st.host || st.announce || "").replace(/^\w+:\/\//, "").split("/")[0];
        if (h && hosts.indexOf(h) < 0) hosts.push(h);
      });
      return esc(hosts.join(";")); } },
  { key: "labels", w: 54, label: "标签", cls: "muted-cell", fmt: function (t) { return esc((t.labels || []).join(", ")); } },
  { key: "added_date", w: 90, label: "添加时间", cls: "num muted-cell", fmt: function (t) {
      return t.added_date ? F.time(t.added_date).slice(0, 10) : "-"; } },
  { key: "_complete", w: 92, label: "已完成", cls: "num", fmt: function (t) { return F.size(Math.max(0, (t.total_size || 0) - (t.left_until_done || 0))); } },
  { key: "uploaded_ever", w: 92, label: "已上传", cls: "num", fmt: function (t) { return F.size(t.uploaded_ever); } },
  { key: "_seed", w: 76, label: "种子", cls: "ctr", fmt: function (t) { return seeders(t) + " (" + (t.peers_sending_to_us || 0) + ")"; } },
  { key: "_leech", w: 76, label: "下载", cls: "ctr", fmt: function (t) { return leechers(t) + " (" + (t.peers_getting_from_us || 0) + ")"; } },
  { key: "id", w: 56, label: "ID", cls: "ctr" },
  { key: "queue_position", w: 52, label: "队列", cls: "ctr" },
  { key: "download_dir", w: 230, label: "保存目录", fmt: function (t) { return esc(t.download_dir); } },
  { key: "activity_date", w: 144, label: "最后活动于", cls: "ctr", fmt: function (t) { return F.time(t.activity_date); } },
  { key: "done_date", w: 144, label: "完成时间", cls: "ctr", fmt: function (t) { return F.time(t.done_date); } }
];
/* Column widths, old-theme EasyUI datagrid style: drag the header
   separator to resize, persisted like the other layout state.
   Double-click a separator to reset that column to its default. */
var colWidths = {};
try { colWidths = JSON.parse(localStorage.getItem("trwc-col-widths-v2") || "{}") || {}; } catch (e) {}
function colWidth(c) {
  var w = +colWidths[c.key];
  return w >= 36 && w <= 800 ? w : c.w;
}
function saveColWidths() {
  try { localStorage.setItem("trwc-col-widths-v2", JSON.stringify(colWidths)); } catch (e) {}
}
function render() {
  var list = all();
  renderNav(list);
  var sumDown = 0, sumUp = 0;
  list.forEach(function (t) { sumDown += t.rate_download || 0; sumUp += t.rate_upload || 0; });
  $("#top-down").textContent = F.speed(sumDown);
  $("#top-up").textContent = F.speed(sumUp);
  var rows = list.filter(matchFilter);
  rows.forEach(function (t) {
    t._complete = Math.max(0, (t.total_size || 0) - (t.left_until_done || 0));
    t._remaining = (t.rate_download > 0 && t.left_until_done > 0)
      ? t.left_until_done / t.rate_download : (t.left_until_done ? Infinity : 0);
  });
  var k = state.sortKey;
  function sortValue(t) {
    switch (k) {
      case "_peers": case "_seed": return seeders(t);
      case "_leech": return leechers(t);
      case "_tracker": return trackerHost(t);
      case "labels": return (t.labels || []).join(", ");
      case "upload_ratio": return F.ratioOf(t);
      default: return t[k];
    }
  }
  rows.sort(function (a, b) {
    var x = sortValue(a), y = sortValue(b);
    if (typeof x === "string" || typeof y === "string")
      return state.sortAsc ? String(x || "").localeCompare(String(y || ""))
        : String(y || "").localeCompare(String(x || ""));
    return state.sortAsc ? (x || 0) - (y || 0) : (y || 0) - (x || 0);
  });
  var pages = Math.max(1, Math.ceil(rows.length / state.pageSize));
  if (state.page > pages) state.page = pages;
  var pageRows = rows.slice((state.page - 1) * state.pageSize, state.page * state.pageSize);
  /* Header checkbox must reflect page selection after every re-render,
     otherwise it always renders unchecked and clicking it can only ever
     select-all, never unselect. Toggle is decided from selection state,
     not the checkbox's own checked flag: auto-refresh re-renders the
     header every few seconds (and the page rows can change under it),
     so a click landing on the cell padding, or on a header that was
     re-rendered unchecked/indeterminate, must still cancel a full-page
     selection instead of re-selecting it. The whole header cell is the
     click target; the checkbox click bubbles up to it exactly once. */
  var pageSelected = pageRows.filter(function (t) { return state.selected[t.id]; }).length;
  var pageAllSelected = pageRows.length > 0 && pageSelected === pageRows.length;
  state._pageRows = pageRows; state._pageAllSelected = pageAllSelected;
  Object.keys(state.selected).forEach(function (id) {
    var t = state.torrents[id];
    if (t && t.hash_string && !state._selHash[id]) state._selHash[id] = t.hash_string;
  });
  var headSig = state.sortKey + "|" + state.sortAsc + "|" + pageAllSelected + "|" +
    (pageSelected > 0 && pageSelected < pageRows.length);
  if (state._headSig !== headSig) {
  state._headSig = headSig;
  $("#thead-row").innerHTML = COLS.map(function (c) {
    var arrow = state.sortKey === c.key ? (state.sortAsc ? " ▲" : " ▼") : "";
    return '<th class="' + (c.cls || "") + '" data-key="' + c.key + '" style="width:' + colWidth(c) + 'px"' +
      (c.key === "_ck" ? ' title="' + (pageAllSelected ? "取消全选本页" : "全选本页") + '"' : "") + ">" +
      (c.key === "_ck" ? '<input type="checkbox" id="ck-all"' +
        (pageAllSelected ? " checked" : "") + ">" : c.label + arrow) +
      '<span class="col-resize" data-key="' + c.key + '" title="拖动调整列宽，双击恢复默认"></span></th>';
  }).join("");
  document.querySelectorAll("#thead-row th[data-key]").forEach(function (th) {
    var handle = th.querySelector(".col-resize");
    if (handle) {
      handle.addEventListener("pointerdown", function (e) {
        e.preventDefault(); e.stopPropagation();
        var col = COLS.filter(function (c) { return c.key === th.dataset.key; })[0];
        var x0 = e.clientX, w0 = colWidth(col);
        document.body.classList.add("dragging");
        function move(ev) {
          var w = Math.min(800, Math.max(36, w0 + ev.clientX - x0));
          colWidths[col.key] = w;
          th.style.width = w + "px";
        }
        function up() {
          document.removeEventListener("pointermove", move);
          document.removeEventListener("pointerup", up);
          document.body.classList.remove("dragging");
          state._colDraggedAt = Date.now(); // swallow the click that follows
          saveColWidths();
        }
        document.addEventListener("pointermove", move);
        document.addEventListener("pointerup", up);
      });
      handle.addEventListener("dblclick", function (e) {
        e.preventDefault(); e.stopPropagation();
        delete colWidths[th.dataset.key];
        saveColWidths();
        render();
      });
    }
    th.onclick = function (e) {
      if (state._colDraggedAt && Date.now() - state._colDraggedAt < 300) return;
      if (th.dataset.key === "_ck") {
        (state._pageRows || []).forEach(function (t) {
          if (state._pageAllSelected) { delete state.selected[t.id]; delete state._selHash[t.id]; }
          else state.selected[t.id] = 1;
        });
        render();
        return;
      }
      if (state.sortKey === th.dataset.key) state.sortAsc = !state.sortAsc;
      else { state.sortKey = th.dataset.key; state.sortAsc = true; }
      render();
    };
  });
  } // end header rebuild (skipped when signature unchanged)
  var ckAll = $("#ck-all");
  if (ckAll) ckAll.indeterminate = pageSelected > 0 && pageSelected < pageRows.length;
  $("#tbody").innerHTML = pageRows.map(function (t) {
    var err = errText(t);
    var rowCls = state.selected[t.id] || state.detailId === t.id ? ' class="sel"' : "";
    return '<tr data-id="' + t.id + '"' + rowCls + ">" +
      COLS.map(function (c) {
        if (c.key === "_ck") return '<td class="ctr"><input type="checkbox" class="ck" data-id="' + t.id + '"' + (state.selected[t.id] ? " checked" : "") + "></td>";
        if (c.key === "name") return '<td class="name-cell" title="' + esc(t.name) + (err ? "\n" + esc(err) : "") + '">' +
          (t.error !== 0 ? '<span class="err">⚠ </span>' : warnOf(t) ? '<span class="warn">⚠ </span>' : "") + esc(t.name) + "</td>";
        return '<td class="' + (c.cls || "") + '">' + (c.fmt ? c.fmt(t) : esc(t[c.key])) + "</td>";
      }).join("") + "</tr>";
  }).join("");
  if (!state._tbodyBound) { // delegated once; rows rebuild every cycle
    state._tbodyBound = true;
    $("#tbody").addEventListener("click", function (e) {
      var tr = e.target.closest ? e.target.closest("tr[data-id]") : null;
      if (!tr) return;
      var id = +tr.dataset.id;
      if (e.target.classList.contains("ck")) {
        if (e.target.checked) state.selected[id] = 1;
        else { delete state.selected[id]; delete state._selHash[id]; }
        render(); return;
      }
      state.detailId = id;
      state._detailHash = state.torrents[id] ? state.torrents[id].hash_string : null;
      renderDetail(); render();
    });
    $("#tbody").addEventListener("contextmenu", function (e) {
      var tr = e.target.closest ? e.target.closest("tr[data-id]") : null;
      if (!tr) return;
      e.preventDefault();
      var id = +tr.dataset.id;
      /* Old theme onRowContextMenu: if nothing checked, check current row;
         existing multi-selection is kept and the menu acts on it. */
      if (!Object.keys(state.selected).length) { state.selected[id] = 1; render(); }
      state.detailId = id;
      state._detailHash = state.torrents[id] ? state.torrents[id].hash_string : null;
      showCtxMenu(e.clientX, e.clientY);
    });
  }
  $("#page-info").textContent = state.page + " / " + pages + " 页 · 共 " + rows.length.toLocaleString() + " 个 ·";
  var selCount = Object.keys(state.selected).length;
  /* Selection survives paging/filtering, so offer an explicit clear-all:
     cancelling must never depend on the header checkbox state alone. */
  $("#sel-info").innerHTML = "已选 " + selCount + " 个" +
    (selCount ? ' <button id="sel-clear" title="清除全部选择">清除</button>' : "") + " ·";
  var selClear = $("#sel-clear");
  if (selClear) selClear.onclick = function () { state.selected = {}; state._selHash = {}; render(); };
  if (state.detailId && state.torrents[state.detailId]) renderDetail(false);
}
function selectedIds() { return Object.keys(state.selected).map(Number); }


/* ---------- peer country flags (online lookup, OFF by default) ----------
   Looking up a peer sends its IP to FreeIPAPI, so it only runs after
   the user explicitly enables it in the peers tab (remembered in
   localStorage "trwc-geo-enabled"). FreeIPAPI free endpoint: no key,
   HTTPS, IPv4/IPv6; official limit 10 requests/10s up to 60/min per
   visitor IP and per website domain (freeipapi.com/rate-limit). Pace
   starts >=1.1s apart, max 3 in flight, fail silently. The cache is
   keyed by a hash of the IP, never the raw IP, and the legacy
   raw-IP cache ("trwc-geo") is purged on load. */
var GEO_KEY = "trwc-geo-v2", GEO_TTL = 30 * 864e5, geoQueue = [], geoPending = {}, geoActive = 0, geoLast = 0, geoBackoffUntil = 0;
try { localStorage.removeItem("trwc-geo"); } catch (e) {}
function geoEnabled() { try { return localStorage.getItem("trwc-geo-enabled") === "1"; } catch (e) { return false; } }
function geoHash(ip) {
  var s = String(ip || ""), h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
  return "h" + h.toString(16) + "-" + s.length;
}
function geoCache() {
  /* Cache is untrusted input (same-origin scripts / manual edits):
     only a plain object counts, entries are validated on read. */
  try {
    var c = JSON.parse(localStorage.getItem(GEO_KEY) || "{}");
    return c && typeof c === "object" && !Array.isArray(c) ? c : {};
  } catch (e) { return {}; }
}
function geoSave(c) {
  var keys = Object.keys(c);
  if (keys.length > 2000) keys.sort(function (a, b) { return ((c[a] && c[a].ts) || 0) - ((c[b] && c[b].ts) || 0); }).slice(0, keys.length - 2000).forEach(function (k) { delete c[k]; });
  try { localStorage.setItem(GEO_KEY, JSON.stringify(c)); } catch (e) {}
}
function geoCountry(ip) {
  var e = geoCache()[geoHash(ip)];
  return e && Date.now() - e.ts < GEO_TTL && /^[A-Z]{2}$/.test(e.c || "") ? e.c : "";
}
function isPrivateIp(ip) {
  ip = String(ip || "").toLowerCase();
  if (ip.indexOf(":") >= 0) return ip === "::1" || ip.indexOf("fe8") === 0 || ip.indexOf("fe9") === 0 || ip.indexOf("fea") === 0 || ip.indexOf("feb") === 0 || ip.indexOf("fc") === 0 || ip.indexOf("fd") === 0 || ip.indexOf("::ffff:") === 0 && isPrivateIp(ip.slice(7));
  var a = ip.split(".").map(Number);
  return a.length !== 4 || a[0] === 10 || a[0] === 127 || a[0] === 0 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168) || (a[0] === 169 && a[1] === 254) || (a[0] === 100 && a[1] >= 64 && a[1] <= 127);
}
/* Flat rectangular flag image (lipis flag-icons 4:3 SVG, no waving
   shading like flagcdn fixed-size PNGs) + Chinese country name;
   emoji flags render as plain letters on some platforms. Image
   load failure hides the img, the name stays. */
var COUNTRY_ZH = {CN:"中国",HK:"中国香港",MO:"中国澳门",TW:"中国台湾",JP:"日本",KR:"韩国",US:"美国",GB:"英国",DE:"德国",FR:"法国",NL:"荷兰",RU:"俄罗斯",SG:"新加坡",MY:"马来西亚",TH:"泰国",VN:"越南",PH:"菲律宾",ID:"印度尼西亚",IN:"印度",AU:"澳大利亚",CA:"加拿大",ES:"西班牙",IT:"意大利",SE:"瑞典",NO:"挪威",FI:"芬兰",DK:"丹麦",PL:"波兰",CZ:"捷克",AT:"奥地利",CH:"瑞士",BE:"比利时",IE:"爱尔兰",PT:"葡萄牙",GR:"希腊",TR:"土耳其",UA:"乌克兰",BR:"巴西",MX:"墨西哥",AR:"阿根廷",CL:"智利",PE:"秘鲁",CO:"哥伦比亚",ZA:"南非",EG:"埃及",NG:"尼日利亚",KE:"肯尼亚",IL:"以色列",AE:"阿联酋",SA:"沙特阿拉伯",QA:"卡塔尔",KW:"科威特",PK:"巴基斯坦",BD:"孟加拉国",LK:"斯里兰卡",NP:"尼泊尔",MM:"缅甸",KH:"柬埔寨",LA:"老挝",MN:"蒙古",KZ:"哈萨克斯坦",UZ:"乌兹别克斯坦",IR:"伊朗",IQ:"伊拉克",NZ:"新西兰",HU:"匈牙利",RO:"罗马尼亚",BG:"保加利亚",HR:"克罗地亚",RS:"塞尔维亚",SK:"斯洛伐克",SI:"斯洛文尼亚",LT:"立陶宛",LV:"拉脱维亚",EE:"爱沙尼亚",IS:"冰岛",LU:"卢森堡",MT:"马耳他",CY:"塞浦路斯"};
function countryName(cc) {
  if (COUNTRY_ZH[cc]) return COUNTRY_ZH[cc];
  try { var n = new Intl.DisplayNames(["zh-CN"], { type: "region" }).of(cc); if (n && n !== cc) return n; } catch (e) {}
  return cc;
}
function geoHtml(ip) {
  if (!geoEnabled()) return "";
  var cc = geoCountry(ip);
  if (!cc) return "";
  /* cc is validated /^[A-Z]{2}$/ on cache read; escape anyway so a
     tampered cache can never break out of the attribute/URL.
     referrerpolicy=no-referrer keeps the (possibly intranet) origin
     from leaking to the flag CDN. */
  return '<span class="geo-cell" title="' + esc(cc) + '"><img class="flag-rect" referrerpolicy="no-referrer" src="https://cdn.jsdelivr.net/gh/lipis/flag-icons@7.2.3/flags/4x3/' + esc(cc.toLowerCase()) + '.svg" alt="" loading="lazy" onerror="this.style.display=\'none\'">' + esc(countryName(cc)) + "</span>";
}
function geoPump() {
  if (geoActive >= 3 || !geoQueue.length) return;
  var wait = Math.max(0, geoLast + 1100 - Date.now(), geoBackoffUntil - Date.now());
  if (wait > 0) { setTimeout(geoPump, wait); return; }
  var ip = geoQueue.shift(); geoActive++; geoLast = Date.now();
  fetch("https://free.freeipapi.com/api/v1/json/" + encodeURIComponent(ip)).then(function (r) {
    if (r.status === 429) { geoBackoffUntil = Date.now() + 60000; throw new Error("429"); }
    return r.ok ? r.json() : null;
  }).then(function (d) {
    var cc = d && /^[A-Za-z]{2}$/.test(d.countryCode || "") ? d.countryCode.toUpperCase() : "";
    if (cc) {
      var c = geoCache(); c[geoHash(ip)] = { c: cc, ts: Date.now() }; geoSave(c);
      document.querySelectorAll("[data-geo-ip]").forEach(function (el) {
        if (el.dataset.geoIp === ip) el.innerHTML = geoHtml(ip);
      });
      if (state._detailCache && state._detailCache.tab === "peers") state._detailCache.html = $("#detail-body").innerHTML;
    }
  }).catch(function () {}).then(function () { geoActive--; delete geoPending[ip]; geoPump(); });
}
/* Peer table columns: country is its own column (flag + code from the
   online lookup above), address stays a plain IP:port. Column widths
   drag/persist/reset exactly like the main torrent table. */
var PEER_COLS = [
  { key: "country", w: 118, label: "国家" },
  { key: "address", w: 330, label: "地址" },
  { key: "client", w: 300, label: "客户端" },
  { key: "down", w: 150, label: "下载", cls: "num" },
  { key: "up", w: 150, label: "上传", cls: "num" },
  { key: "progress", w: 84, label: "进度", cls: "num" },
  { key: "flags", w: 80, label: "标志" }
];
var peerColWidths = {};
try { peerColWidths = JSON.parse(localStorage.getItem("trwc-peer-col-widths-v2") || "{}") || {}; } catch (e) {}
function peerColWidth(c) {
  var w = +peerColWidths[c.key];
  return w >= 36 && w <= 800 ? w : c.w;
}
function savePeerColWidths() {
  try { localStorage.setItem("trwc-peer-col-widths-v2", JSON.stringify(peerColWidths)); } catch (e) {}
}
function bindPeerCols() {
  document.querySelectorAll("#detail-body th[data-peer-key]").forEach(function (th) {
    var col = PEER_COLS.filter(function (c) { return c.key === th.dataset.peerKey; })[0];
    if (!col) return;
    th.style.width = peerColWidth(col) + "px";
    var handle = th.querySelector(".col-resize");
    if (!handle) return;
    handle.addEventListener("pointerdown", function (e) {
      e.preventDefault(); e.stopPropagation();
      var x0 = e.clientX, w0 = peerColWidth(col);
      document.body.classList.add("dragging");
      function move(ev) {
        var w = Math.min(800, Math.max(36, w0 + ev.clientX - x0));
        peerColWidths[col.key] = w;
        th.style.width = w + "px";
      }
      function up() {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.body.classList.remove("dragging");
        savePeerColWidths();
      }
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
    });
    handle.addEventListener("dblclick", function (e) {
      e.preventDefault(); e.stopPropagation();
      delete peerColWidths[col.key];
      savePeerColWidths();
      th.style.width = peerColWidth(col) + "px";
    });
  });
}
function geoLookup(peers) {
  if (!geoEnabled()) return;
  var seen = {};
  (peers || []).forEach(function (p) {
    var ip = p.address;
    if (!ip || seen[ip] || isPrivateIp(ip) || geoCountry(ip) || geoPending[ip]) return;
    seen[ip] = 1; geoPending[ip] = 1; geoQueue.push(ip);
  });
  geoPump();
}

/* ---------- detail panel ---------- */
var detailSeq = 0;
function renderDetail(fetchMore) {
  /* Tab highlight updates even with no torrent selected, otherwise the
     tabs look dead until a row is clicked. Only button[data-tab] are
     tabs: #detail-toggle lives in the same bar and must not be treated
     as one (it previously got its onclick overwritten by the tab loop,
     which also set detailTab=undefined and broke later detail loads). */
  if (!["general", "files", "peers", "trackers"].includes(state.detailTab)) state.detailTab = "general";
  document.querySelectorAll("#detail-tabs button[data-tab]").forEach(function (b) {
    b.classList.toggle("on", b.dataset.tab === state.detailTab);
  });
  var t = state.torrents[state.detailId];
  if (!t) { detailSeq++; $("#detail-name").textContent = ""; $("#detail-meta").innerHTML = "";
    $("#detail-body").textContent = "选中一个种子查看详情"; return; }
  if (t.hash_string) state._detailHash = t.hash_string;
  $("#detail-name").textContent = t.name;
  var dmap = { 0: ["已暂停", "paused"], 4: ["下载中", "down"], 6: ["做种中", "seed"] };
  var dm = t.error !== 0 ? ["错误", "error"] : warnOf(t) ? ["警告", "warn"]
    : dmap[t.status] || [STATUS[t.status] || "", "paused"];
  $("#detail-meta").innerHTML = '<span class="status-pill ' + dm[1] + '">' + dm[0] + "</span>" +
    '<span class="detail-sub">' + size1(t.total_size) +
    " · 分享率 " + F.ratio(F.ratioOf(t)) + "</span>";
  var body = $("#detail-body");
  if (state.detailTab === "general") {
    detailSeq++; // invalidate any pending files/peers/trackers fetch
    var err = errText(t);
    body.innerHTML = '<dl class="kv">' +
      "<dt>名称</dt><dd>" + esc(t.name) + "</dd>" +
      "<dt>状态</dt><dd>" + STATUS[t.status] + " · 进度 " + Math.round((t.percent_done || 0) * 1000) / 10 + "%</dd>" +
      "<dt>大小</dt><dd>" + F.size(t.total_size) + "（剩余 " + F.size(t.left_until_done) + "）</dd>" +
      "<dt>已下载/上传</dt><dd>" + F.size(t.downloaded_ever) + " / " + F.size(t.uploaded_ever) +
        " · 分享率 " + F.ratio(F.ratioOf(t)) + "</dd>" +
      "<dt>下载目录</dt><dd>" + esc(t.download_dir) + "</dd>" +
      "<dt>Hash</dt><dd>" + esc(t.hash_string) + "</dd>" +
      "<dt>下载/上传速度</dt><dd>" + F.speed(t.rate_download) + " / " + F.speed(t.rate_upload) + "</dd>" +
      "<dt>种子/下载用户</dt><dd>" + seeders(t) + " / " + leechers(t) + "</dd>" +
      "<dt>添加/完成/活动</dt><dd>" + F.time(t.added_date) + " / " + F.time(t.done_date) + " / " + F.time(t.activity_date) + "</dd>" +
      "<dt>创建者/创建时间</dt><dd>" + esc(t.creator || "-") + " / " + F.time(t.date_created) + "</dd>" +
      (t.comment ? "<dt>备注</dt><dd>" + esc(t.comment) + "</dd>" : "") +
      (err ? '<dt>错误</dt><dd class="err">' + esc(err) + "</dd>" : "") + "</dl>";
    return;
  }
  if (fetchMore === false && state._detailCache && state._detailCache.id === t.id &&
      state._detailCache.tab === state.detailTab) { body.innerHTML = state._detailCache.html; bindDetail(); return; }
  var fields = { files: ["files", "file_stats", "priorities", "wanted"],
                 peers: ["peers"], trackers: ["tracker_stats", "tracker_list"] }[state.detailTab];
  /* Sequence guard: fast torrent/tab switching must not let a stale
     response overwrite (or poison the cache of) the current detail. */
  var seq = ++detailSeq, reqId = t.id, reqTab = state.detailTab;
  rpc("torrent_get", { ids: [t.id], fields: fields }).then(function (r) {
    if (seq !== detailSeq || state.detailId !== reqId || state.detailTab !== reqTab) return;
    var d = (r.torrents || [])[0] || {}, html = "";
    if (reqTab === "files") {
      html = "<table><tr><th></th><th>文件</th><th class=num>大小</th><th class=num>已完成</th><th class=ctr>优先级</th></tr>" +
        (d.files || []).map(function (f, i) {
          var st = (d.file_stats || [])[i] || {};
          return '<tr><td class=ctr><input type="checkbox" class="file-wanted" data-i="' + i + '"' +
            (st.wanted ? " checked" : "") + '></td><td>' + esc(f.name) + '</td><td class=num>' + F.size(f.length) +
            '</td><td class=num>' + F.size(st.bytes_completed) + '</td><td class=ctr>' +
            ["低", "正常", "高"][(st.priority || 0) + 1] + "</td></tr>";
        }).join("") + "</table>";
    } else if (reqTab === "peers") {
      html = '<div class="geo-tools"><label><input type="checkbox" id="geo-toggle"' +
        (geoEnabled() ? " checked" : "") + "> 显示 Peer 国家</label>" +
        "<span>开启后会把活跃 Peer 的 IP 发送至 FreeIPAPI 查询国家；默认关闭，不发送任何 IP。</span></div>" +
        '<table class="peer-table"><tr>' + PEER_COLS.map(function (c) {
          return '<th class="' + (c.cls || "") + '" data-peer-key="' + c.key + '" style="width:' + peerColWidth(c) + 'px">' +
            c.label + '<span class="col-resize" title="拖动调整列宽，双击恢复默认"></span></th>';
        }).join("") + "</tr>" +
        (d.peers || []).map(function (p) {
          return '<tr><td><span data-geo-ip="' + esc(p.address) + '">' + geoHtml(p.address) + '</span></td><td class="muted-cell">' + esc(p.address) + ":" + p.port + "</td><td>" + esc(p.client_name) +
            '</td><td class=num>' + (p.rate_to_client ? F.speed(p.rate_to_client) : "—") +
            '</td><td class=num>' + (p.rate_to_peer ? F.speed(p.rate_to_peer) : "—") +
            '</td><td class=num>' + Math.round((p.progress || 0) * 100) + "%</td><td>" + esc(p.flag_str) + "</td></tr>";
        }).join("") + "</table>";
    } else {
      state._trackerList = d.tracker_list || "";
      html = '<div class="tracker-tools"><button id="tracker-add">添加</button>' +
        '<button id="tracker-edit">编辑</button><button id="tracker-remove">删除选中行</button>' +
        '<button id="tracker-replace-open">替换 Tracker</button></div>' +
        "<table><tr><th></th><th>Tracker</th><th class=ctr>状态</th><th class=ctr>种子</th><th class=ctr>下载</th><th>上次汇报</th><th>结果</th></tr>" +
        (d.tracker_stats || []).map(function (s) {
          return '<tr><td class=ctr><input type="checkbox" class="tracker-ck" data-announce="' + esc(s.announce) + '"></td><td>' + esc(F.maskTracker(s.announce)) + '</td><td class=ctr>' +
            ["未活动", "等待", "排队", "活动"][s.announce_state] + '</td><td class=ctr>' + s.seeder_count +
            '</td><td class=ctr>' + s.leecher_count + "</td><td>" + F.time(s.last_announce_time) +
            "</td><td>" + esc(s.last_announce_result) + "</td></tr>";
        }).join("") + "</table>";
    }
    state._detailCache = { id: reqId, tab: reqTab, html: html };
    /* Periodic detail refresh must not drop tracker rows the user
       has just checked for deletion. */
    var checked = {};
    body.querySelectorAll(".tracker-ck:checked").forEach(function (ck) {
      checked[ck.dataset.announce] = 1;
    });
    body.innerHTML = html; bindDetail();
    body.querySelectorAll(".tracker-ck").forEach(function (ck) {
      if (checked[ck.dataset.announce]) ck.checked = true;
    });
    if (reqTab === "peers") geoLookup(d.peers);
  }).catch(function (e) {
    if (seq === detailSeq) body.textContent = "加载详情失败: " + e.message;
  });
}
function saveTrackerList(list) {
  /* rpc-spec §3.2: tracker_add/remove/replace DEPRECATED, use tracker_list
     (string, one announce URL per line, blank line between tiers). */
  return rpc("torrent_set", { ids: [state.detailId], tracker_list: list })
    .then(function () { toast("Tracker 已保存"); state._detailCache = null; state.loaded = false; refresh(); return true; })
    .catch(function (e) { toastErr("保存 Tracker 失败: ", e); return false; });
}
function bindDetail() {
  bindPeerCols();
  var geoToggle = $("#geo-toggle");
  if (geoToggle) geoToggle.onchange = function () {
    try {
      if (geoToggle.checked) localStorage.setItem("trwc-geo-enabled", "1");
      else localStorage.removeItem("trwc-geo-enabled");
    } catch (e) {}
    if (!geoToggle.checked) { geoQueue = []; geoPending = {}; }
    state._detailCache = null; renderDetail(true);
  };
  var tAdd = $("#tracker-add"), tEdit = $("#tracker-edit"), tRemove = $("#tracker-remove"),
      tReplace = $("#tracker-replace-open");
  if (tAdd) tAdd.onclick = function () { openTrackerDlg(true); };
  if (tEdit) tEdit.onclick = function () { openTrackerDlg(false); };
  if (tReplace) tReplace.onclick = function () { openTrackerReplace("single"); };
  if (tRemove) tRemove.onclick = function () {
    var drop = {};
    document.querySelectorAll(".tracker-ck:checked").forEach(function (ck) { drop[ck.dataset.announce] = 1; });
    if (!Object.keys(drop).length) return toast("请先勾选要删除的 Tracker");
    var kept = (state._trackerList || "").split("\n").filter(function (l) { return !drop[l.trim()]; });
    saveTrackerList(kept.join("\n").replace(/\n{3,}/g, "\n\n").trim());
  };
  document.querySelectorAll(".file-wanted").forEach(function (ck) {
    ck.onchange = function () {
      var params = { ids: [state.detailId] };
      params[ck.checked ? "files_wanted" : "files_unwanted"] = [+ck.dataset.i]; // §3.2
      rpc("torrent_set", params).then(function () { toast("已更新文件选择"); })
        .catch(function (e) { toastErr("更新失败: ", e); ck.checked = !ck.checked; });
    };
  });
}

/* ---------- actions ---------- */
function act(method, ids) {
  if (!ids.length) { toast("请先选择种子"); return Promise.resolve(); }
  return rpc(method, { ids: ids }).then(refresh)
    .catch(function (e) { toastErr("操作失败: ", e); });
}
function openDlg(id) { var d = $(id); if (!d.open) d.showModal(); return d; }
function closeDlg(id) { var d = $(id); if (d && d.open) d.close(); }
/* Dialog OK buttons are type="button" and close only on success, so a
   validation/RPC failure keeps the dialog (and the typed input) open.
   Cancel buttons stay form method="dialog" submits. Implicit submit
   (Enter in an input) must not close either: route it to the OK
   button marked data-dlg-ok, or just swallow it. */
document.querySelectorAll("dialog form").forEach(function (form) {
  form.addEventListener("submit", function (e) {
    if (e.submitter) return; // explicit cancel/close button: let it close
    e.preventDefault();
    var ok = form.querySelector("[data-dlg-ok]");
    if (ok) ok.click();
  });
});

document.querySelectorAll("button[data-act]").forEach(function (btn) {
  btn.onclick = function () {
    var a = btn.dataset.act, ids = selectedIds();
    if (a === "start") act("torrent_start", ids);
    else if (a === "stop") act("torrent_stop", ids);
    else if (a === "verify") act("torrent_verify", ids);
    else if (a === "reannounce") act("torrent_reannounce", ids);
    else if (a === "start-all") rpc("torrent_start", {}).then(refresh).catch(function (e) { toastErr("", e); });
    else if (a === "stop-all") rpc("torrent_stop", {}).then(refresh).catch(function (e) { toastErr("", e); });
    else if (a === "reload") { state.loaded = false; refresh(); loadSession(); }
    else if (a === "alt-speed") {
      rpc("session_set", { alt_speed_enabled: !state.session.alt_speed_enabled })
        .then(loadSession).catch(function (e) { toastErr("", e); });
    }
    else if (a === "add") { $("#add-dir").value = state.session.download_dir || ""; openDlg("#dlg-add"); }
    else if (a === "remove") {
      if (!ids.length) return toast("请先选择种子");
      $("#remove-text").textContent = "确定删除选中的 " + ids.length + " 个种子？";
      openDlg("#dlg-remove");
    }
    else if (a === "rename") {
      var id = ids[0] || state.detailId;
      if (!id) return toast("请先选择种子");
      state._renameId = id; $("#rename-name").value = state.torrents[id].name; openDlg("#dlg-rename");
    }
    else if (a === "location") {
      if (!ids.length) return toast("请先选择种子");
      $("#loc-dir").value = state.torrents[ids[0]].download_dir || ""; openDlg("#dlg-location");
    }
    else if (a === "tracker-replace") openTrackerReplace(ids.length ? "selected" : "all");
    else if (a === "labels") {
      if (!ids.length) return toast("请先选择种子");
      $("#labels-text").value = (state.torrents[ids[0]].labels || []).join(", ");
      openDlg("#dlg-labels");
    }
    else if (a === "queue") showQueueMenu(btn);
    else if (a === "config") openConfig();
    hideMoreMenu();
  };
});
function hideMoreMenu() { var m = $("#more-menu"); if (m) m.hidden = true; }
$("#btn-more").onclick = function (e) {
  e.stopPropagation();
  var m = $("#more-menu"); m.hidden = !m.hidden;
};
document.addEventListener("click", function (e) {
  if (!e.target.closest || !e.target.closest("#more-wrap")) hideMoreMenu();
});
function showQueueMenu(btn) {
  var ids = selectedIds();
  if (!ids.length) return toast("请先选择种子");
  var r = btn.getBoundingClientRect();
  var items = [["queue_move_top", "队列排到最前"], ["queue_move_up", "队列向上移动"],
    ["queue_move_down", "队列向下移动"], ["queue_move_bottom", "队列排到最后"]];
  var menu = $("#ctx-menu");
  menu.innerHTML = items.map(function (it) {
    return '<div class="ctx-item" data-act="' + it[0] + '">' + ctxIcon(it[0]) + it[1] + "</div>";
  }).join("");
  menu.hidden = false;
  menu.style.left = Math.min(r.left, window.innerWidth - 220) + "px";
  menu.style.top = (r.bottom + 6) + "px";
  menu.querySelectorAll(".ctx-item").forEach(function (el) {
    el.onclick = function () { hideCtxMenu(); act(el.dataset.act, ids); };
  });
}
$("#btn-about").onclick = function () {
  var img = $("#about-logo"), src = $("#logo-icon");
  if (img && src && !img.src) img.src = src.src; // reuse embedded transparent gear logo
  var s = state.session;
  $("#about-tr-version").textContent = s && s.version
    ? "Transmission " + s.version + " · RPC " + (s.rpc_version_semver || "-")
    : "Transmission · RPC";
  openDlg("#dlg-about");
};
$("#add-ok").onclick = function () {
  var dir = $("#add-dir").value.trim(), paused = $("#add-paused").checked;
  var url = $("#add-url").value.trim(), files = $("#add-file").files;
  var jobs = [];
  /* One link per line: magnet / .torrent URL / v1 hash (40 hex or
     32-char base32) / v2 hash (64 hex). */
  F.parseAddLinks(url).forEach(function (link) {
    var p = { filename: link, paused: paused }; if (dir) p.download_dir = dir;
    jobs.push(rpc("torrent_add", p)); // §3.4
  });
  Array.prototype.forEach.call(files, function (file) {
    jobs.push(new Promise(function (resolve, reject) {
      var rd = new FileReader();
      rd.onload = function () {
        var metainfo = String(rd.result).split("base64,")[1];
        var p = { metainfo: metainfo, paused: paused }; if (dir) p.download_dir = dir;
        rpc("torrent_add", p).then(resolve, reject);
      };
      rd.readAsDataURL(file);
    }));
  });
  if (!jobs.length) { toast("请填写链接或选择文件"); return; }
  var btn = $("#add-ok"); btn.disabled = true;
  /* allSettled: one bad link must not hide that the rest were added. */
  Promise.allSettled(jobs).then(function (rs) {
    var okRs = rs.filter(function (r) { return r.status === "fulfilled"; });
    var dup = okRs.filter(function (r) { return r.value.torrent_duplicate; }).length;
    var failed = rs.length - okRs.length;
    toast("添加完成 " + (okRs.length - dup) + " 个" +
      (dup ? "，重复 " + dup + " 个" : "") +
      (failed ? "，失败 " + failed + " 个" : ""));
    if (!failed) closeDlg("#dlg-add");
    if (okRs.length) { state.loaded = false; refresh(); }
  }).then(function () { btn.disabled = false; });
};
$("#remove-ok").onclick = function () {
  rpc("torrent_remove", { ids: selectedIds(), delete_local_data: $("#remove-data").checked }) // §3.5
    .then(function () { closeDlg("#dlg-remove"); state.selected = {}; state._selHash = {}; state.loaded = false; refresh(); })
    .catch(function (e) { toastErr("删除失败: ", e); });
};
$("#rename-ok").onclick = function () {
  var id = state._renameId, name = $("#rename-name").value.trim();
  if (!name) return toast("名称不能为空");
  rpc("torrent_rename_path", { ids: [id], path: state.torrents[id].name, name: name }) // §3.7
    .then(function () { closeDlg("#dlg-rename"); state.loaded = false; refresh(); })
    .catch(function (e) { toastErr("重命名失败: ", e); });
};
$("#loc-ok").onclick = function () {
  var dir = $("#loc-dir").value.trim();
  if (!dir) return toast("目录不能为空");
  rpc("torrent_set_location", { ids: selectedIds(), location: dir, move: $("#loc-move").checked }) // §3.6
    .then(function () { closeDlg("#dlg-location"); state.loaded = false; refresh(); })
    .catch(function (e) { toastErr("更改目录失败: ", e); });
};

/* ---------- config dialog (§4.1 fields, snake_case) ---------- */
var CONFIG_FIELDS = [
  ["download_dir", "下载目录", "text"], ["incomplete_dir", "未完成目录", "text"],
  ["incomplete_dir_enabled", "启用未完成目录", "bool"], ["start_added_torrents", "添加后自动开始", "bool"],
  ["rename_partial_files", "未完成文件加 .part", "bool"], ["trash_original_torrent_files", "删除原始种子文件", "bool"],
  ["speed_limit_down_enabled", "启用下载限速", "bool"], ["speed_limit_down", "下载限速 kB/s", "num"],
  ["speed_limit_up_enabled", "启用上传限速", "bool"], ["speed_limit_up", "上传限速 kB/s", "num"],
  ["alt_speed_down", "备用下载 kB/s", "num"], ["alt_speed_up", "备用上传 kB/s", "num"],
  ["seed_ratio_limited", "启用分享率限制", "bool"], ["seed_ratio_limit", "分享率限制", "num"],
  ["idle_seeding_limit_enabled", "启用做种空闲限制", "bool"], ["idle_seeding_limit", "空闲分钟", "num"],
  ["download_queue_enabled", "启用下载队列", "bool"], ["download_queue_size", "下载队列大小", "num"],
  ["seed_queue_enabled", "启用做种队列", "bool"], ["seed_queue_size", "做种队列大小", "num"],
  ["peer_limit_global", "全局连接数", "num"], ["peer_limit_per_torrent", "单种连接数", "num"],
  ["peer_port", "监听端口", "num"], ["peer_port_random_on_start", "启动随机端口", "bool"],
  ["port_forwarding_enabled", "端口转发 UPnP/NAT-PMP", "bool"],
  ["dht_enabled", "DHT", "bool"], ["pex_enabled", "PeX", "bool"], ["lpd_enabled", "本地发现 LPD", "bool"],
  ["encryption", "加密", "select:required,preferred,allowed"],
  /* 缓存字段已弃用（rpc-spec §4.1，Transmission 5.0 移除，官方要求
     客户端立即停用），不再暴露或写入。 */
  ["blocklist_enabled", "启用黑名单", "bool"], ["blocklist_url", "黑名单 URL", "text"]
];
/* Config dialog layout (preview redesign): info bar + grouped rows,
   booleans as switches, limit rows merge switch + value + unit.
   Rendering only -- ids/types come from CONFIG_FIELDS and saving
   below is unchanged. Every CONFIG_FIELDS entry renders once. */
var CONFIG_GROUPS = [
  ["目录", [
    ["text", "download_dir"], ["text", "incomplete_dir"], ["bool", "incomplete_dir_enabled"]
  ]],
  ["行为", [
    ["bool2", "start_added_torrents", "rename_partial_files"],
    ["bool2", "trash_original_torrent_files", "peer_port_random_on_start"]
  ]],
  ["限速与做种", [
    ["limit", "下载限速", "speed_limit_down_enabled", "speed_limit_down", "kB/s"],
    ["limit", "上传限速", "speed_limit_up_enabled", "speed_limit_up", "kB/s"],
    ["pair", "备用限速", "alt_speed_down", "下 kB/s", "alt_speed_up", "上 kB/s"],
    ["limit", "分享率限制", "seed_ratio_limited", "seed_ratio_limit", "倍"],
    ["limit", "做种空闲限制", "idle_seeding_limit_enabled", "idle_seeding_limit", "分钟"]
  ]],
  ["队列与连接", [
    ["limit", "下载队列", "download_queue_enabled", "download_queue_size", "个"],
    ["limit", "做种队列", "seed_queue_enabled", "seed_queue_size", "个"],
    ["pair", "连接数", "peer_limit_global", "全局", "peer_limit_per_torrent", "单种"]
  ]],
  ["网络与高级", [
    ["num", "peer_port", ""], ["bool", "port_forwarding_enabled"],
    ["bool2", "dht_enabled", "pex_enabled"], ["bool", "lpd_enabled"],
    ["select", "encryption"],
    ["bool", "blocklist_enabled"], ["text", "blocklist_url"]
  ]]
];
function openConfig() {
  rpc("session_get", {}).then(function (s) {
    state.session = s;
    var def = {};
    CONFIG_FIELDS.forEach(function (f) { def[f[0]] = f; });
    function switchHtml(k) {
      return '<label class="switch"><input type="checkbox" id="cfg-' + k + '"' +
        (s[k] ? " checked" : "") + '><span></span></label>';
    }
    function numHtml(k) {
      return '<input class="cfg-num" type="text" inputmode="decimal" id="cfg-' + k +
        '" value="' + esc(s[k] == null ? "" : s[k]) + '">';
    }
    function rowHtml(r) {
      if (r[0] === "text") return '<div class="cfg-row"><label>' + def[r[1]][1] +
        '</label><input class="cfg-text" type="text" id="cfg-' + r[1] +
        '" value="' + esc(s[r[1]] == null ? "" : s[r[1]]) + '"></div>';
      if (r[0] === "bool") return '<div class="cfg-row"><label>' + def[r[1]][1] +
        "</label>" + switchHtml(r[1]) + "</div>";
      if (r[0] === "bool2") return '<div class="cfg-row two">' +
        [r[1], r[2]].map(function (k) {
          return '<span class="cfg-cell"><label>' + def[k][1] + "</label>" + switchHtml(k) + "</span>";
        }).join("") + "</div>";
      if (r[0] === "limit") return '<div class="cfg-row"><label>' + r[1] +
        '</label><span class="cfg-ctl">' + switchHtml(r[2]) + numHtml(r[3]) +
        '<small>' + r[4] + "</small></span></div>";
      if (r[0] === "pair") return '<div class="cfg-row"><label>' + r[1] +
        '</label><span class="cfg-ctl">' + numHtml(r[2]) + "<small>" + r[3] + "</small>" +
        numHtml(r[4]) + "<small>" + r[5] + "</small></span></div>";
      if (r[0] === "num") return '<div class="cfg-row"><label>' + def[r[1]][1] +
        '</label><span class="cfg-ctl">' + numHtml(r[1]) + "<small>" + r[2] + "</small></span></div>";
      if (r[0] === "select") return '<div class="cfg-row"><label>' + def[r[1]][1] +
        '</label><select class="cfg-select" id="cfg-' + r[1] + '">' +
        def[r[1]][2].slice(7).split(",").map(function (o) {
          return "<option" + (o === s[r[1]] ? " selected" : "") + ">" + o + "</option>";
        }).join("") + "</select></div>";
      return "";
    }
    $("#cfg-version-pill").textContent =
      (s.version || "") + " · RPC " + (s.rpc_version_semver || "");
    $("#config-fields").innerHTML =
      '<div class="cfg-info"><div><small>配置目录</small><b>' + esc(s.config_dir || "-") +
      '</b></div><div><small>下载目录可用空间</small><b>' + esc(state._free || "-") +
      "</b></div></div>" +
      CONFIG_GROUPS.map(function (g) {
        return '<div class="cfg-group">' + g[0] + "</div>" + g[1].map(rowHtml).join("");
      }).join("");
    openDlg("#dlg-config");
  }).catch(function (e) { toastErr("读取配置失败: ", e); });
}
$("#cfg-ok").onclick = function () {
  var params = {}, s = state.session, invalid = null;
  CONFIG_FIELDS.forEach(function (f) {
    if (invalid) return;
    var el = $("#cfg-" + f[0]); if (!el) return;
    var v = f[2] === "bool" ? el.checked : el.value.trim();
    if (f[2] === "num") {
      /* Empty = unchanged (skip, never write 0); integers rounded,
         port 1-65535, others non-negative; one invalid value aborts
         the whole save with the dialog left open. */
      var r = F.configNum(f[0], v);
      if (r.error) { invalid = f[1] + "：" + r.error; return; }
      if (r.skip) return;
      v = r.value;
    }
    if (v === s[f[0]]) return;
    // never write empty directory/url values back (adaptation requirement)
    if (typeof v === "string" && v === "" && /(_dir|_url|_filename)$/.test(f[0])) return;
    params[f[0]] = v;
  });
  if (invalid) { toast(invalid); return; }
  if (!Object.keys(params).length) { toast("没有改动"); closeDlg("#dlg-config"); return; }
  rpc("session_set", params).then(function () {
    toast("配置已保存"); closeDlg("#dlg-config"); loadSession();
  }).catch(function (e) { toastErr("保存失败: ", e); });
};
$("#cfg-port-test").onclick = function () {
  toast("正在测试端口…");
  /* rpc-spec §4.4: omitting ip_protocol is the pre-4.1 behaviour
     (whichever protocol the OS picked, "frankly not very useful");
     test IPv4 and IPv6 explicitly and report both. */
  Promise.all(["ipv4", "ipv6"].map(function (p) {
    return rpc("port_test", { ip_protocol: p }).then(function (r) {
      return p.toUpperCase() + (r.port_is_open ? " 开放" : " 未开放");
    }, function () { return p.toUpperCase() + " 测试失败"; });
  })).then(function (parts) { toast("端口：" + parts.join(" · ")); });
};
$("#cfg-blocklist").onclick = function () {
  rpc("blocklist_update", {}).then(function (r) { toast("黑名单已更新，共 " + r.blocklist_size + " 条"); })
    .catch(function (e) { toastErr("黑名单更新失败: ", e); });
};


/* ---------- context menu (old theme showContextMenu "torrent-list") ----------
   Old items: start, pause, -, rename, remove, recheck, -, morepeers
   (reannounce), changeDownloadDir, copyPath, -, queue move
   top/up/down/bottom, magnetLink, -, setLabels. Menu acts on the
   checked set; right-click with nothing checked checks the row first. */
function copyText(text, okMsg) {
  function done() { toast(okMsg); }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { fallback(); });
  } else fallback();
  function fallback() {
    var ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); done(); } catch (e) { toast(text); }
    ta.remove();
  }
}
var CTX_ICONS = {
  start: '<path d="M7 5v14l11-7z"/>', stop: '<path d="M8 5v14M16 5v14"/>',
  location: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  "tracker-replace": '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
  labels: '<path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8.5" cy="8.5" r="1.4"/>',
  rename: '<path d="M5 19h4L20 8l-4-4L5 15z"/><path d="m13.5 6.5 4 4"/>',
  verify: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  reannounce: '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4"/>',
  "copy-path": '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  "copy-magnet": '<path d="M6 3v8a6 6 0 0 0 12 0V3"/><path d="M6 3h4v5H6zM14 3h4v5h-4z"/>',
  trackers: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/>',
  remove: '<path d="M5 7h14M10 7V5h4v2m-7 0 1 13h8l1-13M10 11v6M14 11v6"/>'
};
function ctxIcon(act) {
  var d = CTX_ICONS[act] || (act.indexOf("queue_move") === 0
    ? '<path d="m12 4 9 5-9 5-9-5z"/><path d="m3 14 9 5 9-5"/>' : "");
  return '<svg viewBox="0 0 24 24" aria-hidden="true">' + d + "</svg>";
}
function hideCtxMenu() { $("#ctx-menu").hidden = true; }
function showCtxMenu(x, y) {
  var ids = selectedIds();
  var items = [
    ["start", "开始"], ["stop", "暂停"], ["location", "改目录"],
    ["tracker-replace", "替换 Tracker"], ["labels", "设置标签"],
    ["queue_move_top", "队列排到最前"], ["queue_move_up", "队列向上移动"],
    ["queue_move_down", "队列向下移动"], ["queue_move_bottom", "队列排到最后"],
    "-", ["rename", "改名"], ["verify", "校验"],
    ["reannounce", "获取更多Peer"], ["copy-path", "复制保存目录到剪切板"],
    ["copy-magnet", "复制磁力链接到剪切板"], ["trackers", "编辑 Tracker"],
    "-", ["remove", "删除"]
  ];
  var menu = $("#ctx-menu");
  menu.innerHTML = items.map(function (it) {
    return it === "-" ? '<div class="ctx-sep"></div>'
      : '<div class="ctx-item" data-act="' + it[0] + '">' + ctxIcon(it[0]) + it[1] + "</div>";
  }).join("");
  menu.hidden = false;
  menu.style.left = Math.min(x, window.innerWidth - 224) + "px";
  menu.style.top = Math.min(y, window.innerHeight - menu.offsetHeight - 8) + "px";
  menu.querySelectorAll(".ctx-item").forEach(function (el) {
    el.onclick = function () { hideCtxMenu(); ctxAction(el.dataset.act, ids); };
  });
}
function ctxAction(a, ids) {
  if (["start", "stop", "verify", "reannounce", "rename", "remove", "location"].indexOf(a) >= 0) {
    var btn = document.querySelector('button[data-act="' + a + '"]');
    if (btn) btn.click(); // reuse toolbar path incl. remove confirm dialog
    return;
  }
  if (a.indexOf("queue_move_") === 0) { act(a, ids); return; }
  var t = state.torrents[ids[0]];
  if (!t) return;
  if (a === "copy-path") copyText(t.download_dir || "", "已复制保存目录");
  else if (a === "copy-magnet") {
    rpc("torrent_get", { ids: ids, fields: ["magnet_link"] }).then(function (r) {
      var links = (r.torrents || []).map(function (x) { return x.magnet_link; }).filter(Boolean);
      if (links.length) copyText(links.join("\n"), "已复制磁力链接");
      else copyText(ids.map(function (id) {
        var x = state.torrents[id];
        return "magnet:?xt=urn:btih:" + x.hash_string + "&dn=" + encodeURIComponent(x.name);
      }).join("\n"), "已复制磁力链接");
    }).catch(function (e) { toastErr("获取磁力链接失败: ", e); });
  }
  else if (a === "labels") {
    $("#labels-text").value = (t.labels || []).join(", ");
    openDlg("#dlg-labels");
  }
  else if (a === "tracker-replace") {
    openTrackerReplace(ids.length > 1 ? "selected" : "single", ids[0]);
  }
  else if (a === "trackers") {
    state.detailId = ids[0]; state.detailTab = "trackers"; state._detailCache = null;
    renderDetail();
    rpc("torrent_get", { ids: [ids[0]], fields: ["tracker_list"] }).then(function (r) {
      state._trackerList = ((r.torrents || [])[0] || {}).tracker_list || "";
      openTrackerDlg(false);
    }).catch(function (e) { toastErr("读取 Tracker 失败: ", e); });
  }
}
document.addEventListener("click", function (e) {
  if (!e.target.closest || !e.target.closest("#ctx-menu")) hideCtxMenu();
});
document.addEventListener("keydown", function (e) { if (e.key === "Escape") hideCtxMenu(); });
$("#labels-ok").onclick = function () {
  var labels = $("#labels-text").value.split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean);
  rpc("torrent_set", { ids: selectedIds(), labels: labels }) // §3.2 labels
    .then(function () { toast("标签已保存"); closeDlg("#dlg-labels"); state.loaded = false; refresh(); })
    .catch(function (e) { toastErr("保存标签失败: ", e); });
};
function openTrackerDlg(addOnly) {
  state._trackerAddOnly = !!addOnly;
  $("#trackers-text").value = addOnly ? "" : (state._trackerList || "");
  openDlg("#dlg-trackers");
}
$("#trackers-ok").onclick = function () {
  var text = $("#trackers-text").value.trim();
  if (state._trackerAddOnly) {
    var cur = (state._trackerList || "").trim();
    var existing = {};
    cur.split("\n").forEach(function (l) { if (l.trim()) existing[l.trim()] = 1; });
    var add = text.split("\n").map(function (l) { return l.trim(); })
      .filter(function (l) { return /^[a-z]+:\/\//i.test(l) && !existing[l]; });
    if (!add.length) return toast("没有新的 Tracker");
    /* Blank line separates tiers (rpc-spec §3.2): added trackers form
       ONE new tier together, not one tier each. */
    text = (cur ? cur + "\n\n" : "") + add.join("\n");
  }
  saveTrackerList(text).then(function (ok) { if (ok) closeDlg("#dlg-trackers"); });
};

/* ---------- tracker replace (single / selected / all) ----------
   Interface follows the old theme dialog-system-replaceTracker
   (title 替换 Tracker 地址, 原/新 Tracker, tip), but the logic is fixed:
   the old searchAndReplaceTrackers only matched announce URLs EXACTLY
   equal to the old value, grouped torrents by trackerStats index and
   wrote via the deprecated torrent-set trackerReplace [index, url] --
   a domain fragment never matched, and a different index per torrent
   replaced the wrong tracker. Here old/new are separate fields and the
   replace is a literal substring replace (MoviePilot TrackerEditor
   logic), applied to each torrent's own tracker_list and written back
   per torrent via torrent_set tracker_list (rpc-spec §3.2). The
   格式化 buttons reduce a pasted tracker URL to its host (port kept).
   Torrents with no hit are never written back; counts are per torrent
   and per announce line. */
var TR_OLD_KEY = "trwc-tracker-replace-old";
var TR_NEW_KEY = "trwc-tracker-replace-new";
var TR_RULES_KEY = "trwc-tracker-rules"; // legacy multi-line rules, migrated on open
function trScope() {
  var el = document.querySelector('input[name="tr-scope"]:checked');
  return el ? el.value : "selected";
}
function trScopeIds(scope) {
  if (scope === "all") return null; // null = every torrent (no ids filter)
  if (scope === "single") {
    var id = state._trSingleId || state.detailId || selectedIds()[0];
    return id ? [id] : [];
  }
  return selectedIds();
}
function trResetPreview(msg) {
  state._trPlan = null;
  $("#tr-exec").disabled = true;
  $("#tr-preview").textContent = msg || "";
}
function trScopeInfo() {
  var sel = selectedIds().length, total = Object.keys(state.torrents).length;
  var single = state._trSingleId || state.detailId || selectedIds()[0];
  var name = single && state.torrents[single] ? state.torrents[single].name : "未选中";
  $("#tr-scope-info").textContent =
    "单个：" + name + " · 选中 " + sel + " 个 · 全部 " + total + " 个";
}
function openTrackerReplace(scope, singleId) {
  state._trSingleId = singleId || null;
  try {
    var oldV = localStorage.getItem(TR_OLD_KEY), newV = localStorage.getItem(TR_NEW_KEY);
    if (oldV !== null || newV !== null) {
      // sanitize anything stored by older versions: host only, so a
      // full announce URL (with passkey) never stays in localStorage
      oldV = F.trackerHost(oldV || ""); newV = F.trackerHost(newV || "");
      localStorage.setItem(TR_OLD_KEY, oldV);
      localStorage.setItem(TR_NEW_KEY, newV);
    }
    if (oldV === null && newV === null) {
      // migrate the first legacy "old|new" rule into the two fields
      var legacy = (localStorage.getItem(TR_RULES_KEY) || "").split(/\r?\n/)
        .map(function (l) { return l.trim(); })
        .filter(function (l) { return l && l.charAt(0) !== "#" && l.indexOf("|") > 0; })[0];
      if (legacy) {
        var at = legacy.indexOf("|");
        oldV = F.trackerHost(legacy.slice(0, at).trim());
        newV = F.trackerHost(legacy.slice(at + 1).trim());
      }
      localStorage.removeItem(TR_RULES_KEY); // legacy rules may hold passkeys
    }
    $("#tr-old").value = oldV || "";
    $("#tr-new").value = newV || "";
  } catch (e) {}
  document.querySelectorAll('input[name="tr-scope"]').forEach(function (r) {
    r.checked = r.value === scope;
  });
  trScopeInfo();
  trResetPreview("");
  openDlg("#dlg-tracker-replace");
}
function trReadRule() {
  var from = $("#tr-old").value.trim(), to = $("#tr-new").value.trim();
  try {
    // persist host only: the full text may be an announce URL with a
    // passkey, which must never land in localStorage. The in-memory
    // rule below still uses the typed text for this session.
    localStorage.setItem(TR_OLD_KEY, F.trackerHost(from));
    localStorage.setItem(TR_NEW_KEY, F.trackerHost(to));
  } catch (e) {}
  if (!from) return { error: "请填写旧 Tracker。" };
  if (!to) return { error: "请填写新 Tracker。" };
  if (from === to) return { error: "旧 Tracker 与新 Tracker 相同，无需替换。" };
  return { rules: [{ from: from, to: to }] };
}
function previewTrackerReplace() {
  var parsed = trReadRule();
  if (parsed.error) {
    trResetPreview(parsed.error);
    return Promise.resolve(null);
  }
  var scope = trScope(), ids = trScopeIds(scope);
  if (ids && !ids.length) {
    trResetPreview(scope === "single" ? "请先选中一个种子。" : "没有选中的种子，请先勾选或改选全部。");
    return Promise.resolve(null);
  }
  $("#tr-preview").textContent = "正在扫描…";
  $("#tr-exec").disabled = true;
  var params = { fields: ["id", "name", "tracker_list"] };
  if (ids) params.ids = ids;
  return rpc("torrent_get", params).then(function (r) {
    var plan = [], hitLines = 0, examples = [];
    (r.torrents || []).forEach(function (t) {
      var res = F.applyTrackerRules(t.tracker_list || "", parsed.rules);
      if (!res.hits) return; // no hit: never written back
      plan.push({ id: t.id, name: t.name, list: res.list, hits: res.hits,
        orig: t.tracker_list || "" });
      hitLines += res.hits;
      res.examples.forEach(function (ex) {
        if (examples.length < 5) examples.push({ name: t.name, from: ex.from, to: ex.to });
      });
    });
    state._trPlan = plan;
    state._trRules = parsed.rules;
    var scanned = (r.torrents || []).length;
    if (!plan.length) {
      trResetPreview("扫描 " + scanned + " 个种子，未找到符合条件的 Tracker。");
      state._trPlan = plan;
      return plan;
    }
    $("#tr-preview").innerHTML =
      '<p class="tr-hit">预览命中 <b>' + plan.length + "</b> 个种子 · <b>" +
      hitLines + '</b> 条 Tracker <small>（扫描 ' + scanned + " 个，确认后执行）</small></p>" +
      examples.map(function (ex) {
        return '<div class="tr-example">' +
          '<p class="tr-example-old"><span>旧</span><code>' + esc(F.maskTracker(ex.from)) + "</code></p>" +
          '<p class="tr-example-new"><span>新</span><code>' + esc(F.maskTracker(ex.to)) + "</code></p></div>";
      }).join("");
    $("#tr-exec").disabled = false;
    return plan;
  }).catch(function (e) {
    trResetPreview("扫描失败：" + (e && e.message ? e.message : e));
    return null;
  });
}
function execTrackerReplace() {
  var plan = state._trPlan, rules = state._trRules;
  if (!plan || !plan.length) return Promise.resolve(null);
  state._trPlan = null; // one preview, one execution
  var btn = $("#tr-exec");
  btn.disabled = true;
  var doneTorrents = 0, doneLines = 0, failed = 0, changed = 0, i = 0;
  $("#tr-preview").textContent = "执行前复核 Tracker…";
  /* Re-read before writing: if another client changed a torrent's
     tracker_list after preview, re-apply the rule to the CURRENT
     list (or skip when it no longer matches) instead of overwriting
     their change with the stale previewed list. */
  return rpc("torrent_get", { ids: plan.map(function (p) { return p.id; }),
    fields: ["id", "tracker_list"] }).then(function (r) {
    var current = {};
    (r.torrents || []).forEach(function (t) { current[t.id] = t.tracker_list || ""; });
    var finalPlan = [];
    plan.forEach(function (item) {
      if (!(item.id in current)) { changed++; return; }
      if (current[item.id] === item.orig) { finalPlan.push(item); return; }
      var res = F.applyTrackerRules(current[item.id], rules);
      if (!res.hits) { changed++; return; }
      finalPlan.push({ id: item.id, name: item.name, list: res.list, hits: res.hits });
    });
    plan = finalPlan;
    return step();
  }).catch(function (e) {
    $("#tr-preview").textContent = "复核失败，未执行：" + (e && e.message ? e.message : e);
    return null;
  });
  function step() {
    if (i >= plan.length) {
      var msg = "替换完成：改了 " + doneTorrents + " 个种子、" + doneLines + " 条 Tracker" +
        (changed ? "，" + changed + " 个因预览后被修改已跳过" : "") +
        (failed ? "，" + failed + " 个失败" : "") + "。";
      $("#tr-preview").textContent = msg;
      toast(msg);
      state._detailCache = null; state.loaded = false; refresh();
      return { torrents: doneTorrents, lines: doneLines, failed: failed, changed: changed };
    }
    var item = plan[i++];
    $("#tr-preview").textContent = "正在执行 " + i + " / " + plan.length + "…";
    return rpc("torrent_set", { ids: [item.id], tracker_list: item.list }) // §3.2
      .then(function () { doneTorrents++; doneLines += item.hits; },
            function () { failed++; })
      .then(step);
  }
}
$("#tr-preview-btn").onclick = function () { previewTrackerReplace(); };
$("#tr-exec").onclick = function () { execTrackerReplace(); };
["#tr-old", "#tr-new"].forEach(function (sel) {
  $(sel).addEventListener("input", function () { trResetPreview(""); });
});
document.querySelectorAll(".tr-format").forEach(function (btn) {
  btn.onclick = function () {
    var input = document.getElementById(btn.dataset.target);
    var host = F.trackerHost(input.value);
    if (!host) { toast("无法提取域名，请检查 Tracker 地址"); return; }
    input.value = host;
    trResetPreview("");
    input.focus();
  };
});
document.querySelectorAll('input[name="tr-scope"]').forEach(function (r) {
  r.addEventListener("change", function () { trScopeInfo(); trResetPreview(""); });
});


/* ---------- day/night theme (remembered) ---------- */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("trwc-theme", t); } catch (e) {}
  var icon = t === "light" ? "☾" : "☀";
  $("#btn-theme").textContent = icon;
  $("#login-theme").textContent = icon;
}
function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
}
$("#btn-theme").onclick = toggleTheme;
$("#login-theme").onclick = toggleTheme;
applyTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");

/* ---------- misc wiring ---------- */
var searchTimer = null;
$("#search").oninput = function () {
  var v = this.value.trim().toLowerCase();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(function () {
    state.search = v; state.page = 1; render();
  }, 150);
};
$("#page-prev").onclick = function () { if (state.page > 1) { state.page--; render(); } };
$("#page-next").onclick = function () { state.page++; render(); };
$("#page-size").onchange = function () { state.pageSize = +this.value; state.page = 1; render(); };
/* Detail height drag + collapse: old theme EasyUI layout south region
   split:true,collapsed:true (index.html attribute layout), persisted. */
(function () {
  var detail = $("#detail"), split = $("#detail-split"), toggle = $("#detail-toggle");
  var MIN = 80, MAX = 600;
  var savedH = parseInt(localStorage.getItem("trwc-detail-height") || "", 10);
  if (savedH >= MIN && savedH <= MAX) detail.style.height = savedH + "px";
  function applyCollapsed(c) {
    detail.classList.toggle("collapsed", c);
    toggle.classList.toggle("up", c);
    try { localStorage.setItem("trwc-detail-collapsed", c ? "1" : "0"); } catch (e) {}
  }
  applyCollapsed(localStorage.getItem("trwc-detail-collapsed") === "1");
  toggle.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
  toggle.onclick = function () { applyCollapsed(!detail.classList.contains("collapsed")); };
  split.addEventListener("pointerdown", function (e) {
    e.preventDefault();
    if (detail.classList.contains("collapsed")) applyCollapsed(false);
    var y0 = e.clientY, h0 = detail.offsetHeight;
    document.body.classList.add("dragging-y");
    function move(ev) {
      var h = Math.min(MAX, Math.max(MIN, h0 + (y0 - ev.clientY)));
      detail.style.height = h + "px";
    }
    function up() {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.body.classList.remove("dragging-y");
      try { localStorage.setItem("trwc-detail-height", String(detail.offsetHeight)); } catch (err) {}
    }
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });
})();
document.querySelectorAll("#detail-tabs button[data-tab]").forEach(function (b) {
  b.onclick = function () { state.detailTab = b.dataset.tab; state._detailCache = null; renderDetail(); };
});
function setTimer() {
  // Fixed 5s auto-refresh like the official web UI (no interval picker);
  // schedule the next refresh only after the previous one finishes, so a
  // slow refresh cannot queue up behind setInterval and freeze the speeds
  clearTimeout(state.timer);
  if (state.loginVisible) return; // no polling behind the login card
  state.timer = setTimeout(function () {
    refresh().then(setTimer, setTimer);
  }, 5000);
}

/* ---------- login page (centered card, Basic Auth kept) ----------
   Credentials are kept only as the base64 Authorization value in
   sessionStorage (encoding, not encryption; cleared when the tab
   closes). Plaintext username/password are never stored or logged.
   Instances without auth answer the first probe directly and the card
   never shows. */
var appStarted = false;
function showLogin(msg) {
  clearTimeout(state.timer);
  var overlay = $("#login-overlay"), err = $("#login-error");
  if (msg) { err.textContent = msg; err.hidden = false; }
  else err.hidden = true;
  if (state.loginVisible) return; // already up: do not steal focus while typing
  state.loginVisible = true;
  overlay.hidden = false;
  var user = $("#login-user");
  (user.value ? $("#login-pass") : user).focus();
}
function hideLogin() {
  state.loginVisible = false;
  $("#login-overlay").hidden = true;
  $("#login-error").hidden = true;
}
function startApp() {
  hideLogin();
  updateLogoutBtn();
  state.loaded = false;
  refresh().then(setTimer, setTimer);
  appStarted = true;
}
/* Logout: Basic Auth is stateless, so this only drops the stored
   credentials (sessionStorage) and returns to the login card --
   the shared-computer escape hatch. Button shows only when
   credentials are actually stored (no-auth instances never see it). */
function updateLogoutBtn() { $("#btn-logout").hidden = !TrRpc.hasCredentials(); }
$("#btn-logout").onclick = function () {
  TrRpc.clearCredentials();
  state.hadCredentials = false;
  $("#login-pass").value = "";
  updateLogoutBtn();
  showLogin("");
};
TrRpc.onUnauthorized(function () {
  // rpc.js has already cleared the stored credentials
  updateLogoutBtn();
  if (state.loginAttempt) return; // submit handler shows the error
  showLogin(appStarted || state.hadCredentials ? "登录已失效，请重新登录" : "");
});
$("#login-card").onsubmit = function (ev) {
  ev.preventDefault(); // also covers Enter-key submit
  if (state.loginAttempt) return;
  var user = $("#login-user").value.trim();
  var pass = $("#login-pass").value;
  if (!user) { showLogin("请输入账号"); $("#login-user").focus(); return; }
  state.loginAttempt = true;
  var btn = $("#login-btn");
  btn.disabled = true; btn.textContent = "登录中…";
  TrRpc.setCredentials(user, pass);
  $("#login-pass").value = ""; // drop the plaintext from the DOM at once
  function done() { state.loginAttempt = false; btn.disabled = false; btn.textContent = "登录"; }
  rpc("session_get", {}).then(function (r) {
    done();
    state.hadCredentials = true;
    applySession(r);
    startApp();
  }, function (e) {
    done();
    showLogin(e && e.unauthorized ? "账号或密码错误，请重试" : "连接失败：" + (e && e.message ? e.message : e));
    $("#login-pass").focus();
  });
};
/* Boot: probe once. No-auth instance -> straight in; 401 -> login card
   (via onUnauthorized); other failures -> toast + normal refresh loop. */
state.hadCredentials = TrRpc.hasCredentials();
loadSession().then(function (ok) {
  if (ok || !state.loginVisible) startApp();
});
