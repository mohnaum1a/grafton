// Grafton Flowers inbox + WhatsApp webhook receiver. No dependencies.
// Usage: node server.js [port]
// The inbox page, GET /api/messages, POST /api/reply, and POST /api/chat use a
// server session created by POST /api/login. The owner password is
// INBOX_PASSWORD and the username can be anything, unless that username is a
// staff sign-in. The four customer-service sign-ins default to Ironman,
// Aquaman, Wolverine, and Hulk (STAFF_N_USER, STAFF_N_PASSWORD, and
// STAFF_N_NAME). POST /api/logout deletes that session so the next person can
// sign in on the same computer. If no owner password and no staff password is
// set, the inbox stays closed and stored messages are not returned.
// POST /api/reply sends a text reply through the WhatsApp Cloud API from phone
// number id 1441636122374099 (+974 3348 9933). POST /api/reply-image sends a
// JPEG, PNG, or WebP photo up to 5 MB, with an optional caption.
// POST /api/reply-document sends a PDF up to 100 MB, with an optional caption
// and the original filename. POST /api/reply-video sends an MP4 or 3GPP video
// up to 16 MB, with an optional caption. The access token is
// WHATSAPP_ACCESS_TOKEN. If that variable is unset, the send fails and the
// inbox says sending is not configured. Replies are stored separately from
// webhook events and record which signed-in person sent them.
// Incoming image messages are downloaded with that token and stored under
// DATA_DIR/media. Incoming audio and voice notes are downloaded the same way
// and stored under DATA_DIR/media. Incoming PDF documents and videos are
// downloaded the same way and stored under DATA_DIR/media. GET /api/media/<file>
// serves a stored photo, voice note, PDF, or video only to a signed-in inbox
// session. Incoming WhatsApp contact cards (message type contacts) are stored
// from the webhook payload and shown as a readable card. GET /api/search?q=
// finds chats by customer name, phone number, or message text.
// Chats, replies, photos, voice notes, PDFs, videos, assignments, labels, bot/human mode, unread state,
// and that staff attribution are written under DATA_DIR (default: webhook-data
// next to this file). Mount a persistent disk at that path on Render or the
// files are lost on deploy. POST /api/chat updates assignment, labels, mode,
// and read state. A new customer message, including a photo, a voice note, a PDF, a video, or a shared location, marks that chat
// unread for the whole team.
// POST /api/chat with { read: true } marks it read. GET /api/messages does not.
// Changing mode or read state does not send a WhatsApp message.
// A new WhatsApp chat starts in Bot mode and can get an automatic reply. Human
// mode is kept when a person took over or the bot paused for payment, a
// complaint, a refund, or a custom request. A one-time pass moves chats that
// are Human only because of the earlier default. The reply is
// drafted with the OpenAI API using OPENAI_API_KEY and model gpt-6.1-terra,
// unless OPENAI_MODEL sets another model. If the key is missing, nothing is
// sent automatically and manual replies still work. The bot does not send a
// payment link. Complaints, refunds, and custom requests switch that chat to
// Human. Free-form replies go out only within 24 hours of the customer's
// message. One nudge can follow a quiet hour in Bot mode. This does not send
// from +974 6663 5344, and it does not send a morning message at 7:30.
// Do not commit the password, staff passwords, the access token, the verify
// token, or the OpenAI key. /privacy, /data-deletion, /icon.png, and /webhook
// do not use a password.
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const bot = require("./bot");
const learn = require("./learn");

const port = Number(process.argv[2] || process.env.PORT || 8765);
const publicRoot = path.join(__dirname, "public");
const defaultTokenFile = path.join(__dirname, ".webhook-verify-token");
const MAX_BODY = 1024 * 1024;
const MAX_READ = 2 * 1024 * 1024;
const MAX_MESSAGES = 300;
const MAX_REPLY_BODY = 64 * 1024;
const MAX_OUTBOUND = 4096;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_VIDEO_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_JSON = 8 * 1024 * 1024;
const MAX_PDF_JSON = 140 * 1024 * 1024;
const MAX_VIDEO_JSON = 24 * 1024 * 1024;
const MAX_CAPTION = 1024;
const MAX_PDF_FILENAME = 120;
const WHATSAPP_PHONE_NUMBER_ID = "1441636122374099";
const WHATSAPP_GRAPH_VERSION = "v27.0";
const STARTER_LABELS = ["Product question", "Order help", "Payment", "Complaint"];
const DEFAULT_STAFF = [
  { id: "staff1", user: "Ironman", name: "Ironman" },
  { id: "staff2", user: "Aquaman", name: "Aquaman" },
  { id: "staff3", user: "Wolverine", name: "Wolverine" },
  { id: "staff4", user: "Hulk", name: "Hulk" }
];
const MAX_LABELS = 8;
const MAX_NOTES = 50;
const MAX_SEARCH_QUERY = 80;
const MAX_SEARCH_HITS = 40;
const MAX_SEARCH_SNIPPET = 90;
const SESSION_MS = 12 * 60 * 60 * 1000;
const SESSION_COOKIE = "grafton_session";

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8"
};

