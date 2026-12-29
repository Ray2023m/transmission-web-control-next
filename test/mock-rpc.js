// Mock Transmission >=4.1 JSON-RPC 2.0 server for local verification.
// Records every request body so tests can prove wire format.
const http = require("http");
const fs = require("fs");
const path = require("path");
const requests = [];
const authHeaders = []; // Authorization header of every RPC request
let expectedAuth = null; // null = instance without auth
let validSessionId = "mock-session-id";
function setAuth(username, password) {
  expectedAuth = username == null ? null
    : "Basic " + Buffer.from(username + ":" + password).toString("base64");
}
function expireSession() { validSessionId = "mock-session-id-" + Date.now(); }
const torrents = [
  { id: 1, name: "Ubuntu ISO", status: 6, hash_string: "aaa", total_size: 4e9, percent_done: 1,
    added_date: 1700000000, tracker_stats: [{ host: "tracker.example.com", announce: "https://tracker.example.com/announce",
      announce_state: 0, seeder_count: 100, leecher_count: 5, last_announce_result: "", last_announce_succeeded: true, last_announce_time: 1700001000 }],
    left_until_done: 0, rate_download: 0, rate_upload: 512000, recheck_progress: 0,
    peers_getting_from_us: 2, peers_sending_to_us: 0, upload_ratio: 0.0149047619047619,
    uploaded_ever: 0, downloaded_ever: 4e9, download_dir: "/downloads", error: 0, error_string: "",
    done_date: 1700002000, queue_position: 0, activity_date: 0, labels: [], eta: -1,
    tracker_list: "https://tracker.example.com/announce?passkey=aaa\n\nhttps://other.example.org/announce" },
  { id: 2, name: "重复做种的种子", status: 6, hash_string: "bbb", total_size: 1e9, percent_done: 1,
    added_date: 1700100000, tracker_stats: [{ host: "pt.example.com", announce: "https://pt.example.com/announce",
      announce_state: 0, seeder_count: 10, leecher_count: 1,
      last_announce_result: "You cannot seed the same torrent in the same location from more than 1 client.",
      last_announce_succeeded: false, last_announce_time: 1700101000 }],
    left_until_done: 0, rate_download: 0, rate_upload: 0, recheck_progress: 0,
    peers_getting_from_us: 0, peers_sending_to_us: 0, upload_ratio: -2,
    uploaded_ever: 2e9, downloaded_ever: 1e9, download_dir: "/downloads", error: 0,
    error_string: "You cannot seed the same torrent in the same location from more than 1 client.",
    done_date: 1700102000, queue_position: 1, activity_date: 1700103000, labels: ["pt"], eta: -1,
    tracker_list: "https://pt.example.com/announce?passkey=bbb" }
];
const session = { version: "4.1.5 (004527f8d1)", rpc_version_semver: "6.0.1", rpc_version: 19,
  download_dir: "/downloads", incomplete_dir: "/downloads/incomplete", config_dir: "/config",
  alt_speed_enabled: false, encryption: "allowed", cache_size_mib: 4, peer_port: 51413 };
function handle(method, params) {
  switch (method) {
    case "session_get": return session;
    case "session_set": Object.assign(session, params); return {};
    case "session_stats": return { torrent_count: 2, active_torrent_count: 1, paused_torrent_count: 0,
      download_speed: 0, upload_speed: 512000,
      cumulative_stats: { uploaded_bytes: 2e9, downloaded_bytes: 5e9, files_added: 2, seconds_active: 100, session_count: 1 },
      current_stats: { uploaded_bytes: 0, downloaded_bytes: 0, files_added: 0, seconds_active: 10, session_count: 1 } };
    case "torrent_get": {
      let list = torrents;
      if (Array.isArray(params.ids)) list = torrents.filter(t => params.ids.includes(t.id));
      if (params.fields.includes("files")) return { torrents: list.map(t => ({ id: t.id,
        files: [{ name: t.name + "/file.mkv", length: 1e9, bytes_completed: 1e9, begin_piece: 0, end_piece: 10 }],
        file_stats: [{ bytes_completed: 1e9, wanted: true, priority: 0 }],
        priorities: [0], wanted: [true] })) };
      if (params.fields.includes("peers")) return { torrents: list.map(t => ({ id: t.id, peers: [
        { address: "1.2.3.4", port: 51413, client_name: "qBittorrent", progress: 0.5,
          rate_to_client: 0, rate_to_peer: 102400, flag_str: "U" }] })) };
      const out = { torrents: list };
      if (params.ids === "recently_active") out.removed = [];
      return out;
    }
    case "torrent_add": return params.filename && params.filename.includes("dup")
      ? { torrent_duplicate: { id: 1, name: "Ubuntu ISO", hash_string: "aaa" } }
      : { torrent_added: { id: 3, name: "new", hash_string: "ccc" } };
    case "free_space": return { path: params.path, size_bytes: 1.77e12, total_size: 4e12 };
    case "port_test": return { port_is_open: true, ip_protocol: "ipv4" };
    case "blocklist_update": return { blocklist_size: 12345 };
    default: return {};
  }
}
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/transmission/rpc")) {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", () => {
      authHeaders.push(req.headers.authorization || null);
      if (expectedAuth && req.headers.authorization !== expectedAuth) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Transmission"' });
        return res.end();
      }
      if (req.headers["x-transmission-session-id"] !== validSessionId) {
        res.writeHead(409, { "X-Transmission-Session-Id": validSessionId }); return res.end();
      }
      const data = JSON.parse(body);
      requests.push(data);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", result: handle(data.method, data.params || {}), id: data.id }));
    });
    return;
  }
  const file = path.join(__dirname, "..", "web", req.url === "/" ? "index.html" : req.url.split("?")[0]);
  fs.readFile(file, (e, buf) => {
    if (e) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": file.endsWith(".js") ? "text/javascript" :
      file.endsWith(".css") ? "text/css" : "text/html" });
    res.end(buf);
  });
});
module.exports = { server, requests, authHeaders, setAuth, expireSession };
if (require.main === module) server.listen(19091, () => console.log("mock on 19091"));
