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
  global.TrFormat = { size: formatSize, speed: formatSpeed, ratio: formatRatio, time: formatTime, eta: formatEta, duration: formatDuration };
})(typeof window !== "undefined" ? window : globalThis);