function createServer(options = {}) {
  const tokenFile = options.tokenFile || defaultTokenFile;
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(__dirname, "webhook-data");
  const eventsFile = path.join(dataDir, "events.jsonl");
  const repliesFile = path.join(dataDir, "replies.jsonl");
  const translationsFile = path.join(dataDir, "translations.jsonl");
  const stateFile = path.join(dataDir, "inbox-state.json");
  const shadowFile = path.join(dataDir, "shadow-mode.json");
  const sessionsFile = path.join(dataDir, "sessions.json");
  const mediaDir = path.join(dataDir, "media");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  let stateQueue = Promise.resolve();
  let sessionQueue = Promise.resolve();
  let catalogCache = null;

  function configuredInboxPassword() {
    if (Object.prototype.hasOwnProperty.call(options, "inboxPassword")) {
      return String(options.inboxPassword || "").trim();
    }
    const fromEnv = process.env.INBOX_PASSWORD;
    if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv.trim();
    return "";
  }

  function configuredToken() {
    if (Object.prototype.hasOwnProperty.call(options, "verifyToken")) {
      return String(options.verifyToken || "").trim();
    }
    const fromEnv = process.env.WEBHOOK_VERIFY_TOKEN;
    if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv.trim();
    try {
      return fs.readFileSync(tokenFile, "utf8").trim();
    } catch (err) {
      return "";
    }
  }

  function configuredStaff() {
    if (Object.prototype.hasOwnProperty.call(options, "staff")) {
      return normalizeStaffList(options.staff);
    }
    return [1, 2, 3, 4].map((n) => staffSlot(n, {
      user: envValue("STAFF_" + n + "_USER"),
      password: envValue("STAFF_" + n + "_PASSWORD"),
      name: envValue("STAFF_" + n + "_NAME")
    }));
  }

  function publicStaff() {
    return configuredStaff().map((member) => ({ id: member.id, name: member.name }));
  }

  function actorFromLogin(username, password) {
    const user = typeof username === "string" ? username : "";
    const pass = typeof password === "string" ? password : "";
    for (const member of configuredStaff()) {
      if (!member.password) continue;
      if (tokenMatches(user, member.user) && tokenMatches(pass, member.password)) {
        return { id: member.id, name: member.name, role: "staff" };
      }
    }
    const owner = configuredInboxPassword();
    if (owner && tokenMatches(pass, owner)) {
      return { id: "owner", name: "Owner", role: "owner" };
    }
    return null;
  }

  function currentActor(req) {
    const id = sessionIdFromCookie(req);
    if (!id) return null;
    const record = loadSessions()[id];
    if (!record || typeof record !== "object") return null;
    if (typeof record.exp !== "number" || record.exp < Date.now()) return null;
    if (record.role !== "owner" && record.role !== "staff") return null;
    if (record.role === "owner" && record.id !== "owner") return null;
    if (record.role === "staff" && !/^staff[1-4]$/.test(record.id)) return null;
    const name = clip(record.name, 40);
    if (!name) return null;
    return { id: record.id, name, role: record.role };
  }

  function configuredAccessToken() {
    let raw = "";
    if (Object.prototype.hasOwnProperty.call(options, "accessToken")) {
      raw = String(options.accessToken || "");
    } else {
      const fromEnv = process.env.WHATSAPP_ACCESS_TOKEN;
      raw = typeof fromEnv === "string" ? fromEnv : "";
    }
    return raw.trim().replace(/^Bearer\s+/i, "").trim();
  }

  function messagesUrl() {
    if (typeof options.graphMessagesUrl === "string" && options.graphMessagesUrl.trim()) {
      return options.graphMessagesUrl.trim();
    }
    return "https://graph.facebook.com/" + WHATSAPP_GRAPH_VERSION + "/" + WHATSAPP_PHONE_NUMBER_ID + "/messages";
  }

  function loadTailLines(file) {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (err) {
      return [];
    }
    if (!stat.isFile() || stat.size <= 0) return [];
    const length = Math.min(stat.size, MAX_READ);
    const start = stat.size - length;
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, buf, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    let text = buf.toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      if (nl === -1) return [];
      text = text.slice(nl + 1);
    }
    return text.split("\n").filter((line) => line.trim());
  }

  const server = http.createServer((req, res) => {
    try {
      route(req, res);
    } catch (err) {
      console.error("request failed", err && err.code ? err.code : "");
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Server error");
      }
    }
  });

  function route(req, res) {
    let url;
    try {
      url = new URL(req.url, "http://x");
    } catch (err) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch (err) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
      return;
    }
    if (pathname.includes("\0")) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
      return;
    }

    if (pathname === "/webhook") {
      handleWebhook(req, res, url);
      return;
    }

    const page = normalizePath(pathname);
    if (page === "/api/login") {
      handleLogin(req, res);
      return;
    }
    if (page === "/api/logout") {
      handleLogout(req, res);
      return;
    }
    if (page === "/api/messages" || page === "/api/search" || page === "/api/reply" || page === "/api/reply-image" || page === "/api/reply-document" || page === "/api/reply-video" || page === "/api/chat" || page === "/api/shadow" || page === "/api/shadow-export" || page === "/api/lessons" || page === "/api/lessons/learn" || page === "/api/lessons/remove" || isMediaApiPath(page)) {
      if (!inboxAuthorized(req)) {
        sendUnauthorized(req, res);
        return;
      }
    }
    if ((page === "/api/shadow" || page === "/api/shadow-export" || page === "/api/lessons" || page === "/api/lessons/learn" || page === "/api/lessons/remove") && (!currentActor(req) || currentActor(req).role !== "owner")) {
      writeJson(res, 403, { error: "forbidden" });
      return;
    }
    if (page === "/index.html" && !inboxAuthorized(req)) {
      redirectLogin(res);
      return;
    }
    if (page === "/login.html" && inboxAuthorized(req)) {
      redirectHome(res);
      return;
    }
    if (page === "/api/reply") {
      handleReply(req, res);
      return;
    }
    if (page === "/api/reply-image") {
      handleImageReply(req, res);
      return;
    }
    if (page === "/api/reply-document") {
      handleDocumentReply(req, res);
      return;
    }
    if (page === "/api/reply-video") {
      handleVideoReply(req, res);
      return;
    }
    if (isMediaApiPath(page)) {
      sendStoredMedia(req, res, page, url);
      return;
    }
    if (page === "/api/shadow") {
      handleShadow(req, res);
      return;
    }
    if (page === "/api/shadow-export") {
      handleShadowExport(req, res, url);
      return;
    }
    if (page === "/api/lessons") {
      handleLessons(req, res);
      return;
    }
    if (page === "/api/lessons/learn") {
      handleLessonLearn(req, res, url);
      return;
    }
    if (page === "/api/lessons/remove") {
      handleLessonRemove(req, res);
      return;
    }
    if (page === "/api/chat") {
      handleChatUpdate(req, res);
      return;
    }
    if (page === "/api/messages") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Method not allowed");
        return;
      }
      sendMessages(req, res);
      return;
    }
    if (page === "/api/search") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Method not allowed");
        return;
      }
      sendSearch(req, res, url);
      return;
    }

    const filePath = publicFile(page);
    if (!filePath) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength("Not found") });
        if (req.method === "HEAD") res.end();
        else res.end("Not found");
        return;
      }
      const type = types[path.extname(filePath).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": type,
        "Cache-Control": "no-store",
        "Content-Length": data.length
      });
      if (req.method === "HEAD") res.end();
      else res.end(data);
    });
  }

  function handleWebhook(req, res, url) {
    if (req.method === "GET") {
      const mode = url.searchParams.get("hub.mode");
      const token = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge") || "";
      let expected = "";
      try {
        expected = configuredToken();
      } catch (err) {
        expected = "";
      }
      if (mode === "subscribe" && tokenMatches(token, expected)) {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(challenge);
        return;
      }
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Verification failed");
      return;
    }

    if (req.method === "POST") {
      const chunks = [];
      let size = 0;
      let rejected = false;
      req.on("data", (chunk) => {
        if (rejected) return;
        size += chunk.length;
        if (size > MAX_BODY) {
          rejected = true;
          res.writeHead(413, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Payload too large");
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (rejected || res.headersSent) return;
        const receivedAt = new Date().toISOString();
        let parsed = null;
        try {
          const body = Buffer.concat(chunks).toString("utf8");
          try {
            parsed = JSON.parse(body);
          } catch (err) {
            parsed = null;
          }
          const line = JSON.stringify({ receivedAt, body }) + "\n";
          fs.appendFileSync(eventsFile, line);
        } catch (err) {
          // Acknowledge either way. A disk error must not crash verification.
        }
        const task = parsed && typeof parsed === "object"
          ? botOnInbound(parsed, receivedAt)
          : Promise.resolve();
        const acknowledge = () => {
          if (res.headersSent) return;
          res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("EVENT_RECEIVED");
        };
        if (options.awaitBot === true) {
          Promise.resolve(task).then(acknowledge, acknowledge);
        } else {
          Promise.resolve(task).catch(() => {
            console.error("bot reply failed");
          });
          acknowledge();
        }
      });
      req.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Bad request");
        }
      });
      return;
    }

    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method not allowed");
  }

  function handleReply(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Method not allowed");
      return;
    }
    const actor = currentActor(req);
    readLimitedBody(req, res, MAX_REPLY_BODY, (raw) => {
      Promise.resolve()
        .then(() => processReply(raw, actor))
        .then((result) => {
          if (!res.headersSent) writeJson(res, result.status, result.body);
        })
        .catch(() => {
          if (!res.headersSent) writeJson(res, 502, { error: "send_failed" });
        });
    });
  }

  function handleImageReply(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Method not allowed");
      return;
    }
    const actor = currentActor(req);
    readLimitedBody(req, res, MAX_IMAGE_JSON, (raw) => {
      Promise.resolve()
        .then(() => processImageReply(raw, actor))
        .then((result) => {
          if (!res.headersSent) writeJson(res, result.status, result.body);
        })
        .catch(() => {
          if (!res.headersSent) writeJson(res, 502, { error: "send_failed" });
        });
    });
  }

  function handleDocumentReply(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Method not allowed");
      return;
    }
    const actor = currentActor(req);
    readLimitedBody(req, res, MAX_PDF_JSON, (raw) => {
      Promise.resolve()
        .then(() => processDocumentReply(raw, actor))
        .then((result) => {
          if (!res.headersSent) writeJson(res, result.status, result.body);
        })
        .catch(() => {
          if (!res.headersSent) writeJson(res, 502, { error: "send_failed" });
        });
    });
  }

  function handleVideoReply(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Method not allowed");
      return;
    }
    const actor = currentActor(req);
    readLimitedBody(req, res, MAX_VIDEO_JSON, (raw) => {
      Promise.resolve()
        .then(() => processVideoReply(raw, actor))
        .then((result) => {
          if (!res.headersSent) writeJson(res, result.status, result.body);
        })
        .catch(() => {
          if (!res.headersSent) writeJson(res, 502, { error: "send_failed" });
        });
    });
  }

  function sendStoredMedia(req, res, page, url) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Method not allowed");
      return;
    }
    const name = mediaFileName(page);
    const file = name ? resolveMediaPath(mediaDir, name) : "";
    const ext = name ? name.slice(name.lastIndexOf(".") + 1) : "";
    const audio = isAudioExt(ext);
    const pdf = ext === "pdf";
    const video = isVideoExt(ext);
    const maxBytes = pdf ? MAX_PDF_BYTES : (video ? MAX_VIDEO_BYTES : (audio ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES));
    let data = null;
    if (file) {
      try {
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.size > 0 && stat.size <= maxBytes) data = fs.readFileSync(file);
      } catch (err) {
        data = null;
      }
    }
    const mime = data ? (pdf ? sniffPdf(data) : (video ? sniffVideo(data) : (audio ? sniffAudio(data) : sniffImage(data)))) : "";
    const expected = pdf ? "application/pdf" : (video ? mimeForVideoExt(ext) : (audio ? mimeForAudioExt(ext) : mimeForExt(ext)));
    if (!data || !mime || mime !== expected) {
      const missing = "Not found";
      res.writeHead(404, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(missing)
      });
      if (req.method === "HEAD") res.end();
      else res.end(missing);
      return;
    }
    const downloadName = pdf ? storedPdfFilename(name.slice(0, 32)) : ((video ? "video." : (audio ? "voice." : "photo.")) + ext);
    const asAttachment = pdf && url && url.searchParams && url.searchParams.get("download") === "1";
    const headers = {
      "Content-Type": mime,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": (asAttachment ? "attachment" : "inline") + "; filename=\"" + downloadName + "\""
    };
    if (audio || video) headers["Accept-Ranges"] = "bytes";
    const range = (audio || video) ? parseByteRange(req.headers.range, data.length) : null;
    if (range && range.unsatisfiable) {
      res.writeHead(416, Object.assign({}, headers, {
        "Content-Range": "bytes */" + data.length,
        "Content-Length": 0
      }));
      res.end();
      return;
    }
    const body = range ? data.subarray(range.start, range.end + 1) : data;
    if (range) {
      headers["Content-Range"] = "bytes " + range.start + "-" + range.end + "/" + data.length;
      res.writeHead(206, Object.assign({}, headers, { "Content-Length": body.length }));
    } else {
      res.writeHead(200, Object.assign({}, headers, { "Content-Length": data.length }));
    }
    if (req.method === "HEAD") res.end();
    else res.end(body);
  }

  function handleChatUpdate(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Method not allowed");
      return;
    }
    const actor = currentActor(req);
    readLimitedBody(req, res, MAX_REPLY_BODY, (raw) => {
      enqueueState(() => processChatUpdate(raw, actor))
        .then((result) => {
          if (!res.headersSent) writeJson(res, result.status, result.body);
        })
        .catch(() => {
          if (!res.headersSent) writeJson(res, 500, { error: "store_failed" });
        });
    });
  }

  function enqueueState(fn) {
    const run = stateQueue.then(fn, fn);
    stateQueue = run.then(() => {}, () => {});
    return run;
  }

  async function processReply(raw, actor) {
    if (!actor) return { status: 401, body: { error: "unauthorized" } };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { status: 400, body: { error: "invalid_message" } };
    }
    const obj = asObject(parsed);
    if (!obj) return { status: 400, body: { error: "invalid_message" } };
    const phone = phoneFromChatId(obj.id);
    const text = cleanOutbound(obj.text);
    const link = obj.link === true;
    if (!phone || !text || text.length > MAX_OUTBOUND) {
      return { status: 400, body: { error: "invalid_message" } };
    }
    if (link && !validPaymentLink(text)) {
      return { status: 400, body: { error: "invalid_link" } };
    }
    const token = configuredAccessToken();
    if (!token) return { status: 503, body: { error: "sending_not_configured" } };
    if (!knownInboundPhone(phone)) return { status: 404, body: { error: "not_found" } };

    const prepared = await prepareOutboundText(phone, text, link);
    if (!prepared.ok) return { status: 502, body: { error: prepared.error || "translation_failed" } };
    const outbound = prepared.text;
    if (!outbound || outbound.length > MAX_OUTBOUND) {
      return { status: 400, body: { error: "invalid_message" } };
    }

    const payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "+" + phone,
      type: "text",
      text: {
        preview_url: link,
        body: outbound
      }
    };
    const delivered = await deliverWhatsApp(token, payload);
    if (!acceptedWhatsApp(delivered)) return { status: 502, body: { error: "send_failed" } };
    const record = {
      sentAt: new Date().toISOString(),
      phone,
      text: outbound,
      link,
      staffId: actor.id,
      staffName: actor.name
    };
    if (prepared.originalEnglish) record.originalEnglish = prepared.originalEnglish;
    try {
      fs.appendFileSync(repliesFile, JSON.stringify(record) + "\n");
    } catch (err) {
      return { status: 500, body: { error: "store_failed" } };
    }
    return { status: 200, body: { ok: true } };
  }

  async function processImageReply(raw, actor) {
    if (!actor) return { status: 401, body: { error: "unauthorized" } };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { status: 400, body: { error: "invalid_image" } };
    }
    const obj = asObject(parsed);
    if (!obj) return { status: 400, body: { error: "invalid_image" } };
    const phone = phoneFromChatId(obj.id);
    const caption = cleanOutbound(typeof obj.caption === "string" ? obj.caption : "");
    if (!phone || caption.length > MAX_CAPTION) return { status: 400, body: { error: "invalid_message" } };
    const bytes = decodeImageBase64(obj.data);
    const mimeType = bytes ? sniffImage(bytes) : "";
    const claimed = normalizeImageMime(obj.mimeType);
    if (!bytes || !mimeType || (claimed && claimed !== mimeType)) {
      return { status: 400, body: { error: "invalid_image" } };
    }
    const token = configuredAccessToken();
    if (!token) return { status: 503, body: { error: "sending_not_configured" } };
    if (!knownInboundPhone(phone)) return { status: 404, body: { error: "not_found" } };

    const preparedCaption = await prepareOutboundText(phone, caption, false);
    if (!preparedCaption.ok) return { status: 502, body: { error: preparedCaption.error || "translation_failed" } };
    const outboundCaption = preparedCaption.text;
    if (outboundCaption.length > MAX_CAPTION) return { status: 400, body: { error: "invalid_message" } };

    let uploadedId = "";
    try {
      const uploaded = await deliverMediaUpload(token, {
        bytes,
        mimeType,
        filename: "photo." + extForMime(mimeType)
      });
      uploadedId = acceptedMediaId(uploaded);
    } catch (err) {
      return { status: 502, body: { error: "send_failed" } };
    }
    if (!uploadedId) return { status: 502, body: { error: "send_failed" } };

    const image = { id: uploadedId };
    if (outboundCaption) image.caption = outboundCaption;
    let delivered;
    try {
      delivered = await deliverWhatsApp(token, {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: "+" + phone,
        type: "image",
        image
      });
    } catch (err) {
      return { status: 502, body: { error: "send_failed" } };
    }
    if (!acceptedWhatsApp(delivered)) return { status: 502, body: { error: "send_failed" } };

    try {
      const stored = writeMediaFile(mediaDir, mediaKeyFor(uploadedId), bytes, mimeType);
      if (!stored) return { status: 500, body: { error: "store_failed" } };
      const imageRecord = {
        sentAt: new Date().toISOString(),
        phone,
        text: outboundCaption ? "Image: " + outboundCaption : "Image",
        link: false,
        type: "image",
        mediaKey: stored.key,
        mimeType,
        caption: outboundCaption,
        staffId: actor.id,
        staffName: actor.name
      };
      if (preparedCaption.originalEnglish) imageRecord.originalEnglish = preparedCaption.originalEnglish;
      fs.appendFileSync(repliesFile, JSON.stringify(imageRecord) + "\n");
    } catch (err) {
      return { status: 500, body: { error: "store_failed" } };
    }
    return { status: 200, body: { ok: true } };
  }

  async function processDocumentReply(raw, actor) {
    if (!actor) return { status: 401, body: { error: "unauthorized" } };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { status: 400, body: { error: "invalid_document" } };
    }
    const obj = asObject(parsed);
    if (!obj) return { status: 400, body: { error: "invalid_document" } };
    const phone = phoneFromChatId(obj.id);
    const caption = cleanOutbound(typeof obj.caption === "string" ? obj.caption : "");
    if (!phone || caption.length > MAX_CAPTION) return { status: 400, body: { error: "invalid_message" } };
    const filename = safePdfFilename(typeof obj.filename === "string" ? obj.filename : "") || "document.pdf";
    const bytes = decodePdfBase64(obj.data);
    const mimeType = bytes ? sniffPdf(bytes) : "";
    const claimedRaw = typeof obj.mimeType === "string" ? obj.mimeType.trim() : "";
    const claimed = normalizePdfMime(claimedRaw);
    if (claimedRaw && !claimed) return { status: 400, body: { error: "invalid_document" } };
    if (!bytes || !mimeType || (claimed && claimed !== mimeType)) {
      if (typeof obj.data === "string" && obj.data.replace(/\s/g, "").length > Math.ceil(MAX_PDF_BYTES * 4 / 3) + 8) {
        return { status: 400, body: { error: "document_too_large" } };
      }
      return { status: 400, body: { error: "invalid_document" } };
    }
    const token = configuredAccessToken();
    if (!token) return { status: 503, body: { error: "sending_not_configured" } };
    if (!knownInboundPhone(phone)) return { status: 404, body: { error: "not_found" } };

    const preparedCaption = await prepareOutboundText(phone, caption, false);
    if (!preparedCaption.ok) return { status: 502, body: { error: preparedCaption.error || "translation_failed" } };
    const outboundCaption = preparedCaption.text;
    if (outboundCaption.length > MAX_CAPTION) return { status: 400, body: { error: "invalid_message" } };

    let uploadedId = "";
    try {
      const uploaded = await deliverMediaUpload(token, {
        bytes,
        mimeType,
        filename
      });
      uploadedId = acceptedMediaId(uploaded);
    } catch (err) {
      return { status: 502, body: { error: "send_failed" } };
    }
    if (!uploadedId) return { status: 502, body: { error: "send_failed" } };

    const document = { id: uploadedId, filename };
    if (outboundCaption) document.caption = outboundCaption;
    let delivered;
    try {
      delivered = await deliverWhatsApp(token, {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: "+" + phone,
        type: "document",
        document
      });
    } catch (err) {
      return { status: 502, body: { error: "send_failed" } };
    }
    if (!acceptedWhatsApp(delivered)) return { status: 502, body: { error: "send_failed" } };

    try {
      const stored = writePdfFile(mediaDir, mediaKeyFor(uploadedId), bytes, mimeType);
      if (!stored) return { status: 500, body: { error: "store_failed" } };
      const documentRecord = {
        sentAt: new Date().toISOString(),
        phone,
        text: outboundCaption ? "PDF: " + outboundCaption : "PDF: " + filename,
        link: false,
        type: "document",
        mediaKey: stored.key,
        mimeType,
        filename,
        caption: outboundCaption,
        staffId: actor.id,
        staffName: actor.name
      };
      if (preparedCaption.originalEnglish) documentRecord.originalEnglish = preparedCaption.originalEnglish;
      fs.appendFileSync(repliesFile, JSON.stringify(documentRecord) + "\n");
    } catch (err) {
      return { status: 500, body: { error: "store_failed" } };
    }
    return { status: 200, body: { ok: true } };
  }

  async function processVideoReply(raw, actor) {
    if (!actor) return { status: 401, body: { error: "unauthorized" } };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { status: 400, body: { error: "invalid_video" } };
    }
    const obj = asObject(parsed);
    if (!obj) return { status: 400, body: { error: "invalid_video" } };
    const phone = phoneFromChatId(obj.id);
    const caption = cleanOutbound(typeof obj.caption === "string" ? obj.caption : "");
    if (!phone || caption.length > MAX_CAPTION) return { status: 400, body: { error: "invalid_message" } };
    const bytes = decodeVideoBase64(obj.data);
    const mimeType = bytes ? sniffVideo(bytes) : "";
    const claimedRaw = typeof obj.mimeType === "string" ? obj.mimeType.trim() : "";
    const claimed = normalizeVideoMime(claimedRaw);
    if (claimedRaw && !claimed) return { status: 400, body: { error: "invalid_video" } };
    if (!bytes || !mimeType || (claimed && claimed !== mimeType)) {
      if (typeof obj.data === "string" && obj.data.replace(/\s/g, "").length > Math.ceil(MAX_VIDEO_BYTES * 4 / 3) + 8) {
        return { status: 400, body: { error: "video_too_large" } };
      }
      return { status: 400, body: { error: "invalid_video" } };
    }
    const token = configuredAccessToken();
    if (!token) return { status: 503, body: { error: "sending_not_configured" } };
    if (!knownInboundPhone(phone)) return { status: 404, body: { error: "not_found" } };

    const preparedCaption = await prepareOutboundText(phone, caption, false);
    if (!preparedCaption.ok) return { status: 502, body: { error: preparedCaption.error || "translation_failed" } };
    const outboundCaption = preparedCaption.text;
    if (outboundCaption.length > MAX_CAPTION) return { status: 400, body: { error: "invalid_message" } };

    let uploadedId = "";
    try {
      const uploaded = await deliverMediaUpload(token, {
        bytes,
        mimeType,
        filename: "video." + extForVideoMime(mimeType)
      });
      uploadedId = acceptedMediaId(uploaded);
    } catch (err) {
      return { status: 502, body: { error: "send_failed" } };
    }
    if (!uploadedId) return { status: 502, body: { error: "send_failed" } };

    const video = { id: uploadedId };
    if (outboundCaption) video.caption = outboundCaption;
    let delivered;
    try {
      delivered = await deliverWhatsApp(token, {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: "+" + phone,
        type: "video",
        video
      });
    } catch (err) {
      return { status: 502, body: { error: "send_failed" } };
    }
    if (!acceptedWhatsApp(delivered)) return { status: 502, body: { error: "send_failed" } };

    try {
      const stored = writeVideoFile(mediaDir, mediaKeyFor(uploadedId), bytes, mimeType);
      if (!stored) return { status: 500, body: { error: "store_failed" } };
      const videoRecord = {
        sentAt: new Date().toISOString(),
        phone,
        text: outboundCaption ? "Video: " + outboundCaption : "Video",
        link: false,
        type: "video",
        mediaKey: stored.key,
        mimeType,
        caption: outboundCaption,
        staffId: actor.id,
        staffName: actor.name
      };
      if (preparedCaption.originalEnglish) videoRecord.originalEnglish = preparedCaption.originalEnglish;
      fs.appendFileSync(repliesFile, JSON.stringify(videoRecord) + "\n");
    } catch (err) {
      return { status: 500, body: { error: "store_failed" } };
    }
    return { status: 200, body: { ok: true } };
  }

  function storedPdfFilename(key) {
    if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return "document.pdf";
    try {
      for (const line of loadTailLines(repliesFile)) {
        const reply = parseReplyLine(line);
        if (reply && reply.type === "document" && reply.mediaKey === key && reply.filename) {
          return safePdfFilename(reply.filename) || "document.pdf";
        }
      }
      for (const line of loadTailLines(eventsFile)) {
        const parsed = parseLine(line);
        if (!parsed) continue;
        for (const value of valuesOf(parsed.body)) {
          if (!Array.isArray(value.messages)) continue;
          for (const msg of value.messages) {
            const item = messageItem(msg, parsed.receivedAt, new Set());
            if (item && item.type === "document" && item.mediaKey === key && item.filename) {
              return safePdfFilename(item.filename) || "document.pdf";
            }
          }
        }
      }
    } catch (err) {
      return "document.pdf";
    }
    return "document.pdf";
  }

  function knownInboundPhone(phone) {
    try {
      for (const line of loadTailLines(eventsFile)) {
        const parsed = parseLine(line);
        if (!parsed) continue;
        for (const value of valuesOf(parsed.body)) {
          if (!Array.isArray(value.messages)) continue;
          for (const msg of value.messages) {
            const item = asObject(msg);
            if (item && phoneDigits(item.from) === phone) return true;
          }
        }
      }
    } catch (err) {
      return false;
    }
    return false;
  }

  function deliverWhatsApp(token, payload) {
    const url = messagesUrl();
    if (typeof options.whatsappRequest === "function") {
      return Promise.resolve().then(() => options.whatsappRequest({ url, token, payload }));
    }
    return postWhatsApp(url, token, payload, options.allowGraphNetwork !== false);
  }

  function mediaUploadUrl() {
    if (typeof options.graphMediaUrl === "string" && options.graphMediaUrl.trim()) {
      return options.graphMediaUrl.trim();
    }
    return "https://graph.facebook.com/" + WHATSAPP_GRAPH_VERSION + "/" + WHATSAPP_PHONE_NUMBER_ID + "/media";
  }

  function deliverMediaUpload(token, file) {
    const url = mediaUploadUrl();
    if (typeof options.mediaUpload === "function") {
      return Promise.resolve().then(() => options.mediaUpload({
        url,
        token,
        mimeType: file.mimeType,
        filename: file.filename,
        bytes: file.bytes
      }));
    }
    return postWhatsAppMedia(url, token, file, options.allowGraphNetwork !== false);
  }

  function inboxAuthorized(req) {
    return Boolean(currentActor(req));
  }

  function sendMessages(req, res) {
    const actor = currentActor(req);
    let chats = [];
    let sendingConfigured = false;
    let state = { chats: {} };
    try {
      sendingConfigured = Boolean(configuredAccessToken());
      state = loadState();
      chats = buildChats(loadTailLines(eventsFile), loadTailLines(repliesFile), state, publicStaff(), mediaDir, translationMap());
    } catch (err) {
      writeJson(res, 500, {
        chats: [],
        sendingConfigured: false,
        me: actor ? publicActor(actor) : null,
        staff: [],
        labels: STARTER_LABELS.slice()
      });
      return;
    }
    const quiet = shadowQuiet(new Date(nowMs()));
    const ownerView = actor && actor.role === "owner";
    const visibleChats = chats.map((chat) => {
      if (!chat || chat.source !== "whatsapp") return chat;
      const next = Object.assign({}, chat);
      if (quiet) next.mode = "human";
      if (ownerView) next.suggestions = publicSuggestions(phoneFromChatId(chat.id), state);
      return next;
    });
    const body = {
      chats: visibleChats,
      sendingConfigured,
      me: actor ? publicActor(actor) : null,
      staff: publicStaff(),
      labels: labelCatalog(state)
    };
    if (ownerView) body.shadow = loadShadow();
    const json = Buffer.from(JSON.stringify(body));
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": json.length
    });
    if (req.method === "HEAD") res.end();
    else res.end(json);
    retryMissingIncomingTranslations().catch(() => {
      console.error("translation retry failed");
    });
  }

  function sendSearch(req, res, url) {
    const query = clip(url.searchParams.get("q") || "", MAX_SEARCH_QUERY);
    let hits = [];
    try {
      hits = query ? searchInbox(query) : [];
    } catch (err) {
      writeJson(res, 500, { query, hits: [] });
      return;
    }
    writeJson(res, 200, { query, hits });
  }

  function searchInbox(query) {
    const folded = foldSearch(query);
    if (!folded) return [];
    const names = new Map();
    const translations = translationMap();
    const hitsByPhone = new Map();
    const consider = (phone, name, hay, snippetSource, mid, t, from) => {
      if (!phone || !hay) return;
      if (foldSearch(hay).indexOf(folded) === -1) return;
      const prev = hitsByPhone.get(phone);
      if (prev && prev.t >= t) return;
      hitsByPhone.set(phone, {
        id: "wa:" + phone,
        name: name || names.get(phone) || formatPhone(phone),
        phone: formatPhone(phone),
        snippet: snippetAround(snippetSource || hay, query),
        mid: mid || "",
        t: t || 0,
        from: from || "customer"
      });
    };

    for (const line of loadTailLines(eventsFile)) {
      const parsed = parseLine(line);
      if (!parsed) continue;
      for (const value of valuesOf(parsed.body)) {
        const nameByPhone = namesFromContacts(value.contacts);
        for (const [phone, name] of nameByPhone) names.set(phone, name);
        if (!Array.isArray(value.messages)) continue;
        for (const msg of value.messages) {
          const item = messageItem(msg, parsed.receivedAt, new Set());
          if (!item) continue;
          const found = translations.get(item.phone + ":" + item.id);
          const translation = found && found.english ? found.english : "";
          const hay = [item.text, translation, contactSearchText(item.contacts)].filter(Boolean).join("\n");
          consider(
            item.phone,
            names.get(item.phone),
            hay,
            translation || item.text,
            messageMid(item),
            item.t,
            "customer"
          );
        }
      }
    }

    for (const line of loadTailLines(repliesFile)) {
      const reply = parseReplyLine(line);
      if (!reply) continue;
      const hay = [reply.text, reply.originalEnglish].filter(Boolean).join("\n");
      consider(
        reply.phone,
        names.get(reply.phone),
        hay,
        reply.originalEnglish || reply.text,
        messageMid({ phone: reply.phone, t: reply.t, from: "agent", text: reply.text }),
        reply.t,
        "agent"
      );
    }

    for (const [phone, name] of names) {
      const hay = [name, formatPhone(phone), phone].join(" ");
      if (foldSearch(hay).indexOf(folded) === -1) continue;
      if (hitsByPhone.has(phone)) continue;
      hitsByPhone.set(phone, {
        id: "wa:" + phone,
        name: name || formatPhone(phone),
        phone: formatPhone(phone),
        snippet: name || formatPhone(phone),
        mid: "",
        t: 0,
        from: "customer"
      });
    }

    return Array.from(hitsByPhone.values())
      .sort((a, b) => b.t - a.t || a.phone.localeCompare(b.phone))
      .slice(0, MAX_SEARCH_HITS);
  }

  function processChatUpdate(raw, actor) {
    if (!actor) return { status: 401, body: { error: "unauthorized" } };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { status: 400, body: { error: "invalid_chat" } };
    }
    const obj = asObject(parsed);
    if (!obj) return { status: 400, body: { error: "invalid_chat" } };
    const phone = phoneFromChatId(obj.id);
    if (!phone) return { status: 400, body: { error: "invalid_chat" } };
    if (!knownInboundPhone(phone)) return { status: 404, body: { error: "not_found" } };
    const keys = ["mode", "assignee", "addLabel", "removeLabel", "read", "replyLang"].filter((key) => (
      Object.prototype.hasOwnProperty.call(obj, key)
    ));
    if (keys.length !== 1) return { status: 400, body: { error: "invalid_chat" } };

    const state = loadState();
    if (state.unreadable) return { status: 500, body: { error: "store_failed" } };
    const chat = ensureChatState(state, phone);
    const key = keys[0];
    if (key === "mode") {
      const mode = obj.mode === "human" ? "human" : obj.mode === "bot" ? "bot" : "";
      if (!mode) return { status: 400, body: { error: "invalid_mode" } };
      if (chat.mode !== mode) {
        chat.mode = mode;
        pushNote(chat, mode === "human"
          ? actor.name + " took over this chat. Bot paused."
          : "Chat handed back to the bot.");
      }
    } else if (key === "assignee") {
      const assignee = obj.assignee == null ? "" : String(obj.assignee).trim();
      if (assignee !== "" && !configuredStaff().some((member) => member.id === assignee)) {
        return { status: 400, body: { error: "invalid_assignee" } };
      }
      chat.assignee = assignee;
    } else if (key === "addLabel") {
      const label = cleanLabel(obj.addLabel);
      if (!label) return { status: 400, body: { error: "invalid_label" } };
      if (!chat.labels.includes(label)) {
        if (chat.labels.length >= MAX_LABELS) return { status: 400, body: { error: "invalid_label" } };
        chat.labels.push(label);
      }
      rememberCatalogLabel(state, label);
    } else if (key === "read") {
      if (obj.read !== true) return { status: 400, body: { error: "invalid_chat" } };
      chat.unread = 0;
    } else if (key === "replyLang") {
      const replyLang = obj.replyLang === "ar" ? "ar" : obj.replyLang === "en" ? "en" : "";
      if (!replyLang) return { status: 400, body: { error: "invalid_language" } };
      chat.replyLang = replyLang;
      chat.replyLangOverride = true;
    } else {
      const label = cleanLabel(obj.removeLabel);
      if (!label) return { status: 400, body: { error: "invalid_label" } };
      chat.labels = chat.labels.filter((item) => item !== label);
      forgetUnusedCatalogLabel(state, label);
    }
    saveState(state);
    return {
      status: 200,
      body: {
        ok: true,
        mode: chat.mode,
        assignee: chat.assignee,
        labels: chat.labels.slice(),
        unread: chat.unread,
        customerLang: bot.normalizeLang(chat.customerLang),
        replyLang: bot.normalizeLang(chat.replyLang || chat.customerLang)
      }
    };
  }

  function loadShadow() {
    try {
      const parsed = JSON.parse(fs.readFileSync(shadowFile, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { enabled: false };
      return { enabled: parsed.enabled === true };
    } catch (err) {
      return { enabled: false };
    }
  }

  function saveShadow(next) {
    const body = { enabled: next.enabled === true };
    fs.writeFileSync(shadowFile, JSON.stringify(body));
    return body;
  }

  function shadowQuiet(now) {
    void now;
    return loadShadow().enabled === true;
  }

  const SHADOW_NIGHT_TEXT = bot.SHADOW_NIGHT_TEXT;

  function handleShadow(req, res) {
    if (req.method === "GET" || req.method === "HEAD") {
      writeJson(res, 200, loadShadow());
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method not allowed");
      return;
    }
    readLimitedBody(req, res, MAX_REPLY_BODY, (raw) => {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        writeJson(res, 400, { error: "invalid_shadow" });
        return;
      }
      const obj = asObject(parsed);
      if (!obj) {
        writeJson(res, 400, { error: "invalid_shadow" });
        return;
      }
      const current = loadShadow();
      if (Object.prototype.hasOwnProperty.call(obj, "enabled")) current.enabled = obj.enabled === true;
      try {
        writeJson(res, 200, saveShadow(current));
      } catch (err) {
        writeJson(res, 500, { error: "store_failed" });
      }
    });
  }

  function handleShadowExport(req, res, url) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method not allowed");
      return;
    }
    const sinceRaw = url.searchParams.get("since") || "";
    const sinceMs = sinceRaw ? Date.parse(sinceRaw) : 0;
    if (sinceRaw && !Number.isFinite(sinceMs)) {
      writeJson(res, 400, { error: "invalid_since" });
      return;
    }
    try {
      writeJson(res, 200, { rows: shadowRows(sinceMs) });
    } catch (err) {
      writeJson(res, 500, { error: "store_failed" });
    }
  }

  function currentLessons() {
    return learn.loadStore(dataDir).lessons;
  }

  function currentLessonBlock() {
    return learn.lessonPromptBlock(currentLessons());
  }

  function handleLessons(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method not allowed");
      return;
    }
    try {
      const store = learn.loadStore(dataDir);
      writeJson(res, 200, {
        lessons: learn.publicLessons(store),
        lastRunAt: store.lastRunAt || "",
        lastAdded: store.lastAdded || []
      });
    } catch (err) {
      writeJson(res, 500, { error: "store_failed" });
    }
  }

  function handleLessonLearn(req, res, url) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method not allowed");
      return;
    }
    readLimitedBody(req, res, MAX_REPLY_BODY, (raw) => {
      let sinceRaw = url.searchParams.get("since") || "";
      if (raw && raw.trim()) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.since === "string" && parsed.since) sinceRaw = parsed.since;
        } catch (err) {
          writeJson(res, 400, { error: "invalid_learn" });
          return;
        }
      }
      const sinceMs = sinceRaw ? Date.parse(sinceRaw) : 0;
      if (sinceRaw && !Number.isFinite(sinceMs)) {
        writeJson(res, 400, { error: "invalid_since" });
        return;
      }
      runOwnerLearning(sinceMs).then((result) => {
        writeJson(res, result.ok ? 200 : (result.error === "openai_unavailable" ? 503 : 500), result);
      }).catch(() => {
        writeJson(res, 500, { error: "learn_failed" });
      });
    });
  }

  function handleLessonRemove(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method not allowed");
      return;
    }
    readLimitedBody(req, res, MAX_REPLY_BODY, (raw) => {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        writeJson(res, 400, { error: "invalid_lesson" });
        return;
      }
      const id = parsed && typeof parsed.id === "string" ? parsed.id : "";
      if (!/^l_[a-f0-9]{8,32}$/.test(id)) {
        writeJson(res, 400, { error: "invalid_lesson" });
        return;
      }
      try {
        const result = learn.removeLesson(dataDir, id);
        writeJson(res, result.ok ? 200 : 404, result);
      } catch (err) {
        writeJson(res, 500, { error: "store_failed" });
      }
    });
  }

  async function runOwnerLearning(sinceMs) {
    const key = configuredOpenAIKey();
    if (!key) {
      return { ok: false, error: "openai_unavailable", added: [], lessons: learn.publicLessons(learn.loadStore(dataDir)), considered: 0 };
    }
    return learn.runLearningPass({
      dataDir,
      rows: shadowRows(sinceMs),
      sinceMs,
      nowMs: nowMs(),
      askLessons: async (cases) => {
        const payload = learn.buildLearnRequest(cases, configuredModel());
        if (JSON.stringify(payload).indexOf(key) !== -1) throw new Error("model_error");
        const result = await withTimeout(deliverOpenAI(key, payload), 20000);
        if (!result || typeof result.status !== "number" || result.status < 200 || result.status >= 300) {
          throw new Error("model_error");
        }
        return bot.completionText(result.body);
      }
    });
  }

  function shadowRows(sinceMs) {
    const state = loadState();
    const chats = buildChats(loadTailLines(eventsFile), loadTailLines(repliesFile), state, publicStaff(), mediaDir);
    const rows = [];
    for (const chat of chats) {
      const phone = phoneFromChatId(chat.id);
      if (!phone || phone.endsWith("66635344")) continue;
      const saved = state.chats && state.chats[phone];
      const suggestions = saved && Array.isArray(saved.suggestions) ? saved.suggestions : [];
      const msgs = chat.messages.filter((item) => item.from === "customer" || item.from === "agent");
      let index = 0;
      while (index < msgs.length) {
        if (msgs[index].from !== "customer") {
          index += 1;
          continue;
        }
        const customerParts = [];
        const customerT = msgs[index].t;
        while (index < msgs.length && msgs[index].from === "customer") {
          customerParts.push(msgs[index].text);
          index += 1;
        }
        const staffReplies = [];
        const staffTimes = [];
        while (index < msgs.length && msgs[index].from === "agent") {
          if (msgs[index].staffId !== "bot") {
            staffReplies.push(msgs[index].text);
            staffTimes.push(new Date(msgs[index].t).toISOString());
          }
          index += 1;
        }
        const customerMessage = customerParts.join("\n");
        const match = suggestionForExport(suggestions, customerMessage);
        const suggestionT = match && Number.isFinite(match.t) ? match.t : 0;
        if (customerT < sinceMs && suggestionT < sinceMs) continue;
        rows.push({
          chatId: phone.slice(-4),
          customerMessage,
          staffReplies,
          botSuggestions: match && Array.isArray(match.messages) ? match.messages.slice() : [],
          timestamps: {
            customer: new Date(customerT).toISOString(),
            staff: staffTimes,
            suggestion: match && typeof match.at === "string" ? match.at : ""
          }
        });
      }
    }
    return rows;
  }

  function publicSuggestions(phone, state) {
    const saved = phone && state.chats && state.chats[phone];
    const list = saved && Array.isArray(saved.suggestions) ? saved.suggestions : [];
    return list.map((item) => ({
      t: item.t,
      at: item.at,
      customerText: item.customerText,
      action: item.action,
      step: item.step,
      messages: Array.isArray(item.messages) ? item.messages.slice() : []
    }));
  }

  function loadState() {
    let text;
    try {
      text = fs.readFileSync(stateFile, "utf8");
    } catch (err) {
      if (err && err.code === "ENOENT") return { chats: {}, labels: [] };
      return { chats: {}, labels: [], unreadable: true };
    }
    try {
      const obj = JSON.parse(text);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { chats: {}, labels: [], unreadable: true };
      const labels = savedLabelCatalog(obj.labels);
      if (!obj.chats || typeof obj.chats !== "object" || Array.isArray(obj.chats)) return { chats: {}, labels };
      return { chats: obj.chats, labels };
    } catch (err) {
      return { chats: {}, labels: [], unreadable: true };
    }
  }

  function saveState(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = path.join(dataDir, ".inbox-state-" + process.pid + ".tmp");
    fs.writeFileSync(tmp, JSON.stringify({
      chats: state.chats,
      labels: savedLabelCatalog(state && state.labels)
    }));
    fs.renameSync(tmp, stateFile);
  }

  function handleLogin(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Method not allowed");
      return;
    }
    readLimitedBody(req, res, MAX_REPLY_BODY, (raw) => {
      enqueueSession(() => {
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          return { status: 400, body: { error: "invalid_login" } };
        }
        const obj = asObject(parsed);
        if (!obj) return { status: 400, body: { error: "invalid_login" } };
        const actor = actorFromLogin(obj.username, obj.password);
        if (!actor) return { status: 401, body: { error: "invalid_login" } };
        const sessions = loadSessions();
        pruneSessions(sessions);
        const id = crypto.randomBytes(32).toString("hex");
        sessions[id] = { id: actor.id, name: actor.name, role: actor.role, exp: Date.now() + SESSION_MS };
        saveSessions(sessions);
        return { status: 200, body: { ok: true, me: publicActor(actor) }, sessionId: id };
      }).then((result) => {
        if (res.headersSent) return;
        const extra = result.sessionId
          ? { "Set-Cookie": sessionCookieHeader(req, result.sessionId, Math.floor(SESSION_MS / 1000)) }
          : null;
        writeJson(res, result.status, result.body, extra);
      }).catch(() => {
        if (!res.headersSent) writeJson(res, 500, { error: "store_failed" });
      });
    });
  }

  function handleLogout(req, res) {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Method not allowed");
      return;
    }
    const id = sessionIdFromCookie(req);
    enqueueSession(() => {
      if (id) {
        const sessions = loadSessions();
        delete sessions[id];
        pruneSessions(sessions);
        saveSessions(sessions);
      }
      return { ok: true };
    }).then(() => {
      if (res.headersSent) return;
      writeJson(res, 200, { ok: true }, { "Set-Cookie": sessionCookieHeader(req, "", 0) });
    }).catch(() => {
      if (!res.headersSent) writeJson(res, 500, { error: "store_failed" });
    });
  }

  function enqueueSession(fn) {
    const run = sessionQueue.then(fn, fn);
    sessionQueue = run.then(() => {}, () => {});
    return run;
  }

  function loadSessions() {
    let text;
    try {
      text = fs.readFileSync(sessionsFile, "utf8");
    } catch (err) {
      return {};
    }
    try {
      const obj = JSON.parse(text);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
      if (!obj.sessions || typeof obj.sessions !== "object" || Array.isArray(obj.sessions)) return {};
      return obj.sessions;
    } catch (err) {
      return {};
    }
  }

  function saveSessions(sessions) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = path.join(dataDir, ".sessions-" + process.pid + ".tmp");
    fs.writeFileSync(tmp, JSON.stringify({ sessions }));
    fs.renameSync(tmp, sessionsFile);
  }

  function configuredOpenAIKey() {
    if (Object.prototype.hasOwnProperty.call(options, "openaiApiKey")) {
      return String(options.openaiApiKey || "").trim();
    }
    return envValue("OPENAI_API_KEY");
  }

  function configuredModel() {
    const raw = Object.prototype.hasOwnProperty.call(options, "openaiModel")
      ? options.openaiModel
      : envValue("OPENAI_MODEL");
    return bot.validModel(typeof raw === "string" ? raw : "");
  }

  const replyDelayMs = options.replyDelayMs == null ? 0 : Number(options.replyDelayMs);
  const bubbleDelayMs = options.bubbleDelayMs == null ? null : Number(options.bubbleDelayMs);
  const typingIndicator = options.typingIndicator !== false;
  const pendingReplies = new Map();

  function waitBubble(text) {
    const ms = bubbleDelayMs == null ? bot.bubblePauseMs(text) : bubbleDelayMs;
    if (!ms) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function queueBotReply(phone, batch) {
    let slot = pendingReplies.get(phone);
    if (!slot) {
      slot = { items: [], waiters: [], timer: null };
      pendingReplies.set(phone, slot);
    }
    slot.items.push(...batch);
    const promise = new Promise((resolve) => slot.waiters.push(resolve));
    if (slot.timer) clearTimeout(slot.timer);
    const fire = () => {
      const current = pendingReplies.get(phone);
      if (!current) return;
      const items = current.items.slice();
      const waiters = current.waiters.slice();
      if (current.timer) clearTimeout(current.timer);
      pendingReplies.delete(phone);
      enqueueState(() => replyIfBot(phone, items)).then(() => {
        waiters.forEach((fn) => fn());
      }, () => {
        waiters.forEach((fn) => fn());
      });
    };
    if (!replyDelayMs) fire();
    else {
      slot.timer = setTimeout(fire, replyDelayMs);
      if (typeof slot.timer.unref === "function") slot.timer.unref();
    }
    return promise;
  }

  function recordCustomerUnread(items) {
    if (!Array.isArray(items) || !items.length) return;
    const state = loadState();
    if (state.unreadable || !state.chats) return;
    const grouped = new Map();
    for (const item of items) {
      if (!item || item.type === "system") continue;
      const phone = item.phone;
      const id = typeof item.id === "string" ? item.id : "";
      if (!phone || !id) continue;
      if (!grouped.has(phone)) grouped.set(phone, []);
      grouped.get(phone).push(id);
    }
    if (!grouped.size) return;
    let changed = false;
    for (const [phone, ids] of grouped) {
      const chat = ensureChatState(state, phone);
      const seen = chat.seenCustomerIds;
      const seenSet = new Set(seen);
      for (const id of ids) {
        if (seenSet.has(id)) continue;
        seenSet.add(id);
        seen.push(id);
        chat.unread += 1;
        changed = true;
      }
      if (chat.unread > 9999) chat.unread = 9999;
      if (seen.length > 400) chat.seenCustomerIds = seen.slice(-400);
    }
    if (changed) saveState(state);
  }

  async function botOnInbound(body, receivedAt) {
    const items = inboundMessages(body, receivedAt);
    try {
      await enqueueState(() => {
        recordCustomerUnread(items);
      });
    } catch (err) {
      console.error("unread update failed");
    }
    try {
      await persistInboundImages(items);
    } catch (err) {
      console.error("image save failed");
    }
    try {
      await persistInboundAudio(items);
    } catch (err) {
      console.error("audio save failed");
    }
    try {
      await persistInboundDocuments(items);
    } catch (err) {
      console.error("document save failed");
    }
    try {
      await persistInboundVideos(items);
    } catch (err) {
      console.error("video save failed");
    }
    try {
      await persistIncomingTranslations(items);
    } catch (err) {
      console.error("translation save failed");
    }
    try {
      await enqueueState(() => {
        updateChatLanguages(items);
      });
    } catch (err) {
      console.error("language update failed");
    }
    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.phone)) groups.set(item.phone, []);
      groups.get(item.phone).push(item);
    }
    const tasks = [];
    for (const [phone, batch] of groups) {
      const state = loadState();
      const human = state.chats && state.chats[phone] && state.chats[phone].mode === "human";
      const quiet = shadowQuiet(new Date(nowMs()));
      if (!quiet && !human && typingIndicator) {
        for (const item of batch) {
          if (item.id) await markRead(item.id);
        }
      }
      tasks.push(queueBotReply(phone, batch));
    }
    await Promise.all(tasks);
  }

  async function markRead(messageId) {
    const token = configuredAccessToken();
    if (!token || !messageId) return;
    try {
      await deliverWhatsApp(token, {
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        typing_indicator: { type: "text" }
      });
    } catch (err) {
      console.error("typing indicator failed");
    }
  }

  function inboundMessages(body, receivedAt) {
    const items = [];
    if (!body || typeof body !== "object" || Array.isArray(body)) return items;
    for (const value of valuesOf(body)) {
      if (!Array.isArray(value.messages)) continue;
      for (const msg of value.messages) {
        const obj = asObject(msg);
        if (!obj) continue;
        const phone = phoneDigits(obj.from);
        if (!phone || phone.endsWith("66635344")) continue;
        const type = safeType(obj.type);
        const image = type === "image" ? asObject(obj.image) : null;
        const audio = type === "audio" ? asObject(obj.audio) : null;
        const document = type === "document" ? asObject(obj.document) : null;
        const video = type === "video" ? asObject(obj.video) : null;
        const text = clip(messageText(obj), 2000);
        const t = messageTime(obj, receivedAt);
        items.push({
          phone,
          id: clip(obj.id, 200) || (phone + ":" + t + ":" + text.slice(0, 40)),
          type,
          text,
          t,
          imageId: image ? clip(image.id, 200) : "",
          audioId: audio ? clip(audio.id, 200) : "",
          documentId: document ? clip(document.id, 200) : "",
          videoId: video ? clip(video.id, 200) : "",
          filename: document ? clip(document.filename, MAX_PDF_FILENAME) : "",
          mimeType: image ? clip(image.mime_type, 80) : (audio ? clip(audio.mime_type, 80) : (document ? clip(document.mime_type, 80) : (video ? clip(video.mime_type, 80) : "")))
        });
      }
    }
    return items;
  }

  function nowMs() {
    if (typeof options.clock === "function") {
      const value = Number(options.clock());
      if (Number.isFinite(value)) return value;
    }
    return Date.now();
  }

  async function replyIfBot(phone, batch) {
    const quiet = shadowQuiet(new Date(nowMs()));
    const state = loadState();
    if (state.unreadable || !state.chats) return;
    if (!quiet && state.chats[phone] && state.chats[phone].mode === "human") return;
    const ids = batch.map((item) => item.id).filter(Boolean);
    if (quiet) {
      if (suggestionExists(state.chats[phone], ids)) return;
    } else {
      const seen = handledIds(state.chats[phone]);
      if (ids.length && ids.every((id) => seen.has(id))) return;
    }

    const originalText = batch.map((item) => item.text).filter((item) => item && item !== "Message").join("\n");
    const text = englishForBatch(batch) || originalText;
    const latest = batch[batch.length - 1] || {};
    const hasImage = batch.some((item) => item.type === "image");
    const messageAt = batch.reduce((max, item) => Math.max(max, item.t || 0), 0);
    const transcript = transcriptFor(phone, state);
    const customerLang = bot.normalizeLang(state.chats[phone] && state.chats[phone].customerLang);
    const previousGift = bot.normalizeOrder(state.chats[phone] && state.chats[phone].order).giftCard;
    const input = {
      text,
      type: hasImage ? "image" : latest.type,
      hasImage,
      now: new Date(nowMs()),
      firstReply: !transcript.some((item) => item.from === "agent"),
      order: state.chats[phone] && state.chats[phone].order,
      catalog: [],
      transcript,
      model: undefined
    };

    if (bot.blockReason(text) || bot.blockReason(originalText)) {
      const decision = bot.resolveTurn(Object.assign({}, input, { text: bot.blockReason(text) ? text : originalText }));
      keepOriginalGiftCard(decision, previousGift, originalText);
      if (quiet) {
        const messages = await shadowDecisionMessages(decision, transcript, [], bot.normalizeLang(state.chats[phone] && state.chats[phone].customerLang), phone);
        await storeShadowSuggestion(phone, ids, originalText, decision, transcript, messages);
        await maybeShadowNightNotice(phone);
        return;
      }
      await sendHandoverAck(phone, decision, state.chats[phone] && state.chats[phone].customerLang);
      applyBotDecision(loadState(), phone, decision, ids);
      return;
    }
    if (!bot.windowOpen(messageAt, nowMs())) {
      if (quiet) return;
      const quietChat = ensureChatState(state, phone);
      quietChat.lastCustomerAt = nowMs();
      rememberHandled(quietChat, ids);
      saveState(state);
      return;
    }

    let catalog = [];
    try {
      catalog = await loadCatalog();
    } catch (err) {
      catalog = [];
    }
    const catalogChat = quiet ? shadowChat(phone) : currentBotChat(phone);
    if (!catalogChat) return;
    input.catalog = Array.isArray(catalog) ? catalog : [];
    input.order = catalogChat.order;
    let decision = bot.resolveTurn(input);
    if (decision.needsModel) {
      if (configuredOpenAIKey()) {
        const image = await customerImage(batch);
        input.imageMissing = hasImage && !image;
        const imageChat = quiet ? shadowChat(phone) : currentBotChat(phone);
        if (!imageChat) return;
        input.order = imageChat.order;
        try {
          input.model = await askModel(configuredOpenAIKey(), {
            model: configuredModel(),
            catalog: input.catalog,
            transcript,
            image,
            imageMissing: input.imageMissing,
            lessonBlock: currentLessonBlock()
          });
        } catch (err) {
          input.model = null;
        }
      } else {
        input.model = null;
      }
      const modelChat = quiet ? shadowChat(phone) : currentBotChat(phone);
      if (!modelChat) return;
      input.order = modelChat.order;
      decision = bot.resolveTurn(input);
    }
    keepOriginalGiftCard(decision, previousGift, originalText);
    if (!quiet && !currentBotChat(phone)) return;
    if (quiet) {
      let messages = [];
      let action = decision.action;
      if ((action === "send" || action === "handover") && decision.text && bot.isSafeBotText(decision.text)) {
        messages = await shadowDecisionMessages(decision, transcript, input.catalog, customerLang, phone);
      } else if (action === "send") {
        action = "handover";
      }
      storeShadowSuggestion(phone, ids, originalText, Object.assign({}, decision, { action }), transcript, messages);
      await maybeShadowNightNotice(phone);
      return;
    }
    if (decision.action === "ignore") {
      const current = loadState();
      rememberHandled(ensureChatState(current, phone), ids);
      saveState(current);
      return;
    }
    if (decision.action === "handover") {
      await sendHandoverAck(phone, decision, customerLang);
      applyBotDecision(loadState(), phone, decision, ids);
      return;
    }
    if (decision.action !== "send") return;
    if (!configuredAccessToken()) return;
    if (!bot.isSafeBotText(decision.text)) {
      applyBotDecision(loadState(), phone, {
        action: "handover",
        mode: "human",
        label: "Payment",
        note: "Bot paused before sending a reply that was not safe. A person needs to answer.",
        order: decision.order
      }, ids);
      return;
    }
    const worded = await wordMessages(decision.text, transcript, input.catalog);
    const localized = await localizeBotMessages(worded, customerLang, phone);
    const messages = localized.messages;
    let sentOk = false;
    for (let i = 0; i < messages.length; i++) {
      if (i) await waitBubble(messages[i]);
      const sent = await sendBotMessage(phone, messages[i], localized.originals[i] || "");
      if (!sent.ok) {
        if (!sentOk && sent.blocked) {
          applyBotDecision(loadState(), phone, {
            action: "handover",
            mode: "human",
            label: "Payment",
            note: "Bot paused before sending a reply that was not safe. A person needs to answer.",
            order: decision.order
          }, ids);
        }
        if (!sentOk) return;
        break;
      }
      sentOk = true;
    }
    if (!sentOk) return;
    const saved = loadState();
    if (saved.unreadable || !saved.chats) return;
    const chat = ensureChatState(saved, phone);
    chat.order = decision.order;
    chat.lastCustomerAt = nowMs();
    chat.lastBotAt = nowMs();
    chat.nudgeSent = false;
    if (decision.mode === "human") chat.mode = "human";
    if (decision.waitingPayment) chat.waitingPayment = true;
    if (decision.label) addChatLabel(chat, decision.label);
    if (decision.note) pushNote(chat, decision.note);
    rememberHandled(chat, ids);
    saveState(saved);
  }

  function currentBotChat(phone) {
    const state = loadState();
    if (state.unreadable || !state.chats) return null;
    const chat = state.chats[phone];
    if (chat && chat.mode === "human") return null;
    return chat || { mode: "bot" };
  }

  function handledIds(chat) {
    const list = chat && Array.isArray(chat.botHandled) ? chat.botHandled : [];
    return new Set(list.filter((id) => typeof id === "string"));
  }

  function rememberHandled(chat, ids) {
    const list = Array.isArray(chat.botHandled) ? chat.botHandled.filter((id) => typeof id === "string") : [];
    for (const id of ids) {
      if (id && list.indexOf(id) === -1) list.push(id);
    }
    chat.botHandled = list.slice(-80);
  }

  function addChatLabel(chat, label) {
    const clean = cleanLabel(label);
    if (!clean || chat.labels.indexOf(clean) !== -1) return;
    if (chat.labels.length >= MAX_LABELS) return;
    chat.labels.push(clean);
  }

  function applyBotDecision(state, phone, decision, ids) {
    if (!state || state.unreadable || !state.chats) return;
    const chat = ensureChatState(state, phone);
    chat.lastCustomerAt = nowMs();
    chat.nudgeSent = false;
    if (decision && decision.order) chat.order = decision.order;
    if (decision && (decision.action === "handover" || decision.mode === "human")) chat.mode = "human";
    if (decision && decision.waitingPayment) chat.waitingPayment = true;
    if (decision && decision.label) {
      addChatLabel(chat, decision.label);
      rememberCatalogLabel(state, decision.label);
    }
    if (decision && decision.note) pushNote(chat, decision.note);
    rememberHandled(chat, ids);
    saveState(state);
  }

  function shadowChat(phone) {
    const state = loadState();
    if (state.unreadable || !state.chats) return null;
    return state.chats[phone] || { mode: "bot" };
  }

  function suggestionForExport(suggestions, customerMessage) {
    const list = Array.isArray(suggestions) ? suggestions : [];
    const exact = list.find((item) => item && item.customerText === customerMessage);
    if (exact) return exact;
    const parts = String(customerMessage || "").split("\n").filter(Boolean);
    if (parts.length < 2) return null;
    const hits = [];
    for (const part of parts) {
      const hit = list.find((item) => item && item.customerText === part);
      if (hit) hits.push(hit);
    }
    if (!hits.length) return null;
    const messages = [];
    for (const hit of hits) {
      if (Array.isArray(hit.messages)) messages.push(...hit.messages);
    }
    return {
      t: hits[hits.length - 1].t,
      at: hits[hits.length - 1].at,
      messages
    };
  }

  function suggestionExists(chat, ids) {
    const list = chat && Array.isArray(chat.suggestions) ? chat.suggestions : [];
    if (!ids.length) return false;
    return ids.every((id) => list.some((item) => Array.isArray(item.messageIds) && item.messageIds.indexOf(id) !== -1));
  }

  function storeShadowSuggestion(phone, ids, customerText, decision, transcript, messages) {
    const state = loadState();
    if (state.unreadable || !state.chats) return;
    const chat = ensureChatState(state, phone);
    if (suggestionExists(chat, ids)) return;
    const order = decision && decision.order;
    const list = Array.isArray(chat.suggestions) ? chat.suggestions : [];
    list.push({
      t: nowMs(),
      at: new Date(nowMs()).toISOString(),
      messageIds: ids.slice(),
      customerText,
      action: decision && decision.action ? decision.action : "ignore",
      step: order && order.stage ? order.stage : "",
      messages: Array.isArray(messages) ? messages.slice(0, 3) : []
    });
    chat.suggestions = list.slice(-100);
    saveState(state);
    void transcript;
  }

  async function maybeShadowNightNotice(phone) {
    const now = new Date(nowMs());
    if (!loadShadow().enabled || !bot.afterClose(now)) return;
    const key = bot.closedWindowKey(now);
    if (!key) return;
    const state = loadState();
    const existing = state.chats && state.chats[phone];
    if (existing && existing.shadowNightWindow === key) return;
    const lang = bot.normalizeLang(existing && existing.customerLang);
    const localized = await localizeBotMessages([SHADOW_NIGHT_TEXT], lang, phone);
    const sent = await sendBotMessage(phone, localized.messages[0], localized.originals[0] || "");
    if (!sent.ok) return;
    const fresh = loadState();
    if (fresh.unreadable || !fresh.chats) return;
    const chat = ensureChatState(fresh, phone);
    chat.shadowNightWindow = key;
    saveState(fresh);
  }

  async function considerNudges() {
    if (shadowQuiet(new Date(nowMs()))) return;
    await enqueueState(async () => {
      const state = loadState();
      if (state.unreadable || !state.chats) return;
      const now = nowMs();
      const delay = Number.isFinite(Number(options.nudgeDelayMs)) ? Number(options.nudgeDelayMs) : bot.NUDGE_DELAY_MS;
      for (const phone of Object.keys(state.chats)) {
        const chat = state.chats[phone];
        if (!bot.shouldNudge(chat, now, delay)) continue;
        if (String(phone).endsWith("66635344")) continue;
        const text = bot.nudgeText();
        if (!bot.isSafeBotText(text)) continue;
        const worded = await wordMessages(text, transcriptFor(phone, state), []);
        const localized = await localizeBotMessages(worded, chat.customerLang, phone);
        const messages = localized.messages;
        let nudged = false;
        for (let i = 0; i < messages.length; i++) {
          if (i) await waitBubble(messages[i]);
          const sent = await sendBotMessage(phone, messages[i], localized.originals[i] || "");
          if (!sent.ok) break;
          nudged = true;
        }
        if (!nudged) continue;
        chat.nudgeSent = true;
        chat.nudgedAt = now;
        saveState(state);
        return;
      }
    });
  }

  function transcriptFor(phone, state) {
    try {
      const chats = buildChats(loadTailLines(eventsFile), loadTailLines(repliesFile), state, publicStaff(), mediaDir, translationMap());
      const chat = chats.find((item) => item.id === "wa:" + phone);
      if (!chat) return [];
      return chat.messages.slice(-12).map((item) => ({
        from: item.from,
        text: item.from === "customer" && item.translation ? item.translation : (item.originalEnglish || item.text)
      }));
    } catch (err) {
      return [];
    }
  }

  async function loadCatalog() {
    if (Array.isArray(options.catalog)) return options.catalog;
    if (catalogCache && Date.now() - catalogCache.at < catalogCache.ttl) return catalogCache.products;
    let html = "";
    if (typeof options.catalogRequest === "function") {
      html = await options.catalogRequest();
    } else if (options.allowCatalogNetwork === false) {
      return catalogCache ? catalogCache.products : [];
    } else {
      html = await fetchShopHtml();
    }
    const products = bot.parseCatalog(typeof html === "string" ? html : "");
    catalogCache = { at: Date.now(), ttl: products.length ? 10 * 60 * 1000 : 60 * 1000, products };
    return products;
  }

  async function persistInboundImages(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || item.type !== "image" || !item.imageId) continue;
      try {
        await ensureInboundImage(item);
      } catch (err) {
        console.error("image save failed");
      }
    }
  }

  async function ensureInboundImage(item) {
    if (!item || !safeMediaId(item.imageId)) return null;
    const key = mediaKeyFor(item.imageId);
    const existing = findStoredFile(mediaDir, key);
    if (existing) return existing;
    const token = configuredAccessToken();
    if (!token) return null;
    const fetched = await fetchWhatsAppMedia(item.imageId, token, item.mimeType, "image");
    if (!fetched) return null;
    return writeMediaFile(mediaDir, key, fetched.bytes, fetched.mimeType);
  }

  async function persistInboundAudio(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || item.type !== "audio" || !item.audioId) continue;
      try {
        await ensureInboundAudio(item);
      } catch (err) {
        console.error("audio save failed");
      }
    }
  }

  async function persistStoredAudio() {
    const items = [];
    for (const line of loadTailLines(eventsFile)) {
      const parsed = parseLine(line);
      if (!parsed) continue;
      items.push(...inboundMessages(parsed.body, parsed.receivedAt));
    }
    await persistInboundAudio(items);
  }

  async function ensureInboundAudio(item) {
    if (!item || !safeMediaId(item.audioId)) return null;
    const key = mediaKeyFor(item.audioId);
    const existing = findStoredAudio(mediaDir, key);
    if (existing) return existing;
    const token = configuredAccessToken();
    if (!token) return null;
    const fetched = await fetchWhatsAppMedia(item.audioId, token, item.mimeType, "audio");
    if (!fetched) return null;
    return writeAudioFile(mediaDir, key, fetched.bytes, fetched.mimeType);
  }

  async function persistInboundDocuments(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || item.type !== "document" || !item.documentId) continue;
      if (!isPdfDocument(item.mimeType, item.filename)) continue;
      try {
        await ensureInboundDocument(item);
      } catch (err) {
        console.error("document save failed");
      }
    }
  }

  async function persistStoredDocuments() {
    const items = [];
    for (const line of loadTailLines(eventsFile)) {
      const parsed = parseLine(line);
      if (!parsed) continue;
      items.push(...inboundMessages(parsed.body, parsed.receivedAt));
    }
    await persistInboundDocuments(items);
  }

  async function ensureInboundDocument(item) {
    if (!item || !safeMediaId(item.documentId)) return null;
    if (!isPdfDocument(item.mimeType, item.filename)) return null;
    const key = mediaKeyFor(item.documentId);
    const existing = findStoredPdf(mediaDir, key);
    if (existing) return existing;
    const token = configuredAccessToken();
    if (!token) return null;
    const fetched = await fetchWhatsAppMedia(item.documentId, token, item.mimeType, "document");
    if (!fetched) return null;
    return writePdfFile(mediaDir, key, fetched.bytes, fetched.mimeType);
  }

  async function persistInboundVideos(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || item.type !== "video" || !item.videoId) continue;
      try {
        await ensureInboundVideo(item);
      } catch (err) {
        console.error("video save failed");
      }
    }
  }

  async function persistStoredVideos() {
    const items = [];
    for (const line of loadTailLines(eventsFile)) {
      const parsed = parseLine(line);
      if (!parsed) continue;
      items.push(...inboundMessages(parsed.body, parsed.receivedAt));
    }
    await persistInboundVideos(items);
  }

  async function ensureInboundVideo(item) {
    if (!item || !safeMediaId(item.videoId)) return null;
    const key = mediaKeyFor(item.videoId);
    const existing = findStoredVideo(mediaDir, key);
    if (existing) return existing;
    const token = configuredAccessToken();
    if (!token) return null;
    const fetched = await fetchWhatsAppMedia(item.videoId, token, item.mimeType, "video");
    if (!fetched) return null;
    return writeVideoFile(mediaDir, key, fetched.bytes, fetched.mimeType);
  }

  async function fetchWhatsAppMedia(mediaId, token, mimeHint, kind) {
    const audio = kind === "audio";
    const pdf = kind === "document";
    const video = kind === "video";
    if (!safeMediaId(mediaId) || !token) return null;
    if (typeof options.mediaRequest === "function") {
      const media = await options.mediaRequest({
        mediaId,
        token,
        kind: video ? "video" : (pdf ? "document" : (audio ? "audio" : "image"))
      });
      if (video) return normalizeFetchedVideo(media, mimeHint);
      if (pdf) return normalizeFetchedPdf(media, mimeHint);
      return audio ? normalizeFetchedAudio(media, mimeHint) : normalizeFetchedMedia(media, mimeHint);
    }
    if (options.allowGraphNetwork === false) return null;
    const localGraph = loopbackBase(options.graphBaseUrl);
    const metaUrl = (localGraph || ("https://graph.facebook.com/" + WHATSAPP_GRAPH_VERSION)) + "/" + encodeURIComponent(mediaId);
    const meta = await getJson(metaUrl, token);
    const remote = meta && meta.body && typeof meta.body.url === "string" ? meta.body.url : "";
    if (!remote || !downloadableMediaUrl(remote, Boolean(localGraph))) return null;
    const maxBytes = pdf ? MAX_PDF_BYTES : (video ? MAX_VIDEO_BYTES : (audio ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES));
    const declared = Number(meta.body && meta.body.file_size);
    if (Number.isFinite(declared) && declared > maxBytes) return null;
    const file = await getBytes(remote, token, maxBytes, Boolean(localGraph), pdf || video ? 60000 : (audio ? 20000 : 10000));
    if (!file || !file.length || file.length > maxBytes) return null;
    const mimeType = pdf ? sniffPdf(file) : (video ? sniffVideo(file) : (audio ? sniffAudio(file) : sniffImage(file)));
    const claimed = pdf
      ? normalizePdfMime(mimeHint || (meta.body && meta.body.mime_type))
      : (video
        ? normalizeVideoMime(mimeHint || (meta.body && meta.body.mime_type))
        : (audio
          ? normalizeAudioMime(mimeHint || (meta.body && meta.body.mime_type))
          : normalizeImageMime(mimeHint || (meta.body && meta.body.mime_type))));
    if (!mimeType || (claimed && claimed !== mimeType)) return null;
    return { bytes: file, mimeType };
  }

  async function customerImage(batch) {
    const item = batch.find((entry) => entry.type === "image" && entry.imageId);
    if (!item) return null;
    try {
      const stored = await ensureInboundImage(item);
      if (!stored) return null;
      const bytes = fs.readFileSync(stored.file);
      if (!bytes.length) return null;
      return { mimeType: stored.mimeType, base64: bytes.toString("base64").slice(0, 1800000) };
    } catch (err) {
      return null;
    }
  }

  async function askModel(key, request) {
    const payload = bot.buildModelRequest(request);
    if (key && JSON.stringify(payload).indexOf(key) !== -1) return null;
    const result = await withTimeout(deliverOpenAI(key, payload), 8000);
    if (!result || typeof result.status !== "number" || result.status < 200 || result.status >= 300) return null;
    return bot.parseModelContent(bot.completionText(result.body));
  }

  function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  async function shadowDecisionMessages(decision, transcript, catalog, lang, phone) {
    if (!decision || !decision.text || !bot.isSafeBotText(decision.text)) return [];
    const worded = decision.action === "handover"
      ? bot.splitFallback(decision.text)
      : await wordMessages(decision.text, transcript, catalog);
    return (await localizeBotMessages(worded, lang, phone)).messages;
  }

  async function sendHandoverAck(phone, decision, lang) {
    if (!decision || !decision.text || !bot.isSafeBotText(decision.text)) return;
    if (!configuredAccessToken()) return;
    const worded = bot.splitFallback(decision.text);
    const localized = await localizeBotMessages(worded, lang, phone);
    const messages = localized.messages;
    for (let i = 0; i < messages.length; i++) {
      if (i) await waitBubble(messages[i]);
      const sent = await sendBotMessage(phone, messages[i], localized.originals[i] || "");
      if (!sent.ok) break;
    }
  }

  async function wordMessages(template, transcript, catalog) {
    const fallback = bot.splitFallback(template);
    const now = new Date(nowMs());
    if (!configuredOpenAIKey()) {
      console.error("bot wording fallback: missing_key");
      return fallback;
    }
    try {
      const lessons = currentLessons();
      const payload = bot.buildWordingRequest({
        model: configuredModel(),
        transcript,
        template,
        catalog,
        now,
        lessonBlock: learn.lessonPromptBlock(lessons)
      });
      const result = await withTimeout(deliverOpenAI(configuredOpenAIKey(), payload), 8000);
      if (!result || result.status < 200 || result.status >= 300) {
        console.error("bot wording fallback: model_error");
        return fallback;
      }
      const messages = bot.parseWordingMessages(bot.completionText(result.body));
      const lessonWording = learn.wordingFollowsLesson(messages, { lessons, transcript, template });
      const lastCustomer = (Array.isArray(transcript) ? transcript : []).slice().reverse().find((item) => item && item.from === "customer" && item.text);
      const check = bot.validateWording(messages, {
        template,
        catalog,
        now,
        transcript,
        lessonWording,
        customerText: lastCustomer ? lastCustomer.text : ""
      });
      if (!check.ok) {
        console.error("bot wording fallback: " + check.reason);
        return fallback;
      }
      return check.messages;
    } catch (err) {
      console.error("bot wording fallback: " + (err && err.message === "timeout" ? "timeout" : "model_error"));
      return fallback;
    }
  }

  function deliverOpenAI(token, payload) {
    if (typeof options.openaiRequest === "function") {
      return Promise.resolve().then(() => options.openaiRequest({
        url: "https://api.openai.com/v1/chat/completions",
        token,
        payload
      }));
    }
    if (options.allowOpenAINetwork === false) return Promise.reject(new Error("openai network disabled"));
    return postJson("https://api.openai.com/v1/chat/completions", {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    }, payload, 20000);
  }

  function migrateExistingChats() {
    const marker = path.join(dataDir, "mode-default.json");
    try {
      if (fs.existsSync(marker)) return;
    } catch (err) {
      return;
    }
    const state = loadState();
    if (state.unreadable) return;
    let changed = false;
    for (const phone of phonesFromEvents()) {
      const current = state.chats[phone];
      if (current && (current.mode === "human" || current.mode === "bot")) continue;
      const chat = ensureChatState(state, phone);
      chat.mode = "human";
      changed = true;
    }
    if (changed) saveState(state);
    try {
      fs.writeFileSync(marker, JSON.stringify({ keptHuman: true }));
    } catch (err) {
      // A missing marker only retries the same preservation. It does not delete chats.
    }
  }

  function releaseImplicitHuman() {
    const marker = path.join(dataDir, "mode-bot-default.json");
    try {
      if (fs.existsSync(marker)) return;
    } catch (err) {
      return;
    }
    const state = loadState();
    if (state.unreadable) return;
    let changed = false;
    for (const phone of Object.keys(state.chats)) {
      if (String(phone).endsWith("66635344")) continue;
      const chat = state.chats[phone];
      if (!chat || chat.mode !== "human" || bot.intentionalHuman(chat)) continue;
      chat.mode = "bot";
      changed = true;
    }
    if (changed) saveState(state);
    try {
      fs.writeFileSync(marker, JSON.stringify({ releasedImplicitHuman: true }));
    } catch (err) {
      // Leaving the marker unwritten retries the same mode change. It does not delete chats.
    }
  }

  function phonesFromEvents() {
    const phones = new Set();
    let raw = "";
    try {
      const stat = fs.statSync(eventsFile);
      if (!stat.isFile() || stat.size <= 0) return phones;
      const fd = fs.openSync(eventsFile, "r");
      try {
        const length = Math.min(stat.size, 32 * 1024 * 1024);
        const buf = Buffer.alloc(length);
        fs.readSync(fd, buf, 0, length, 0);
        raw = buf.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      return phones;
    }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      const parsed = parseLine(line);
      if (!parsed) continue;
      for (const value of valuesOf(parsed.body)) {
        if (!Array.isArray(value.messages)) continue;
        for (const msg of value.messages) {
          const item = asObject(msg);
          const phone = phoneDigits(item && item.from);
          if (phone) phones.add(phone);
        }
      }
    }
    return phones;
  }

  async function sendBotMessage(phone, text, originalEnglish) {
    if (String(phone).endsWith("66635344")) return { ok: false, blocked: true };
    if (!bot.isSafeBotText(text)) return { ok: false, blocked: true };
    const token = configuredAccessToken();
    if (!token) return { ok: false, reason: "sending_not_configured" };
    const delivered = await deliverWhatsApp(token, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "+" + phone,
      type: "text",
      text: { preview_url: false, body: text }
    });
    if (!acceptedWhatsApp(delivered)) return { ok: false, reason: "send_failed" };
    try {
      const record = {
        sentAt: new Date().toISOString(),
        phone,
        text,
        link: false,
        staffId: "bot",
        staffName: "Bot"
      };
      if (originalEnglish && originalEnglish !== text) record.originalEnglish = originalEnglish;
      fs.appendFileSync(repliesFile, JSON.stringify(record) + "\n");
    } catch (err) {
      return { ok: true, stored: false };
    }
    return { ok: true };
  }

  function translationMap() {
    const map = new Map();
    for (const line of loadTailLines(translationsFile)) {
      const parsed = parseTranslationLine(line);
      if (!parsed) continue;
      map.set(parsed.phone + ":" + parsed.id, parsed);
    }
    return map;
  }

  function recentTranslateContext(phone, excludeText) {
    if (!phone) return [];
    try {
      const state = loadState();
      const chats = buildChats(loadTailLines(eventsFile), loadTailLines(repliesFile), state, publicStaff(), mediaDir, translationMap());
      const chat = chats.find((item) => item.id === "wa:" + phone);
      if (!chat || !Array.isArray(chat.messages)) return [];
      const skip = typeof excludeText === "string" ? excludeText.trim() : "";
      let skipIndex = -1;
      if (skip) {
        for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
          const item = chat.messages[i];
          const original = item && typeof item.text === "string" ? item.text : "";
          const caption = original.indexOf("Image: ") === 0 ? original.slice(7)
            : original.indexOf("Video: ") === 0 ? original.slice(7)
            : original.indexOf("PDF: ") === 0 ? original.slice(5)
            : original;
          if (original === skip || caption === skip) {
            skipIndex = i;
            break;
          }
        }
      }
      const rows = [];
      for (let i = 0; i < chat.messages.length; i += 1) {
        if (i === skipIndex) continue;
        const item = chat.messages[i];
        if (!item) continue;
        const type = typeof item.type === "string" ? item.type.trim().toLowerCase() : "";
        if (type && type !== "text") continue;
        const original = typeof item.text === "string"
          ? item.text
          : (typeof item.text === "number" && Number.isFinite(item.text) ? String(item.text) : "");
        let text = original;
        if (item.from === "customer" && typeof item.translation === "string" && item.translation) {
          text = original + " / " + item.translation;
        } else if (item.from === "agent" && typeof item.originalEnglish === "string" && item.originalEnglish) {
          text = item.originalEnglish;
        }
        text = bot.redactForModel(text);
        if (!text) continue;
        rows.push({ from: item.from === "agent" ? "agent" : "customer", text, type: "text" });
      }
      return rows.slice(-6);
    } catch (err) {
      return [];
    }
  }

  function sanitizeTranslateLog(value) {
    return String(value || "")
      .replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]")
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/\+?\d[\d\s().-]{7,}\d/g, "[number]")
      .replace(/[\u0600-\u06FF]+/g, "[text]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180);
  }

  function openaiErrorMessage(body) {
    if (!body || typeof body !== "object") return "";
    if (body.error && typeof body.error.message === "string") return body.error.message;
    if (typeof body.message === "string") return body.message;
    return "";
  }

  function logTranslationFailure(result, err) {
    if (err && err.message === "timeout") {
      console.error("translation fallback: timeout");
      return;
    }
    const status = result && typeof result.status === "number" ? result.status : 0;
    const message = sanitizeTranslateLog(
      openaiErrorMessage(result && result.body) || (err && err.message) || ""
    );
    const parts = ["translation fallback: model_error"];
    if (status) parts.push(String(status));
    if (message && message !== "model_error" && message !== "timeout") parts.push(message);
    console.error(parts.join(" "));
  }

  async function askTranslateOnce(key, payload) {
    const result = await withTimeout(deliverOpenAI(key, payload), 20000);
    if (!result || typeof result.status !== "number" || result.status < 200 || result.status >= 300) {
      logTranslationFailure(result, null);
      return { ok: false, text: "", retry: true };
    }
    return { ok: true, text: bot.parseTranslation(bot.completionText(result.body)), retry: false };
  }

  async function askTranslate(key, payload) {
    if (JSON.stringify(payload).indexOf(key) !== -1) return "";
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const next = await askTranslateOnce(key, payload);
        if (next.ok) return next.text;
        if (!next.retry) return "";
      } catch (err) {
        lastError = err;
        logTranslationFailure(null, err);
      }
    }
    if (lastError && lastError.message === "timeout") return "";
    return "";
  }

  async function translateText(text, direction, extra) {
    const source = typeof text === "string" ? text.trim() : "";
    if (!source) return "";
    const key = configuredOpenAIKey();
    if (!key) {
      console.error("translation fallback: missing_key");
      return "";
    }
    try {
      let catalog = [];
      if (direction === "en-ar") {
        try {
          catalog = await loadCatalog();
        } catch (err) {
          catalog = [];
        }
      }
      const context = extra && Array.isArray(extra.context)
        ? extra.context
        : recentTranslateContext(extra && extra.phone, extra && extra.excludeText);
      const packed = bot.protectTranslationTokens(source, catalog);
      let translated = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        const payload = bot.buildTranslateRequest({
          model: configuredModel(),
          text: attempt === 0 ? packed.text : (packed.text + "\n\nTranslate every remaining English word into Arabic. Keep every placeholder such as ⟦T0⟧ exactly. Keep only product names, QAR prices, URLs, order numbers, phone numbers, times, and dates in English."),
          direction,
          bot: extra && extra.bot === true,
          context
        });
        const next = await askTranslate(key, payload);
        if (!next) break;
        const restored = bot.restoreTranslationTokens(next, packed);
        if (!restored.ok || !bot.validTranslation(source, restored.text, direction, catalog)) {
          console.error("translation fallback: invalid");
          continue;
        }
        translated = restored.text;
        break;
      }
      if (!translated) return "";
      if (direction !== "en-ar") return translated;
      try {
        const backPayload = bot.buildTranslateRequest({
          model: configuredModel(),
          text: translated,
          direction: "ar-en",
          backTranslate: true
        });
        const back = await askTranslate(key, backPayload);
        if (!back || !bot.meaningDiffers(source, back)) return translated;
        const regenPayload = bot.buildTranslateRequest({
          model: configuredModel(),
          text: packed.text,
          direction: "en-ar",
          bot: extra && extra.bot === true,
          context
        });
        const regenerated = await askTranslate(key, regenPayload);
        const restoredRegen = bot.restoreTranslationTokens(regenerated, packed);
        if (restoredRegen.ok && bot.validTranslation(source, restoredRegen.text, direction, catalog)) return restoredRegen.text;
        return translated;
      } catch (err) {
        console.error("translation fallback: back_translation_" + (err && err.message === "timeout" ? "timeout" : "model_error"));
        return translated;
      }
    } catch (err) {
      logTranslationFailure(null, err);
      return "";
    }
  }

  function inboundTranslateSource(item) {
    if (!item) return "";
    const text = typeof item.text === "string" ? item.text : "";
    if (item.type === "image" && text.indexOf("Image: ") === 0) return text.slice(7);
    if (item.type === "video" && text.indexOf("Video: ") === 0) return text.slice(7);
    if (item.type === "document" && text.indexOf("PDF: ") === 0) return text.slice(5);
    return text;
  }

  const translationInFlight = new Set();
  const translationRetryCounts = new Map();
  const translationRetryTimers = new Set();

  function scheduleIncomingTranslationRetry(item) {
    if (!item || !item.phone || !item.id || !configuredOpenAIKey()) return;
    const key = item.phone + ":" + item.id;
    const count = translationRetryCounts.get(key) || 0;
    if (count >= 4) return;
    translationRetryCounts.set(key, count + 1);
    const timer = setTimeout(() => {
      translationRetryTimers.delete(timer);
      persistIncomingTranslations([item]).catch(() => {
        console.error("translation retry failed");
      });
    }, Math.min(8000, 1500 + count * 1500));
    translationRetryTimers.add(timer);
    if (typeof timer.unref === "function") timer.unref();
  }

  function missingIncomingTranslationItems() {
    const existing = translationMap();
    const items = [];
    for (const line of loadTailLines(eventsFile)) {
      const parsed = parseLine(line);
      if (!parsed) continue;
      for (const item of inboundMessages(parsed.body, parsed.receivedAt)) {
        if (!item || !item.phone || !item.id) continue;
        if (isLocationType(item.type)) continue;
        const original = inboundTranslateSource(item);
        if (!original || !bot.hasArabic(original)) continue;
        if (existing.has(item.phone + ":" + item.id)) continue;
        items.push(item);
      }
    }
    return items.slice(-40);
  }

  function retryMissingIncomingTranslations() {
    const missing = missingIncomingTranslationItems();
    if (!missing.length) return Promise.resolve();
    return persistIncomingTranslations(missing);
  }

  async function persistIncomingTranslations(items) {
    if (!Array.isArray(items) || !items.length) return;
    const existing = translationMap();
    for (const item of items) {
      if (!item || !item.phone || !item.id) continue;
      if (isLocationType(item.type)) continue;
      const original = inboundTranslateSource(item);
      if (!original || !bot.hasArabic(original)) continue;
      const key = item.phone + ":" + item.id;
      if (existing.has(key) || translationInFlight.has(key)) continue;
      translationInFlight.add(key);
      try {
        const english = await translateText(original, "ar-en", { phone: item.phone, excludeText: original });
        const local = english ? "" : bot.confidentEnglishStandIn(original);
        const saved = english || local;
        if (!saved || bot.translationIsFragment(original, saved)) {
          scheduleIncomingTranslationRetry(item);
          continue;
        }
        const record = {
          at: new Date(nowMs()).toISOString(),
          phone: item.phone,
          id: item.id,
          original,
          english: saved
        };
        try {
          fs.appendFileSync(translationsFile, JSON.stringify(record) + "\n");
          existing.set(key, record);
          translationRetryCounts.delete(key);
        } catch (err) {
          console.error("translation save failed");
        }
      } finally {
        translationInFlight.delete(key);
      }
    }
  }

  function lastShopTextFor(phone) {
    try {
      const state = loadState();
      const chats = buildChats(loadTailLines(eventsFile), loadTailLines(repliesFile), state, publicStaff(), mediaDir, translationMap());
      const chat = chats.find((item) => item.id === "wa:" + phone);
      if (!chat) return "";
      for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
        const message = chat.messages[i];
        if (message && message.from === "agent") return message.originalEnglish || message.text || "";
      }
    } catch (err) {
      return "";
    }
    return "";
  }

  function hasPriorCustomerMessage(phone, batch) {
    const ids = new Set((Array.isArray(batch) ? batch : []).map((item) => item && item.id).filter(Boolean));
    for (const line of loadTailLines(eventsFile)) {
      const parsed = parseLine(line);
      if (!parsed) continue;
      for (const item of inboundMessages(parsed.body, parsed.receivedAt)) {
        if (item.phone === phone && item.id && !ids.has(item.id)) return true;
      }
    }
    return false;
  }

  function updateChatLanguages(items) {
    if (!Array.isArray(items) || !items.length) return;
    const state = loadState();
    if (state.unreadable || !state.chats) return;
    const grouped = new Map();
    for (const item of items) {
      if (!item || !item.phone || item.type === "system") continue;
      if (!grouped.has(item.phone)) grouped.set(item.phone, []);
      grouped.get(item.phone).push(item);
    }
    if (!grouped.size) return;
    for (const [phone, batch] of grouped) {
      const chat = ensureChatState(state, phone);
      const text = batch.map((item) => item.text).filter(Boolean).join("\n");
      const order = chat.order && typeof chat.order === "object" ? chat.order : {};
      const next = bot.nextCustomerLang({
        currentLang: chat.customerLang,
        text,
        stage: typeof order.stage === "string" ? order.stage : "",
        lastShopText: lastShopTextFor(phone),
        priorCustomerMessages: chat.customerLangSeen === true || hasPriorCustomerMessage(phone, batch)
      });
      chat.customerLang = next;
      chat.customerLangSeen = true;
      if (chat.replyLangOverride !== true) chat.replyLang = next;
    }
    saveState(state);
  }

  function englishForBatch(batch) {
    const map = translationMap();
    return (Array.isArray(batch) ? batch : []).map((item) => {
      const original = item && typeof item.text === "string" ? item.text : "";
      if (!original || original === "Message") return "";
      const found = item && item.id ? map.get(item.phone + ":" + item.id) : null;
      if (found && found.english) {
        if (item.type === "image" && original.indexOf("Image: ") === 0) return "Image: " + found.english;
        if (item.type === "video" && original.indexOf("Video: ") === 0) return "Video: " + found.english;
        if (item.type === "document" && original.indexOf("PDF: ") === 0) return "PDF: " + found.english;
        return found.english;
      }
      return bot.englishStandIn(original);
    }).filter((item) => item && item !== "Message").join("\n");
  }

  function keepOriginalGiftCard(decision, previousGift, originalText) {
    if (!decision || !decision.order) return;
    if (previousGift !== null) return;
    if (!decision.order.giftCard) return;
    if (!bot.hasArabic(originalText)) return;
    decision.order.giftCard = String(originalText || "").slice(0, 500);
  }

  async function localizeBotMessages(messages, lang, phone) {
    const list = Array.isArray(messages) ? messages : [];
    if (bot.normalizeLang(lang) !== "ar") return { messages: list.slice(), originals: list.map(() => "") };
    const out = [];
    const originals = [];
    for (const message of list) {
      const translated = await translateText(message, "en-ar", { bot: true, phone });
      if (translated && bot.isSafeBotText(translated)) {
        out.push(translated);
        originals.push(message);
      } else {
        out.push(message);
        originals.push("");
      }
    }
    return { messages: out, originals };
  }

  function chatReplyLang(phone) {
    const state = loadState();
    const chat = state.chats && state.chats[phone];
    if (!chat) return "en";
    if (chat.replyLang === "ar" || chat.replyLang === "en") return chat.replyLang;
    return bot.normalizeLang(chat.customerLang);
  }

  async function prepareOutboundText(phone, text, link) {
    const source = typeof text === "string" ? text : "";
    if (!bot.shouldTranslateOutgoing(chatReplyLang(phone), source, link)) {
      return { ok: true, text: source, originalEnglish: "" };
    }
    const translated = await translateText(source, "en-ar", { phone });
    if (!translated) return { ok: false, error: "translation_failed", text: "", originalEnglish: "" };
    return { ok: true, text: translated, originalEnglish: source };
  }

  migrateExistingChats();
  releaseImplicitHuman();
  retryMissingIncomingTranslations().catch(() => {
    console.error("translation retry failed");
  });
  if (options.recoverStoredMedia !== false) {
    persistStoredAudio().catch(() => {
      console.error("audio save failed");
    });
    persistStoredDocuments().catch(() => {
      console.error("document save failed");
    });
    persistStoredVideos().catch(() => {
      console.error("video save failed");
    });
  }
  const nudgeTimer = setInterval(() => {
    considerNudges().catch(() => {});
  }, 60 * 1000);
  if (typeof nudgeTimer.unref === "function") nudgeTimer.unref();
  server.on("close", () => {
    clearInterval(nudgeTimer);
    for (const timer of translationRetryTimers) clearTimeout(timer);
    translationRetryTimers.clear();
  });
  if (typeof options.attachNudges === "function") options.attachNudges(() => considerNudges());

  return server;
}

