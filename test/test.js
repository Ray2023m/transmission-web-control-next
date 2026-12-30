// Verification: loads the real web/rpc.js + format.js against a mock
// JSON-RPC 2.0 server, asserts wire format and formatting rules.
const assert = require("assert");
const { server, requests, authHeaders, setAuth, expireSession } = require("./mock-rpc");
global.location = { search: "" };
const sessionStore = {};
global.sessionStorage = {
  getItem: k => (k in sessionStore ? sessionStore[k] : null),
  setItem: (k, v) => { sessionStore[k] = String(v); },
  removeItem: k => { delete sessionStore[k]; }
};
require("../web/format.js");
require("../web/rpc.js");
const F = globalThis.TrFormat, rpc = globalThis.TrRpc.call;
let pass = 0;
function ok(name, cond) { assert(cond, name); console.log("PASS", name); pass++; }

server.listen(0, async () => {
  const port = server.address().port;
  globalThis.TrRpc.setEndpoint(`http://127.0.0.1:${port}/transmission/rpc`);
  try {
    // formatting requirements
    ok("ratio long decimal -> 0.015", F.ratio(0.0149047619047619) === "0.015");
    ok("ratio -1 -> -", F.ratio(-1) === "-");
    ok("ratio -2 -> ∞", F.ratio(-2) === "∞");
    ok("size 0 -> 0 B", F.size(0) === "0 B");
    ok("time 0 -> -", F.time(0) === "-");

    // folder tree, old theme口径: path segments as tree nodes, ancestor
    // counts include descendants (collection subdirs under one folder)
    const base = "/media/downloads/FRDS/DouBanCollection";
    const tree = F.folderTree([
      base + "/终结者合集", base + "/终结者合集/", base + "/X战警合集",
      base, "/media/downloads/保种"
    ]);
    const media = tree.children.media, downloads = media.children.downloads;
    const frds = downloads.children.FRDS, coll = frds.children.DouBanCollection;
    ok("folder tree media count includes all", media.count === 5);
    ok("folder tree downloads count", downloads.count === 5);
    ok("folder tree FRDS count", frds.count === 4);
    ok("folder tree collection is one group", coll.count === 4 && coll.path === base);
    ok("folder tree subdir counts", coll.children["终结者合集"].count === 2 &&
       coll.children["X战警合集"].count === 1);
    ok("folderMatch subtree", F.folderMatch(base + "/终结者合集", base) === true);
    ok("folderMatch exact + trailing slash", F.folderMatch(base + "/", base) === true);
    ok("folderMatch sibling excluded", F.folderMatch(base + "/X战警合集", base + "/终结者合集") === false);
    ok("folderMatch prefix-name excluded", F.folderMatch(base + "2/movie", base) === false);

    // realtime speed: incremental merge updates rates, drops stale rates
    const cache = {};
    F.mergeTorrents(cache, [{ id: 1, name: "A", rate_download: 102400, rate_upload: 512000 }], [], false);
    const speed1 = F.speed(cache[1].rate_upload);
    F.mergeTorrents(cache, [{ id: 1, rate_download: 204800, rate_upload: 1024000 }], [], true);
    const speed2 = F.speed(cache[1].rate_upload);
    ok("speed updates on refresh (official floor KBps)", speed1 === "512 kB/s" && speed2 === "1.02 MB/s" && speed1 !== speed2);
    ok("slim merge keeps base fields", cache[1].name === "A" && cache[1].rate_download === 204800);
    F.mergeTorrents(cache, [], [], true); // torrent no longer recently active
    ok("stale speed drops to 0", cache[1].rate_upload === 0 && cache[1].rate_download === 0 &&
       F.speed(cache[1].rate_upload) === "0 kB/s");
    F.mergeTorrents(cache, [{ id: 2, name: "B", rate_upload: 1000 }], [1], true);
    ok("removed torrent deleted", !cache[1] && cache[2].name === "B");

    // session_get (409 CSRF handshake handled inside rpc.js)
    const s = await rpc("session_get", {});
    ok("session_get version", s.version.startsWith("4.1.5"));
    ok("session_get rpc_version_semver", s.rpc_version_semver === "6.0.1");
    ok("session_get encryption=allowed (new value)", s.encryption === "allowed");

    // torrent_get full + recently_active
    const fields = ["id", "name", "upload_ratio", "activity_date", "tracker_stats", "error_string"];
    const r1 = await rpc("torrent_get", { fields });
    ok("torrent_get returns 2", r1.torrents.length === 2);
    const r2 = await rpc("torrent_get", { fields, ids: "recently_active" });
    ok("recently_active removed array", Array.isArray(r2.removed));

    // torrent_add / duplicate
    const add = await rpc("torrent_add", { filename: "magnet:?xt=urn:btih:abc", download_dir: "/downloads", paused: false });
    ok("torrent_add -> torrent_added", !!add.torrent_added);
    const dup = await rpc("torrent_add", { filename: "dup.torrent" });
    ok("torrent_add duplicate -> torrent_duplicate", !!dup.torrent_duplicate);

    // session_set / free_space / port_test / stats / actions
    await rpc("session_set", { alt_speed_enabled: true, cache_size_mib: 8 });
    const fsr = await rpc("free_space", { path: "/downloads" });
    ok("free_space size_bytes", fsr.size_bytes > 0);
    const pt = await rpc("port_test", {});
    ok("port_test port_is_open", pt.port_is_open === true);
    const st = await rpc("session_stats", {});
    ok("session_stats torrent_count", st.torrent_count === 2);
    for (const m of ["torrent_start", "torrent_stop", "torrent_verify", "torrent_reannounce",
                     "queue_move_top", "blocklist_update", "session_close"])
      await rpc(m, m.startsWith("torrent_") || m.startsWith("queue_") ? { ids: [1] } : {});
    await rpc("torrent_set", { ids: [1], files_wanted: [0], tracker_list: "https://t.example/announce" });
    await rpc("torrent_set_location", { ids: [1], location: "/media", move: true });
    await rpc("torrent_rename_path", { ids: [1], path: "Ubuntu ISO", name: "Ubuntu" });
    await rpc("torrent_remove", { ids: [2], delete_local_data: false });


    // ---- login page / Basic Auth (mock credentials, generated per run) ----
    const fs = require("fs");
    const html = fs.readFileSync(__dirname + "/../web/index.html", "utf8");
    const appSrc = fs.readFileSync(__dirname + "/../web/app.js", "utf8");
    const rpcSrc = fs.readFileSync(__dirname + "/../web/rpc.js", "utf8");
    const css = fs.readFileSync(__dirname + "/../web/style.css", "utf8");
    ok("login card in page (user/pass/button/error)",
       ["login-overlay", "login-card", "login-user", "login-pass", "login-btn", "login-error"]
         .every(id => html.includes('id="' + id + '"')));
    ok("login card centered overlay",
       /#login-overlay\{[^}]*position:fixed[^}]*align-items:center[^}]*justify-content:center/.test(css));
    ok("login form submit (Enter) + 401 handler wired",
       appSrc.includes('$("#login-card").onsubmit') && appSrc.includes("onUnauthorized") &&
       appSrc.includes("showLogin"));
    ok("credentials in sessionStorage only, never localStorage",
       /sessionStorage\.setItem/.test(rpcSrc) && !/localStorage\s*\./.test(rpcSrc));

    const mockUser = "mockuser", mockPass = "mock-" + Date.now();
    const expectBasic = "Basic " + Buffer.from(mockUser + ":" + mockPass).toString("base64");
    let unauthorizedCalls = 0;
    globalThis.TrRpc.onUnauthorized(() => { unauthorizedCalls++; });
    async function expect401(name) {
      let err = null;
      try { await rpc("session_get", {}); } catch (e) { err = e; }
      ok(name, !!err && err.unauthorized === true && err.status === 401);
    }

    setAuth(mockUser, mockPass);
    globalThis.TrRpc.clearCredentials();
    await expect401("no credentials -> 401 (login card shows)");
    ok("401 fired unauthorized handler", unauthorizedCalls === 1);
    ok("placeholder Authorization sent (no native dialog)",
       authHeaders[authHeaders.length - 1] === "Basic Og==");
    ok("no credentials stored after 401",
       !globalThis.TrRpc.hasCredentials() && !("trwc-auth" in sessionStore));

    const wrongPass = "wrong-" + Date.now();
    globalThis.TrRpc.setCredentials(mockUser, wrongPass);
    ok("sessionStorage holds base64 only, no plaintext",
       sessionStore["trwc-auth"] === Buffer.from(mockUser + ":" + wrongPass).toString("base64") &&
       !sessionStore["trwc-auth"].includes(wrongPass) &&
       !sessionStore["trwc-auth"].includes(mockUser));
    await expect401("wrong password -> 401 (error + retry)");
    ok("wrong credentials cleared after 401",
       !globalThis.TrRpc.hasCredentials() && !("trwc-auth" in sessionStore) &&
       unauthorizedCalls === 2);

    globalThis.TrRpc.setCredentials(mockUser, mockPass);
    ok("stored value is base64 Authorization, not plaintext",
       sessionStore["trwc-auth"] === Buffer.from(mockUser + ":" + mockPass).toString("base64") &&
       !sessionStore["trwc-auth"].includes(mockPass));
    expireSession(); // force a fresh 409 CSRF handshake under auth
    const authed = await rpc("session_get", {});
    ok("correct credentials -> enters (409 handshake under auth ok)",
       authed.version.startsWith("4.1.5") &&
       authHeaders[authHeaders.length - 1] === expectBasic);

    setAuth(null); // instance without auth: straight in, no login card
    globalThis.TrRpc.clearCredentials();
    const open = await rpc("session_get", {});
    ok("no-auth instance -> direct entry", open.version.startsWith("4.1.5"));

    // wire-format assertions: every recorded request is JSON-RPC 2.0 + snake_case
    ok("all requests jsonrpc=2.0", requests.every(r => r.jsonrpc === "2.0" && r.id != null));
    ok("no old 'arguments'/'tag' keys", requests.every(r => !("arguments" in r) && !("tag" in r)));
    const wire = JSON.stringify(requests);
    ok("no kebab-case method/field on wire",
       !/"(torrent|session|queue|free|port|blocklist)-[a-z]/.test(wire) &&
       !/"[a-z]+-[a-z]+":/.test(wire.replace(/"[^"]*:[^"]*"/g, '""')));
    ok("no camelCase field on wire", !/"(uploadRatio|activityDate|errorString|trackerStats|downloadDir|hashString)"/.test(wire));
    // left nav replica: old-theme icons/tree lines/blue selection/free space/drag split
    const fs2 = require("fs"), path2 = require("path");
    const navHtml = fs2.readFileSync(path2.join(__dirname, "../web/index.html"), "utf8");
    const navCss = fs2.readFileSync(path2.join(__dirname, "../web/style.css"), "utf8");
    const appjs = fs2.readFileSync(path2.join(__dirname, "../web/app.js"), "utf8");
    ok("nav head + split handle", navHtml.includes("nav-head") && navHtml.includes('id="left-split"'));
    ok("statistics expanded by default", appjs.includes("statistics: false") && appjs.includes("trwc-nav-collapsed-v3"));
    ok("statistics group last", navHtml.indexOf('data-group="statistics"') > navHtml.indexOf('data-group="labels"'));
    ok("iconfont + tree sprite embedded", navCss.includes("@font-face") && navCss.includes("data:font/woff;base64") && navCss.includes("data:image/png;base64"));
    ok("selected nav lemon-soft highlight (new design)", navCss.includes(".nav-item.on{background:var(--sel)"));
    ok("preview toolbar: primary row + more menu, about icon kept",
       navHtml.includes('id="btn-more"') && navHtml.includes('id="more-menu"') &&
       appjs.includes("hideMoreMenu") && navCss.includes("#more-menu") &&
       ["add","start","stop","remove","verify","reannounce","tracker-replace","rename","location","labels","queue","start-all","stop-all","alt-speed","config","reload"]
         .every(a => navHtml.includes('data-act="' + a + '"')) &&
       navHtml.indexOf('data-act="start"') < navHtml.indexOf('data-act="stop"') &&
       navHtml.indexOf('data-act="stop"') < navHtml.indexOf('data-act="verify"') &&
       navHtml.indexOf('data-act="verify"') < navHtml.indexOf('data-act="remove"') &&
       navHtml.indexOf('data-act="remove"') < navHtml.indexOf('data-act="location"') &&
       navHtml.includes('id="btn-about"') && appjs.includes('$("#btn-about")') &&
       navCss.includes("--accent:#E7FE56"));
    ok("preview layout: no statusbar, stats card pinned, nav order trackers>folders>labels>stats (v1.1.1)",
       !navHtml.includes('id="statusbar"') && navHtml.includes('id="stats-card"') &&
       navCss.includes("#stats-card{flex:none") &&
       navHtml.indexOf('data-group="trackers"') < navHtml.indexOf('data-group="folders"') &&
       navHtml.indexOf('data-group="folders"') < navHtml.indexOf('data-group="labels"') &&
       navHtml.includes("服务器分布") && navHtml.includes("数据目录") &&
       navHtml.indexOf('data-group="labels"') < navHtml.indexOf('data-group="statistics"') &&
       navHtml.indexOf('id="pager"') < navHtml.indexOf('id="main"'));
    ok("preview columns order + status pill + peers combined",
       appjs.indexOf('key: "name"') < appjs.indexOf('key: "total_size"') &&
       appjs.indexOf('key: "percent_done"') < appjs.indexOf('key: "status"') &&
       appjs.indexOf('key: "status"') < appjs.indexOf('key: "rate_download"') &&
       appjs.indexOf('key: "_peers"') < appjs.indexOf('key: "_tracker"') &&
       appjs.indexOf('key: "_tracker"') < appjs.indexOf('key: "labels"') &&
       appjs.includes('label: "种子 / 用户"') && appjs.includes('label: "TRACKER"') &&
       appjs.includes("status-pill") && navCss.includes(".status-pill.seed{color:var(--seed)"));
    ok("preview subtitle seeding + free space", appjs.includes("state._seeding = c.seeding") &&
       appjs.includes('" 做种"') && appjs.includes('"可用空间 " + state._free'));
    ok("status icons mapped", ["tr-icon-home","tr-icon-download","tr-icon-pause2","tr-icon-upload","tr-icon-data-check","tr-icon-actively","tr-icon-errors","tr-icon-warning"].every(c => appjs.includes(c) && navCss.includes("." + c + ":before")));
    ok("nav v1.1.1 names/order/always visible + right sizes",
       appjs.includes('["seeding", "正在做种", "seedwait"], ["checking", "正在校验", "checkwait"]') &&
       appjs.includes('["active", "活动中"], ["error", "错误"], ["warning", "警告"]') &&
       appjs.includes("totalSize > 0 ? F.size(totalSize) : null") &&
       appjs.includes("tr.size > 0 ? F.size(tr.size) : null") &&
       !appjs.includes("c.checking + c.checkwait > 0") && !appjs.includes("c.active > 0\n      ? navItem"));
    ok("status rows flush aligned (uniform icon box)",
       appjs.includes("NAV_ICONS[it[0]], 0, false") &&
       navCss.includes(".tree .iconfont{margin:0;flex:0 0 18px;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center") &&
       navCss.includes("gap:9px;line-height:21px;min-height:31px"));
    ok("left width drag persisted with bounds", appjs.includes("trwc-left-width") && appjs.includes("MIN = 160") && appjs.includes("MAX = 560"));
    ok("detail split + toggle", navHtml.includes('id="detail-split"') && navHtml.includes('id="detail-toggle"') && navHtml.includes('id="detail-meta"'));
    ok("detail height/collapse persisted with bounds", appjs.includes("trwc-detail-height") && appjs.includes("trwc-detail-collapsed") && navCss.includes("#detail.collapsed #detail-body{display:none}"));
    // interaction regressions (headless-Chrome verified): bindings must not
    // be nested inside other handlers or overwritten by broader selectors
    ok("left split drag bound at top level (pointerdown + dblclick collapse)",
       appjs.includes('split.addEventListener("pointerdown"') &&
       appjs.includes('split.addEventListener("dblclick"') &&
       appjs.includes("trwc-left-collapsed") &&
       appjs.indexOf('$("#left-split")') > appjs.indexOf("applyNavCollapsed();"));
    ok("statistics sub-blocks collapsible via delegation",
       appjs.includes('data-stat="') && appjs.includes("trwc-stat-collapsed-v2") &&
       appjs.includes('$("#nav-statistics").addEventListener("click"'));
    // stat leaf rows must not show the sprite 0,0 triangle (looks clickable);
    // folder subtitles keep their +/- t-hit; no bare t-indent anywhere else
    ok("stat leaf rows no misleading triangle, folder +/- kept",
       appjs.includes('<span class="t-indent t-blank"></span>') &&
       !appjs.includes('<span class="t-indent"></span>') &&
       navCss.includes(".t-indent.t-blank{background-image:none}") &&
       appjs.includes('<span class="t-hit'));
    // 数据统计 is the last nav group: no root-level t-line tail below it,
    // while the join/joinbottom lines inside the group stay
    ok("statistics last group no leftmost tree-line tail", (() => {
       const seg = appjs.slice(appjs.indexOf("function renderStatistics"),
         appjs.indexOf('$("#nav-statistics").addEventListener'));
       return !seg.includes("t-line") && seg.includes("t-joinbottom") && seg.includes("t-join");
    })());
    ok("detail tabs exclude toggle button",
       !appjs.includes('querySelectorAll("#detail-tabs button")') &&
       (appjs.match(/querySelectorAll\("#detail-tabs button\[data-tab\]"\)/g) || []).length === 2);
    ok("header checkbox reflects page selection (unselect works)",
       appjs.includes("pageSelected === pageRows.length") && appjs.includes("ckAll.indeterminate"));
    ok("select-all toggle is state-based on whole header cell (cancel works)",
       appjs.includes("if (state._pageAllSelected)") && appjs.includes("(state._pageRows || [])") &&
       appjs.includes("取消全选本页") && !appjs.includes("ckAll.onchange"));
    ok("explicit clear-selection button for cross-page selection",
       appjs.includes('id="sel-clear"') && appjs.includes("state.selected = {}; state._selHash = {}; render();"));
    ok("static assets cache-busted so replaced web files take effect",
       navHtml.includes("app.js?v=") && navHtml.includes("style.css?v="));
    ok("column width drag persisted with bounds + dblclick reset",
       appjs.includes("trwc-col-widths-v2") && appjs.includes('class="col-resize"') &&
       appjs.includes("Math.min(800, Math.max(36") && appjs.includes("delete colWidths[th.dataset.key]") &&
       navCss.includes("#torrent-table{table-layout:fixed}") && navCss.includes(".col-resize{position:absolute"));
    ok("context menu old items + close behaviors",
       appjs.includes('id="ctx-menu"')===false && navHtml.includes('id="ctx-menu"') &&
       ["队列排到最前","复制磁力链接到剪切板","设置标签","编辑 Tracker",'addEventListener("contextmenu"'].every(x=>appjs.includes(x)) &&
       appjs.includes('e.key === "Escape"'));
    ok("tracker edit uses tracker_list not deprecated",
       appjs.includes("tracker_list: list") && !/tracker_(add|remove|replace)\s*:/.test(appjs));
    // percent text must overlay inside the width:100% bar (old
    // .torrent-progress-text); appended after it, the cell clipped it
    // to stray dots
    ok("progress percent right of bar, width reserved, no clipping",
       appjs.includes('<b class="bar-text">') &&
       !appjs.includes('</span> \' + text') &&
       navCss.includes(".bar-text{position:absolute;left:calc(100% + 8px)") &&
       navCss.includes(".bar{width:calc(100% - 52px)"));
    // fixed 5s auto-refresh like official UI: no picker, manual reload kept
    ok("about button + dialog with source and repo link",
       navHtml.includes('id="btn-about"') && navHtml.includes('id="dlg-about"') &&
       navHtml.includes("ronggang/transmission-web-control") && navHtml.includes("MIT") &&
       navHtml.includes("https://github.com/Ray2023m/transmission-web-control-next") &&
       navHtml.includes("1.2.2") &&
       appjs.includes('openDlg("#dlg-about")'));
    ok("fixed 5s refresh, no interval picker, manual reload kept",
       !navHtml.includes("reload-interval") && !navHtml.includes("自动刷新") &&
       navHtml.includes('data-act="reload"') &&
       appjs.includes("}, 5000);") && !appjs.includes("reload-interval"));

    // ---- data display logic vs old theme / official speed ----
    ok("size binary units old theme", F.size(1024) === "1.00 KB" && F.size(1536 * 1024) === "1.50 MB" && F.size(2 * 1024 ** 4) === "2.00 TB");
    ok("speed official: 0 / floor / MB / GB", F.speed(0) === "0 kB/s" && F.speed(999) === "0 kB/s" && F.speed(1500) === "1 kB/s" && F.speed(999949000) === "999.95 MB/s" && F.speed(1500000000) === "1.5 GB/s");
    const warnPartial = { tracker_stats: [
      { last_announce_succeeded: false, announce_state: 3, last_announce_time: 100, last_announce_result: "timeout" },
      { last_announce_succeeded: true, announce_state: 3, last_announce_time: 100, last_announce_result: "Success" }] };
    const warnAll = { tracker_stats: [
      { last_announce_succeeded: false, announce_state: 3, last_announce_time: 100, last_announce_result: "timeout" },
      { last_announce_succeeded: false, announce_state: 1, last_announce_time: 100, last_announce_result: "429" }] };
    const warnInactive = { tracker_stats: [
      { last_announce_succeeded: false, announce_state: 0, last_announce_result: "" }] };
    ok("warning only when all trackers failed", F.warning(warnPartial) === null && F.warning(warnAll) === "timeout;429" && F.warning(warnInactive) === null);
    ok("peer counts max valid, -1 unknown ignored (no double count)", (() => {
      const pc = F.peerCounts({ tracker_stats: [
        { seeder_count: 100, leecher_count: -1 }, { seeder_count: 90, leecher_count: 5 }] });
      const none = F.peerCounts({ tracker_stats: [{ seeder_count: -1, leecher_count: -1 }] });
      return pc.seeders === 100 && pc.leechers === 5 &&
        none.seeders === 0 && none.leechers === 0; })());
    ok("tracker name prefix stripped", F.trackerName("tracker.example.com") === "example.com" && F.trackerName("www.pt.example.org:443") === "pt.example.org");
    ok("remaining old口径", F.remaining({ rate_download: 1000, left_until_done: 3661000, total_size: 1 }) === "1h 1m 1s " && F.remaining({ rate_download: 0, left_until_done: 5, total_size: 1 }) === "∞" && F.remaining({ rate_download: 0, left_until_done: 0, total_size: 1 }) === "0s ");
    ok("ratio no activity -> -1", F.ratioOf({ uploaded_ever: 0, downloaded_ever: 0, upload_ratio: 0 }) === -1 && F.ratioOf({ uploaded_ever: 1, downloaded_ever: 0, upload_ratio: 2 }) === 2);
    ok("folder tree sizes summed", F.folderTree([{ dir: "/media/a", size: 100 }, { dir: "/media/b", size: 50 }]).children.media.size === 150);
    ok("nav counts exact status + wait children", appjs.includes("c.downloading++") && appjs.includes('case "downloading": return t.status === 4') && appjs.includes('"downloadwait", "seedwait"') === false && appjs.includes("等待中"));
    ok("warning count overlaps error", appjs.includes("if (warnOf(t) !== null) c.warning++"));
    ok("total speed summed per torrent official", appjs.includes("sumDown += t.rate_download") && !appjs.includes("r.download_speed"));
    ok("complete size column old口径", appjs.includes('label: "已完成"') && appjs.includes("t._complete = Math.max(0"));
    ok("left nav no horizontal clipping", navCss.includes("overflow-x:hidden") && navCss.includes(".nav-item .nm{flex:1;min-width:0"));
    ok("statistics preview labels/duration/zero", appjs.includes('"累计上传"') && appjs.includes("statSize(st.uploaded_bytes)") && appjs.includes('v === 0 ? "0.00"') && F.duration(541*86400+22*3600+6*60+8) === "541d 22h 6m 8s" && F.duration(3600+55*60+9) === "1h 55m 9s" && F.duration(0) === "0s");
    ok("detail toggle double chevron at split right, flips up", navHtml.indexOf('id="detail-toggle"') > navHtml.indexOf('id="detail-split"') && navHtml.indexOf('id="detail-toggle"') > navHtml.indexOf('id="detail-tabs"') && (navHtml.match(/<polyline/g) || []).length >= 2 && navCss.includes("#detail-split{position:relative;height:10px") && navCss.includes("#detail-toggle{width:34px;height:26px;flex:none;display:flex;align-items:center;justify-content:center") && navCss.includes("border-radius:999px") && navCss.includes("#detail-toggle.up svg{transform:rotate(180deg)}") && appjs.includes('toggle.classList.toggle("up", c)') && appjs.includes('toggle.addEventListener("pointerdown"'));
    ok("logo icon leftmost in topbar before add button", navHtml.indexOf('id="logo-icon"') > navHtml.indexOf('id="topbar"') && navHtml.indexOf('id="logo-icon"') < navHtml.indexOf('data-act="add"') && navHtml.includes('src="data:image/png;base64,') && navCss.includes("#logo-icon{width:48px;height:48px"));
    ok("preview topbar single row, toolbar row below", navCss.includes("#topbar{display:flex;align-items:center") && navHtml.indexOf('id="logo-icon"') < navHtml.indexOf('id="title"') && navHtml.indexOf('id="toolbar-row"') > navHtml.indexOf('</header>') && navHtml.indexOf('data-act="add"') < navHtml.indexOf('id="toolbar-row"'));
    ok("peer country flag online lookup cached paced private-skip", appjs.includes("free.freeipapi.com/api/v1/json/") && appjs.includes('GEO_KEY = "trwc-geo-v2"') && appjs.includes("30 * 864e5") && appjs.includes("geoLast + 1100") && appjs.includes("isPrivateIp(ip)") && appjs.includes("data-geo-ip") && appjs.includes("lipis/flag-icons@7.2.3/flags/4x3/") && !appjs.includes("flagcdn.com/40x30/") && appjs.includes("flag-rect") && appjs.includes('CN:"中国"') && appjs.includes("countryName(cc)") && appjs.includes("geoHtml(p.address)"));
    // high-risk fixes: geo off by default + hashed cache, no ?rpc=, tracker host-only storage
    const rpcjs = require("fs").readFileSync(__dirname + "/../web/rpc.js", "utf8");
    ok("rpc endpoint fixed same-origin, no ?rpc= override",
       !rpcjs.includes('get("rpc")') && rpcjs.includes("sameOrigin(endpoint)") &&
       rpcjs.includes("if (sameOrigin(u)) endpoint = u"));
    ok("geo lookup explicit opt-in, cache hashed, legacy raw cache purged",
       appjs.includes('id="geo-toggle"') && appjs.includes("默认关闭，不发送任何 IP") &&
       appjs.includes('localStorage.getItem("trwc-geo-enabled") === "1"') &&
       appjs.includes("if (!geoEnabled()) return;") &&
       appjs.includes("c[geoHash(ip)]") && !appjs.includes("c[ip] =") &&
       appjs.includes('localStorage.removeItem("trwc-geo")'));
    ok("tracker rules persist host only, legacy purged",
       appjs.includes("localStorage.setItem(TR_OLD_KEY, F.trackerHost(from))") &&
       appjs.includes("localStorage.setItem(TR_NEW_KEY, F.trackerHost(to))") &&
       appjs.includes("localStorage.removeItem(TR_RULES_KEY)"));
    ok("maskTracker covers uk/token/secret, path passkey, userinfo",
       F.maskTracker("https://x.example/announce?uk=abcdefgh1234") ===
         "https://x.example/announce?uk=abcd••••••" &&
       F.maskTracker("https://x.example/announce?token=abcdefgh1234&secret=abcdefgh1234") ===
         "https://x.example/announce?token=abcd••••••&secret=abcd••••••" &&
       F.maskTracker("https://x.example/announce/0123456789abcdef0123456789abcdef") ===
         "https://x.example/announce/0123••••••" &&
       F.maskTracker("https://user:abcdefgh1234@x.example/announce") ===
         "https://user:abcd••••••@x.example/announce" &&
       F.maskTracker("https://x.example/announce.php") ===
         "https://x.example/announce.php");
    ok("peer country own column, address plain IP, widths draggable", appjs.includes('{ key: "country", w: 118, label: "国家"') && appjs.includes('data-peer-key') && appjs.includes("trwc-peer-col-widths-v2") && appjs.includes("bindPeerCols()") && appjs.includes("peer-table") && !appjs.includes('geoHtml(p.address) + "</span>" + esc(p.address)') && navCss.includes("table.peer-table{table-layout:fixed"));
    // tracker replace: old theme only matched announce EXACTLY and wrote
    // via deprecated trackerReplace[index]; new logic is a literal
    // substring replace from separate old/new fields on tracker_list,
    // tier blank lines preserved; 格式化 reduces a URL to its host
    ok("tracker format keeps only host, port preserved",
       F.trackerHost("https://tracker.example.com/announce.php?passkey=xxx") === "tracker.example.com" &&
       F.trackerHost("udp://tracker.example.com:6969/announce") === "tracker.example.com:6969" &&
       F.trackerHost("tracker.example.com:8080/announce?passkey=xxx") === "tracker.example.com:8080" &&
       F.trackerHost("https://user:pass@tracker.example.com/announce") === "tracker.example.com" &&
       F.trackerHost("tracker.example.com") === "tracker.example.com" &&
       F.trackerHost("") === "" && F.trackerHost("/announce") === "");
    const rule = [{ from: "tracker.example.com", to: "new.example.com" }];
    const applied = F.applyTrackerRules(
      "https://tracker.example.com/announce?passkey=aaa\n\nhttps://other.example.org/announce",
      rule);
    ok("tracker replace substring keeps passkey + tier blank",
       applied.hits === 1 &&
       applied.list === "https://new.example.com/announce?passkey=aaa\n\nhttps://other.example.org/announce");
    const noHit = F.applyTrackerRules("https://x.example/announce", rule);
    ok("tracker replace no hit unchanged (not written back)",
       noHit.hits === 0 && noHit.list === "https://x.example/announce");
    const multi = F.applyTrackerRules("https://a.example/a.example/announce",
      [{ from: "a.example", to: "b.example" }]);
    ok("tracker replace all occurrences in line", multi.hits === 1 && multi.list === "https://b.example/b.example/announce");
    ok("tracker replace dialog: old/new fields + format buttons + scopes",
       navHtml.includes('data-act="tracker-replace"') && navHtml.includes("替换 Tracker") &&
       navHtml.includes('id="dlg-tracker-replace"') && navHtml.includes("替换 Tracker 地址") &&
       navHtml.includes('id="tr-old"') && navHtml.includes('id="tr-new"') &&
       !navHtml.includes('id="tr-rules"') &&
       (navHtml.match(/class="tr-format"/g) || []).length === 2 &&
       navHtml.includes('data-target="tr-old"') && navHtml.includes('data-target="tr-new"') &&
       navHtml.includes('name="tr-scope"') &&
       ["single","selected","all"].every(v => navHtml.includes('value="' + v + '"')) &&
       navHtml.includes('id="tr-preview-btn"') && navHtml.includes('id="tr-exec"') &&
       appjs.includes("openTrackerReplace") && appjs.includes("previewTrackerReplace") &&
       appjs.includes("execTrackerReplace") && appjs.includes("F.trackerHost(input.value)") &&
       appjs.includes('TR_OLD_KEY = "trwc-tracker-replace-old"') &&
       navCss.includes("#dlg-tracker-replace .tr-field{display:flex"));
    ok("tracker preview two lines old/new, passkey masked",
       F.maskTracker("https://old.example.com/announce.php?passkey=abcdefgh1234") ===
         "https://old.example.com/announce.php?passkey=abcd••••••" &&
       F.maskTracker("https://x.example/announce?authkey=xy") ===
         "https://x.example/announce?authkey=••••••" &&
       appjs.includes('class="tr-example-old"') && appjs.includes('class="tr-example-new"') &&
       appjs.includes("F.maskTracker(ex.from)") && appjs.includes("F.maskTracker(ex.to)") &&
       navCss.includes("#tr-preview .tr-example p{display:flex"));
    ok("tracker replace ctx + detail entries, per-torrent tracker_list write",
       appjs.includes('["tracker-replace", "替换 Tracker"]') &&
       appjs.includes('id="tracker-replace-open"') &&
       appjs.includes("tracker_list: item.list") &&
       appjs.includes("if (!res.hits) return; // no hit: never written back"));

    ok("day/night theme toggle remembered, both entries",
       navHtml.includes('id="btn-theme"') && navHtml.includes('id="login-theme"') &&
       navHtml.includes('localStorage.getItem("trwc-theme")') &&
       appjs.includes('localStorage.setItem("trwc-theme", t)') &&
       appjs.includes("function toggleTheme()") &&
       navCss.includes('[data-theme="light"]') && navCss.includes("--bg:#0D120E") &&
       navCss.includes("--bg:#EEF0EA"));
    ok("transparent gear logo topbar + login, login card redesign",
       navHtml.includes('id="login-logo-img"') &&
       (navHtml.match(/data:image\/png;base64,/g) || []).length >= 2 &&
       navCss.includes("#login-card{position:relative") &&
       navCss.includes("border-radius:28px") &&
       navHtml.includes("v1.2.2 · AI 驱动开发"));
    ok("speed pills + subtitle in topbar",
       navHtml.includes('id="top-down"') && navHtml.includes('id="top-up"') &&
       navHtml.includes('id="subtitle"') &&
       appjs.includes('$("#top-down").textContent = F.speed(sumDown)') &&
       appjs.includes('$("#subtitle").textContent'));

    ok("dialog redesign: tracker segmented scope + preview card",
       navHtml.includes('class="dlg-head"') && navHtml.includes("全部种子") &&
       navHtml.includes('class="tr-arrow"') &&
       navCss.includes("#dlg-tracker-replace .tr-scope input:checked+span") &&
       navCss.includes("#tr-preview:has(.tr-hit)") &&
       appjs.includes('class="tr-hit"'));
    ok("dialog redesign: config groups switches info bar version pill",
       navHtml.includes('id="cfg-version-pill"') &&
       appjs.includes("CONFIG_GROUPS") && appjs.includes('class="switch"') &&
       appjs.includes('class="cfg-info"') && appjs.includes("下载目录可用空间") &&
       navCss.includes(".switch input:checked+span") && navCss.includes(".cfg-group{"));
    ok("about redesign: transparent logo reused, old-theme links",
       navHtml.includes('id="about-logo"') && navHtml.includes("项目主页") &&
       navHtml.includes("检查更新") && navHtml.includes("原主题") &&
       navHtml.includes('id="about-tr-version"') &&
       appjs.includes('$("#about-logo")') && appjs.includes("img.src = src.src") &&
       navCss.includes(".about-hero{"));
    // mid-risk audit fixes: __proto__-safe dictionaries
    const protoTree = F.folderTree(["/__proto__/x", "/__proto__", "/media/__proto__"]);
    ok("folder tree __proto__ segment counts, prototype untouched",
       protoTree.children["__proto__"].count === 2 &&
       protoTree.children["__proto__"].children.x.count === 1 &&
       protoTree.children.media.children["__proto__"].count === 1 &&
       ({}).count === undefined && Object.prototype.count === undefined &&
       appjs.includes("trackers = Object.create(null)") &&
       appjs.includes("labels = Object.create(null)"));
    // config numeric validation: empty skips (never writes 0), integers
    // rounded, port range, ratio fractional, invalid aborts
    ok("configNum empty skips, never 0",
       F.configNum("peer_port", "").skip === true &&
       F.configNum("speed_limit_down", "  ").skip === true);
    ok("configNum integer rounding + ratio fractional",
       F.configNum("download_queue_size", "3.6").value === 4 &&
       F.configNum("seed_ratio_limit", "1.5").value === 1.5 &&
       F.configNum("speed_limit_up", "0").value === 0);
    ok("configNum range + invalid rejected",
       !!F.configNum("peer_port", "0").error && !!F.configNum("peer_port", "65536").error &&
       F.configNum("peer_port", "51413").value === 51413 &&
       !!F.configNum("peer_limit_global", "-1").error &&
       !!F.configNum("seed_ratio_limit", "-0.5").error &&
       !!F.configNum("cache_size_mib", "abc").error &&
       appjs.includes("F.configNum(f[0], v)"));
    // logout button: hidden unless credentials stored, clears + login card
    ok("logout button clears credentials back to login",
       navHtml.includes('id="btn-logout"') && navHtml.includes('title="登出"') &&
       navHtml.includes('id="btn-logout" type="button"') &&
       appjs.includes("function updateLogoutBtn()") &&
       appjs.includes('$("#btn-logout").hidden = !TrRpc.hasCredentials()') &&
       appjs.includes("TrRpc.clearCredentials();") &&
       navCss.includes(".top-btn[hidden]{display:none}"));
    // dialogs close only on success; Enter routed to OK, rename non-empty
    ok("dialogs close on success only, input kept on failure",
       (navHtml.match(/data-dlg-ok/g) || []).length === 7 &&
       !/id="(add|remove|rename|loc|cfg|labels|trackers)-ok" value="ok"/.test(navHtml) &&
       appjs.includes("function closeDlg(id)") &&
       appjs.includes('closeDlg("#dlg-add")') && appjs.includes('closeDlg("#dlg-remove")') &&
       appjs.includes('closeDlg("#dlg-rename")') && appjs.includes('closeDlg("#dlg-location")') &&
       appjs.includes('closeDlg("#dlg-config")') && appjs.includes('closeDlg("#dlg-labels")') &&
       appjs.includes('closeDlg("#dlg-trackers")') &&
       appjs.includes('if (!name) return toast("名称不能为空")') &&
       appjs.includes('form.querySelector("[data-dlg-ok]")'));
    // geo flag: escaped cc/name, cache shape validated, no referrer leak
    ok("geo flag escaped + referrerpolicy + cache validated",
       appjs.includes('referrerpolicy="no-referrer"') &&
       appjs.includes("esc(cc)") && appjs.includes("esc(countryName(cc))") &&
       appjs.includes("/^[A-Z]{2}$/.test(e.c || \"\")") &&
       appjs.includes("!Array.isArray(c)") &&
       !appjs.includes("'[data-geo-ip=\"' + ip + '\"]'"));
    // README warns HTTP is plaintext, HTTPS proxy for untrusted networks
    const readme = fs2.readFileSync(path2.join(__dirname, "../README.md"), "utf8");
    ok("README HTTPS warning + logout noted",
       readme.includes("安全警告") && readme.includes("明文传输") &&
       readme.includes("HTTPS 反向代理") && readme.includes("登出按钮"));
    // ---- remaining audit fixes ----
    ok("size sub-KB shows bytes", F.size(512) === "512 B" && F.size(1) === "1 B" &&
       F.size(1023) === "1023 B" && F.size(1024) === "1.00 KB");
    ok("warning: never-announced tracker does not warn",
       F.warning({ tracker_stats: [{ last_announce_succeeded: false, announce_state: 3,
         last_announce_time: 0, last_announce_result: "" }] }) === null &&
       F.warning({ tracker_stats: [
         { last_announce_succeeded: false, announce_state: 3, last_announce_time: 100, last_announce_result: "timeout" },
         { last_announce_succeeded: false, announce_state: 3, last_announce_time: 0, last_announce_result: "" }] }) === null);
    ok("rpcCompatible needs semver >= 6.0.0",
       F.rpcCompatible("6.0.1") === true && F.rpcCompatible("6.1.0") === true &&
       F.rpcCompatible("5.0.0") === false && F.rpcCompatible("") === false &&
       F.rpcCompatible(undefined) === false &&
       appjs.includes("F.rpcCompatible(r.rpc_version_semver)"));
    ok("parseAddLinks multi-line magnet/url/v1/v2/base32",
       JSON.stringify(F.parseAddLinks(
         "magnet:?xt=urn:btih:abc\n" + "a".repeat(40) + "\n" + "B".repeat(64) +
         "\n" + "c".repeat(32) + "\nhttps://x.example/y.torrent\n\n")) ===
       JSON.stringify(["magnet:?xt=urn:btih:abc",
         "magnet:?xt=urn:btih:" + "a".repeat(40),
         "magnet:?xt=urn:btmh:1220" + "b".repeat(64),
         "magnet:?xt=urn:btih:" + "C".repeat(32),
         "https://x.example/y.torrent"]) &&
       appjs.includes("F.parseAddLinks(url)") && appjs.includes("Promise.allSettled(jobs)"));
    ok("merge unseen zeroes peers too, base update drops derived caches", (() => {
      const c2 = { 1: { id: 1, name: "A", rate_download: 0, rate_upload: 0,
        peers_getting_from_us: 3, peers_sending_to_us: 2,
        _warn: "x", _trackerNames: ["a"], _searchText: "a" } };
      F.mergeTorrents(c2, [], [], true);
      const zeroed = c2[1].peers_getting_from_us === 0 && c2[1].peers_sending_to_us === 0;
      F.mergeTorrents(c2, [{ id: 1, labels: ["pt"] }], [], true);
      return zeroed && c2[1]._warn === undefined && c2[1]._searchText === undefined;
    })());
    ok("periodic full refresh + selection hash validation + restart detection",
       appjs.includes("var FULL_EVERY = 12") &&
       appjs.includes("state._cycle % FULL_EVERY !== 0") &&
       appjs.includes("function validateSelection()") &&
       appjs.includes("state._selHash[id] !== t.hash_string") &&
       appjs.includes("cum.session_count !== state._sessionCount") &&
       appjs.includes("r.torrent_count !== Object.keys(state.torrents).length"));
    ok("detail seq guard + tab refresh each cycle + checked preserved",
       appjs.includes("var seq = ++detailSeq") &&
       appjs.includes("seq !== detailSeq || state.detailId !== reqId") &&
       appjs.includes('state.detailTab !== "general"') &&
       appjs.includes("renderDetail(true)") &&
       appjs.includes('body.querySelectorAll(".tracker-ck:checked")'));
    ok("tracker replace exec re-reads and re-applies before writing",
       appjs.includes("state._trRules = parsed.rules") &&
       appjs.includes("orig: t.tracker_list") &&
       appjs.includes("F.applyTrackerRules(current[item.id], rules)") &&
       appjs.includes("因预览后被修改已跳过"));
    ok("tracker add one tier, port_test both protocols, cache field gone",
       appjs.includes('add.join("\\n")') && !appjs.includes('add.join("\\n\\n")') &&
       appjs.includes('["ipv4", "ipv6"].map') &&
       appjs.includes("ip_protocol: p") &&
       !appjs.includes("cache_size_mib"));
    ok("search matches tracker/labels, computed columns sort, debounce+delegation",
       appjs.includes("function searchText(t)") &&
       appjs.includes("searchText(t).indexOf(state.search)") &&
       appjs.includes('case "_peers": case "_seed": return seeders(t)') &&
       appjs.includes('case "_tracker": return trackerHost(t)') &&
       appjs.includes('case "labels": return (t.labels || []).join(", ")') &&
       appjs.includes("searchTimer = setTimeout") &&
       appjs.includes('$("#tbody").addEventListener("click"') &&
       appjs.includes('$("#left").addEventListener("click"') &&
       appjs.includes("state._headSig !== headSig"));
    ok("rpc timeout + 409 retry cap + id check + error_string detail",
       rpcjs.includes("AbortController") && rpcjs.includes("retries < 3") &&
       rpcjs.includes("data.id !== reqId") &&
       rpcjs.includes("data.error.data.error_string"));
    // rpc timeout behaviour against a hanging server
    await (async () => {
      const http2 = require("http");
      const hang = http2.createServer((req, res) => { /* never respond */ });
      await new Promise(r => hang.listen(0, r));
      globalThis.TrRpc.setEndpoint(`http://127.0.0.1:${hang.address().port}/transmission/rpc`);
      globalThis.TrRpc.setTimeoutMs(60);
      let timedOut = false;
      try { await rpc("session_get", {}); }
      catch (e) { timedOut = /超时/.test(e.message); }
      globalThis.TrRpc.setTimeoutMs(15000);
      globalThis.TrRpc.setEndpoint(`http://127.0.0.1:${port}/transmission/rpc`);
      hang.close();
      ok("rpc request times out instead of hanging refresh", timedOut);
    })();
    console.log("\n--- sample wire requests ---");
    requests.slice(0, 4).forEach(r => console.log(JSON.stringify(r)));
    console.log(`\nALL ${pass} TESTS PASS`);
  } catch (e) {
    console.error("FAIL", e); process.exitCode = 1;
  } finally { server.close(); }
});
