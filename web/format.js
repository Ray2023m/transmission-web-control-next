// Display formatting. Rules carried over from the 4.1.5 adaptation requirements:
// ratio 3 decimals, sentinels -1 -> "-", -2 -> "∞"; 0 bytes -> "0 B"; timestamp 0 -> "-".
(function (global) {
  "use strict";
  /* Old theme public.js formatSize: binary units (1024), KB/MB/GB/TB,
     two decimals. (0 B kept per adaptation requirement; old showed 0.00.) */
  function formatSize(bytes) {
    if (bytes == null || isNaN(bytes) || bytes < 0) return "-";
    if (bytes === 0) return "0 B";
    if (bytes < 1024) return Math.round(bytes) + " B";
    var units = ["KB", "MB", "GB", "TB", "PB"], i = 0;
    while (i < units.length - 1 && bytes >= 1000 * Math.pow(1024, i + 1)) i++;
    return (bytes / Math.pow(1024, i + 1)).toFixed(2) + " " + units[i];
  }
  /* Official Transmission web UI (web/src/formatter.js speedBps/speed/
     toKBps): Bps -> floor(Bps/1000) KBps; <999.95 kB/s, <999950 MB/s
     (KBps/1000), else GB/s; max 2 fraction digits, trailing zeros
     dropped by Intl; 0 shows "0 kB/s". */
  function formatSpeed(bps) {
    var kbps = Math.floor((bps || 0) / 1000);
    function trim(v) { return String(Math.round(v * 100) / 100); }
    if (kbps < 999.95) return kbps + " kB/s";
    if (kbps < 999950) return trim(kbps / 1000) + " MB/s";
    return trim(kbps / 1000000) + " GB/s";
  }
  function formatRatio(r) {
    if (r == null || r === -1) return "-";
    if (r === -2) return "∞";
    return Number(r).toFixed(3);
  }
  function formatTime(ts) {
    if (!ts || ts <= 0) return "-";
    var d = new Date(ts * 1000);
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }
  function formatEta(sec) {
    if (sec == null || sec < 0) return "-";
    if (sec === 0) return "0s";
    var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
        m = Math.floor(sec % 3600 / 60), s = sec % 60;
    if (d) return d + "d " + h + "h";
    if (h) return h + "h " + m + "m";
    if (m) return m + "m " + s + "s";
    return s + "s";
  }
  // Old theme getTotalTime(): "%dd %hh %mm %ss" for statistics secondsActive.
  function formatDuration(sec) {
    if (sec == null || isNaN(sec) || sec < 0) return "-";
    var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
        m = Math.floor(sec % 3600 / 60), s = Math.floor(sec % 60);
    /* Old getTotalTime omits zero components (no "0d"). */
    var parts = [];
    if (d) parts.push(d + "d");
    if (h) parts.push(h + "h");
    if (m) parts.push(m + "m");
    if (s) parts.push(s + "s");
    return parts.length ? parts.join(" ") : "0s";
  }
  /* Old theme folders grouping (transmission.torrents.js splitid +
     system.js appendFolder): downloadDir is split into path segments and
     built into a tree; every ancestor node counts all torrents below it.
     Selecting a node includes subfolders (hideSubfolders defaults false). */
  function normalizeDir(p) {
    return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
  }
  function folderTree(dirs) {
    /* children dictionaries are null-prototype: a path segment named
       "__proto__" must be an ordinary key, not Object.prototype
       (which would corrupt counts and break the nav render). */
    var root = { name: "", path: "", count: 0, size: 0, children: Object.create(null) };
    (dirs || []).forEach(function (entry) {
      var dir = typeof entry === "string" ? entry : entry.dir;
      var size = typeof entry === "string" ? 0 : (entry.size || 0);
      var clean = normalizeDir(dir);
      if (!clean) return;
      var prefix = clean.charAt(0) === "/" ? "/" : "";
      var parts = clean.split("/").filter(Boolean);
      var node = root;
      parts.forEach(function (part, i) {
        var path = prefix + parts.slice(0, i + 1).join("/");
        if (!node.children[part]) node.children[part] = { name: part, path: path, count: 0, size: 0, children: Object.create(null) };
        node = node.children[part];
        node.count++; node.size += size;
      });
    });
    return root;
  }
  function folderMatch(downloadDir, folder) {
    var d = normalizeDir(downloadDir), f = normalizeDir(folder);
    return !!f && (d === f || d.indexOf(f + "/") === 0);
  }
  /* Merge a torrent_get result into the cached map. On incremental
     (recently_active) refresh, torrents not returned are no longer active,
     so their rates must drop to 0 instead of keeping the stale speed. */
  function mergeTorrents(existing, incoming, removed, incremental) {
    var seen = {};
    (incoming || []).forEach(function (t) {
      var merged = Object.assign({}, existing[t.id], t);
      /* Derived caches (warning/tracker names/search text) must not
         survive a base-field update from another client. */
      if ("tracker_stats" in t || "labels" in t || "name" in t || "download_dir" in t) {
        delete merged._warn; delete merged._trackerNames; delete merged._searchText;
      }
      existing[t.id] = merged; seen[t.id] = 1;
    });
    (removed || []).forEach(function (id) { delete existing[id]; });
    if (incremental) {
      Object.keys(existing).forEach(function (id) {
        if (seen[id]) return;
        var t = existing[id];
        t.rate_download = 0; t.rate_upload = 0;
        t.peers_getting_from_us = 0; t.peers_sending_to_us = 0;
      });
    }
    return existing;
  }

  /* Old theme addTracker(): a torrent is "warning" only when EVERY
     tracker failed its last announce (announceState != inactive);
     partial tracker failures do not count and show no warning icon.
     Warning text is the failed results joined with ";". */
  function torrentWarning(t) {
    var stats = t.tracker_stats || [];
    if (!stats.length) return null;
    var warnings = [];
    stats.forEach(function (st) {
      /* Never-announced trackers (last_announce_time 0) have not failed
         yet; counting them warned on every freshly added torrent. */
      if (!st.last_announce_succeeded && st.announce_state !== 0 &&
          (st.last_announce_time || 0) > 0)
        warnings.push(st.last_announce_result || "");
    });
    if (warnings.length !== stats.length) return null;
    var text = warnings.join(";");
    return text.replace(/;/g, "") === "" ? "" : text;
  }
  /* Old theme tracker grouping: host name with www/tracker/announce
     prefix stripped, grouped across ALL trackers of the torrent. */
  function trackerName(host) {
    var name = String(host || "").replace(/^\w+:\/\//, "").split("/")[0].split(":")[0];
    var parts = name.split(".");
    if (["www", "tracker", "announce"].indexOf(parts[0]) >= 0) parts.shift();
    return parts.join(".");
  }
  /* Seeder/leecher counts: trackers report the same swarm, so summing
     double-counts multi-tracker torrents; take the max valid report.
     -1 means unknown (rpc-spec tracker_stats) and must not drag the
     total down. */
  function peerCounts(t) {
    var seed = 0, leech = 0;
    (t.tracker_stats || []).forEach(function (st) {
      if (st.seeder_count > seed) seed = st.seeder_count;
      if (st.leecher_count > leech) leech = st.leecher_count;
    });
    return { seeders: seed, leechers: leech };
  }
  /* Old theme remainingTime: leftUntilDone / rateDownload, 0 when done,
     infinity when no download rate. Formatted like getTotalTime. */
  function remaining(t) {
    if ((t.rate_download || 0) > 0 && (t.left_until_done || 0) > 0) {
      var sec = Math.floor(t.left_until_done / t.rate_download);
      var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
          m = Math.floor(sec % 3600 / 60), s = sec % 60, out = "";
      if (d) out += d + "d ";
      if (d || h) out += h + "h ";
      if (d || h || m) out += m + "m ";
      return out + s + "s ";
    }
    if (!(t.rate_download || 0) && !(t.left_until_done || 0) && t.total_size) return "0s ";
    return "∞";
  }
  /* Old theme: no upload/download activity yet -> ratio marked -1. */
  function ratioOf(t) {
    if (!t.uploaded_ever && !t.downloaded_ever) return -1;
    return t.upload_ratio;
  }
  /* Format a pasted tracker down to its host (domain/IP, port kept):
     "https://tracker.example.com/announce.php?passkey=xxx" becomes
     "tracker.example.com", "udp://tracker.example.com:6969/announce"
     keeps ":6969". Scheme, userinfo, path, query and fragment are
     dropped. Returns "" when no host can be extracted. */
  function trackerHost(text) {
    var t = String(text || "").trim().split(/\s+/)[0] || "";
    if (!t || (t.charAt(0) === "/" && t.charAt(1) !== "/")) return "";
    try {
      var u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t
        : "https://" + t.replace(/^\/\//, ""));
      if (!u.hostname) return "";
      return u.hostname + (u.port ? ":" + u.port : "");
    } catch (e) { return ""; }
  }
  /* Apply rules to a tracker_list string (rpc-spec §3.2: one announce
     URL per line, blank line between tiers). Blank tier lines are kept
     as-is; hits counts changed announce lines. No hit -> list unchanged,
     so callers must not write it back. */
  function applyTrackerRules(list, rules) {
    var hits = 0, examples = [];
    var out = String(list || "").split("\n").map(function (line) {
      if (!line.trim()) return line;
      var next = line;
      (rules || []).forEach(function (r) {
        next = next.split(r.from).join(r.to);
      });
      if (next !== line) {
        hits++;
        if (examples.length < 3) examples.push({ from: line.trim(), to: next.trim() });
      }
      return next;
    }).join("\n");
    return { list: out, hits: hits, examples: examples };
  }
  /* Mask tracker secrets for display: passkey/authkey/uk/token/secret
     query params, userinfo passwords, and long random-looking path
     segments (e.g. /announce/<passkey>). Keep first 4 chars, hide the
     rest. Display only; the real tracker_list written back is never
     masked. */
  function maskSecret(v) { return v.length > 4 ? v.slice(0, 4) + "••••••" : "••••••"; }
  function maskTracker(text) {
    return String(text || "")
      .replace(/([?&](?:passkey|authkey|uk|token|secret)=)([^&#\s]+)/gi,
        function (m, pre, v) { return pre + maskSecret(v); })
      .replace(/(\/\/[^:\/@\s]+:)([^@\s]+)(@)/g,
        function (m, pre, v, at) { return pre + maskSecret(v) + at; })
      .replace(/\/([A-Za-z0-9_-]{16,})(?=[/?#\s]|$)/g,
        function (m, seg) {
          var random = /[0-9]/.test(seg) && /[A-Za-z]/.test(seg) || /^[0-9a-f]{16,}$/i.test(seg);
          return "/" + (random ? maskSecret(seg) : seg);
        });
  }
  /* rpc-spec §5: JSON-RPC 2.0 + snake_case arrived at rpc_version_semver
     6.0.0 (Transmission 4.1.0). Older daemons answer the old protocol,
     so warn instead of failing with cryptic field errors. Missing or
     unparsable version is treated as incompatible. */
  function rpcCompatible(semver) {
    var m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(semver || ""));
    return !!m && Number(m[1]) >= 6;
  }
  /* Parse the add dialog textarea: one link per line. Accepts magnet
     links, .torrent URLs, v1 infohash (40 hex or 32-char base32) and
     v2 infohash (64 hex -> urn:btmh:1220<hash>, BEP 52 multihash). */
  function parseAddLinks(text) {
    return String(text || "").split(/\r?\n/).map(function (l) { return l.trim(); })
      .filter(Boolean).map(function (l) {
        if (/^[0-9a-f]{40}$/i.test(l)) return "magnet:?xt=urn:btih:" + l;
        if (/^[0-9a-f]{64}$/i.test(l)) return "magnet:?xt=urn:btmh:1220" + l.toLowerCase();
        if (/^[a-z2-7]{32}$/i.test(l)) return "magnet:?xt=urn:btih:" + l.toUpperCase();
        return l;
      });
  }
  /* Validate one numeric session_set field (config dialog). Empty
     input means "leave unchanged" (skip), never Number("") === 0
     written back as port/limit 0. seed_ratio_limit is the only
     fractional field; the rest are integers (rounded). peer_port
     must be 1-65535, everything else non-negative. Returns
     {skip:true} | {value:n} | {error:"..."}; callers abort the
     whole save on error so one bad value cannot fail the batch. */
  function configNum(key, raw) {
    var s = String(raw == null ? "" : raw).trim();
    if (s === "") return { skip: true };
    var v = Number(s);
    if (!isFinite(v)) return { error: "不是有效数字" };
    if (key === "seed_ratio_limit")
      return v < 0 ? { error: "不能为负数" } : { value: v };
    v = Math.round(v);
    if (key === "peer_port")
      return v < 1 || v > 65535 ? { error: "端口须在 1–65535 之间" } : { value: v };
    return v < 0 ? { error: "不能为负数" } : { value: v };
  }
  global.TrFormat = { size: formatSize, speed: formatSpeed, ratio: formatRatio, time: formatTime, eta: formatEta, duration: formatDuration, folderTree: folderTree, folderMatch: folderMatch, mergeTorrents: mergeTorrents, warning: torrentWarning, trackerName: trackerName, peerCounts: peerCounts, remaining: remaining, ratioOf: ratioOf, trackerHost: trackerHost, applyTrackerRules: applyTrackerRules, maskTracker: maskTracker, configNum: configNum, rpcCompatible: rpcCompatible, parseAddLinks: parseAddLinks };
})(typeof window !== "undefined" ? window : globalThis);