function normalizePath(pathname) {
  let p = pathname;
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  if (p === "/") return "/index.html";
  if (p === "/login") return "/login.html";
  if (p === "/privacy") return "/privacy.html";
  if (p === "/data-deletion") return "/data-deletion.html";
  return p;
}

function publicFile(pathname) {
  const rel = path.normalize(pathname).replace(/^[/\\]+/, "");
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || rel.includes("\0")) return null;
  const filePath = path.resolve(publicRoot, rel);
  if (filePath !== publicRoot && !filePath.startsWith(publicRoot + path.sep)) return null;
  return filePath;
}

function writeJson(res, status, obj, extraHeaders) {
  const json = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": json.length
  }, extraHeaders || {}));
  res.end(json);
}

function sendUnauthorized(req, res) {
  const body = "Authentication required";
  res.writeHead(401, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body)
  });
  if (req.method === "HEAD") res.end();
  else res.end(body);
}

function redirectLogin(res) {
  res.writeHead(302, { Location: "/login", "Cache-Control": "no-store" });
  res.end();
}

function redirectHome(res) {
  res.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
  res.end();
}

function sessionIdFromCookie(req) {
  const header = req.headers.cookie;
  if (typeof header !== "string") return "";
  const parts = header.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    const prefix = SESSION_COOKIE + "=";
    if (!trimmed.startsWith(prefix)) continue;
    const id = trimmed.slice(prefix.length);
    return /^[a-f0-9]{64}$/.test(id) ? id : "";
  }
  return "";
}

