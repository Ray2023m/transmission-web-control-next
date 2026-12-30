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
    var body = JSON.stringify({
      jsonrpc: "2.0",
      method: method,
      params: params || {},
      id: nextId++
    });
    function attempt() {
      var headers = { "Content-Type": "application/json" };
      if (sessionId) headers["X-Transmission-Session-Id"] = sessionId;
      // Always send an Authorization header. Without one, a 401 carrying
      // WWW-Authenticate: Basic makes the browser pop its native login
      // dialog over the page; with an author-set header the 401 is handed
      // back to us and the in-page login card handles it. "Og==" is ":"
      // (empty user/password) used as the no-credentials placeholder;
      // instances without auth ignore it and answer normally.
      headers["Authorization"] = "Basic " + (authToken || "Og==");
      return fetch(endpoint, {
        method: "POST", headers: headers, body: body,
        // do not let browser-cached Basic credentials override ours
        credentials: "omit"
      }).then(function (resp) {
        if (resp.status === 409) {
          var sid = resp.headers.get("X-Transmission-Session-Id");
          if (sid && sid !== sessionId) { sessionId = sid; return attempt(); }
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
          if (data.error) {
            var e = new Error(data.error.message || "RPC error");
            e.code = data.error.code;
            e.data = data.error.data;
            throw e;
          }
          return data.result || {};
        });
      });
    }
    return attempt();
  }

  global.TrRpc = {
    call: rpc,
    setEndpoint: function (u) { if (sameOrigin(u)) endpoint = u; },
    setCredentials: setCredentials,
    clearCredentials: clearCredentials,
    hasCredentials: function () { return !!authToken; },
    onUnauthorized: function (fn) { unauthorizedHandler = fn; }
  };
})(typeof window !== "undefined" ? window : globalThis);
