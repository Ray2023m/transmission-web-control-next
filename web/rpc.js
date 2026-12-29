// Transmission JSON-RPC 2.0 client (Transmission >= 4.1.0)
// Spec: https://github.com/transmission/transmission/blob/main/docs/rpc-spec.md
// - §2 message format: {jsonrpc:"2.0", method, params, id}; result in `result`, errors in `error`
// - §2.2.1 CSRF: 409 + X-Transmission-Session-Id header -> update and resend
// - all method/field names snake_case
(function (global) {
  "use strict";
  var nextId = 1;
  var sessionId = "";
  var endpoint = "../rpc";
  if (typeof location !== "undefined") {
    var q = new URLSearchParams(location.search).get("rpc");
    if (q) endpoint = q;
  }

  function rpc(method, params) {
    var body = JSON.stringify({
      jsonrpc: "2.0",
      method: method,
      params: params || {},
      id: nextId++
    });
    function attempt() {
      var headers = { "Content-Type": "application/json" };
      if (sessionId) headers["X-Transmission-Session-Id"] = sessionId;
      return fetch(endpoint, { method: "POST", headers: headers, body: body }).then(function (resp) {
        if (resp.status === 409) {
          var sid = resp.headers.get("X-Transmission-Session-Id");
          if (sid && sid !== sessionId) { sessionId = sid; return attempt(); }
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

  global.TrRpc = { call: rpc, setEndpoint: function (u) { endpoint = u; } };
})(typeof window !== "undefined" ? window : globalThis);