function pruneSessions(sessions) {
  const now = Date.now();
  for (const id of Object.keys(sessions)) {
    const record = sessions[id];
    if (!record || typeof record.exp !== "number" || record.exp < now) delete sessions[id];
  }
}

function cookieSecure(req) {
  const forwarded = req.headers["x-forwarded-proto"];
  return forwarded === "https";
}

function sessionCookieHeader(req, id, maxAge) {
  const parts = [
    SESSION_COOKIE + "=" + id,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=" + String(maxAge)
  ];
  if (cookieSecure(req)) parts.push("Secure");
  return parts.join("; ");
}

function readLimitedBody(req, res, limit, onBody) {
  const chunks = [];
  let size = 0;
  let rejected = false;
  req.on("data", (chunk) => {
    if (rejected) return;
    size += chunk.length;
    if (size > limit) {
      rejected = true;
      res.writeHead(413, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Payload too large");
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (rejected || res.headersSent) return;
    onBody(Buffer.concat(chunks).toString("utf8"));
  });
  req.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Bad request");
    }
  });
}

function envValue(name) {
  const fromEnv = process.env[name];
  return typeof fromEnv === "string" ? fromEnv.trim() : "";
}

function staffSlot(n, raw) {
  const defaults = DEFAULT_STAFF[n - 1];
  const source = raw && typeof raw === "object" ? raw : {};
  let user = clip(typeof source.user === "string" ? source.user.trim() : "", 64);
  if (!user || user.includes(":")) user = defaults.user;
  const password = typeof source.password === "string" ? source.password.trim() : "";
  let name = clip(typeof source.name === "string" ? source.name : "", 40);
  if (!name) name = defaults.name;
  return { id: defaults.id, user, password, name };
}

