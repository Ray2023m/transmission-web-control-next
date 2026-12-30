// Transmission JSON-RPC 2.0 client (Transmission >= 4.1.0)
// Spec: https://github.com/transmission/transmission/blob/main/docs/rpc-spec.md
// - §2 message format: {jsonrpc:"2.0", method, params, id}; result in `result`, errors in `error`
// - §2.2.1 CSRF: 409 + X-Transmission-Session-Id header -> update and resend
// - all method/field names snake_case
// Auth: Transmission Basic Auth is kept as-is. The login page collects the
// credentials and every RPC request carries them in the Authorization
// header, so the browser's native login dialog never appears. Credentials
// live in sessionStorage only (gone when the tab closes), never in
// localStorage and never in logs.
(function (global) {
  "use strict";
  var nextId = 1;
  var sessionId = "";
  var timeoutMs = 15000;
  var endpoint = "../rpc";
  /* No ?rpc= override: a crafted link must never redirect requests
     (which always carry the Basic credentials) to another origin.
     The endpoint is fixed relative to the page, and setEndpoint only
     accepts same-origin URLs in the browser. */
  function sameOrigin(u) {
    if (typeof location === "undefined" || !location.href) return true; // node tests
    try { return new URL(u, location.href).origin === location.origin; }
    catch (e) { return false; }
  }

  var AUTH_KEY = "trwc-auth";
  var authToken = "";
  try {
    if (typeof sessionStorage !== "undefined")
      authToken = sessionStorage.getItem(AUTH_KEY) || "";
  } catch (e) { /* storage unavailable: keep credentials in memory only */ }
  var unauthorizedHandler = null;

  function setCredentials(username, password) {
    // UTF-8 safe base64 so non-ASCII passwords survive
    authToken = btoa(unescape(encodeURIComponent(username + ":" + password)));
    try {
      if (typeof sessionStorage !== "undefined")
        sessionStorage.setItem(AUTH_KEY, authToken);
    } catch (e) { /* memory only */ }
  }
  function clearCredentials() {
    authToken = "";
    try {
      if (typeof sessionStorage !== "undefined")
        sessionStorage.removeItem(AUTH_KEY);
    } catch (e) { /* ignore */ }
  }

  function rpc(method, params) {
    if (!sameOrigin(endpoint))
      return Promise.reject(new Error("RPC 地址非同源，已拒绝发送凭据"));
    var reqId = nextId++;
    var body = JSON.stringify({
      jsonrpc: "2.0",
      method: method,
      params: params || {},
      id: reqId
    });
    function attempt(retries) {
      var headers = { "Content-Type": "application/json" };
      if (sessionId) headers["X-Transmission-Session-Id"] = sessionId;
      // Always send an Authorization header. Without one, a 401 carrying
      // WWW-Authenticate: Basic makes the browser pop its native login
      // dialog over the page; with an author-set header the 401 is handed
      // back to us and the in-page login card handles it. "Og==" is ":"
      // (empty user/password) used as the no-credentials placeholder;
      // instances without auth ignore it and answer normally.
      headers["Authorization"] = "Basic " + (authToken || "Og==");
      /* Timeout: a hung request must not wedge the refresh loop
         (state.refreshing would never release). */
      var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs) : null;
      var opts = {
        method: "POST", headers: headers, body: body,
        // do not let browser-cached Basic credentials override ours
        credentials: "omit"
      };
      if (ctrl) opts.signal = ctrl.signal;
      return fetch(endpoint, opts).then(function (resp) {
        if (timer) clearTimeout(timer);
        if (resp.status === 409) {
          var sid = resp.headers.get("X-Transmission-Session-Id");
          /* Cap CSRF retries: a server rotating the session id on every
             response must not recurse forever. */
          if (sid && sid !== sessionId && retries < 3) { sessionId = sid; return attempt(retries + 1); }
          var csrfErr = new Error("RPC 会话握手失败（HTTP 409）");
          csrfErr.status = 409;
          throw csrfErr;
        }
        if (resp.status === 401) {
          clearCredentials();
          var err = new Error("未登录或账号密码错误");
          err.status = 401;
          err.unauthorized = true;
          if (unauthorizedHandler) unauthorizedHandler(err);
          throw err;
        }
        if (!resp.ok) {
          var httpErr = new Error("RPC 请求失败（HTTP " + resp.status + "）");
          httpErr.status = resp.status;
          throw httpErr;
        }
        return resp.json().then(function (data) {
          if (data.id !== reqId) throw new Error("RPC 响应 id 不匹配");
          if (data.error) {
            /* rpc-spec §2.1: error.data.error_string carries the detail */
            var detail = data.error.data && data.error.data.error_string;
            var e = new Error((data.error.message || "RPC error") +
              (detail && detail !== data.error.message ? "：" + detail : ""));
            e.code = data.error.code;
            e.data = data.error.data;
            throw e;
          }
          return data.result || {};
        });
      }, function (err) {
        if (timer) clearTimeout(timer);
        if (err && err.name === "AbortError")
          throw new Error("RPC 请求超时（" + Math.round(timeoutMs / 1000) + " 秒）");
        throw err;
      });
    }
    return attempt(0);
  }

  global.TrRpc = {
    call: rpc,
    setEndpoint: function (u) { if (sameOrigin(u)) endpoint = u; },
    setCredentials: setCredentials,
    clearCredentials: clearCredentials,
    hasCredentials: function () { return !!authToken; },
    setTimeoutMs: function (ms) { if (ms > 0) timeoutMs = ms; },
    onUnauthorized: function (fn) { unauthorizedHandler = fn; }
  };
})(typeof window !== "undefined" ? window : globalThis);
