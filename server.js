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
// number id 1441636122374099 (+974 3348 9933). The access token is
// WHATSAPP_ACCESS_TOKEN. If that variable is unset, the send fails and the inbox
// says sending is not configured. Replies are stored separately from webhook
// events and record which signed-in person sent them.
// Chats, replies, assignments, labels, bot/human mode, and that staff
// attribution are written under DATA_DIR (default: webhook-data next to this
// file). Mount a persistent disk at that path on Render or the files are lost
// on deploy. POST /api/chat updates assignment, labels, and mode. A real
// WhatsApp chat stays in Human mode until someone switches it to Bot, so the
// reply box is available immediately. Changing mode does not send a WhatsApp
// message.
// Do not commit the password, staff passwords, the access token, or the verify
// token. /privacy, /data-deletion, /icon.png, and /webhook do not use a password.
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const port = Number(process.argv[2] || process.env.PORT || 8765);
const publicRoot = path.join(__dirname, "public");
const defaultTokenFile = path.join(__dirname, ".webhook-verify-token");
const MAX_BODY = 1024 * 1024;
const MAX_READ = 2 * 1024 * 1024;
const MAX_MESSAGES = 300;
const MAX_REPLY_BODY = 64 * 1024;
const MAX_OUTBOUND = 4096;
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
  const stateFile = path.join(dataDir, "inbox-state.json");
  const sessionsFile = path.join(dataDir, "sessions.json");
  fs.mkdirSync(dataDir, { recursive: true });
  let stateQueue = Promise.resolve();
  let sessionQueue = Promise.resolve();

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
    if (page === "/api/messages" || page === "/api/reply" || page === "/api/chat") {
      if (!inboxAuthorized(req)) {
        sendUnauthorized(req, res);
        return;
      }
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
        try {
          const body = Buffer.concat(chunks).toString("utf8");
          const line = JSON.stringify({ receivedAt: new Date().toISOString(), body }) + "\n";
          fs.appendFileSync(eventsFile, line);
        } catch (err) {
          // Acknowledge either way. A disk error must not crash verification.
        }
        if (res.headersSent) return;
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("EVENT_RECEIVED");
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

    const payload = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "+" + phone,
      type: "text",
      text: {
        preview_url: link,
        body: text
      }
    };
    const delivered = await deliverWhatsApp(token, payload);
    if (!acceptedWhatsApp(delivered)) return { status: 502, body: { error: "send_failed" } };
    const record = {
      sentAt: new Date().toISOString(),
      phone,
      text,
      link,
      staffId: actor.id,
      staffName: actor.name
    };
    try {
      fs.appendFileSync(repliesFile, JSON.stringify(record) + "\n");
    } catch (err) {
      return { status: 500, body: { error: "store_failed" } };
    }
    return { status: 200, body: { ok: true } };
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
      chats = buildChats(loadTailLines(eventsFile), loadTailLines(repliesFile), state, publicStaff());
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
    const json = Buffer.from(JSON.stringify({
      chats,
      sendingConfigured,
      me: actor ? publicActor(actor) : null,
      staff: publicStaff(),
      labels: labelCatalog(state)
    }));
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": json.length
    });
    if (req.method === "HEAD") res.end();
    else res.end(json);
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
    const keys = ["mode", "assignee", "addLabel", "removeLabel"].filter((key) => (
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
    } else {
      const label = cleanLabel(obj.removeLabel);
      if (!label) return { status: 400, body: { error: "invalid_label" } };
      chat.labels = chat.labels.filter((item) => item !== label);
    }
    saveState(state);
    return {
      status: 200,
      body: { ok: true, mode: chat.mode, assignee: chat.assignee, labels: chat.labels.slice() }
    };
  }

  function loadState() {
    let text;
    try {
      text = fs.readFileSync(stateFile, "utf8");
    } catch (err) {
      if (err && err.code === "ENOENT") return { chats: {} };
      return { chats: {}, unreadable: true };
    }
    try {
      const obj = JSON.parse(text);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { chats: {}, unreadable: true };
      if (!obj.chats || typeof obj.chats !== "object" || Array.isArray(obj.chats)) return { chats: {} };
      return { chats: obj.chats };
    } catch (err) {
      return { chats: {}, unreadable: true };
    }
  }

  function saveState(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = path.join(dataDir, ".inbox-state-" + process.pid + ".tmp");
    fs.writeFileSync(tmp, JSON.stringify({ chats: state.chats }));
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

function labelCatalog(state) {
  const extra = [];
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
  chat.mode = chat.mode === "bot" ? "bot" : "human";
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
  state.chats[phone] = chat;
  return chat;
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

function buildChats(lines, replyLines, state, staff) {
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
    const visible = msgs.map((item) => {
      const out = {
        from: item.from || "customer",
        text: item.text,
        type: item.type,
        t: item.t
      };
      if (item.link) out.link = true;
      if (item.staffId) out.staffId = item.staffId;
      if (item.staffName) out.staffName = item.staffName;
      return out;
    });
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
      type: "text",
      t: reply.t,
      link: reply.link,
      from: "agent"
    };
    if (reply.staffId) item.staffId = reply.staffId;
    if (reply.staffName) item.staffName = reply.staffName;
    items.push(item);
  }
  return items;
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
  if (/^(owner|staff[1-4])$/.test(staffId)) result.staffId = staffId;
  if (staffName) result.staffName = staffName;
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
  chat.mode = record.mode === "bot" ? "bot" : "human";
  chat.assignee = assignee;
  chat.assigneeName = found ? found.name : "";
  chat.labels = labels;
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
  const text = clip(messageText(obj), 2000) || "Message";
  return { phone, text, type: safeType(obj.type), t: messageTime(obj, receivedAt) };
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
    const filename = clip(doc && doc.filename, 80);
    return filename ? "Document: " + filename : "Document";
  }
  if (type === "sticker") return "Sticker";
  if (type === "location") {
    const loc = asObject(msg.location);
    const bits = [clip(loc && loc.name, 80), clip(loc && loc.address, 160)].filter(Boolean);
    return bits.length ? "Location: " + bits.join(", ") : "Location";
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
  if (!Array.isArray(list)) return "Contact card";
  for (const item of list) {
    const name = asObject(item) && asObject(item.name);
    const label = clip(name && (name.formatted_name || name.first_name), 80);
    if (label) return "Contact card: " + label;
  }
  return "Contact card";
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

if (require.main === module) {
  const host = process.env.HOST || "0.0.0.0";
  const server = createServer();
  server.listen(port, host, () => console.log("Grafton inbox on http://" + host + ":" + port));
}

module.exports = { createServer };