function normalizeStaffList(list) {
  const byId = new Map();
  if (Array.isArray(list)) {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const match = /^staff([1-4])$/.exec(String(item.id || ""));
      if (!match) continue;
      byId.set("staff" + match[1], item);
    }
  }
  return [1, 2, 3, 4].map((n) => staffSlot(n, byId.get("staff" + n) || {}));
}

function publicActor(actor) {
  return { id: actor.id, name: actor.name, role: actor.role };
}

function cleanLabel(value) {
  return clip(typeof value === "string" ? value : "", 40);
}

function savedLabelCatalog(list) {
  const labels = [];
  if (!Array.isArray(list)) return labels;
  for (const label of list) {
    const clean = cleanLabel(label);
    if (clean && STARTER_LABELS.indexOf(clean) === -1 && labels.indexOf(clean) === -1) labels.push(clean);
  }
  return labels;
}

function rememberCatalogLabel(state, label) {
  if (!state || typeof state !== "object") return;
  const clean = cleanLabel(label);
  if (!clean || STARTER_LABELS.indexOf(clean) !== -1) return;
  if (!Array.isArray(state.labels)) state.labels = [];
  if (state.labels.indexOf(clean) === -1) state.labels.push(clean);
}

function labelInUse(state, label) {
  const chats = state && state.chats && typeof state.chats === "object" ? state.chats : {};
  for (const phone of Object.keys(chats)) {
    const labels = chats[phone] && Array.isArray(chats[phone].labels) ? chats[phone].labels : [];
    if (labels.indexOf(label) !== -1) return true;
  }
  return false;
}

