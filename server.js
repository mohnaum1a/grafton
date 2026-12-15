// Grafton Flowers inbox + WhatsApp webhook receiver. No dependencies.
// Usage: node server.js [port]
const http = require("http"), fs = require("fs"), path = require("path");
const port = Number(process.argv[2] || process.env.PORT || 8765);
const root = path.join(__dirname, "public");
const tokenFile = path.join(__dirname, ".webhook-verify-token");
const dataDir = process.env.DATA_DIR || path.join(__dirname, "webhook-data");
const eventsFile = path.join(dataDir, "events.jsonl");
fs.mkdirSync(dataDir, { recursive: true });
const types = { ".html":"text/html; charset=utf-8", ".css":"text/css", ".js":"text/javascript", ".json":"application/json" };

function verifyToken() {
  if (process.env.WEBHOOK_VERIFY_TOKEN) return process.env.WEBHOOK_VERIFY_TOKEN.trim();
  return fs.readFileSync(tokenFile, "utf8").trim();
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);

  if (p === "/webhook") {
    if (req.method === "GET") {
      const mode = url.searchParams.get("hub.mode");
      const token = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge") || "";
      if (mode === "subscribe" && token && token === verifyToken()) {
        res.writeHead(200, { "Content-Type": "text/plain" });
        return res.end(challenge);
      }
      res.writeHead(403, { "Content-Type": "text/plain" });
      return res.end("Verification failed");
    }
    if (req.method === "POST") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const line = JSON.stringify({ receivedAt: new Date().toISOString(), body }) + "\n";
        fs.appendFile(eventsFile, line, () => {});
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("EVENT_RECEIVED");
      });
      return;
    }
    res.writeHead(405); return res.end();
  }

  let filePath = p === "/" ? "/index.html" : p;
  const f = path.join(root, path.normalize(filePath));
  if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, data) => {
    if (e) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(data);
  });
});

const host = process.env.HOST || "0.0.0.0";
server.listen(port, host, () => console.log("Grafton inbox on http://" + host + ":" + port));
