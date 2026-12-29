// Display formatting. Rules carried over from the 4.1.5 adaptation requirements:
// ratio 3 decimals, sentinels -1 -> "-", -2 -> "∞"; 0 bytes -> "0 B"; timestamp 0 -> "-".
(function (global) {
  "use strict";
  function formatSize(bytes) {
    if (bytes == null || isNaN(bytes)) return "-";
    if (bytes === 0) return "0 B";
    var units = ["B", "kB", "MB", "GB", "TB", "PB"];
    var i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1000)));
    var v = bytes / Math.pow(1000, i);
    return (i === 0 ? v.toFixed(0) : v.toFixed(2)) + " " + units[i];
  }
  function formatSpeed(bps) {
    if (!bps) return "";
    return formatSize(bps) + "/s";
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
    return d + "d " + h + "h " + m + "m " + s + "s";
  }
  /* Old theme folders grouping (transmission.torrents.js splitid +
     system.js appendFolder): downloadDir is split into path segments and
     built into a tree; every ancestor node counts all torrents below it.
     Selecting a node includes subfolders (hideSubfolders defaults false). */
  function normalizeDir(p) {
    return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
  }
  function folderTree(dirs) {
    var root = { name: "", path: "", count: 0, children: {} };
    (dirs || []).forEach(function (dir) {
      var clean = normalizeDir(dir);
      if (!clean) return;
      var prefix = clean.charAt(0) === "/" ? "/" : "";
      var parts = clean.split("/").filter(Boolean);
      var node = root;
      parts.forEach(function (part, i) {
        var path = prefix + parts.slice(0, i + 1).join("/");
        if (!node.children[part]) node.children[part] = { name: part, path: path, count: 0, children: {} };
        node = node.children[part];
        node.count++;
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
      existing[t.id] = Object.assign({}, existing[t.id], t); seen[t.id] = 1;
    });
    (removed || []).forEach(function (id) { delete existing[id]; });
    if (incremental) {
      Object.keys(existing).forEach(function (id) {
        if (seen[id]) return;
        var t = existing[id];
        if (t.rate_download || t.rate_upload) {
          t.rate_download = 0; t.rate_upload = 0;
          t.peers_getting_from_us = 0; t.peers_sending_to_us = 0;
        }
      });
    }
    return existing;
  }
  global.TrFormat = { size: formatSize, speed: formatSpeed, ratio: formatRatio, time: formatTime, eta: formatEta, duration: formatDuration, folderTree: folderTree, folderMatch: folderMatch, mergeTorrents: mergeTorrents };
})(typeof window !== "undefined" ? window : globalThis);