function forgetUnusedCatalogLabel(state, label) {
  if (!state || STARTER_LABELS.indexOf(label) !== -1) return;
  if (labelInUse(state, label)) return;
  if (!Array.isArray(state.labels)) state.labels = [];
  state.labels = state.labels.filter((item) => item !== label);
}

function labelCatalog(state) {
  const extra = [];
  const saved = savedLabelCatalog(state && state.labels);
  for (const label of saved) {
    if (extra.indexOf(label) === -1) extra.push(label);
  }
  const chats = state && state.chats && typeof state.chats === "object" ? state.chats : {};
  for (const phone of Object.keys(chats)) {
    const labels = chats[phone] && Array.isArray(chats[phone].labels) ? chats[phone].labels : [];
    for (const label of labels) {
      const clean = cleanLabel(label);
      if (clean && STARTER_LABELS.indexOf(clean) === -1 && extra.indexOf(clean) === -1) extra.push(clean);
    }
  }
  extra.sort((a, b) => a.localeCompare(b));
  return STARTER_LABELS.concat(extra);
}

function ensureChatState(state, phone) {
  const current = state.chats[phone];
  const chat = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  if (chat.mode !== "human" && chat.mode !== "bot") chat.mode = "bot";
  chat.assignee = typeof chat.assignee === "string" ? chat.assignee : "";
  const labels = [];
  if (Array.isArray(chat.labels)) {
    for (const label of chat.labels) {
      const clean = cleanLabel(label);
      if (clean && labels.indexOf(clean) === -1) labels.push(clean);
    }
  }
  chat.labels = labels;
  chat.notes = Array.isArray(chat.notes) ? chat.notes : [];
  chat.unread = normalizeUnread(chat.unread);
  chat.seenCustomerIds = normalizeSeen(chat.seenCustomerIds);
  chat.customerLang = bot.normalizeLang(chat.customerLang);
  if (chat.replyLang !== "ar" && chat.replyLang !== "en") chat.replyLang = chat.customerLang;
  chat.replyLangOverride = chat.replyLangOverride === true;
  chat.customerLangSeen = chat.customerLangSeen === true;
  state.chats[phone] = chat;
  return chat;
}

function normalizeUnread(value) {
  const count = Number(value);
  if (!Number.isInteger(count) || count <= 0) return 0;
  return Math.min(count, 9999);
}

function normalizeSeen(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 200).slice(-400);
}

function pushNote(chat, text) {
  const clean = clip(text, 200);
  if (!clean) return;
  chat.notes.push({ t: Date.now(), text: clean });
  if (chat.notes.length > MAX_NOTES) chat.notes = chat.notes.slice(-MAX_NOTES);
}

function tokenMatches(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  if (!provided || !expected) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function buildChats(lines, replyLines, state, staff, mediaDir, translations) {
  const names = new Map();
  const messages = [];
  const seen = new Set();
  const inboundByPhone = new Map();
  for (const line of lines) {
    const parsed = parseLine(line);
    if (!parsed) continue;
    for (const value of valuesOf(parsed.body)) {
      const nameByPhone = namesFromContacts(value.contacts);
      for (const [phone, name] of nameByPhone) names.set(phone, name);
      if (!Array.isArray(value.messages)) continue;
      for (const msg of value.messages) {
        const item = messageItem(msg, parsed.receivedAt, seen);
        if (!item) continue;
        if (item.id && translations && typeof translations.get === "function") {
          const found = translations.get(item.phone + ":" + item.id);
          if (found && found.english) item.translation = found.english;
          else if (item.from !== "agent" && bot.hasArabic(item.text) && item.type !== "location" && item.type !== "live_location") {
            item.translationPending = true;
          }
        }
        messages.push(item);
        if (!inboundByPhone.has(item.phone)) inboundByPhone.set(item.phone, []);
        inboundByPhone.get(item.phone).push(item);
      }
    }
  }
  messages.sort((a, b) => a.t - b.t || a.phone.localeCompare(b.phone));
  const recent = messages.slice(-MAX_MESSAGES);
  const groups = new Map();
  for (const item of recent) {
    if (!groups.has(item.phone)) groups.set(item.phone, []);
    groups.get(item.phone).push(item);
  }
  for (const reply of replyItems(replyLines, inboundByPhone)) {
    if (!groups.has(reply.phone)) {
      const history = inboundByPhone.get(reply.phone);
      groups.set(reply.phone, [history[history.length - 1]]);
    }
    groups.get(reply.phone).push(reply);
  }
  const chats = [];
  for (const [phone, msgs] of groups) {
    const visible = msgs.map((item) => publicMessage(item, mediaDir));
    visible.sort((a, b) => a.t - b.t);
    const chat = {
      id: "wa:" + phone,
      name: names.get(phone) || formatPhone(phone),
      phone: formatPhone(phone),
      source: "whatsapp",
      messages: visible
    };
    applyChatState(chat, phone, state, staff);
    chats.push(chat);
  }
  chats.sort((a, b) => b.messages[b.messages.length - 1].t - a.messages[a.messages.length - 1].t);
  return chats;
}

function replyItems(lines, inboundByPhone) {
  const items = [];
  for (const line of lines || []) {
    const reply = parseReplyLine(line);
    if (!reply || !inboundByPhone.has(reply.phone)) continue;
    const item = {
      phone: reply.phone,
      text: reply.text,
      type: reply.type === "image" ? "image" : (reply.type === "document" ? "document" : (reply.type === "video" ? "video" : "text")),
      t: reply.t,
      link: reply.link,
      from: "agent"
    };
    if (reply.mediaKey) item.mediaKey = reply.mediaKey;
    if (typeof reply.caption === "string") item.caption = reply.caption;
    if (typeof reply.filename === "string") item.filename = reply.filename;
    if (reply.staffId) item.staffId = reply.staffId;
    if (reply.staffName) item.staffName = reply.staffName;
    if (reply.originalEnglish) item.originalEnglish = reply.originalEnglish;
    items.push(item);
  }
  return items;
}

function parseTranslationLine(line) {
  let record;
  try {
    record = JSON.parse(line);
  } catch (err) {
    return null;
  }
  const obj = asObject(record);
  if (!obj) return null;
  const phone = phoneDigits(obj.phone);
  const id = clip(obj.id, 200);
  const english = clip(obj.english, 4096);
  const original = clip(obj.original, 4096);
  if (!phone || !id || !english) return null;
  return { phone, id, english, original };
}

function parseReplyLine(line) {
  let record;
  try {
    record = JSON.parse(line);
  } catch (err) {
    return null;
  }
  const obj = asObject(record);
  if (!obj) return null;
  const phone = phoneDigits(obj.phone);
  const text = clip(obj.text, MAX_OUTBOUND);
  if (!phone || !text) return null;
  const parsed = Date.parse(typeof obj.sentAt === "string" ? obj.sentAt : "");
  const result = {
    phone,
    text,
    link: obj.link === true,
    t: Number.isFinite(parsed) ? parsed : 0
  };
  const staffId = clip(obj.staffId, 32);
  const staffName = clip(obj.staffName, 40);
  if (/^(owner|staff[1-4]|bot)$/.test(staffId)) result.staffId = staffId;
  if (staffName) result.staffName = staffName;
  const originalEnglish = clip(obj.originalEnglish, MAX_OUTBOUND);
  if (originalEnglish) result.originalEnglish = originalEnglish;
  if (obj.type === "image") {
    const key = typeof obj.mediaKey === "string" ? obj.mediaKey : "";
    if (/^[a-f0-9]{32}$/.test(key)) {
      result.type = "image";
      result.mediaKey = key;
      result.caption = captionFromImageText(text);
    }
  }
  if (obj.type === "document") {
    const key = typeof obj.mediaKey === "string" ? obj.mediaKey : "";
    if (/^[a-f0-9]{32}$/.test(key)) {
      result.type = "document";
      result.mediaKey = key;
      result.filename = safePdfFilename(typeof obj.filename === "string" ? obj.filename : "") || "document.pdf";
      result.caption = typeof obj.caption === "string" ? clip(obj.caption, MAX_CAPTION) : captionFromPdfText(text);
    }
  }
  if (obj.type === "video") {
    const key = typeof obj.mediaKey === "string" ? obj.mediaKey : "";
    if (/^[a-f0-9]{32}$/.test(key)) {
      result.type = "video";
      result.mediaKey = key;
      result.caption = typeof obj.caption === "string" ? clip(obj.caption, MAX_CAPTION) : captionFromVideoText(text);
    }
  }
  return result;
}

function applyChatState(chat, phone, state, staff) {
  const members = Array.isArray(staff) ? staff : [];
  const saved = state && state.chats && state.chats[phone];
  const record = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  const assignee = typeof record.assignee === "string" && members.some((member) => member.id === record.assignee)
    ? record.assignee
    : "";
  const found = assignee ? members.find((member) => member.id === assignee) : null;
  const labels = [];
  if (Array.isArray(record.labels)) {
    for (const label of record.labels) {
      const clean = cleanLabel(label);
      if (clean && labels.indexOf(clean) === -1) labels.push(clean);
    }
  }
  chat.mode = record.mode === "human" ? "human" : "bot";
  chat.assignee = assignee;
  chat.assigneeName = found ? found.name : "";
  chat.labels = labels;
  chat.unread = normalizeUnread(record.unread);
  chat.customerLang = bot.normalizeLang(record.customerLang);
  chat.replyLang = record.replyLang === "ar" || record.replyLang === "en" ? record.replyLang : chat.customerLang;
  if (Array.isArray(record.notes)) {
    for (const note of record.notes) {
      const noteObj = asObject(note);
      const text = clip(noteObj && noteObj.text, 200);
      const t = noteObj && Number.isFinite(noteObj.t) ? noteObj.t : 0;
      if (text) chat.messages.push({ from: "system", text, type: "system", t });
    }
    chat.messages.sort((a, b) => a.t - b.t);
  }
}

function parseLine(line) {
  let record;
  try {
    record = JSON.parse(line);
  } catch (err) {
    return null;
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  let body = record.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (err) {
      return null;
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  return { receivedAt: typeof record.receivedAt === "string" ? record.receivedAt : "", body };
}

function valuesOf(body) {
  if (Array.isArray(body.entry)) {
    const values = [];
    for (const entry of body.entry) {
      if (!entry || !Array.isArray(entry.changes)) continue;
      for (const change of entry.changes) {
        if (change && change.value && typeof change.value === "object" && !Array.isArray(change.value)) {
          values.push(change.value);
        }
      }
    }
    return values;
  }
  if (Array.isArray(body.messages) || Array.isArray(body.contacts)) return [body];
  return [];
}

function namesFromContacts(contacts) {
  const map = new Map();
  if (!Array.isArray(contacts)) return map;
  for (const contact of contacts) {
    const obj = asObject(contact);
    if (!obj) continue;
    const phone = phoneDigits(obj.wa_id);
    const profile = asObject(obj.profile);
    const name = clip(profile && profile.name, 80);
    if (phone && name) map.set(phone, name);
  }
  return map;
}

function messageItem(msg, receivedAt, seen) {
  const obj = asObject(msg);
  if (!obj) return null;
  const phone = phoneDigits(obj.from);
  if (!phone) return null;
  const id = clip(obj.id, 200);
  if (id) {
    const key = phone + ":" + id;
    if (seen.has(key)) return null;
    seen.add(key);
  }
  const type = safeType(obj.type);
  const text = clip(messageText(obj), 2000) || "Message";
  const item = { phone, id, text, type, t: messageTime(obj, receivedAt) };
  if (type === "image") {
    const image = asObject(obj.image);
    const mediaId = clip(image && image.id, 200);
    item.caption = clip(image && image.caption, 2000);
    if (safeMediaId(mediaId)) item.mediaKey = mediaKeyFor(mediaId);
  }
  if (type === "audio") {
    const audio = asObject(obj.audio);
    const mediaId = clip(audio && audio.id, 200);
    if (safeMediaId(mediaId)) item.mediaKey = mediaKeyFor(mediaId);
  }
  if (type === "document") {
    const doc = asObject(obj.document);
    const mediaId = clip(doc && doc.id, 200);
    const mimeType = clip(doc && doc.mime_type, 80);
    const filename = clip(doc && doc.filename, MAX_PDF_FILENAME);
    if (isPdfDocument(mimeType, filename)) {
      item.filename = safePdfFilename(filename) || "document.pdf";
      item.caption = clip(doc && doc.caption, 2000);
      if (safeMediaId(mediaId)) item.mediaKey = mediaKeyFor(mediaId);
    }
  }
  if (type === "video") {
    const video = asObject(obj.video);
    const mediaId = clip(video && video.id, 200);
    item.caption = clip(video && video.caption, 2000);
    if (safeMediaId(mediaId)) item.mediaKey = mediaKeyFor(mediaId);
  }
  if (isLocationType(type)) {
    const location = locationFromMessage(obj);
    if (location) item.location = location;
  }
  if (type === "contacts" || Array.isArray(obj.contacts)) {
    const contacts = contactsFromList(obj.contacts);
    if (contacts.length) item.contacts = contacts;
    if (type !== "contacts" && contacts.length) item.type = "contacts";
  }
  return item;
}

function messageText(msg) {
  const type = safeType(msg.type);
  if (type === "text") return clip(asObject(msg.text) && msg.text.body, 2000);
  if (type === "image") return withCaption("Image", msg.image);
  if (type === "video") return withCaption("Video", msg.video);
  if (type === "audio") return "Voice message";
  if (type === "document") {
    const doc = asObject(msg.document);
    const caption = clip(doc && doc.caption, 2000);
    if (caption) return caption;
    const rawName = clip(doc && doc.filename, MAX_PDF_FILENAME);
    const filename = isPdfDocument(doc && doc.mime_type, rawName)
      ? (safePdfFilename(rawName) || "document.pdf")
      : safeDocumentFilename(rawName);
    return filename ? "Document: " + filename : "Document";
  }
  if (type === "sticker") return "Sticker";
  if (isLocationType(type)) {
    return locationLabel(locationFromMessage(msg));
  }
  if (type === "contacts") return contactLabel(msg.contacts);
  if (type === "button") return clip(asObject(msg.button) && msg.button.text, 200) || "Button";
  if (type === "interactive") return interactiveLabel(msg.interactive);
  if (type === "reaction") {
    const emoji = clip(asObject(msg.reaction) && msg.reaction.emoji, 32);
    return emoji || "Reaction removed";
  }
  if (type === "order") return "Order";
  if (type === "system") return clip(asObject(msg.system) && msg.system.body, 500) || "System message";
  if (type === "unsupported") return "Unsupported message";
  return "Message";
}

function withCaption(label, media) {
  const caption = clip(asObject(media) && media.caption, 2000);
  return caption ? label + ": " + caption : label;
}

function contactLabel(list) {
  const cards = contactsFromList(list);
  if (!cards.length) return "Contact card";
  return cards.map((card) => {
    const bits = ["Contact card: " + (card.name || "Contact")];
    for (const phone of card.phones || []) {
      if (phone && phone.phone) bits.push(phone.phone);
    }
    return bits.join(" · ");
  }).join("\n");
}

function contactsFromList(list) {
  if (!Array.isArray(list)) return [];
  const cards = [];
  for (const item of list.slice(0, 5)) {
    const obj = asObject(item);
    if (!obj) continue;
    const nameObj = asObject(obj.name);
    const joined = nameObj
      ? [nameObj.first_name, nameObj.middle_name, nameObj.last_name].filter((part) => typeof part === "string" && part.trim()).join(" ")
      : "";
    const name = clip(nameObj && (nameObj.formatted_name || joined || nameObj.first_name), 80);
    const phones = [];
    if (Array.isArray(obj.phones)) {
      for (const entry of obj.phones.slice(0, 8)) {
        const phoneObj = asObject(entry);
        if (!phoneObj) continue;
        const digits = phoneDigits(phoneObj.wa_id) || phoneDigits(phoneObj.phone);
        const raw = clip(typeof phoneObj.phone === "string" ? phoneObj.phone : "", 32) || (digits ? formatPhone(digits) : "");
        if (!raw) continue;
        const kind = clip(typeof phoneObj.type === "string" ? phoneObj.type : "", 20);
        phones.push(kind ? { phone: raw, type: kind } : { phone: raw });
      }
    }
    const emails = [];
    if (Array.isArray(obj.emails)) {
      for (const entry of obj.emails.slice(0, 4)) {
        const emailObj = asObject(entry);
        const email = clip(emailObj && emailObj.email, 80);
        if (!email || email.indexOf("@") === -1) continue;
        const kind = clip(emailObj && typeof emailObj.type === "string" ? emailObj.type : "", 20);
        emails.push(kind ? { email, type: kind } : { email });
      }
    }
    const orgObj = asObject(obj.org);
    const org = clip(orgObj && (orgObj.company || orgObj.title || orgObj.department), 80);
    if (!name && !phones.length && !emails.length && !org) continue;
    const card = { name: name || "Contact", phones, emails };
    if (org) card.org = org;
    cards.push(card);
  }
  return cards;
}

function contactSearchText(contacts) {
  if (!Array.isArray(contacts)) return "";
  const bits = [];
  for (const card of contacts) {
    if (!card || typeof card !== "object") continue;
    if (card.name) bits.push(card.name);
    if (card.org) bits.push(card.org);
    for (const phone of card.phones || []) {
      if (phone && phone.phone) bits.push(phone.phone);
    }
    for (const email of card.emails || []) {
      if (email && email.email) bits.push(email.email);
    }
  }
  return bits.join(" ");
}

function publicContacts(contacts) {
  return contactsFromList(Array.isArray(contacts) ? contacts.map((card) => ({
    name: { formatted_name: card && card.name },
    phones: card && Array.isArray(card.phones) ? card.phones.map((phone) => ({ phone: phone && phone.phone, type: phone && phone.type })) : [],
    emails: card && Array.isArray(card.emails) ? card.emails.map((email) => ({ email: email && email.email, type: email && email.type })) : [],
    org: card && card.org ? { company: card.org } : undefined
  })) : []);
}

function interactiveLabel(inter) {
  const obj = asObject(inter);
  if (!obj) return "Reply";
  const reply = asObject(obj.button_reply) || asObject(obj.list_reply);
  if (!reply) return "Reply";
  return clip(reply.title, 200) || clip(reply.description, 200) || "Reply";
}

function messageTime(msg, receivedAt) {
  const ts = Number(msg.timestamp);
  if (Number.isFinite(ts) && ts > 0) {
    if (ts < 1e12) return Math.round(ts * 1000);
    if (ts < 1e15) return Math.round(ts);
  }
  const parsed = Date.parse(receivedAt || "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function phoneDigits(value) {
  const digits = String(value == null ? "" : value).replace(/\D/g, "");
  if (digits.length < 6 || digits.length > 15) return "";
  return digits;
}

function formatPhone(digits) {
  if (digits.startsWith("974") && digits.length === 11) {
    return "+974 " + digits.slice(3, 7) + " " + digits.slice(7);
  }
  return "+" + digits;
}

function safeType(type) {
  return typeof type === "string" && /^[a-z0-9_]{1,32}$/.test(type) ? type : "unknown";
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function clip(value, max) {
  if (typeof value !== "string") return "";
  const clean = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return clean.length > max ? clean.slice(0, max) : clean;
}

function cleanOutbound(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
}

function validPaymentLink(text) {
  return /^https?:\/\/\S+\.\S+$/i.test(text);
}

function phoneFromChatId(id) {
  if (typeof id !== "string") return "";
  const match = /^wa:(\d{6,15})$/.exec(id.trim());
  return match ? match[1] : "";
}

function acceptedWhatsApp(result) {
  if (!result || typeof result.status !== "number") return false;
  if (result.status < 200 || result.status >= 300) return false;
  const body = asObject(result.body);
  if (!body || body.error) return false;
  if (!Array.isArray(body.messages) || !body.messages.length) return false;
  const id = body.messages[0] && body.messages[0].id;
  return typeof id === "string" && id.length > 0 && id.length <= 500;
}

function allowedMediaUrl(urlString) {
  let target;
  try {
    target = new URL(urlString);
  } catch (err) {
    return false;
  }
  if (target.protocol !== "https:") return false;
  const host = target.hostname.toLowerCase();
  return host === "lookaside.fbsbx.com" || host.endsWith(".fbsbx.com") || host.endsWith(".whatsapp.net");
}

function fetchShopHtml() {
  return requestBuffer("GET", "https://graftonflowersqatar.com/en", {
    headers: { Accept: "text/html" },
    timeout: 8000,
    maxBytes: 2 * 1024 * 1024,
    allowHosts: ["graftonflowersqatar.com", "www.graftonflowersqatar.com"]
  }).then((result) => {
    if (!result || result.status < 200 || result.status >= 300) return "";
    return result.body.toString("utf8");
  });
}

function loopbackBase(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  let target;
  try {
    target = new URL(value.trim());
  } catch (err) {
    return "";
  }
  const host = target.hostname.toLowerCase();
  if (target.username || target.password) return "";
  if (target.protocol !== "http:" && target.protocol !== "https:") return "";
  if (host !== "127.0.0.1" && host !== "localhost") return "";
  return target.origin + target.pathname.replace(/\/$/, "");
}

function downloadableMediaUrl(urlString, allowLoopback) {
  if (allowedMediaUrl(urlString)) return true;
  if (!allowLoopback) return false;
  return Boolean(loopbackBase(urlString));
}

function getJson(urlString, token) {
  let host = "";
  try {
    host = new URL(urlString).hostname.toLowerCase();
  } catch (err) {
    return Promise.resolve(null);
  }
  if (host !== "graph.facebook.com" && host !== "127.0.0.1" && host !== "localhost") return Promise.resolve(null);
  return requestBuffer("GET", urlString, {
    headers: { Authorization: "Bearer " + token },
    timeout: 10000,
    maxBytes: MAX_BODY,
    allowHosts: [host]
  }).then((result) => {
    if (!result || result.status < 200 || result.status >= 300) return null;
    try {
      return { status: result.status, body: JSON.parse(result.body.toString("utf8")) };
    } catch (err) {
      return null;
    }
  });
}

function getBytes(urlString, token, maxBytes, allowLoopback, timeout) {
  if (!downloadableMediaUrl(urlString, allowLoopback === true)) return Promise.resolve(null);
  let host = "";
  try {
    host = new URL(urlString).hostname.toLowerCase();
  } catch (err) {
    return Promise.resolve(null);
  }
  return requestBuffer("GET", urlString, {
    headers: { Authorization: "Bearer " + token },
    timeout: timeout || 10000,
    maxBytes,
    allowHosts: [host]
  }).then((result) => {
    if (!result || result.status < 200 || result.status >= 300) return null;
    return result.body;
  });
}

function postJson(urlString, headers, payload, timeout) {
  return requestBuffer("POST", urlString, {
    headers,
    body: JSON.stringify(payload),
    timeout,
    maxBytes: MAX_BODY,
    allowHosts: ["api.openai.com"]
  }).then((result) => {
    if (!result) return { status: 0, body: null };
    let parsed = null;
    try {
      parsed = JSON.parse(result.body.toString("utf8"));
    } catch (err) {
      parsed = null;
    }
    return { status: result.status, body: parsed };
  });
}

function requestBuffer(method, urlString, settings) {
  const options = settings || {};
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(urlString);
    } catch (err) {
      reject(err);
      return;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      reject(new Error("bad url"));
      return;
    }
    const host = target.hostname.toLowerCase();
    if (Array.isArray(options.allowHosts) && options.allowHosts.indexOf(host) === -1) {
      reject(new Error("host not allowed"));
      return;
    }
    const lib = target.protocol === "http:" ? http : https;
    const body = options.body == null ? null : Buffer.from(options.body);
    const headers = Object.assign({}, options.headers || {});
    if (body) headers["Content-Length"] = body.length;
    const req = lib.request({
      method,
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === "http:" ? 80 : 443),
      path: target.pathname + target.search,
      headers,
      timeout: options.timeout || 15000
    }, (res) => {
      const location = res.headers.location;
      if (method === "GET" && res.statusCode >= 300 && res.statusCode < 400 && location && (options.redirects || 0) < 3) {
        res.resume();
        let next;
        try {
          next = new URL(location, target).toString();
        } catch (err) {
          reject(err);
          return;
        }
        requestBuffer(method, next, Object.assign({}, options, { redirects: (options.redirects || 0) + 1 })).then(resolve, reject);
        return;
      }
      const chunks = [];
      let size = 0;
      let tooBig = false;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > (options.maxBytes || MAX_BODY)) {
          tooBig = true;
          res.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (tooBig) resolve(null);
        else resolve({ status: res.statusCode, body: Buffer.concat(chunks) });
      });
      res.on("error", () => resolve(null));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function foldSearch(value) {
  return String(value == null ? "" : value).normalize("NFC").toLowerCase();
}

function snippetAround(text, query) {
  const source = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  if (!source) return "";
  const folded = foldSearch(source);
  const needle = foldSearch(query);
  const at = needle ? folded.indexOf(needle) : -1;
  if (at === -1) return source.length > MAX_SEARCH_SNIPPET ? source.slice(0, MAX_SEARCH_SNIPPET - 1) + "…" : source;
  const start = Math.max(0, at - 24);
  const end = Math.min(source.length, at + needle.length + 48);
  let snippet = source.slice(start, end);
  if (start > 0) snippet = "…" + snippet;
  if (end < source.length) snippet = snippet + "…";
  return snippet;
}

function messageMid(item) {
  if (!item) return "";
  const basis = item.id
    ? String(item.phone || "") + ":" + item.id
    : String(item.phone || "") + ":" + String(item.t || 0) + ":" + String(item.from || "customer") + ":" + String(item.text || "").slice(0, 80);
  return crypto.createHash("sha256").update(basis).digest("hex").slice(0, 16);
}

function publicMessage(item, mediaDir) {
  const out = {
    from: item.from || "customer",
    text: item.text,
    type: item.type,
    t: item.t,
    mid: messageMid(item)
  };
  if (item.link) out.link = true;
  if (item.staffId) out.staffId = item.staffId;
  if (item.staffName) out.staffName = item.staffName;
  if (typeof item.translation === "string" && item.translation) out.translation = item.translation;
  if (item.translationPending === true && !out.translation) out.translationPending = true;
  if (typeof item.originalEnglish === "string" && item.originalEnglish) out.originalEnglish = item.originalEnglish;
  if (item.type === "image") {
    const caption = typeof item.caption === "string" ? item.caption : captionFromImageText(item.text);
    const image = { caption };
    const stored = mediaDir && item.mediaKey ? findStoredFile(mediaDir, item.mediaKey) : null;
    if (stored) {
      image.url = "/api/media/" + stored.name;
      image.mimeType = stored.mimeType;
    }
    out.image = image;
  }
  if (item.type === "audio") {
    const audio = {};
    const stored = mediaDir && item.mediaKey ? findStoredAudio(mediaDir, item.mediaKey) : null;
    if (stored) {
      audio.url = "/api/media/" + stored.name;
      audio.mimeType = stored.mimeType;
    }
    out.audio = audio;
  }
  if (item.type === "video") {
    const caption = typeof item.caption === "string" ? item.caption : captionFromVideoText(item.text);
    const video = { caption };
    const stored = mediaDir && item.mediaKey ? findStoredVideo(mediaDir, item.mediaKey) : null;
    if (stored) {
      video.url = "/api/media/" + stored.name;
      video.mimeType = stored.mimeType;
    }
    out.video = video;
  }
  if (item.type === "document" && (item.mediaKey || item.filename)) {
    const filename = safePdfFilename(item.filename) || "document.pdf";
    const caption = typeof item.caption === "string" ? item.caption : captionFromPdfText(item.text);
    const document = { filename, caption };
    const stored = mediaDir && item.mediaKey ? findStoredPdf(mediaDir, item.mediaKey) : null;
    if (stored) {
      document.url = "/api/media/" + stored.name;
      document.mimeType = stored.mimeType;
    }
    out.document = document;
  }
  if (item.type === "contacts") {
    const contacts = publicContacts(item.contacts);
    if (contacts.length) out.contacts = contacts;
  }
  if (isLocationType(item.type)) {
    const source = item.location && typeof item.location === "object" ? item.location : {};
    const location = {};
    if (typeof source.name === "string" && source.name) location.name = source.name;
    if (typeof source.address === "string" && source.address) location.address = source.address;
    if (Number.isFinite(source.latitude) && Number.isFinite(source.longitude)) {
      location.latitude = source.latitude;
      location.longitude = source.longitude;
      location.mapsUrl = mapsUrlFor(source.latitude, source.longitude);
    }
    out.location = location;
  }
  return out;
}

function captionFromVideoText(text) {
  const value = typeof text === "string" ? text : "";
  if (value === "Video") return "";
  if (value.startsWith("Video: ")) return value.slice(7);
  return "";
}

function captionFromPdfText(text) {
  const value = typeof text === "string" ? text : "";
  if (value === "PDF" || value === "Document") return "";
  if (value.startsWith("PDF: ")) return value.slice(5);
  if (value.startsWith("Document: ")) return "";
  return "";
}

function captionFromImageText(text) {
  const value = typeof text === "string" ? text : "";
  if (value === "Image") return "";
  if (value.startsWith("Image: ")) return value.slice(7);
  return "";
}

function isLocationType(type) {
  return type === "location" || type === "live_location";
}

function parseCoordinate(value, min, max) {
  const number = typeof value === "number" ? value : (typeof value === "string" && value.trim() ? Number(value) : NaN);
  if (!Number.isFinite(number) || number < min || number > max) return null;
  return number;
}

function formatCoordinate(value) {
  if (!Number.isFinite(value)) return "";
  const text = String(value);
  if (/e/i.test(text)) return value.toFixed(8).replace(/\.?0+$/, "");
  return text;
}

function locationFromMessage(msg) {
  const loc = asObject(msg && msg.location);
  if (!loc) return null;
  const latitude = parseCoordinate(loc.latitude, -90, 90);
  const longitude = parseCoordinate(loc.longitude, -180, 180);
  const name = clip(loc.name, 80);
  const address = clip(loc.address, 160);
  if (latitude == null && longitude == null && !name && !address) return null;
  const location = {};
  if (latitude != null && longitude != null) {
    location.latitude = latitude;
    location.longitude = longitude;
  }
  if (name) location.name = name;
  if (address) location.address = address;
  return location;
}

function locationLabel(location) {
  if (!location) return "Location";
  const bits = [];
  if (location.name) bits.push(location.name);
  if (location.address) bits.push(location.address);
  if (Number.isFinite(location.latitude) && Number.isFinite(location.longitude)) {
    bits.push(formatCoordinate(location.latitude) + ", " + formatCoordinate(location.longitude));
  }
  return bits.length ? "Location: " + bits.join(" · ") : "Location";
}

function mapsUrlFor(latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return "";
  return "https://www.google.com/maps?q=" + formatCoordinate(latitude) + "," + formatCoordinate(longitude);
}

function isMediaApiPath(page) {
  return page === "/api/media" || (typeof page === "string" && page.startsWith("/api/media/"));
}

function mediaFileName(page) {
  const match = /^\/api\/media\/([a-f0-9]{32}\.(?:jpg|png|webp|ogg|mp3|m4a|aac|amr|pdf|mp4|3gp))$/.exec(page || "");
  return match ? match[1] : "";
}

function mediaKeyFor(mediaId) {
  return crypto.createHash("sha256").update(String(mediaId)).digest("hex").slice(0, 32);
}

function safeMediaId(id) {
  return typeof id === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(id);
}

function normalizeImageMime(value) {
  const mime = typeof value === "string" ? value.toLowerCase().split(";")[0].trim() : "";
  if (mime === "image/jpg" || mime === "image/jpeg" || mime === "image/pjpeg") return "image/jpeg";
  if (mime === "image/png") return "image/png";
  if (mime === "image/webp") return "image/webp";
  return "";
}

function extForMime(mime) {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "";
}

function mimeForExt(ext) {
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return "";
}

function sniffImage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return "";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return "";
}

function decodeImageBase64(value) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s/g, "");
  if (!clean || clean.length > MAX_IMAGE_JSON || clean.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  const bytes = Buffer.from(clean, "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || !sniffImage(bytes)) return null;
  return bytes;
}

function normalizeFetchedMedia(media, mimeHint) {
  if (!media || typeof media !== "object") return null;
  let bytes = null;
  if (Buffer.isBuffer(media.bytes)) bytes = media.bytes;
  else if (typeof media.base64 === "string" && media.base64) bytes = decodeImageBase64(media.base64);
  if (!bytes) return null;
  const mimeType = sniffImage(bytes);
  const claimed = normalizeImageMime(media.mimeType || mimeHint);
  if (!mimeType || (claimed && claimed !== mimeType)) return null;
  return { bytes, mimeType };
}

function resolveMediaPath(mediaDir, name) {
  if (typeof name !== "string" || !/^[a-f0-9]{32}\.(?:jpg|png|webp|ogg|mp3|m4a|aac|amr|pdf|mp4|3gp)$/.test(name)) return "";
  const root = path.resolve(mediaDir);
  const file = path.resolve(root, name);
  const rel = path.relative(root, file);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "";
  return file;
}

function findStoredFile(mediaDir, key) {
  if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  for (const ext of ["jpg", "png", "webp"]) {
    const name = key + "." + ext;
    const file = resolveMediaPath(mediaDir, name);
    if (!file) continue;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size < 12 || stat.size > MAX_IMAGE_BYTES) continue;
      const sample = Buffer.alloc(12);
      const fd = fs.openSync(file, "r");
      try {
        fs.readSync(fd, sample, 0, 12, 0);
      } finally {
        fs.closeSync(fd);
      }
      const mimeType = mimeForExt(ext);
      if (sniffImage(sample) !== mimeType) continue;
      return { key, name, file, mimeType, size: stat.size };
    } catch (err) {
      // Try the next extension. A missing file is not an error for the inbox.
    }
  }
  return null;
}

function writeMediaFile(mediaDir, key, bytes, mimeType) {
  const ext = extForMime(mimeType);
  if (!ext || typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
  if (sniffImage(bytes) !== mimeType) return null;
  const existing = findStoredFile(mediaDir, key);
  if (existing && existing.mimeType === mimeType) return existing;
  fs.mkdirSync(mediaDir, { recursive: true });
  const name = key + "." + ext;
  const file = resolveMediaPath(mediaDir, name);
  if (!file) return null;
  const tmp = path.join(path.resolve(mediaDir), "." + key + "-" + crypto.randomBytes(4).toString("hex") + ".tmp");
  const rel = path.relative(path.resolve(mediaDir), tmp);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, file);
    for (const other of ["jpg", "png", "webp"]) {
      if (other === ext) continue;
      const stale = resolveMediaPath(mediaDir, key + "." + other);
      if (!stale) continue;
      try { fs.unlinkSync(stale); } catch (ignore) {}
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (ignore) {}
    return null;
  }
  return { key, name, file, mimeType, size: bytes.length };
}

function isAudioExt(ext) {
  return ext === "ogg" || ext === "mp3" || ext === "m4a" || ext === "aac" || ext === "amr";
}

function normalizeAudioMime(value) {
  const mime = typeof value === "string" ? value.toLowerCase().split(";")[0].trim() : "";
  if (mime === "audio/ogg" || mime === "audio/opus" || mime === "application/ogg") return "audio/ogg";
  if (mime === "audio/mpeg" || mime === "audio/mp3") return "audio/mpeg";
  if (mime === "audio/mp4" || mime === "audio/m4a" || mime === "audio/x-m4a") return "audio/mp4";
  if (mime === "audio/aac") return "audio/aac";
  if (mime === "audio/amr") return "audio/amr";
  return "";
}

function extForAudioMime(mime) {
  if (mime === "audio/ogg") return "ogg";
  if (mime === "audio/mpeg") return "mp3";
  if (mime === "audio/mp4") return "m4a";
  if (mime === "audio/aac") return "aac";
  if (mime === "audio/amr") return "amr";
  return "";
}

function mimeForAudioExt(ext) {
  if (ext === "ogg") return "audio/ogg";
  if (ext === "mp3") return "audio/mpeg";
  if (ext === "m4a") return "audio/mp4";
  if (ext === "aac") return "audio/aac";
  if (ext === "amr") return "audio/amr";
  return "";
}

function sniffAudio(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return "";
  if (bytes.toString("ascii", 0, 4) === "OggS") return "audio/ogg";
  if (bytes.toString("ascii", 0, 3) === "ID3") return "audio/mpeg";
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return "audio/aac";
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "audio/mpeg";
  if (bytes.toString("ascii", 4, 8) === "ftyp") return "audio/mp4";
  if (bytes.toString("ascii", 0, 5) === "#!AMR") return "audio/amr";
  return "";
}

function decodeBase64Bytes(value, maxBytes) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s/g, "");
  if (!clean || clean.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  const bytes = Buffer.from(clean, "base64");
  if (!bytes.length || bytes.length > maxBytes) return null;
  return bytes;
}

function normalizeFetchedAudio(media, mimeHint) {
  if (!media || typeof media !== "object") return null;
  let bytes = null;
  if (Buffer.isBuffer(media.bytes)) bytes = media.bytes;
  else if (typeof media.base64 === "string" && media.base64) bytes = decodeBase64Bytes(media.base64, MAX_AUDIO_BYTES);
  if (!bytes || bytes.length > MAX_AUDIO_BYTES) return null;
  const mimeType = sniffAudio(bytes);
  const claimed = normalizeAudioMime(media.mimeType || mimeHint);
  if (!mimeType || (claimed && claimed !== mimeType)) return null;
  return { bytes, mimeType };
}

function findStoredAudio(mediaDir, key) {
  if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  for (const ext of ["ogg", "mp3", "m4a", "aac", "amr"]) {
    const name = key + "." + ext;
    const file = resolveMediaPath(mediaDir, name);
    if (!file) continue;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size < 12 || stat.size > MAX_AUDIO_BYTES) continue;
      const sample = Buffer.alloc(12);
      const fd = fs.openSync(file, "r");
      try {
        fs.readSync(fd, sample, 0, 12, 0);
      } finally {
        fs.closeSync(fd);
      }
      const mimeType = mimeForAudioExt(ext);
      if (sniffAudio(sample) !== mimeType) continue;
      return { key, name, file, mimeType, size: stat.size };
    } catch (err) {
      // Try the next extension. A missing file is not an error for the inbox.
    }
  }
  return null;
}

function writeAudioFile(mediaDir, key, bytes, mimeType) {
  const ext = extForAudioMime(mimeType);
  if (!ext || typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_AUDIO_BYTES) return null;
  if (sniffAudio(bytes) !== mimeType) return null;
  const existing = findStoredAudio(mediaDir, key);
  if (existing && existing.mimeType === mimeType) return existing;
  fs.mkdirSync(mediaDir, { recursive: true });
  const name = key + "." + ext;
  const file = resolveMediaPath(mediaDir, name);
  if (!file) return null;
  const tmp = path.join(path.resolve(mediaDir), "." + key + "-" + crypto.randomBytes(4).toString("hex") + ".tmp");
  const rel = path.relative(path.resolve(mediaDir), tmp);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, file);
    for (const other of ["ogg", "mp3", "m4a", "aac", "amr"]) {
      if (other === ext) continue;
      const stale = resolveMediaPath(mediaDir, key + "." + other);
      if (!stale) continue;
      try { fs.unlinkSync(stale); } catch (ignore) {}
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (ignore) {}
    return null;
  }
  return { key, name, file, mimeType, size: bytes.length };
}

function parseByteRange(header, size) {
  if (typeof header !== "string" || !header.trim()) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  let start = match[1] === "" ? null : Number(match[1]);
  let end = match[2] === "" ? null : Number(match[2]);
  if (start == null && end == null) return null;
  if (start == null) {
    const suffix = end;
    if (!Number.isInteger(suffix) || suffix <= 0) return { unsatisfiable: true };
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    if (!Number.isInteger(start) || start < 0) return { unsatisfiable: true };
    if (end == null) end = size - 1;
    if (!Number.isInteger(end) || end < start) return { unsatisfiable: true };
    if (start >= size) return { unsatisfiable: true };
    if (end >= size) end = size - 1;
  }
  return { start, end };
}

function acceptedMediaId(result) {
  if (!result || typeof result.status !== "number") return "";
  if (result.status < 200 || result.status >= 300) return "";
  const body = asObject(result.body);
  const id = body && typeof body.id === "string" ? body.id.trim() : "";
  return safeMediaId(id) ? id : "";
}

function encodeMultipart(fields, file) {
  const boundary = "grafton" + crypto.randomBytes(16).toString("hex");
  const chunks = [];
  for (const [name, value] of fields) {
    chunks.push(Buffer.from(
      "--" + boundary + "\r\n" +
      "Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n" +
      value + "\r\n"
    ));
  }
  const filename = String(file.filename || "photo.jpg").replace(/[^A-Za-z0-9._-]/g, "");
  chunks.push(Buffer.from(
    "--" + boundary + "\r\n" +
    "Content-Disposition: form-data; name=\"file\"; filename=\"" + (filename || "photo.jpg") + "\"\r\n" +
    "Content-Type: " + file.mimeType + "\r\n\r\n"
  ));
  chunks.push(file.bytes);
  chunks.push(Buffer.from("\r\n--" + boundary + "--\r\n"));
  return { boundary, body: Buffer.concat(chunks) };
}

function postWhatsApp(urlString, token, payload, allowNetwork) {
  if (allowNetwork === false) return Promise.reject(new Error("graph network disabled"));
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(urlString);
    } catch (err) {
      reject(err);
      return;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      reject(new Error("bad url"));
      return;
    }
    const body = Buffer.from(JSON.stringify(payload));
    const lib = target.protocol === "http:" ? http : https;
    const req = lib.request({
      method: "POST",
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === "http:" ? 80 : 443),
      path: target.pathname + target.search,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "Content-Length": body.length
      },
      timeout: 15000
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          res.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          parsed = null;
        }
        resolve({ status: res.statusCode, body: parsed });
      });
      res.on("error", () => resolve({ status: res.statusCode || 0, body: null }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function isPdfDocument(mimeType, filename) {
  if (normalizePdfMime(mimeType) === "application/pdf") return true;
  const name = typeof filename === "string" ? filename.trim().toLowerCase() : "";
  return name.endsWith(".pdf");
}

function normalizePdfMime(value) {
  const mime = typeof value === "string" ? value.toLowerCase().split(";")[0].trim() : "";
  if (mime === "application/pdf" || mime === "application/x-pdf") return "application/pdf";
  return "";
}

function sniffPdf(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 5) return "";
  if (bytes.toString("latin1", 0, 4) === "%PDF") return "application/pdf";
  return "";
}

function safeDocumentFilename(value) {
  if (typeof value !== "string") return "";
  let name = value.replace(/[\u0000-\u001F\u007F]/g, "").replace(/\\/g, "/");
  name = name.split("/").pop() || "";
  name = name.replace(/^\.+/, "").trim();
  name = name.replace(/[^A-Za-z0-9._ ()+-]/g, "_");
  if (!name || name === "." || name === "..") return "";
  return name.length > MAX_PDF_FILENAME ? name.slice(0, MAX_PDF_FILENAME) : name;
}

function safePdfFilename(value) {
  if (typeof value !== "string") return "";
  let name = value.replace(/[\u0000-\u001F\u007F]/g, "").replace(/\\/g, "/");
  name = name.split("/").pop() || "";
  name = name.replace(/^\.+/, "").trim();
  name = name.replace(/[^A-Za-z0-9._ ()+-]/g, "_");
  if (!name || name === "." || name === "..") return "";
  if (!/\.pdf$/i.test(name)) name += ".pdf";
  if (name.length > MAX_PDF_FILENAME) {
    const ext = ".pdf";
    name = name.slice(0, MAX_PDF_FILENAME - ext.length).replace(/\.+$/, "") + ext;
  }
  return name;
}

function decodePdfBase64(value) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s/g, "");
  if (!clean || clean.length > MAX_PDF_JSON || clean.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  const bytes = Buffer.from(clean, "base64");
  if (!bytes.length || bytes.length > MAX_PDF_BYTES || !sniffPdf(bytes)) return null;
  return bytes;
}

function normalizeFetchedPdf(media, mimeHint) {
  if (!media || typeof media !== "object") return null;
  let bytes = null;
  if (Buffer.isBuffer(media.bytes)) bytes = media.bytes;
  else if (typeof media.base64 === "string" && media.base64) bytes = decodePdfBase64(media.base64);
  if (!bytes || bytes.length > MAX_PDF_BYTES) return null;
  const mimeType = sniffPdf(bytes);
  const claimed = normalizePdfMime(media.mimeType || mimeHint);
  if (!mimeType || (claimed && claimed !== mimeType)) return null;
  return { bytes, mimeType };
}

function findStoredPdf(mediaDir, key) {
  if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  const name = key + ".pdf";
  const file = resolveMediaPath(mediaDir, name);
  if (!file) return null;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size < 5 || stat.size > MAX_PDF_BYTES) return null;
    const sample = Buffer.alloc(8);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, sample, 0, 8, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (sniffPdf(sample) !== "application/pdf") return null;
    return { key, name, file, mimeType: "application/pdf", size: stat.size };
  } catch (err) {
    return null;
  }
}

function writePdfFile(mediaDir, key, bytes, mimeType) {
  if (mimeType !== "application/pdf" || typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_PDF_BYTES) return null;
  if (sniffPdf(bytes) !== mimeType) return null;
  const existing = findStoredPdf(mediaDir, key);
  if (existing) return existing;
  fs.mkdirSync(mediaDir, { recursive: true });
  const name = key + ".pdf";
  const file = resolveMediaPath(mediaDir, name);
  if (!file) return null;
  const tmp = path.join(path.resolve(mediaDir), "." + key + "-" + crypto.randomBytes(4).toString("hex") + ".tmp");
  const rel = path.relative(path.resolve(mediaDir), tmp);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (ignore) {}
    return null;
  }
  return { key, name, file, mimeType, size: bytes.length };
}

function isVideoExt(ext) {
  return ext === "mp4" || ext === "3gp";
}

function normalizeVideoMime(value) {
  const mime = typeof value === "string" ? value.toLowerCase().split(";")[0].trim() : "";
  if (mime === "video/mp4") return "video/mp4";
  if (mime === "video/3gpp" || mime === "video/3gp") return "video/3gpp";
  return "";
}

function extForVideoMime(mime) {
  if (mime === "video/mp4") return "mp4";
  if (mime === "video/3gpp") return "3gp";
  return "";
}

function mimeForVideoExt(ext) {
  if (ext === "mp4") return "video/mp4";
  if (ext === "3gp") return "video/3gpp";
  return "";
}

function sniffVideo(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return "";
  if (bytes.toString("ascii", 4, 8) !== "ftyp") return "";
  const brand = bytes.toString("ascii", 8, 12).toLowerCase();
  if (brand.indexOf("3gp") === 0 || brand.indexOf("3g2") === 0) return "video/3gpp";
  return "video/mp4";
}

function decodeVideoBase64(value) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s/g, "");
  if (!clean || clean.length > MAX_VIDEO_JSON || clean.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  const bytes = Buffer.from(clean, "base64");
  if (!bytes.length || bytes.length > MAX_VIDEO_BYTES || !sniffVideo(bytes)) return null;
  return bytes;
}

function normalizeFetchedVideo(media, mimeHint) {
  if (!media || typeof media !== "object") return null;
  let bytes = null;
  if (Buffer.isBuffer(media.bytes)) bytes = media.bytes;
  else if (typeof media.base64 === "string" && media.base64) bytes = decodeVideoBase64(media.base64);
  if (!bytes || bytes.length > MAX_VIDEO_BYTES) return null;
  const mimeType = sniffVideo(bytes);
  const claimed = normalizeVideoMime(media.mimeType || mimeHint);
  if (!mimeType || (claimed && claimed !== mimeType)) return null;
  return { bytes, mimeType };
}

function findStoredVideo(mediaDir, key) {
  if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  for (const ext of ["mp4", "3gp"]) {
    const name = key + "." + ext;
    const file = resolveMediaPath(mediaDir, name);
    if (!file) continue;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size < 12 || stat.size > MAX_VIDEO_BYTES) continue;
      const sample = Buffer.alloc(12);
      const fd = fs.openSync(file, "r");
      try {
        fs.readSync(fd, sample, 0, 12, 0);
      } finally {
        fs.closeSync(fd);
      }
      const mimeType = mimeForVideoExt(ext);
      if (sniffVideo(sample) !== mimeType) continue;
      return { key, name, file, mimeType, size: stat.size };
    } catch (err) {
      // Try the next extension. A missing file is not an error for the inbox.
    }
  }
  return null;
}

function writeVideoFile(mediaDir, key, bytes, mimeType) {
  const ext = extForVideoMime(mimeType);
  if (!ext || typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return null;
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_VIDEO_BYTES) return null;
  if (sniffVideo(bytes) !== mimeType) return null;
  const existing = findStoredVideo(mediaDir, key);
  if (existing && existing.mimeType === mimeType) return existing;
  fs.mkdirSync(mediaDir, { recursive: true });
  const name = key + "." + ext;
  const file = resolveMediaPath(mediaDir, name);
  if (!file) return null;
  const tmp = path.join(path.resolve(mediaDir), "." + key + "-" + crypto.randomBytes(4).toString("hex") + ".tmp");
  const rel = path.relative(path.resolve(mediaDir), tmp);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, file);
    for (const other of ["mp4", "3gp"]) {
      if (other === ext) continue;
      const stale = resolveMediaPath(mediaDir, key + "." + other);
      if (!stale) continue;
      try { fs.unlinkSync(stale); } catch (ignore) {}
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (ignore) {}
    return null;
  }
  return { key, name, file, mimeType, size: bytes.length };
}

function postWhatsAppMedia(urlString, token, file, allowNetwork) {
  if (allowNetwork === false) return Promise.reject(new Error("graph network disabled"));
  const image = file && normalizeImageMime(file.mimeType);
  const pdf = file && normalizePdfMime(file.mimeType);
  const video = file && normalizeVideoMime(file.mimeType);
  if (!file || !Buffer.isBuffer(file.bytes) || (!image && !pdf && !video)) {
    return Promise.reject(new Error("invalid media"));
  }
  const encoded = encodeMultipart([
    ["messaging_product", "whatsapp"],
    ["type", file.mimeType]
  ], file);
  return requestBuffer("POST", urlString, {
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "multipart/form-data; boundary=" + encoded.boundary
    },
    body: encoded.body,
    timeout: pdf || video ? 60000 : 20000,
    maxBytes: MAX_BODY
  }).then((result) => {
    if (!result) return { status: 0, body: null };
    let parsed = null;
    try {
      parsed = JSON.parse(result.body.toString("utf8"));
    } catch (err) {
      parsed = null;
    }
    return { status: result.status, body: parsed };
  });
}

if (require.main === module) {
  const host = process.env.HOST || "0.0.0.0";
  const server = createServer({ replyDelayMs: 4000 });
  server.listen(port, host, () => console.log("Grafton inbox on http://" + host + ":" + port));
}

module.exports = { createServer };
