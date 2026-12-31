const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { createServer } = require("../server");
const bot = require("../bot");
const GULF_CARD_LINE = require("./fixtures/gulf-card-line.json");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function session(port, user, password) {
  const res = await req(port, "POST", "/api/login", JSON.stringify({ username: user, password: password }), {
    "Content-Type": "application/json"
  });
  if (res.status !== 200) return {};
  const setCookie = res.headers["set-cookie"];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie || "");
  const pair = raw.split(";")[0];
  if (!pair.startsWith("grafton_session=")) return {};
  return { Cookie: pair };
}

function req(port, method, urlPath, body, extraHeaders) {
  return new Promise((resolve, reject) => {
    const headers = Object.assign({}, extraHeaders);
    if (body != null) headers["Content-Length"] = Buffer.byteLength(body);
    const r = http.request({ hostname: "127.0.0.1", port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    });
    r.on("error", reject);
    if (body != null) r.write(body);
    r.end();
  });
}

async function withServer(opts, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-"));
  const server = createServer(Object.assign({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: "",
    accessToken: "",
    allowGraphNetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false
  }, opts));
  const port = await listen(server);
  try {
    await fn(port, dir);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function pngInfo(buf) {
  assert.equal(buf.subarray(1, 4).toString("ascii"), "PNG");
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25] };
}

test("privacy and data deletion pages are public html", async () => {
  await withServer({}, async (port) => {
    for (const page of ["/privacy", "/privacy/", "/data-deletion", "/data-deletion/"]) {
      const res = await req(port, "GET", page);
      assert.equal(res.status, 200, page);
      assert.match(res.headers["content-type"], /text\/html/);
      const html = res.body.toString("utf8");
      assert.match(html, /\+974 3348 9933/);
      assert.match(html, /WhatsApp/i);
      assert.doesNotMatch(html, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      assert.doesNotMatch(html, /GDPR|CCPA|registration number|within \d+ days/i);
    }
    const privacy = (await req(port, "GET", "/privacy")).body.toString("utf8");
    const deletion = (await req(port, "GET", "/data-deletion")).body.toString("utf8");
    assert.match(privacy, /data deletion/i);
    assert.match(privacy, /href="\/data-deletion"/);
    assert.match(deletion, /How to request deletion/);
    assert.match(deletion, /href="\/privacy"/);
    assert.match(deletion, /does not have a contact email/);
    assert.match(privacy, /password/i);
    assert.doesNotMatch(privacy, /no login/i);
  });
});

test("app icon is a square PNG between 512 and 1024 pixels", async () => {
  await withServer({}, async (port) => {
    const res = await req(port, "GET", "/icon.png");
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "image/png");
    const info = pngInfo(res.body);
    assert.equal(info.width, info.height);
    assert.ok(info.width >= 512 && info.width <= 1024);
    assert.equal(info.colorType, 2);
    assert.ok(res.body.length < 5 * 1024 * 1024);
  });
});

test("webhook verification echoes the challenge only when the token matches", async () => {
  await withServer({ verifyToken: "expected-token" }, async (port) => {
    const ok = await req(port, "GET", "/webhook?hub.mode=subscribe&hub.verify_token=expected-token&hub.challenge=884422");
    assert.equal(ok.status, 200);
    assert.equal(ok.body.toString("utf8"), "884422");

    const wrong = await req(port, "GET", "/webhook?hub.mode=subscribe&hub.verify_token=other&hub.challenge=884422");
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.toString("utf8"), "Verification failed");

    const mode = await req(port, "GET", "/webhook?hub.mode=unsubscribe&hub.verify_token=expected-token&hub.challenge=884422");
    assert.equal(mode.status, 403);

    const missing = await req(port, "GET", "/webhook?hub.mode=subscribe&hub.challenge=884422");
    assert.equal(missing.status, 403);
  });
});

test("missing verify token returns 403 and does not crash", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-miss-"));
  const tokenFile = path.join(dir, "no-such-token");
  const script = path.join(dir, "run.js");
  fs.writeFileSync(script, `
    const fs = require("fs");
    const { createServer } = require(${JSON.stringify(path.join(__dirname, "../server"))});
    const tokenFile = ${JSON.stringify(tokenFile)};
    const server = createServer({
      dataDir: ${JSON.stringify(path.join(dir, "data"))},
      tokenFile
    });
    server.listen(0, "127.0.0.1", async () => {
      const base = "http://127.0.0.1:" + server.address().port;
      const denied = await fetch(base + "/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=111");
      const deniedBody = await denied.text();
      const privacy = await fetch(base + "/privacy");
      const inbox = await fetch(base + "/", { redirect: "manual" });
      const messages = await fetch(base + "/api/messages");
      const icon = await fetch(base + "/icon.png");
      fs.writeFileSync(tokenFile, "file-token\\n");
      const ok = await fetch(base + "/webhook?hub.mode=subscribe&hub.verify_token=file-token&hub.challenge=884422");
      const okBody = await ok.text();
      const bad = await fetch(base + "/webhook?hub.mode=subscribe&hub.verify_token=other&hub.challenge=999");
      const deletion = await fetch(base + "/data-deletion");
      console.log(JSON.stringify({
        denied: denied.status,
        deniedBody,
        privacy: privacy.status,
        inbox: inbox.status,
        inboxLocation: inbox.headers.get("location"),
        messages: messages.status,
        icon: icon.status,
        ok: ok.status,
        okBody,
        bad: bad.status,
        deletion: deletion.status
      }));
      server.close();
    });
  `);
  const env = Object.assign({}, process.env);
  delete env.WEBHOOK_VERIFY_TOKEN;
  delete env.INBOX_PASSWORD;
  delete env.WHATSAPP_ACCESS_TOKEN;
  const r = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.denied, 403);
  assert.equal(out.deniedBody, "Verification failed");
  assert.equal(out.privacy, 200);
  assert.equal(out.inbox, 302);
  assert.equal(out.inboxLocation, "/login");
  assert.equal(out.messages, 401);
  assert.equal(out.icon, 200);
  assert.equal(out.ok, 200);
  assert.equal(out.okBody, "884422");
  assert.equal(out.bad, 403);
  assert.equal(out.deletion, 200);
});

test("inbox shows received WhatsApp messages and hides webhook internals", async () => {
  await withServer({ verifyToken: "expected-token", inboxPassword: "test-only-inbox-password" }, async (port, dir) => {
    const textPayload = {
      object: "whatsapp_business_account",
      entry: [{
        changes: [{
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "97433489933", phone_number_id: "PHONE_NUMBER_ID_999" },
            contacts: [{ profile: { name: "Noura <script>" }, wa_id: "97455551212" }],
            messages: [{
              from: "97455551212",
              id: "wamid.ONE",
              timestamp: "1710000000",
              type: "text",
              text: { body: "Do you have red roses?\n<script>alert(1)</script>" }
            }]
          }
        }]
      }]
    };
    const imagePayload = {
      object: "whatsapp_business_account",
      entry: [{
        changes: [{
          value: {
            contacts: [{ profile: { name: "Noura <script>" }, wa_id: "97455551212" }],
            messages: [{
              from: "97455551212",
              id: "wamid.TWO",
              timestamp: "1710000060",
              type: "image",
              image: { id: "MEDIA_ID_SECRET", caption: "Bouquet photo", mime_type: "image/jpeg" }
            }]
          }
        }]
      }]
    };
    const locationPayload = {
      object: "whatsapp_business_account",
      entry: [{
        changes: [{
          value: {
            messages: [{
              from: "97455551212",
              id: "wamid.THREE",
              timestamp: "1710000120",
              type: "location",
              location: { latitude: 12.345678, longitude: 98.765432, name: "West Bay" }
            }]
          }
        }]
      }]
    };
    const duplicate = JSON.parse(JSON.stringify(textPayload));
    const statusOnly = {
      object: "whatsapp_business_account",
      entry: [{
        changes: [{
          value: {
            statuses: [{ id: "wamid.ONE", status: "delivered", recipient_id: "97455551212", timestamp: "1710000200" }]
          }
        }]
      }]
    };

    for (const payload of [textPayload, imagePayload, locationPayload, duplicate, statusOnly, "not-json"]) {
      const body = typeof payload === "string" ? payload : JSON.stringify(payload);
      const res = await req(port, "POST", "/webhook", body);
      assert.equal(res.status, 200);
      assert.equal(res.body.toString("utf8"), "EVENT_RECEIVED");
    }

    const hidden = await req(port, "GET", "/api/messages");
    assert.equal(hidden.status, 401);
    assert.equal(hidden.body.toString("utf8").includes("red roses"), false);
    assert.equal(hidden.body.toString("utf8").includes("test-only-inbox-password"), false);

    const listed = await req(port, "GET", "/api/messages", null, await session(port, "inbox", "test-only-inbox-password"));
    assert.equal(listed.status, 200);
    assert.match(listed.headers["content-type"], /application\/json/);
    const data = JSON.parse(listed.body.toString("utf8"));
    assert.equal(data.chats.length, 1);
    const chat = data.chats[0];
    assert.equal(chat.id, "wa:97455551212");
    assert.equal(chat.name, "Noura <script>");
    assert.equal(chat.phone, "+974 5555 1212");
    assert.equal(chat.source, "whatsapp");
    assert.deepEqual(chat.messages.map((m) => m.text), [
      "Do you have red roses?\n<script>alert(1)</script>",
      "Image: Bouquet photo",
      "Location: West Bay · 12.345678, 98.765432"
    ]);
    const shared = chat.messages.find((m) => m.type === "location");
    assert.equal(shared.location.name, "West Bay");
    assert.equal(shared.location.latitude, 12.345678);
    assert.equal(shared.location.longitude, 98.765432);
    assert.equal(shared.location.mapsUrl, "https://www.google.com/maps?q=12.345678,98.765432");
    const raw = listed.body.toString("utf8");
    assert.equal(raw.includes("PHONE_NUMBER_ID_999"), false);
    assert.equal(raw.includes("MEDIA_ID_SECRET"), false);
    assert.equal(raw.includes("wamid."), false);
    assert.equal(raw.includes("expected-token"), false);

    const events = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8");
    assert.match(events, /wamid\.ONE/);
    const leaked = await req(port, "GET", "/webhook-data/events.jsonl");
    assert.equal(leaked.status, 404);
    const escaped = await req(port, "GET", "/..%2fwebhook-data/events.jsonl");
    assert.notEqual(escaped.status, 200);
  });
});

test("oversized webhook body is rejected and the server stays up", async () => {
  await withServer({}, async (port) => {
    const big = await req(port, "POST", "/webhook", "x".repeat(1024 * 1024 + 20));
    assert.equal(big.status, 413);
    const page = await req(port, "GET", "/privacy");
    assert.equal(page.status, 200);
    const empty = await req(port, "GET", "/api/messages");
    assert.equal(empty.status, 401);
    assert.equal(empty.body.toString("utf8"), "Authentication required");
  });
});

test("stored messages require the inbox password and public pages do not", async () => {
  const secretText = "Private customer note";
  await withServer({ inboxPassword: "   " }, async (port) => {
    const posted = await req(port, "POST", "/webhook", JSON.stringify({
      messages: [{ from: "97455550999", id: "wamid.SECRET", timestamp: "1710000000", type: "text", text: { body: secretText } }]
    }));
    assert.equal(posted.status, 200);
    assert.equal(posted.body.toString("utf8"), "EVENT_RECEIVED");

    for (const page of ["/", "/index.html"]) {
      const res = await req(port, "GET", page);
      assert.equal(res.status, 302, page);
      assert.equal(res.headers.location, "/login");
      assert.equal(res.body.toString("utf8").includes(secretText), false);
    }
    for (const page of ["/api/messages", "/api/messages/"]) {
      const res = await req(port, "GET", page);
      assert.equal(res.status, 401, page);
      assert.equal(res.body.toString("utf8"), "Authentication required");
      assert.equal(res.headers["www-authenticate"], undefined);
      assert.equal(res.body.toString("utf8").includes(secretText), false);
    }
    const head = await req(port, "HEAD", "/api/messages");
    assert.equal(head.status, 401);
    assert.equal(head.body.length, 0);
    const queried = await req(port, "GET", "/api/messages?password=test-only-inbox-password");
    assert.equal(queried.status, 401);

    for (const page of ["/privacy", "/data-deletion", "/icon.png", "/style.css"]) {
      const res = await req(port, "GET", page);
      assert.equal(res.status, 200, page);
    }
  });

  await withServer({ verifyToken: "expected-token", inboxPassword: "test-only-inbox-password" }, async (port) => {
    assert.equal((await req(port, "GET", "/privacy")).status, 200);
    assert.equal((await req(port, "GET", "/data-deletion")).status, 200);
    assert.equal((await req(port, "GET", "/icon.png")).status, 200);
    const challenge = await req(port, "GET", "/webhook?hub.mode=subscribe&hub.verify_token=expected-token&hub.challenge=884422");
    assert.equal(challenge.status, 200);
    assert.equal(challenge.body.toString("utf8"), "884422");

    const posted = await req(port, "POST", "/webhook", JSON.stringify({
      messages: [{ from: "97455550111", id: "m1", timestamp: "1710000001", type: "text", text: { body: "Locked rose order" } }]
    }));
    assert.equal(posted.status, 200);

    const wrong = await req(port, "GET", "/api/messages", null, await session(port, "inbox", "wrong-password"));
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.toString("utf8").includes("Locked rose order"), false);
    assert.equal(wrong.body.toString("utf8").includes("test-only-inbox-password"), false);

    const page = await req(port, "GET", "/", null, await session(port, "staff", "test-only-inbox-password"));
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /text\/html/);
    assert.match(page.body.toString("utf8"), /Grafton Flowers/);
    assert.match(page.body.toString("utf8"), /Team inbox/);
    assert.doesNotMatch(page.body.toString("utf8"), /Sample chats are placeholders/);
    assert.doesNotMatch(page.body.toString("utf8"), /sample-banner/);
    assert.doesNotMatch(page.body.toString("utf8"), /no login/i);

    const listed = await req(port, "GET", "/api/messages", null, await session(port, "someone", "test-only-inbox-password"));
    assert.equal(listed.status, 200);
    assert.match(listed.body.toString("utf8"), /Locked rose order/);
  });
});

test("INBOX_PASSWORD from the environment unlocks only the inbox", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-pass-"));
  const script = path.join(dir, "run.js");
  fs.writeFileSync(script, `
    const { createServer } = require(${JSON.stringify(path.join(__dirname, "../server"))});
    const server = createServer({
      dataDir: ${JSON.stringify(path.join(dir, "data"))},
      tokenFile: ${JSON.stringify(path.join(dir, "no-token"))}
    });
    server.listen(0, "127.0.0.1", async () => {
      const base = "http://127.0.0.1:" + server.address().port;
      async function signIn(username, password) {
        const res = await fetch(base + "/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password }),
          redirect: "manual"
        });
        const setCookie = res.headers.get("set-cookie") || "";
        return { status: res.status, headers: { Cookie: setCookie.split(";")[0] } };
      }
      const denied = await fetch(base + "/api/messages");
      const wrong = await signIn("any", "wrong-password");
      const signed = await signIn("any", "test-only-inbox-password");
      const ok = await fetch(base + "/api/messages", { headers: signed.headers });
      const privacy = await fetch(base + "/privacy");
      const icon = await fetch(base + "/icon.png");
      const webhook = await fetch(base + "/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1");
      console.log(JSON.stringify({
        denied: denied.status,
        wrong: wrong.status,
        ok: ok.status,
        okType: ok.headers.get("content-type"),
        privacy: privacy.status,
        icon: icon.status,
        webhook: webhook.status
      }));
      server.close();
    });
  `);
  const env = Object.assign({}, process.env);
  delete env.WEBHOOK_VERIFY_TOKEN;
  delete env.WHATSAPP_ACCESS_TOKEN;
  env.INBOX_PASSWORD = "test-only-inbox-password";
  const r = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.denied, 401);
  assert.equal(out.wrong, 401);
  assert.equal(out.ok, 200);
  assert.match(out.okType, /application\/json/);
  assert.equal(out.privacy, 200);
  assert.equal(out.icon, 200);
  assert.equal(out.webhook, 403);
});

const INBOX_PASSWORD = "test-only-inbox-password";
const GRAPH_URL = "https://graph.facebook.com/v27.0/1441636122374099/messages";

function waPayload(phone, id, text) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        field: "messages",
        value: {
          contacts: [{ profile: { name: "Noura" }, wa_id: phone }],
          messages: [{ from: phone, id, timestamp: "1710000000", type: "text", text: { body: text } }]
        }
      }]
    }]
  });
}

function acceptedGraph(id) {
  return {
    status: 200,
    body: {
      messaging_product: "whatsapp",
      contacts: [{ input: "+97455551212", wa_id: "97455551212" }],
      messages: [{ id }]
    }
  };
}

async function seedInbound(port, phone, id, text) {
  const posted = await req(port, "POST", "/webhook", waPayload(phone, id, text));
  assert.equal(posted.status, 200);
  assert.equal(posted.body.toString("utf8"), "EVENT_RECEIVED");
}

test("real WhatsApp chats can send a reply through the Cloud API url", async () => {
  const seen = [];
  await withServer({
    verifyToken: "expected-token",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "Bearer unit-test-token",
    whatsappRequest: (info) => {
      seen.push(info);
      return acceptedGraph("wamid.TEST");
    }
  }, async (port, dir) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Do you have red roses?");
    await seedInbound(port, "97455551313", "wamid.OTHER", "A different chat");
    const eventsBefore = fs.readFileSync(path.join(dir, "events.jsonl"));
    const auth = await session(port, "staff", INBOX_PASSWORD);

    const hidden = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "OUTBOUND-REPLY-MARKER"
    }));
    assert.equal(hidden.status, 401);
    assert.equal(hidden.body.toString("utf8"), "Authentication required");
    assert.equal(seen.length, 0);

    const wrong = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "OUTBOUND-REPLY-MARKER"
    }), await session(port, "staff", "wrong-password"));
    assert.equal(wrong.status, 401);
    assert.equal(seen.length, 0);

    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "Hello\u0000 — the roses are ready."
    }), auth);
    assert.equal(sent.status, 200);
    assert.deepEqual(JSON.parse(sent.body.toString("utf8")), { ok: true });
    assert.equal(sent.body.toString("utf8").includes("unit-test-token"), false);
    assert.equal(sent.body.toString("utf8").includes("wamid.TEST"), false);

    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, GRAPH_URL);
    assert.equal(seen[0].token, "unit-test-token");
    assert.equal(seen[0].payload.messaging_product, "whatsapp");
    assert.equal(seen[0].payload.recipient_type, "individual");
    assert.equal(seen[0].payload.to, "+97455551212");
    assert.equal(seen[0].payload.type, "text");
    assert.deepEqual(seen[0].payload.text, { preview_url: false, body: "Hello — the roses are ready." });
    assert.equal(JSON.stringify(seen[0]).includes("66635344"), false);

    assert.deepEqual(fs.readFileSync(path.join(dir, "events.jsonl")), eventsBefore);
    const replies = fs.readFileSync(path.join(dir, "replies.jsonl"), "utf8");
    assert.match(replies, /Hello — the roses are ready\./);
    assert.equal(replies.includes("unit-test-token"), false);
    assert.equal(replies.includes("wamid.TEST"), false);
    assert.equal(replies.includes("1441636122374099"), false);

    const again = await req(port, "POST", "/webhook", JSON.stringify({
      messages: [{ from: "97455551212", id: "wamid.NEXT", timestamp: "1900000000", type: "text", text: { body: "Thank you" } }]
    }));
    assert.equal(again.status, 200);
    assert.equal(again.body.toString("utf8"), "EVENT_RECEIVED");

    const listed = await req(port, "GET", "/api/messages", null, auth);
    assert.equal(listed.status, 200);
    const data = JSON.parse(listed.body.toString("utf8"));
    assert.equal(data.sendingConfigured, true);
    const chat = data.chats.find((item) => item.id === "wa:97455551212");
    const other = data.chats.find((item) => item.id === "wa:97455551313");
    assert.deepEqual(chat.messages.map((m) => m.text), [
      "Do you have red roses?",
      "Hello — the roses are ready.",
      "Thank you"
    ]);
    assert.deepEqual(chat.messages.map((m) => m.from), ["customer", "agent", "customer"]);
    assert.equal(chat.messages[1].link, undefined);
    assert.equal(other.messages.length, 1);
    assert.equal(other.messages[0].from, "customer");
    const raw = listed.body.toString("utf8");
    assert.equal(raw.includes("unit-test-token"), false);
    assert.equal(raw.includes("wamid."), false);
    assert.equal(raw.includes("1441636122374099"), false);

    const leaked = await req(port, "GET", "/webhook-data/replies.jsonl");
    assert.equal(leaked.status, 404);
    const method = await req(port, "GET", "/api/reply", null, auth);
    assert.equal(method.status, 405);
    const open = await req(port, "GET", "/api/reply");
    assert.equal(open.status, 401);
    const challenge = await req(port, "GET", "/webhook?hub.mode=subscribe&hub.verify_token=expected-token&hub.challenge=884422");
    assert.equal(challenge.status, 200);
    assert.equal(challenge.body.toString("utf8"), "884422");
  });
});

test("a manual payment link is sent as a WhatsApp text message", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    whatsappRequest: (info) => {
      seen.push(info);
      return acceptedGraph("wamid.PAY");
    }
  }, async (port, dir) => {
    await seedInbound(port, "97455551212", "wamid.IN", "How do I pay?");
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const link = "https://pay.example.com/order/sample-1";
    const bad = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "javascript:alert(1)",
      link: true
    }), auth);
    assert.equal(bad.status, 400);
    assert.deepEqual(JSON.parse(bad.body.toString("utf8")), { error: "invalid_link" });
    assert.equal(seen.length, 0);

    const spaced = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: link + " extra",
      link: true
    }), auth);
    assert.equal(spaced.status, 400);
    assert.equal(seen.length, 0);

    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: link,
      link: true
    }), auth);
    assert.equal(sent.status, 200);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, GRAPH_URL);
    assert.deepEqual(seen[0].payload.text, { preview_url: true, body: link });
    assert.equal(seen[0].payload.type, "text");
    assert.equal(seen[0].payload.to, "+97455551212");

    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const messages = listed.chats[0].messages;
    assert.equal(messages[1].from, "agent");
    assert.equal(messages[1].text, link);
    assert.equal(messages[1].link, true);
    assert.equal(messages[0].link, undefined);
    const stored = fs.readFileSync(path.join(dir, "replies.jsonl"), "utf8");
    assert.equal(stored.includes("unit-test-token"), false);
    assert.match(stored, /"link":true/);
  });
});

test("send failures stay off the webhook log and do not call Graph when sending is not configured", async () => {
  let calls = 0;
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "   ",
    whatsappRequest: () => {
      calls += 1;
      return acceptedGraph("wamid.NO");
    }
  }, async (port) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Hello");
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "This must not be sent"
    }), auth);
    assert.equal(sent.status, 503);
    assert.deepEqual(JSON.parse(sent.body.toString("utf8")), { error: "sending_not_configured" });
    assert.equal(calls, 0);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(listed.sendingConfigured, false);
    assert.deepEqual(listed.chats[0].messages.map((m) => m.text), ["Hello"]);
    const webhook = await req(port, "POST", "/webhook", waPayload("97455551212", "wamid.NEXT", "Still arriving"));
    assert.equal(webhook.status, 200);
    assert.equal(webhook.body.toString("utf8"), "EVENT_RECEIVED");
    const privacy = await req(port, "GET", "/privacy");
    assert.equal(privacy.status, 200);
  });

  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    whatsappRequest: (info) => {
      seen.push(info);
      if (info.payload.text.body === "upstream") {
        return { status: 400, body: { error: { message: "unit-test-token window", code: 131047 } } };
      }
      if (info.payload.text.body === "explode") throw new Error("unit-test-token down");
      return { status: 200, body: { ok: true } };
    }
  }, async (port, dir) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Hello");
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const eventsBefore = fs.readFileSync(path.join(dir, "events.jsonl"));
    const cases = [
      [{ id: "wa:97455559999", text: "Nope" }, 404],
      [{ id: "97455551212", text: "Nope" }, 400],
      [{ text: "Nope" }, 400],
      [{ id: "wa:97455551212", text: "   " }, 400],
      [{ id: "wa:97455551212", text: "x".repeat(4097) }, 400],
      [{ id: "wa:97455551212", text: "upstream" }, 502],
      [{ id: "wa:97455551212", text: "explode" }, 502],
      [{ id: "wa:97455551212", text: "unaccepted" }, 502]
    ];
    for (const [body, status] of cases) {
      const res = await req(port, "POST", "/api/reply", JSON.stringify(body), auth);
      assert.equal(res.status, status, JSON.stringify(body));
      assert.equal(res.body.toString("utf8").includes("unit-test-token"), false);
    }
    assert.equal(fs.existsSync(path.join(dir, "replies.jsonl")), false);
    assert.deepEqual(fs.readFileSync(path.join(dir, "events.jsonl")), eventsBefore);
    assert.deepEqual(seen.map((info) => info.payload.text.body), ["upstream", "explode", "unaccepted"]);
    const big = await req(port, "POST", "/api/reply", "x".repeat(64 * 1024 + 20), auth);
    assert.equal(big.status, 413);
    const page = await req(port, "GET", "/privacy");
    assert.equal(page.status, 200);
    const badJson = await req(port, "POST", "/api/reply", "{", auth);
    assert.equal(badJson.status, 400);
    assert.equal(fs.existsSync(path.join(dir, "replies.jsonl")), false);
  });
});

test("the inbox page shows a WhatsApp reply composer and the unconfigured message", async () => {
  await withServer({}, async (port) => {
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    assert.match(js, /Sending is not configured\./);
    assert.match(js, /\/api\/reply/);
    assert.match(js, /Send manual payment link/);
    assert.match(js, /Send payment link/);
    assert.match(js, /Qatari Arabic/);
    assert.match(js, /This reply will be translated to Qatari Arabic on Send/);
    assert.match(js, /Translation unavailable, retrying/);
    assert.match(js, /source === "whatsapp"/);
    assert.doesNotMatch(js, /does not send a reply/);
    assert.doesNotMatch(js, /6663 5344|66635344/);
    const page = await req(port, "GET", "/");
    assert.equal(page.status, 302);
    assert.equal(page.headers.location, "/login");
  });
  await withServer({ inboxPassword: INBOX_PASSWORD }, async (port) => {
    const page = await req(port, "GET", "/", null, await session(port, "inbox", INBOX_PASSWORD));
    assert.equal(page.status, 200);
    assert.match(page.body.toString("utf8"), /Grafton Flowers/);
    assert.match(page.body.toString("utf8"), /Team inbox/);
    assert.doesNotMatch(page.body.toString("utf8"), /Sample chats are placeholders/);
    assert.doesNotMatch(page.body.toString("utf8"), /sample-banner/);
  });
});

test("the inbox composer keeps attach, language, and payment controls beside Send", async () => {
  await withServer({ inboxPassword: INBOX_PASSWORD }, async (port) => {
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(js, /id="attachMenuBtn"/);
    assert.match(js, /id="attachMenu"/);
    assert.match(js, /Attach photo/);
    assert.match(js, /Attach PDF/);
    assert.match(js, /Attach video/);
    assert.match(js, /JPEG, PNG, or WebP up to 5 MB/);
    assert.match(js, /PDF up to 100 MB/);
    assert.match(js, /MP4 or 3GP up to 16 MB/);
    assert.match(js, /id="payToggle"/);
    assert.match(js, /id="payBox"/);
    assert.match(js, /Send manual payment link/);
    assert.match(js, /Send payment link/);
    assert.match(js, /composer-bar/);
    assert.match(js, /rows="4"/);
    assert.match(js, /t-tools/);
    assert.match(js, /t-head-main/);
    assert.match(js, /modeControls\(human\) \+ '<\/div><div class="t-tools">' \+ metaHtml\(c\)/);
    assert.match(js, /Assigned to/);
    assert.match(js, /Add label/);
    assert.match(js, /Reply language/);
    assert.doesNotMatch(js, /class="attach-row"/);
    assert.match(css, /\.composer textarea\{resize:none;min-height:96px;height:104px/);
    assert.match(css, /\.attach-menu\[hidden\]\{display:none\}/);
    assert.match(css, /\.pay-box\[hidden\]\{display:none\}/);
    assert.match(css, /\.t-tools\{/);
    assert.match(css, /\.composer-bar\{/);
  });
});

test("the inbox has no sample placeholder banner and uses a green Grafton theme", async () => {
  await withServer({ inboxPassword: INBOX_PASSWORD }, async (port) => {
    const page = (await req(port, "GET", "/", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8");
    const login = (await req(port, "GET", "/login")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.doesNotMatch(page, /Sample chats are placeholders/);
    assert.doesNotMatch(page, /sample-banner/);
    assert.match(page, /class="app"/);
    assert.match(page, /Grafton Flowers/);
    assert.match(login, /class="login-page"/);
    assert.match(login, /Grafton Flowers/);
    assert.doesNotMatch(css, /\.sample-banner/);
    assert.doesNotMatch(css, /#7a1f3d/);
    assert.match(css, /\.side-head\{[^}]*background:#166534/);
    assert.match(css, /\.filter-group button\.active\{background:#166534/);
    assert.match(css, /\.chat-item\.selected\{background:#d8f0e1;border-left-color:#166534\}/);
    assert.match(css, /button\.primary\{background:#166534/);
    assert.match(css, /\.login-card h1\{[^}]*color:#166534/);
    assert.match(css, /\.composer textarea\{resize:none;min-height:96px;height:104px/);
  });
});

test("the HTTP client posts a text message to a local stand-in for the Cloud API", async () => {
  const calls = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      calls.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8")
      });
      const json = Buffer.from(JSON.stringify({
        messaging_product: "whatsapp",
        messages: [{ id: "wamid.LOCAL" }]
      }));
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": json.length });
      res.end(json);
    });
  });
  const mockPort = await listen(mock);
  try {
    const graphMessagesUrl = "http://127.0.0.1:" + mockPort + "/v27.0/1441636122374099/messages";
    assert.match(graphMessagesUrl, /^http:\/\/127\.0\.0\.1:\d+\//);
    await withServer({
      inboxPassword: INBOX_PASSWORD,
      accessToken: "unit-test-token",
      allowGraphNetwork: true,
      graphMessagesUrl
    }, async (port, dir) => {
      await seedInbound(port, "97455551212", "wamid.IN", "Need a bouquet");
      const eventsBefore = fs.readFileSync(path.join(dir, "events.jsonl"));
      const sent = await req(port, "POST", "/api/reply", JSON.stringify({
        id: "wa:97455551212",
        text: "Your bouquet is ready."
      }), await session(port, "inbox", INBOX_PASSWORD));
      assert.equal(sent.status, 200);
      assert.deepEqual(JSON.parse(sent.body.toString("utf8")), { ok: true });
      assert.deepEqual(fs.readFileSync(path.join(dir, "events.jsonl")), eventsBefore);
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
      assert.equal(listed.chats[0].messages[1].from, "agent");
      assert.equal(listed.chats[0].messages[1].text, "Your bouquet is ready.");
    });
  } finally {
    await close(mock);
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "/v27.0/1441636122374099/messages");
  assert.equal(calls[0].authorization, "Bearer unit-test-token");
  assert.deepEqual(JSON.parse(calls[0].body), {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "+97455551212",
    type: "text",
    text: { preview_url: false, body: "Your bouquet is ready." }
  });
  assert.equal(calls[0].body.includes("unit-test-token"), false);
});

test("WHATSAPP_ACCESS_TOKEN from the environment is sent only to the local stand-in", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-send-"));
  const script = path.join(dir, "run.js");
  fs.writeFileSync(script, `
    const http = require("http");
    const fs = require("fs");
    const path = require("path");
    const { createServer } = require(${JSON.stringify(path.join(__dirname, "../server"))});
    const dataDir = ${JSON.stringify(path.join(dir, "data"))};
    const calls = [];
    const mock = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        calls.push({
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization || "",
          body: Buffer.concat(chunks).toString("utf8")
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.ENV" }] }));
      });
    });
    mock.listen(0, "127.0.0.1", () => {
      const graphUrl = "http://127.0.0.1:" + mock.address().port + "/v27.0/1441636122374099/messages";
      if (!graphUrl.startsWith("http://127.0.0.1:")) throw new Error("refusing non-local graph url");
      const server = createServer({
        dataDir,
        tokenFile: ${JSON.stringify(path.join(dir, "no-token"))},
        verifyToken: "expected-token",
        allowGraphNetwork: true,
        graphMessagesUrl: graphUrl
      });
      server.listen(0, "127.0.0.1", async () => {
        const base = "http://127.0.0.1:" + server.address().port;
        const signed = await fetch(base + "/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "any", password: "test-only-inbox-password" })
        });
        const auth = { Cookie: (signed.headers.get("set-cookie") || "").split(";")[0] };
        const inbound = await fetch(base + "/webhook", {
          method: "POST",
          body: JSON.stringify({ messages: [{ from: "97455551212", id: "m-env", timestamp: "1710000000", type: "text", text: { body: "Need roses" } }] })
        });
        const eventsBefore = fs.readFileSync(path.join(dataDir, "events.jsonl"), "utf8");
        const sent = await fetch(base + "/api/reply", {
          method: "POST",
          headers: Object.assign({ "Content-Type": "application/json" }, auth),
          body: JSON.stringify({ id: "wa:97455551212", text: "Env token reply" })
        });
        const sentBody = await sent.text();
        const listed = await fetch(base + "/api/messages", { headers: auth });
        const listedBody = await listed.text();
        const eventsAfter = fs.readFileSync(path.join(dataDir, "events.jsonl"), "utf8");
        const replies = fs.readFileSync(path.join(dataDir, "replies.jsonl"), "utf8");
        const webhook = await fetch(base + "/webhook", {
          method: "POST",
          body: JSON.stringify({ messages: [{ from: "97455551212", id: "m-env-2", timestamp: "1710000002", type: "text", text: { body: "Still there" } }] })
        });
        const textCalls = calls.filter((item) => {
          try { return JSON.parse(item.body).type === "text"; } catch (err) { return false; }
        });
        const call = textCalls[0] || {};
        console.log(JSON.stringify({
          inbound: inbound.status,
          sent: sent.status,
          sentBody,
          hasReply: listedBody.includes("Env token reply"),
          sending: JSON.parse(listedBody).sendingConfigured,
          from: JSON.parse(listedBody).chats[0].messages.map((m) => m.from),
          eventsSame: eventsBefore === eventsAfter,
          repliesHasText: replies.includes("Env token reply"),
          repliesHasToken: replies.includes("env-test-token-not-real"),
          listedHasToken: listedBody.includes("env-test-token-not-real"),
          calls: textCalls.length,
          callMethod: call.method || "",
          callUrl: call.url || "",
          callAuth: call.authorization || "",
          callBody: call.body ? JSON.parse(call.body) : null,
          webhook: webhook.status,
          webhookBody: await webhook.text()
        }));
        server.close();
        mock.close();
      });
    });
  `);
  const env = Object.assign({}, process.env);
  delete env.WEBHOOK_VERIFY_TOKEN;
  env.INBOX_PASSWORD = "test-only-inbox-password";
  env.WHATSAPP_ACCESS_TOKEN = "env-test-token-not-real";
  const r = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.inbound, 200);
  assert.equal(out.sent, 200);
  assert.equal(out.sentBody, '{"ok":true}');
  assert.equal(out.hasReply, true);
  assert.equal(out.sending, true);
  assert.deepEqual(out.from, ["customer", "agent"]);
  assert.equal(out.eventsSame, true);
  assert.equal(out.repliesHasText, true);
  assert.equal(out.repliesHasToken, false);
  assert.equal(out.listedHasToken, false);
  assert.equal(out.calls, 1);
  assert.equal(out.callMethod, "POST");
  assert.equal(out.callUrl, "/v27.0/1441636122374099/messages");
  assert.equal(out.callAuth, "Bearer env-test-token-not-real");
  assert.deepEqual(out.callBody, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: "+97455551212",
    type: "text",
    text: { preview_url: false, body: "Env token reply" }
  });
  assert.equal(out.webhook, 200);
  assert.equal(out.webhookBody, "EVENT_RECEIVED");
});

test("an unset WHATSAPP_ACCESS_TOKEN does not send and webhooks still arrive", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-nosend-"));
  const script = path.join(dir, "run.js");
  fs.writeFileSync(script, `
    const fs = require("fs");
    const path = require("path");
    const { createServer } = require(${JSON.stringify(path.join(__dirname, "../server"))});
    const dataDir = ${JSON.stringify(path.join(dir, "data"))};
    let calls = 0;
    const server = createServer({
      dataDir,
      tokenFile: ${JSON.stringify(path.join(dir, "no-token"))},
      verifyToken: "expected-token",
      allowGraphNetwork: false,
      whatsappRequest: () => {
        calls += 1;
        return { status: 200, body: { messages: [{ id: "wamid.NO" }] } };
      }
    });
    server.listen(0, "127.0.0.1", async () => {
      const base = "http://127.0.0.1:" + server.address().port;
      const signed = await fetch(base + "/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "any", password: "test-only-inbox-password" })
      });
      const auth = { Cookie: (signed.headers.get("set-cookie") || "").split(";")[0] };
      const inbound = await fetch(base + "/webhook", {
        method: "POST",
        body: JSON.stringify({ messages: [{ from: "97455551212", id: "m1", timestamp: "1710000000", type: "text", text: { body: "Hello" } }] })
      });
      const sent = await fetch(base + "/api/reply", {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, auth),
        body: JSON.stringify({ id: "wa:97455551212", text: "Should not send" })
      });
      const sentBody = await sent.text();
      const listed = await fetch(base + "/api/messages", { headers: auth });
      const listedBody = await listed.text();
      const privacy = await fetch(base + "/privacy");
      const later = await fetch(base + "/webhook", {
        method: "POST",
        body: JSON.stringify({ messages: [{ from: "97455551212", id: "m2", timestamp: "1710000003", type: "text", text: { body: "Another one" } }] })
      });
      console.log(JSON.stringify({
        inbound: inbound.status,
        sent: sent.status,
        sentBody,
        sending: JSON.parse(listedBody).sendingConfigured,
        texts: JSON.parse(listedBody).chats[0].messages.map((m) => m.text),
        calls,
        privacy: privacy.status,
        later: later.status,
        laterBody: await later.text(),
        replies: fs.existsSync(path.join(dataDir, "replies.jsonl"))
      }));
      server.close();
    });
  `);
  const env = Object.assign({}, process.env);
  delete env.WEBHOOK_VERIFY_TOKEN;
  delete env.INBOX_PASSWORD;
  delete env.WHATSAPP_ACCESS_TOKEN;
  env.INBOX_PASSWORD = "test-only-inbox-password";
  const r = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.inbound, 200);
  assert.equal(out.sent, 503);
  assert.equal(out.sentBody, '{"error":"sending_not_configured"}');
  assert.equal(out.sending, false);
  assert.deepEqual(out.texts, ["Hello"]);
  assert.equal(out.calls, 0);
  assert.equal(out.privacy, 200);
  assert.equal(out.later, 200);
  assert.equal(out.laterBody, "EVENT_RECEIVED");
  assert.equal(out.replies, false);
});

const STAFF_PASSWORDS = {
  staff1: "test-staff-1-secret",
  staff2: "test-staff-2-secret",
  staff3: "test-staff-3-secret",
  staff4: "test-staff-4-secret"
};

function staffOptions(names) {
  return [1, 2, 3, 4].map((n) => ({
    id: "staff" + n,
    user: "staff" + n,
    password: STAFF_PASSWORDS["staff" + n],
    name: names && names[n - 1] ? names[n - 1] : ""
  }));
}

test("staff sign-ins are separate and the owner password still opens the inbox", async () => {
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"])
  }, async (port) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Do you have tulips?");
    const closed = await req(port, "GET", "/api/messages");
    assert.equal(closed.status, 401);
    assert.equal(closed.body.toString("utf8").includes("tulips"), false);

    const wrong = await req(port, "GET", "/api/messages", null, await session(port, "staff2", "wrong-password"));
    assert.equal(wrong.status, 401);
    const swapped = await req(port, "GET", "/api/messages", null, await session(port, "staff2", STAFF_PASSWORDS.staff1));
    assert.equal(swapped.status, 401);
    const disabledUser = await req(port, "GET", "/api/messages", null, await session(port, "someone", STAFF_PASSWORDS.staff3));
    assert.equal(disabledUser.status, 401);

    for (const [user, name] of [["staff1", "Hana"], ["staff2", "Rami"], ["staff3", "Noor"], ["staff4", "Lina"]]) {
      const listed = await req(port, "GET", "/api/messages", null, await session(port, user, STAFF_PASSWORDS[user]));
      assert.equal(listed.status, 200, user);
      const data = JSON.parse(listed.body.toString("utf8"));
      assert.deepEqual(data.me, { id: user, name, role: "staff" });
      assert.equal(data.chats[0].messages[0].text, "Do you have tulips?");
      assert.equal(listed.body.toString("utf8").includes(STAFF_PASSWORDS[user]), false);
      assert.equal(listed.body.toString("utf8").includes(INBOX_PASSWORD), false);
    }

    const owner = await req(port, "GET", "/", null, await session(port, "owner-browser", INBOX_PASSWORD));
    assert.equal(owner.status, 200);
    const ownerApi = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "staff1", INBOX_PASSWORD))).body.toString("utf8"));
    assert.deepEqual(ownerApi.me, { id: "owner", name: "Owner", role: "owner" });
    assert.deepEqual(ownerApi.staff.map((member) => member.name), ["Hana", "Rami", "Noor", "Lina"]);
    assert.deepEqual(ownerApi.labels, ["Product question", "Order help", "Payment", "Complaint"]);

    const privacy = await req(port, "GET", "/privacy");
    assert.equal(privacy.status, 200);
    const webhook = await req(port, "POST", "/webhook", waPayload("97455551212", "wamid.NEXT", "Still public"));
    assert.equal(webhook.status, 200);
    assert.equal(webhook.body.toString("utf8"), "EVENT_RECEIVED");
  });
});

test("replies record the signed-in staff member and stay on the WhatsApp send path", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    whatsappRequest: (info) => {
      seen.push(info);
      return acceptedGraph("wamid.STAFF");
    }
  }, async (port, dir) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Need a bouquet");
    fs.appendFileSync(path.join(dir, "replies.jsonl"), JSON.stringify({
      sentAt: "2024-03-09T18:00:00.000Z",
      phone: "97455551212",
      text: "Older saved reply",
      link: false
    }) + "\n");
    const staffAuth = await session(port, "staff2", STAFF_PASSWORDS.staff2);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "Rami is sending this"
    }), staffAuth);
    assert.equal(sent.status, 200);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, GRAPH_URL);
    assert.equal(seen[0].payload.to, "+97455551212");
    assert.deepEqual(seen[0].payload.text, { preview_url: false, body: "Rami is sending this" });
    assert.equal(JSON.stringify(seen[0]).includes(STAFF_PASSWORDS.staff2), false);
    assert.equal(JSON.stringify(seen[0]).includes("66635344"), false);

    const ownerSent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "https://pay.example.com/order/sample-2",
      link: true
    }), await session(port, "anyone", INBOX_PASSWORD));
    assert.equal(ownerSent.status, 200);
    assert.equal(seen.length, 2);
    assert.equal(seen[1].payload.text.preview_url, true);

    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, staffAuth)).body.toString("utf8"));
    const messages = listed.chats[0].messages;
    assert.equal(messages[1].from, "agent");
    assert.equal(messages[1].text, "Older saved reply");
    assert.equal(messages[1].staffName, undefined);
    assert.equal(messages[2].staffId, "staff2");
    assert.equal(messages[2].staffName, "Rami");
    assert.equal(messages[3].staffId, "owner");
    assert.equal(messages[3].staffName, "Owner");
    assert.equal(messages[3].link, true);
    const stored = fs.readFileSync(path.join(dir, "replies.jsonl"), "utf8");
    assert.match(stored, /"staffId":"staff2"/);
    assert.match(stored, /"staffName":"Rami"/);
    assert.match(stored, /"staffId":"owner"/);
    assert.equal(stored.includes(STAFF_PASSWORDS.staff2), false);
    assert.equal(stored.includes("unit-test-token"), false);
    assert.equal(listed.me.name, "Rami");
  });
});

test("assignment, labels, and bot or human mode are stored on the server and do not send WhatsApp", async () => {
  let calls = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-team-"));
  const baseOpts = {
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    staff: staffOptions(),
    awaitBot: true,
    allowCatalogNetwork: false,
    whatsappRequest: (info) => {
      if (info && info.payload && info.payload.typing_indicator) return acceptedGraph("wamid.NO");
      calls += 1;
      return acceptedGraph("wamid.NO");
    }
  };
  const first = createServer(baseOpts);
  const port = await listen(first);
  try {
    await seedInbound(port, "97455551212", "wamid.IN", "Need roses today");
    const auth = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const other = await session(port, "staff4", STAFF_PASSWORDS.staff4);
    const before = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(before.chats[0].mode, "bot");
    assert.equal(before.chats[0].assignee, "");
    assert.deepEqual(before.chats[0].labels, []);
    assert.deepEqual(before.labels, ["Product question", "Order help", "Payment", "Complaint"]);

    const hidden = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", assignee: "staff3" }));
    assert.equal(hidden.status, 401);
    assert.equal(calls, 0);
    const missing = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455559999", assignee: "staff3" }), auth);
    assert.equal(missing.status, 404);
    const badAssignee = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", assignee: "owner" }), auth);
    assert.equal(badAssignee.status, 400);
    const assigned = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", assignee: "staff3" }), auth);
    assert.equal(assigned.status, 200);
    assert.deepEqual(JSON.parse(assigned.body.toString("utf8")).assignee, "staff3");

    for (const label of ["Product question", "Order help", "Payment", "Complaint", "Wedding rush"]) {
      const added = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", addLabel: label }), other);
      assert.equal(added.status, 200, label);
    }
    const removed = await req(port, "POST", "/api/chat", JSON.stringify({
      id: "wa:97455551212",
      removeLabel: "Payment"
    }), other);
    assert.equal(removed.status, 200);
    assert.deepEqual(JSON.parse(removed.body.toString("utf8")).labels, ["Product question", "Order help", "Complaint", "Wedding rush"]);
    const labeled = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(labeled.chats[0].mode, "bot");
    assert.deepEqual(labeled.chats[0].messages.map((m) => m.text), ["Need roses today"]);

    const human = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    assert.equal(human.status, 200);
    const again = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    assert.equal(again.status, 200);
    const handed = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "bot" }), other);
    assert.equal(handed.status, 200);
    const restored = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    assert.equal(restored.status, 200);
    assert.equal(JSON.parse(restored.body.toString("utf8")).mode, "human");
    const handedAgain = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "bot" }), other);
    assert.equal(handedAgain.status, 200);
    assert.equal(calls, 0);
    assert.equal(fs.existsSync(path.join(dir, "replies.jsonl")), false);

    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, other)).body.toString("utf8"));
    const chat = listed.chats[0];
    assert.equal(chat.assignee, "staff3");
    assert.equal(chat.assigneeName, "Wolverine");
    assert.equal(chat.mode, "bot");
    assert.deepEqual(chat.labels, ["Product question", "Order help", "Complaint", "Wedding rush"]);
    assert.deepEqual(chat.messages.map((m) => m.text), [
      "Need roses today",
      "Ironman took over this chat. Bot paused.",
      "Chat handed back to the bot.",
      "Ironman took over this chat. Bot paused.",
      "Chat handed back to the bot."
    ]);
    assert.deepEqual(chat.messages.slice(1).map((m) => m.from), ["system", "system", "system", "system"]);
    assert.ok(listed.labels.includes("Wedding rush"));
    assert.equal(listed.labels.includes("Payment"), true);

    const state = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(state.chats["97455551212"].assignee, "staff3");
    assert.equal(state.chats["97455551212"].mode, "bot");
    assert.equal(JSON.stringify(state).includes(STAFF_PASSWORDS.staff1), false);
    const leaked = await req(port, "GET", "/webhook-data/inbox-state.json");
    assert.equal(leaked.status, 404);
    const method = await req(port, "GET", "/api/chat", null, auth);
    assert.equal(method.status, 405);
    const cleared = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", assignee: "" }), auth);
    assert.equal(cleared.status, 200);
  } finally {
    await close(first);
  }

  const second = createServer(baseOpts);
  const port2 = await listen(second);
  try {
    const listed = JSON.parse((await req(port2, "GET", "/api/messages", null, await session(port2, "staff4", STAFF_PASSWORDS.staff4))).body.toString("utf8"));
    assert.equal(listed.chats[0].assignee, "");
    assert.equal(listed.chats[0].mode, "bot");
    assert.deepEqual(listed.chats[0].labels, ["Product question", "Order help", "Complaint", "Wedding rush"]);
    assert.equal(calls, 0);
  } finally {
    await close(second);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a human WhatsApp chat can still send a reply after the mode is stored", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    whatsappRequest: (info) => {
      seen.push(info);
      return acceptedGraph("wamid.HUMAN");
    }
  }, async (port) => {
    await seedInbound(port, "97455551212", "wamid.IN", "How do I pay?");
    const auth = await session(port, "staff4", STAFF_PASSWORDS.staff4);
    const initial = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(initial.chats[0].mode, "bot");
    const taken = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    assert.equal(taken.status, 200);
    assert.equal(JSON.parse(taken.body.toString("utf8")).mode, "human");
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "Here is the payment link https://pay.example.com/order/sample-3"
    }), auth);
    assert.equal(sent.status, 200);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].payload.type, "text");
    const back = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "bot" }), auth);
    assert.equal(back.status, 200);
    assert.equal(seen.length, 1);
    const paused = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(paused.chats[0].mode, "bot");
    const human = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    assert.equal(human.status, 200);
    assert.equal(seen.length, 1);
    const pay = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "https://pay.example.com/order/sample-3",
      link: true
    }), auth);
    assert.equal(pay.status, 200);
    assert.equal(seen.length, 2);
    assert.equal(seen[1].payload.text.preview_url, true);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(listed.chats[0].mode, "human");
    assert.equal(listed.chats[0].messages.some((m) => m.staffName === "Lina" && m.text.startsWith("Here is the payment link")), true);
  });
});

test("the inbox page exposes staff, assignment, labels, and the bot switch", async () => {
  await withServer({ inboxPassword: INBOX_PASSWORD }, async (port) => {
    const page = (await req(port, "GET", "/", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8");
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const readme = fs.readFileSync(path.join(__dirname, "../README.md"), "utf8");
    const example = fs.readFileSync(path.join(__dirname, "../.env.example"), "utf8");
    assert.match(page, /Grafton Flowers/);
    assert.match(page, /Team inbox/);
    assert.doesNotMatch(page, /Sample chats are placeholders/);
    assert.match(page, /Product question/);
    assert.match(page, /Order help/);
    assert.match(page, /Payment/);
    assert.match(page, /Complaint/);
    assert.match(page, /id="who"/);
    assert.match(js, /source === "whatsapp"\) return c\.mode === "human" \? "human" : "bot"/);
    assert.match(js, /Signed in as/);
    assert.match(js, /Ironman/);
    assert.match(js, /Aquaman/);
    assert.match(js, /Wolverine/);
    assert.match(js, /Hulk/);
    assert.match(js, /\/api\/chat/);
    assert.match(js, /Assigned to/);
    assert.match(js, /Handing a chat back to Bot does not send a WhatsApp message/);
    assert.match(js, /source === "whatsapp"/);
    assert.doesNotMatch(js, /does not send a reply/);
    assert.doesNotMatch(js, /6663 5344|66635344/);
    assert.doesNotMatch(page, /6663 5344|66635344/);
    assert.match(readme, /DATA_DIR/);
    assert.match(readme, /\/var\/data/);
    assert.match(readme, /inbox-state\.json/);
    assert.match(readme, /STAFF_1_PASSWORD/);
    assert.match(readme, /STAFF_4_NAME/);
    assert.match(readme, /Ironman, Aquaman, Wolverine, and Hulk/);
    assert.match(example, /DATA_DIR=/);
    assert.match(example, /STAFF_1_USER=Ironman/);
    assert.match(example, /STAFF_2_NAME=Aquaman/);
    assert.match(example, /STAFF_3_USER=Wolverine/);
    assert.match(example, /STAFF_4_NAME=Hulk/);
    assert.match(example, /STAFF_1_PASSWORD=/);
    assert.doesNotMatch(example, /test-staff|unit-test-token|INBOX_PASSWORD=.+/);
    assert.equal(example.includes("66635344"), false);
  });
});

test("DATA_DIR and staff environment variables configure storage and display names", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-data-"));
  const dataDir = path.join(dir, "disk");
  const script = path.join(dir, "run.js");
  fs.writeFileSync(script, `
    const fs = require("fs");
    const path = require("path");
    const { createServer } = require(${JSON.stringify(path.join(__dirname, "../server"))});
    const dataDir = ${JSON.stringify(dataDir)};
    let calls = 0;
    const server = createServer({
      tokenFile: ${JSON.stringify(path.join(dir, "no-token"))},
      verifyToken: "expected-token",
      allowGraphNetwork: false,
      whatsappRequest: () => { calls += 1; return { status: 200, body: { messages: [{ id: "wamid.ENV" }] } }; }
    });
    server.listen(0, "127.0.0.1", async () => {
      const base = "http://127.0.0.1:" + server.address().port;
      async function signIn(username, password) {
        const res = await fetch(base + "/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password })
        });
        return { Cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
      }
      const staff = await signIn("agent.two", "test-staff-2-secret");
      const owner = await signIn("any", "test-only-inbox-password");
      const inbound = await fetch(base + "/webhook", {
        method: "POST",
        body: JSON.stringify({ messages: [{ from: "97455551212", id: "m-env", timestamp: "1710000000", type: "text", text: { body: "Need roses" } }] })
      });
      const deniedLogin = await fetch(base + "/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "staff2", password: "test-staff-2-secret" })
      });
      const ironmanHeaders = await signIn("Ironman", "test-staff-1-secret");
      const ironman = await fetch(base + "/api/messages", { headers: ironmanHeaders });
      const ironBody = await ironman.text();
      const hulkHeaders = await signIn("Hulk", "test-staff-4-secret");
      const hulk = await fetch(base + "/api/messages", { headers: hulkHeaders });
      const hulkBody = await hulk.text();
      const me = await fetch(base + "/api/messages", { headers: staff });
      const meBody = await me.text();
      const assigned = await fetch(base + "/api/chat", {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, staff),
        body: JSON.stringify({ id: "wa:97455551212", assignee: "staff4" })
      });
      const labeled = await fetch(base + "/api/chat", {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, owner),
        body: JSON.stringify({ id: "wa:97455551212", addLabel: "Order help" })
      });
      const handed = await fetch(base + "/api/chat", {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, staff),
        body: JSON.stringify({ id: "wa:97455551212", mode: "bot" })
      });
      const state = fs.readFileSync(path.join(dataDir, "inbox-state.json"), "utf8");
      const events = fs.existsSync(path.join(dataDir, "events.jsonl"));
      const outside = fs.existsSync(path.join(process.cwd(), "webhook-data", "inbox-state.json"));
      const privacy = await fetch(base + "/privacy");
      const icon = await fetch(base + "/icon.png");
      console.log(JSON.stringify({
        inbound: inbound.status,
        denied: deniedLogin.status,
        ironman: ironman.status,
        ironName: JSON.parse(ironBody).me,
        hulk: hulk.status,
        hulkName: JSON.parse(hulkBody).me,
        me: me.status,
        meName: JSON.parse(meBody).me,
        staffNames: JSON.parse(meBody).staff.map((member) => member.name),
        assigned: assigned.status,
        labeled: labeled.status,
        handed: handed.status,
        calls,
        events,
        stateHasAssignee: state.includes("staff4"),
        stateHasLabel: state.includes("Order help"),
        stateHasSecret: state.includes("test-staff-2-secret"),
        outside,
        privacy: privacy.status,
        icon: icon.status
      }));
      server.close();
    });
  `);
  const env = Object.assign({}, process.env);
  delete env.WEBHOOK_VERIFY_TOKEN;
  delete env.WHATSAPP_ACCESS_TOKEN;
  for (const n of [1, 2, 3, 4]) {
    delete env["STAFF_" + n + "_USER"];
    delete env["STAFF_" + n + "_PASSWORD"];
    delete env["STAFF_" + n + "_NAME"];
  }
  env.INBOX_PASSWORD = "test-only-inbox-password";
  env.DATA_DIR = dataDir;
  env.STAFF_1_PASSWORD = "test-staff-1-secret";
  env.STAFF_2_USER = "agent.two";
  env.STAFF_2_PASSWORD = "test-staff-2-secret";
  env.STAFF_2_NAME = "Rami Saleh";
  env.STAFF_3_PASSWORD = "test-staff-3-secret";
  env.STAFF_4_PASSWORD = "test-staff-4-secret";
  env.STAFF_4_NAME = "Lina Karim";
  const r = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.inbound, 200);
  assert.equal(out.denied, 401);
  assert.equal(out.ironman, 200);
  assert.deepEqual(out.ironName, { id: "staff1", name: "Ironman", role: "staff" });
  assert.equal(out.hulk, 200);
  assert.deepEqual(out.hulkName, { id: "staff4", name: "Lina Karim", role: "staff" });
  assert.equal(out.me, 200);
  assert.deepEqual(out.meName, { id: "staff2", name: "Rami Saleh", role: "staff" });
  assert.deepEqual(out.staffNames, ["Ironman", "Rami Saleh", "Wolverine", "Lina Karim"]);
  assert.equal(out.assigned, 200);
  assert.equal(out.labeled, 200);
  assert.equal(out.handed, 200);
  assert.equal(out.calls, 0);
  assert.equal(out.events, true);
  assert.equal(out.stateHasAssignee, true);
  assert.equal(out.stateHasLabel, true);
  assert.equal(out.stateHasSecret, false);
  assert.equal(out.outside, false);
  assert.equal(out.privacy, 200);
  assert.equal(out.icon, 200);
});

test("sign-in and sign-out switch accounts and leave webhook and privacy public", async () => {
  const preserved = { chats: { "97455551212": { mode: "human", assignee: "staff4", labels: ["Payment"], notes: [] } } };
  await withServer({
    verifyToken: "expected-token",
    inboxPassword: INBOX_PASSWORD,
    staff: [
      { id: "staff1", user: "Ironman", password: "test-staff-1-secret", name: "Ironman" },
      { id: "staff2", user: "Aquaman", password: "test-staff-2-secret", name: "Aquaman" },
      { id: "staff3", user: "Wolverine", password: "test-staff-3-secret", name: "Wolverine" },
      { id: "staff4", user: "Hulk", password: "test-staff-4-secret", name: "Hulk" }
    ]
  }, async (port, dir) => {
    fs.writeFileSync(path.join(dir, "inbox-state.json"), JSON.stringify(preserved));
    const loginPage = await req(port, "GET", "/login");
    assert.equal(loginPage.status, 200);
    const loginHtml = loginPage.body.toString("utf8");
    assert.match(loginHtml, /id="username"/);
    assert.match(loginHtml, /id="password"/);
    assert.match(loginHtml, /type="password"/);
    assert.match(loginHtml, /Sign in/);
    assert.match(loginHtml, /Ironman/);
    assert.doesNotMatch(loginHtml, /test-staff|test-only-inbox-password/);
    assert.doesNotMatch(loginHtml, /6663 5344|66635344/);

    const closed = await req(port, "GET", "/");
    assert.equal(closed.status, 302);
    assert.equal(closed.headers.location, "/login");
    const basicHeader = { Authorization: "Basic " + Buffer.from("Ironman:test-staff-1-secret").toString("base64") };
    const ignored = await req(port, "GET", "/api/messages", null, basicHeader);
    assert.equal(ignored.status, 401);
    assert.equal(ignored.headers["www-authenticate"], undefined);
    assert.equal(ignored.body.toString("utf8"), "Authentication required");

    const wrong = await req(port, "POST", "/api/login", JSON.stringify({
      username: "Ironman",
      password: "wrong-password"
    }), { "Content-Type": "application/json" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers["set-cookie"], undefined);
    assert.equal(wrong.body.toString("utf8").includes("test-staff-1-secret"), false);

    const ironman = await session(port, "Ironman", "test-staff-1-secret");
    const mine = JSON.parse((await req(port, "GET", "/api/messages", null, ironman)).body.toString("utf8"));
    assert.deepEqual(mine.me, { id: "staff1", name: "Ironman", role: "staff" });
    const home = await req(port, "GET", "/", null, ironman);
    assert.equal(home.status, 200);
    assert.match(home.body.toString("utf8"), /Sign out/);
    assert.match(home.body.toString("utf8"), /id="signOutBtn"/);
    const again = await req(port, "GET", "/login", null, ironman);
    assert.equal(again.status, 302);
    assert.equal(again.headers.location, "/");

    const sessions = fs.readFileSync(path.join(dir, "sessions.json"), "utf8");
    assert.equal(sessions.includes("test-staff-1-secret"), false);
    assert.equal(sessions.includes(INBOX_PASSWORD), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8")), preserved);

    const loggedOut = await req(port, "POST", "/api/logout", "", ironman);
    assert.equal(loggedOut.status, 200);
    assert.match(String(loggedOut.headers["set-cookie"]), /Max-Age=0/);
    const stale = await req(port, "GET", "/api/messages", null, ironman);
    assert.equal(stale.status, 401);
    assert.equal(stale.body.toString("utf8").includes("Ironman"), false);

    const hulk = await session(port, "Hulk", "test-staff-4-secret");
    const next = JSON.parse((await req(port, "GET", "/api/messages", null, hulk)).body.toString("utf8"));
    assert.deepEqual(next.me, { id: "staff4", name: "Hulk", role: "staff" });
    const owner = await session(port, "owner-browser", INBOX_PASSWORD);
    const ownerMe = JSON.parse((await req(port, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    assert.deepEqual(ownerMe.me, { id: "owner", name: "Owner", role: "owner" });

    assert.equal((await req(port, "GET", "/privacy")).status, 200);
    assert.equal((await req(port, "GET", "/data-deletion")).status, 200);
    assert.equal((await req(port, "GET", "/icon.png")).status, 200);
    const webhook = await req(port, "POST", "/webhook", JSON.stringify({
      messages: [{ from: "97455551212", id: "m-public", timestamp: "1710000000", type: "text", text: { body: "Still arriving" } }]
    }));
    assert.equal(webhook.status, 200);
    assert.equal(webhook.body.toString("utf8"), "EVENT_RECEIVED");
    const challenge = await req(port, "GET", "/webhook?hub.mode=subscribe&hub.verify_token=expected-token&hub.challenge=884422");
    assert.equal(challenge.status, 200);
    assert.equal(challenge.body.toString("utf8"), "884422");
    const afterWebhook = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    const kept = afterWebhook.chats["97455551212"];
    assert.equal(kept.mode, preserved.chats["97455551212"].mode);
    assert.equal(kept.assignee, preserved.chats["97455551212"].assignee);
    assert.deepEqual(kept.labels, preserved.chats["97455551212"].labels);
    assert.deepEqual(kept.notes, preserved.chats["97455551212"].notes);
    assert.equal(kept.unread, 1);
    assert.deepEqual(kept.seenCustomerIds, ["m-public"]);
  });
});

const BOT_CATALOG = [
  { name: "Pastel", url: "https://graftonflowersqatar.com/en/product/pastel-legacy-20", image: "https://graftonflowersqatar.com/api/media/pastel/640.webp", priceQar: 460 },
  { name: "Cruz", url: "https://graftonflowersqatar.com/en/product/cruz-legacy-45", image: "https://graftonflowersqatar.com/api/media/cruz/640.webp", priceQar: 340 },
  { name: "Pearl", url: "https://graftonflowersqatar.com/en/product/pearl-legacy-17", image: "https://graftonflowersqatar.com/api/media/pearl/640.webp", priceQar: 550 }
];

function recentPayload(phone, id, message, atMs) {
  const seconds = Math.floor((Number.isFinite(atMs) ? atMs : Date.now()) / 1000);
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          contacts: [{ profile: { name: "Noura" }, wa_id: phone }],
          messages: [Object.assign({
            from: phone,
            id,
            timestamp: String(seconds)
          }, message)]
        }
      }]
    }]
  });
}

function modelBody(content) {
  return { status: 200, body: { choices: [{ message: { content } }] } };
}

async function switchBot(port, auth, phone) {
  const switched = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:" + phone, mode: "bot" }), auth);
  assert.equal(switched.status, 200);
  assert.equal(JSON.parse(switched.body.toString("utf8")).mode, "bot");
}

test("the bot stays quiet while a chat is in Human mode", async () => {
  let ai = 0;
  let wa = 0;
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => {
      wa += 1;
      return acceptedGraph("wamid.HUMAN");
    },
    openaiRequest: () => {
      ai += 1;
      return modelBody("{\"action\":\"reply\",\"available\":true,\"productName\":\"Pastel\"}");
    }
  }, async (port, dir) => {
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.HUMAN", {
      type: "text",
      text: { body: "I would like the Pastel" }
    }));
    assert.equal(posted.status, 200);
    assert.equal(posted.body.toString("utf8"), "EVENT_RECEIVED");
    assert.equal(ai, 1);
    assert.ok(wa >= 1 && wa <= 3);
    const sentWhileBot = wa;
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    assert.equal(listed.chats[0].mode, "bot");
    assert.equal(listed.chats[0].messages[0].from, "customer");
    assert.ok(listed.chats[0].messages.slice(1).every((item) => item.from === "agent"));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    saved.chats["97455551212"].mode = "human";
    fs.writeFileSync(path.join(dir, "inbox-state.json"), JSON.stringify(saved));
    const kept = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.KEEP", {
      type: "text",
      text: { body: "I would like the Pearl" }
    }));
    assert.equal(kept.status, 200);
    assert.equal(ai, 1);
    assert.equal(wa, sentWhileBot);
    const after = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    assert.equal(after.chats[0].mode, "human");
  });
});

test("the bot does not send a payment link", async () => {
  const seen = [];
  let modelText = "";
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info);
      return acceptedGraph("wamid.SAFE");
    },
    openaiRequest: (info) => {
      modelText = JSON.stringify(info.payload);
      assert.equal(info.payload.model, "gpt-6.1-terra");
      assert.equal(info.token, "test-openai-key");
      assert.equal(modelText.includes("test-openai-key"), false);
      return modelBody(JSON.stringify({
        action: "reply",
        available: true,
        productName: "Cruz",
        text: "Pay here https://pay.example.com/order/1 https://graftonflowersqatar.com/en/checkout?order_id=GFTN-1#access=secret"
      }));
    }
  }, async (port, dir) => {
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.ASK", {
      type: "text",
      text: { body: "Is this arrangement available?" }
    }));
    assert.equal(posted.status, 200);
    assert.ok(seen.length >= 1 && seen.length <= 3);
    const body = seen.map((item) => item.payload.text.body).join("\n");
    assert.ok(seen.every((item) => item.payload.text.preview_url === false));
    assert.ok(seen.every((item) => item.url === GRAPH_URL));
    assert.match(body, /Cruz is available \(QAR 340\)/);
    assert.match(body, /gift card message sent across/);
    assert.doesNotMatch(body, /pay\.example|checkout|order_id|access=|https?:\/\//i);
    assert.doesNotMatch(body, /\bdate\b/i);
    const stored = fs.readFileSync(path.join(dir, "replies.jsonl"), "utf8");
    assert.equal(stored.includes("pay.example"), false);
    assert.equal(stored.includes("access=secret"), false);
    assert.equal(stored.includes("test-openai-key"), false);
    assert.equal(stored.includes("unit-test-token"), false);
    assert.match(stored, /"link":false/);
    assert.match(stored, /"staffId":"bot"/);
  });
});

test("complaints, refunds, and custom requests switch the chat to Human", async () => {
  let wa = 0;
  let ai = 0;
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => {
      wa += 1;
      return acceptedGraph("wamid.NO");
    },
    openaiRequest: () => {
      ai += 1;
      return modelBody("{\"action\":\"reply\",\"available\":true,\"productName\":\"Pastel\"}");
    }
  }, async (port) => {
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const cases = [
      ["97455551001", "I want a refund", "refund", "Refund request handed to the team. Bot paused."],
      ["97455551002", "I have a complaint about the flowers", "complaint", "Complaint handed to the team. Bot paused."],
      ["97455551003", "Can you make a custom bouquet for me", "custom", "Custom request handed to the team. Bot paused."]
    ];
    for (const [phone, text] of cases) {
      const posted = await req(port, "POST", "/webhook", recentPayload(phone, "case-" + phone, { type: "text", text: { body: text } }));
      assert.equal(posted.status, 200, text);
    }
    assert.equal(ai, 0);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    for (const [phone, text, reason, note] of cases) {
      const chat = listed.chats.find((item) => item.id === "wa:" + phone);
      assert.equal(chat.mode, "human", reason);
      assert.equal(chat.messages.some((item) => item.from === "agent" && /check/i.test(item.text)), true, text);
      assert.equal(chat.messages.some((item) => item.text === note), true, note);
      if (reason !== "custom") assert.equal(chat.labels.includes("Complaint"), true, reason);
    }
    assert.ok(wa >= 3);
    const privacy = await req(port, "GET", "/privacy");
    assert.equal(privacy.status, 200);
  });
});

test("a missing OpenAI key does not break the inbox or a manual reply", async () => {
  let ai = 0;
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info);
      return acceptedGraph("wamid.MANUAL");
    },
    openaiRequest: () => {
      ai += 1;
      throw new Error("openai should not be called");
    }
  }, async (port, dir) => {
    fs.writeFileSync(path.join(dir, "inbox-state.json"), JSON.stringify({
      chats: { "97455550000": { mode: "human", assignee: "staff2", labels: ["Order help"], notes: [{ t: 1, text: "Keep this note" }] } }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.ONE", {
      type: "text",
      text: { body: "Hello" }
    }));
    await switchBot(port, auth, "97455551212");
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.TWO", {
      type: "text",
      text: { body: "I would like the Pastel" }
    }));
    assert.equal(posted.status, 200);
    assert.equal(posted.body.toString("utf8"), "EVENT_RECEIVED");
    assert.equal(ai, 0);
    const fallback = seen.map((item) => item.payload.text.body).join("\n");
    assert.match(fallback, /good (morning|afternoon|evening)/);
    assert.match(fallback, /Pastel is available \(QAR 460\)/);
    assert.match(fallback, /gift card/);
    const botSends = seen.length;
    const human = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    assert.equal(human.status, 200);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "A person is replying."
    }), auth);
    assert.equal(sent.status, 200);
    const link = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "https://pay.example.com/order/staff",
      link: true
    }), auth);
    assert.equal(link.status, 200);
    assert.equal(seen.length, botSends + 2);
    assert.equal(seen[seen.length - 1].payload.text.preview_url, true);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(chat.mode, "human");
    const agentTexts = chat.messages.filter((item) => item.from === "agent").map((item) => item.text);
    assert.equal(agentTexts[agentTexts.length - 2], "A person is replying.");
    assert.equal(agentTexts[agentTexts.length - 1], "https://pay.example.com/order/staff");
    const state = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(state.chats["97455550000"].notes[0].text, "Keep this note");
    assert.equal(state.chats["97455550000"].labels[0], "Order help");
    const events = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8");
    assert.match(events, /I would like the Pastel/);
    const page = await req(port, "GET", "/privacy");
    assert.equal(page.status, 200);
  });
});

test("collected order details wait for a person and an old message is not answered", async () => {
  const seen = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    openaiModel: "shop-test-model",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload.text.body);
      return acceptedGraph("wamid.ORDER");
    },
    openaiRequest: () => {
      throw new Error("wording falls back to the step text");
    }
  }, async (port) => {
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const customer = (id, body) => recentPayload("97455551212", id, { type: "text", text: { body } }, now);
    await req(port, "POST", "/webhook", customer("wamid.HI", "Hello"));
    await switchBot(port, auth, "97455551212");
    const afterHello = seen.join("\n");
    await req(port, "POST", "/webhook", customer("wamid.WANT", "I would like the Pastel"));
    const pastelText = seen.filter((line) => /Pastel is available|gift card message sent across/.test(line)).join("\n");
    assert.match(afterHello, /good afternoon/);
    assert.match(pastelText, /Pastel is available \(QAR 460\)/);
    assert.match(pastelText, /gift card message sent across/);
    assert.doesNotMatch(pastelText, /recipient's mobile number|\bdate\b|https?:\/\//i);

    const beforeCard = seen.length;
    await req(port, "POST", "/webhook", customer("wamid.CARD", "No need gift card"));
    const cardText = seen.slice(beforeCard).join("\n");
    assert.match(cardText, /Okay, noted/);
    assert.match(cardText, /recipient's mobile number/);
    assert.match(cardText, /time you would like it delivered/);
    assert.doesNotMatch(cardText, /https?:\/\//);

    const beforeTime = seen.length;
    await req(port, "POST", "/webhook", customer("wamid.TIME", "55551212 at 5 pm"));
    const timeText = seen.slice(beforeTime).join("\n");
    assert.match(timeText, /send you a payment link over/);
    assert.match(timeText, /active for 15 minutes/);
    assert.match(timeText, /preparation of the arrangement can start/);
    assert.match(timeText, /today at 5 pm/);
    assert.doesNotMatch(timeText, /during business hours/);
    assert.match(seen[seen.length - 1], /15 minutes/);
    assert.doesNotMatch(timeText, /https?:\/\/|\bdate\b/i);

    const paused = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = paused.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(chat.mode, "human");
    assert.equal(chat.labels.includes("Payment"), true);
    assert.equal(chat.messages.some((item) => item.staffName === "Bot"), true);

    const waiting = seen.length;
    const again = await req(port, "POST", "/webhook", customer("wamid.LATER", "Please send it"));
    assert.equal(again.status, 200);
    assert.equal(seen.length, waiting);

    const pay = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "https://pay.example.com/order/by-staff",
      link: true
    }), auth);
    assert.equal(pay.status, 200);

    await switchBot(port, auth, "97455551212");
    const beforeStale = seen.length;
    const stale = await req(port, "POST", "/webhook", JSON.stringify({
      messages: [{
        from: "97455551212",
        id: "wamid.OLD",
        timestamp: String(Math.floor(now / 1000) - 48 * 60 * 60),
        type: "text",
        text: { body: "I would like the Cruz" }
      }]
    }));
    assert.equal(stale.status, 200);
    assert.equal(seen.length, beforeStale);

    const duplicate = customer("wamid.ONCE", "Hello again");
    await req(port, "POST", "/webhook", duplicate);
    await req(port, "POST", "/webhook", duplicate);
    const againText = seen.slice(beforeStale).join("\n");
    assert.match(againText, /send you a payment link over/);
    assert.doesNotMatch(againText, /https?:\/\//);
    assert.doesNotMatch(seen.slice(0, beforeTime).join("\n"), /pay\.example|66635344|checkout/);
  });
});

test("a browse reply names arrangements in text and an after-hours hello offers tomorrow", async () => {
  const seen = [];
  let now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.BROWSE");
    },
    openaiRequest: () => {
      throw new Error("catalog text does not need a model call");
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", JSON.stringify({
      messages: [{
        from: "97455551212",
        id: "see",
        timestamp: String(Math.floor(now / 1000)),
        type: "text",
        text: { body: "can I see what you have?" }
      }]
    }));
    const browse = seen.map((item) => item.text.body).join("\n");
    assert.ok(seen.length >= 1 && seen.length <= 3);
    assert.ok(seen.every((item) => item.type === "text"));
    assert.match(browse, /These are available:/);
    assert.match(browse, /Cruz \(QAR 340\)/);
    assert.match(browse, /https:\/\/graftonflowersqatar\.com\//);
    assert.doesNotMatch(browse, /checkout|pay\.example/);
    const browseCount = seen.length;

    now = Date.parse("2026-12-16T18:30:00.000Z");
    await req(port, "POST", "/webhook", JSON.stringify({
      messages: [{
        from: "97455551313",
        id: "late",
        timestamp: String(Math.floor(now / 1000)),
        type: "text",
        text: { body: "Hi" }
      }]
    }));
    const late = seen.slice(browseCount).map((item) => item.text.body).join("\n");
    assert.ok(seen.length > browseCount);
    assert.match(late, /closed at the moment/);
    assert.match(late, /10 AM tomorrow/);
    assert.match(late, /https:\/\/graftonflowersqatar\.com\//);
    assert.doesNotMatch(late, /7:30|7\.30/);
  });
});

test("the bot nudges once after 60 minutes and stays quiet in Human mode", async () => {
  let now = Date.parse("2026-12-16T09:00:00.000Z");
  const seen = [];
  let nudge = async () => {};
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    nudgeDelayMs: 60 * 60 * 1000,
    clock: () => now,
    attachNudges: (fn) => {
      nudge = fn;
    },
    whatsappRequest: (info) => {
      seen.push(info.payload.text.body);
      return acceptedGraph("wamid.NUDGE");
    },
    openaiRequest: () => {
      throw new Error("a greeting does not need a model call");
    }
  }, async (port) => {
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/webhook", JSON.stringify({
      messages: [{
        from: "97455551212",
        id: "hi",
        timestamp: String(Math.floor(now / 1000)),
        type: "text",
        text: { body: "Hi" }
      }]
    }));
    const greeted = seen.length;
    assert.match(seen.join("\n"), /good afternoon/);
    await nudge();
    assert.equal(seen.length, greeted);
    now += 60 * 60 * 1000;
    await nudge();
    assert.equal(seen.length, greeted + 1);
    assert.match(seen[greeted], /just been some time/);
    await nudge();
    assert.equal(seen.length, greeted + 1);
    const human = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    assert.equal(human.status, 200);
    now += 60 * 60 * 1000;
    await nudge();
    assert.equal(seen.length, greeted + 1);
  });
});

test("older default Human chats move to Bot and deliberate pauses stay Human", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-migrate-"));
  const stored = {
    chats: {
      "97455550011": { mode: "human", assignee: "staff2", labels: ["Order help"], notes: [{ t: 1, text: "Saved assignment" }] },
      "97455550012": { mode: "human", assignee: "staff1", labels: ["Payment"], notes: [{ t: 2, text: "Ironman took over this chat. Bot paused." }] },
      "97455550013": {
        mode: "human",
        assignee: "",
        labels: ["Payment"],
        waitingPayment: true,
        order: { productName: "Pastel", waitingPayment: true, giftCard: "", recipient: "55551212", deliveryTime: "5 pm" },
        notes: [{ t: 3, text: "Waiting for a person to send the payment link. Bot paused." }]
      },
      "97455550014": { mode: "human", assignee: "", labels: ["Complaint"], notes: [{ t: 4, text: "Complaint handed to the team. Bot paused." }] },
      "97455550015": { mode: "human", assignee: "", labels: [], notes: [{ t: 5, text: "Refund request handed to the team. Bot paused." }] },
      "97455550016": { mode: "human", assignee: "", labels: [], notes: [{ t: 6, text: "Custom request handed to the team. Bot paused." }] },
      "97455550017": { mode: "bot", assignee: "staff3", labels: ["Product question"], notes: [] },
      "97466635344": { mode: "human", assignee: "", labels: ["Order help"], notes: [] }
    }
  };
  fs.writeFileSync(path.join(dir, "inbox-state.json"), JSON.stringify(stored));
  fs.writeFileSync(path.join(dir, "mode-default.json"), JSON.stringify({ keptHuman: true }));
  let sends = 0;
  const server = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    allowCatalogNetwork: false,
    allowGraphNetwork: false,
    awaitBot: true,
    whatsappRequest: () => {
      sends += 1;
      return acceptedGraph("wamid.NO");
    }
  });
  const port = await listen(server);
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(state.chats["97455550011"].mode, "bot");
    assert.equal(state.chats["97455550011"].assignee, "staff2");
    assert.deepEqual(state.chats["97455550011"].labels, ["Order help"]);
    assert.equal(state.chats["97455550011"].notes[0].text, "Saved assignment");
    assert.equal(state.chats["97455550012"].mode, "human");
    assert.equal(state.chats["97455550013"].mode, "human");
    assert.equal(state.chats["97455550013"].order.productName, "Pastel");
    assert.equal(state.chats["97455550014"].mode, "human");
    assert.equal(state.chats["97455550015"].mode, "human");
    assert.equal(state.chats["97455550016"].mode, "human");
    assert.equal(state.chats["97455550017"].mode, "bot");
    assert.equal(state.chats["97455550017"].assignee, "staff3");
    assert.equal(state.chats["97466635344"].mode, "human");
    assert.equal(sends, 0);
    assert.equal(fs.existsSync(path.join(dir, "replies.jsonl")), false);
    assert.equal(fs.existsSync(path.join(dir, "mode-default.json")), true);
    assert.equal(fs.existsSync(path.join(dir, "mode-bot-default.json")), true);
  } finally {
    await close(server);
  }

  stateAfterStaff(dir);
  let sendsAgain = 0;
  const second = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    allowCatalogNetwork: false,
    allowGraphNetwork: false,
    whatsappRequest: () => {
      sendsAgain += 1;
      return acceptedGraph("wamid.NO");
    }
  });
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(state.chats["97455550011"].mode, "human");
    assert.equal(state.chats["97455550011"].notes[1].text, "Aquaman took over this chat. Bot paused.");
    assert.equal(state.chats["97455550013"].mode, "human");
    assert.equal(sendsAgain, 0);
  } finally {
    await close(second);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function stateAfterStaff(dir) {
  const state = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
  state.chats["97455550011"].mode = "human";
  state.chats["97455550011"].notes.push({ t: 9, text: "Aquaman took over this chat. Bot paused." });
  fs.writeFileSync(path.join(dir, "inbox-state.json"), JSON.stringify(state));
}

test("unsafe model wording falls back to the step text and a photo can still be unavailable", async () => {
  const seen = [];
  const reasons = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  const original = console.error;
  console.error = (line) => reasons.push(String(line));
  try {
    await withServer({
      inboxPassword: INBOX_PASSWORD,
      accessToken: "unit-test-token",
      openaiApiKey: "test-openai-key",
      awaitBot: true,
      catalog: BOT_CATALOG,
      allowCatalogNetwork: false,
      clock: () => now,
      whatsappRequest: (info) => {
        seen.push(info.payload);
        return acceptedGraph("wamid.WORD");
      },
      openaiRequest: (info) => {
        const raw = JSON.stringify(info.payload);
        if (raw.includes("Required meaning")) {
          const meaning = info.payload.messages[1] && info.payload.messages[1].content ? info.payload.messages[1].content : raw;
          if (/Required meaning[\s\S]*sold out/i.test(meaning)) {
            return modelBody(JSON.stringify({
              messages: ["This arrangement is currently sold out. https://pay.example.com/order/1"]
            }));
          }
          return modelBody(JSON.stringify({
            messages: ["Cruz is QAR 999. What would you like to order? https://graftonflowersqatar.com/"]
          }));
        }
        return modelBody(JSON.stringify({ action: "reply", available: false, suggestions: ["Pearl"] }));
      }
    }, async (port) => {
      await req(port, "POST", "/webhook", recentPayload("97455551212", "order", {
        type: "text",
        text: { body: "Hi I want to order flowers" }
      }, now));
      const joined = seen.filter((item) => item.type === "text").map((item) => item.text.body).join("\n");
      assert.match(joined, /What would you like to order\?/);
      assert.match(joined, /Cruz \(QAR 340\)/);
      assert.doesNotMatch(joined, /unavailable|QAR 999|pay\.example/i);
      seen.length = 0;
      await req(port, "POST", "/webhook", recentPayload("97455551313", "photo", {
        type: "image",
        image: { id: "media-1", mime_type: "image/jpeg", caption: "Do you have this one?" }
      }, now));
      const photo = seen.filter((item) => item.type === "text").map((item) => item.text.body).join("\n");
      assert.match(photo, /sold out/i);
      assert.doesNotMatch(photo, /Pearl \(QAR 550\)/);
      assert.doesNotMatch(photo, /QAR 999|pay\.example/i);
    });
    assert.ok(reasons.includes("bot wording fallback: validation_price"));
    assert.ok(reasons.includes("bot wording fallback: validation_link"));
    assert.equal(reasons.some((line) => /QAR 999|pay\.example|order flowers|this one/.test(line)), false);
  } finally {
    console.error = original;
  }
});

test("quick messages are answered once and a failed typing indicator does not block the reply", async () => {
  const seen = [];
  let wordingCalls = 0;
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  const combined = [
    "Hello, good afternoon.",
    "What would you like to order? Cruz is QAR 340, Pastel is QAR 460, and Pearl is QAR 550.",
    "There are a lot more arrangements on https://graftonflowersqatar.com/."
  ];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    replyDelayMs: 60,
    typingIndicator: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      if (info.payload && info.payload.typing_indicator) throw new Error("typing down");
      return acceptedGraph("wamid.DEBOUNCE");
    },
    openaiRequest: () => {
      wordingCalls += 1;
      return modelBody(JSON.stringify({ messages: combined }));
    }
  }, async (port) => {
    const first = req(port, "POST", "/webhook", recentPayload("97455551212", "a", {
      type: "text",
      text: { body: "Hi" }
    }, now));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = req(port, "POST", "/webhook", recentPayload("97455551212", "b", {
      type: "text",
      text: { body: "I want to order flowers" }
    }, now));
    const results = await Promise.all([first, second]);
    assert.equal(results[0].status, 200);
    assert.equal(results[1].status, 200);
    const texts = seen.filter((item) => item.type === "text").map((item) => item.text.body);
    assert.deepEqual(texts, combined);
    assert.equal(wordingCalls, 1);
    const reads = seen.filter((item) => item && item.status === "read");
    assert.deepEqual(reads.map((item) => item.message_id).sort(), ["a", "b"]);
    assert.ok(reads.every((item) => item.messaging_product === "whatsapp" && item.typing_indicator && item.typing_indicator.type === "text"));
  });
});

test("five conversations use the model wording when it matches the step", async () => {
  const seen = [];
  const asked = [];
  let now = Date.parse("2026-12-16T09:00:00.000Z");
  const orderReply = [
    "Hello, good afternoon.",
    "What would you like to order? Cruz is QAR 340, Pastel is QAR 460, and Pearl is QAR 550.",
    "There are a lot more arrangements on https://graftonflowersqatar.com/."
  ];
  const giftReply = [
    "Okay, great, Pastel is available (QAR 460).",
    "Would you like to have a gift card message sent across, please?"
  ];
  const notedReply = [
    "Okay, noted.",
    "Could you share the recipient's mobile number and the time you would like it delivered? It'll be delivered today."
  ];
  const paymentReply = [
    "We usually need about 90 minutes, and we'll try to be quicker.",
    "I'll send a payment link over in a moment. It's active for 15 minutes, and preparation can start once it's paid."
  ];
  const closedReply = [
    "Hello, good evening.",
    "We are closed at the moment, but you can place an order now and it can be delivered tomorrow. Delivery starts from 10 AM tomorrow.",
    "Would you like to visit https://graftonflowersqatar.com/?"
  ];
  const unavailableReply = [
    "This arrangement is currently sold out.",
    "Please visit https://graftonflowersqatar.com/ to see what is available for delivery today."
  ];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload.text.body);
      return acceptedGraph("wamid.EXAMPLE");
    },
    openaiRequest: (info) => {
      const raw = JSON.stringify(info.payload);
      if (!raw.includes("Required meaning")) {
        return modelBody(JSON.stringify({ action: "reply", available: false, suggestions: ["Pearl"] }));
      }
      const meaning = info.payload.messages[1].content;
      asked.push(meaning);
      let messages = null;
      if (/sold out/.test(meaning)) messages = unavailableReply;
      else if (/15 minutes/.test(meaning)) messages = paymentReply;
      else if (/Okay, noted/.test(meaning)) messages = notedReply;
      else if (/gift card message sent across/.test(meaning)) messages = giftReply;
      else if (/What would you like to order/.test(meaning)) messages = orderReply;
      else if (/closed at the moment/.test(meaning)) messages = closedReply;
      return modelBody(JSON.stringify({ messages }));
    }
  }, async (port) => {
    const send = (phone, id, body, message) => req(port, "POST", "/webhook", recentPayload(phone, id, message || {
      type: "text",
      text: { body }
    }, now));

    await send("97455551212", "ex-order", "Hi I want to order flowers");
    assert.deepEqual(seen.splice(0), orderReply);

    await send("97455551313", "ex-pastel", "I would like the Pastel");
    assert.deepEqual(seen.splice(0), giftReply);
    await send("97455551313", "ex-card", "No need gift card");
    assert.deepEqual(seen.splice(0), notedReply);
    await send("97455551313", "ex-asap", "55551212 as soon as possible");
    assert.deepEqual(seen.splice(0), paymentReply);

    await send("97455551414", "ex-photo", "", {
      type: "image",
      image: { id: "media-9", mime_type: "image/jpeg", caption: "Do you have this one?" }
    });
    assert.deepEqual(seen.splice(0), unavailableReply);

    now = Date.parse("2026-12-16T18:30:00.000Z");
    await send("97455551515", "ex-closed", "Hi");
    assert.deepEqual(seen.splice(0), closedReply);

    assert.ok(asked.some((item) => item.includes("Customer: Hi I want to order flowers") && item.includes("Required meaning") && item.includes("What would you like to order?")));
    assert.ok(asked.some((item) => item.includes("Required meaning") && item.includes("gift card message sent across")));
    assert.ok(asked.some((item) => item.includes("15 minutes") && item.includes("90 minutes") && item.indexOf("90 minutes") < item.indexOf("15 minutes")));
    assert.ok(asked.some((item) => item.includes("10 AM tomorrow")));
    assert.ok(asked.some((item) => item.includes("sold out")));
    assert.equal(asked.some((item) => /pay\.example|checkout|order_id|access=/.test(item)), false);
    assert.equal(seen.length, 0);
  });
});

test("a price question waits for a yes, and the 90 minute line comes before payment", async () => {
  const seen = [];
  const now = Date.parse("2026-12-16T12:30:00.000Z");
  const quoteReply = ["Pearl is QAR 550.", "Would you like to order it?"];
  const giftReply = ["Pearl is available (QAR 550).", "Would you like a gift card message with it?"];
  const cruzReply = ["Cruz is available (QAR 340).", "Would you like a gift card message with it?"];
  const notedReply = ["No card, got it.", "Could you share the recipient's mobile number and the time you'd like it delivered?"];
  const asapReply = [
    "We usually need about 90 minutes, and we'll try to be quicker.",
    "I'll send a payment link over in a moment. It's active for 15 minutes, and we'll start once it's paid."
  ];
  const timedReply = [
    "Around 6 pm today works.",
    "I'll send a payment link over. It's active for 15 minutes, and we'll start once it's paid."
  ];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload.text.body);
      return acceptedGraph("wamid.FLOW");
    },
    openaiRequest: (info) => {
      const content = info.payload.messages[1].content;
      const marker = "Required meaning, in your own words:\n";
      const meaning = content.slice(content.indexOf(marker) + marker.length);
      let messages = quoteReply;
      if (/15 minutes/.test(meaning) && /90 minutes/.test(meaning)) messages = asapReply;
      else if (/15 minutes/.test(meaning)) messages = timedReply;
      else if (/would you like to order it/i.test(meaning)) messages = quoteReply;
      else if (/Cruz is available/.test(meaning)) messages = cruzReply;
      else if (/gift card/i.test(meaning)) messages = giftReply;
      else if (/mobile number/i.test(meaning)) messages = notedReply;
      return modelBody(JSON.stringify({ messages }));
    }
  }, async (port) => {
    const send = (phone, id, body) => req(port, "POST", "/webhook", recentPayload(phone, id, {
      type: "text",
      text: { body }
    }, now));
    await send("97455551616", "p1", "how much is Pearl");
    assert.deepEqual(seen.splice(0), quoteReply);
    await send("97455551616", "p2", "ok I will take it");
    assert.deepEqual(seen.splice(0), giftReply);
    await send("97455551616", "p3", "no card needed");
    assert.deepEqual(seen.splice(0), notedReply);
    await send("97455551616", "p4", "33445566 asap");
    assert.deepEqual(seen.splice(0), asapReply);

    await send("97455551717", "c1", "Can I get the Cruz");
    assert.deepEqual(seen.splice(0), cruzReply);
    await send("97455551717", "c2", "no card needed");
    assert.deepEqual(seen.splice(0), notedReply);
    await send("97455551717", "c3", "55512345, around 6pm");
    assert.deepEqual(seen.splice(0), timedReply);
  });
});

test("shadow mode hides suggestions from staff and sends the night notice once", async () => {
  const seen = [];
  let now = Date.parse("2026-12-16T09:00:00.000Z");
  const nightText = "Thank you for contacting us. We are closed at the moment. You can place your order on www.graftonflowersqatar.com for delivery tomorrow between 10 AM and 9 PM. Thank you.";
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    typingIndicator: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.SHADOW");
    },
    openaiRequest: () => modelBody(JSON.stringify({
      messages: ["Hello, good afternoon.", "How can I help you?"]
    }))
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const denied = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, staff));
    assert.equal(denied.status, 403);
    const turned = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(turned.status, 200);
    assert.deepEqual(JSON.parse(turned.body.toString("utf8")), { enabled: true });

    await req(port, "POST", "/webhook", recentPayload("97455551212", "day-1", {
      type: "text",
      text: { body: "Hello" }
    }, now));
    assert.equal(seen.some((item) => item && (item.typing_indicator || (item.text && item.text.body))), false);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    const dayChat = disk.chats["97455551212"];
    assert.equal(dayChat.mode, "bot");
    assert.equal(dayChat.order, undefined);
    assert.equal(dayChat.suggestions[0].customerText, "Hello");
    assert.equal(dayChat.suggestions[0].action, "send");
    assert.equal(dayChat.suggestions[0].step, "greeted");
    assert.deepEqual(dayChat.suggestions[0].messages, ["Hello, good afternoon.", "How can I help you?"]);

    const staffView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    assert.equal(staffView.shadow, undefined);
    assert.equal(staffView.chats[0].suggestions, undefined);
    assert.equal(staffView.chats[0].mode, "human");
    const ownerView = JSON.parse((await req(port, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    assert.equal(ownerView.shadow.enabled, true);
    assert.deepEqual(ownerView.chats[0].suggestions[0].messages, ["Hello, good afternoon.", "How can I help you?"]);

    const replied = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "We can help with that."
    }), staff);
    assert.equal(replied.status, 200);
    const exported = JSON.parse((await req(port, "GET", "/api/shadow-export", null, owner)).body.toString("utf8"));
    assert.equal(exported.rows[0].chatId, "1212");
    assert.equal(exported.rows[0].customerMessage, "Hello");
    assert.deepEqual(exported.rows[0].staffReplies, ["We can help with that."]);
    assert.deepEqual(exported.rows[0].botSuggestions, ["Hello, good afternoon.", "How can I help you?"]);
    assert.equal(JSON.stringify(exported).includes("97455551212"), false);
    assert.equal((await req(port, "GET", "/api/shadow-export", null, staff)).status, 403);

    now = Date.parse("2026-12-16T18:50:00.000Z");
    await req(port, "POST", "/webhook", recentPayload("97455551313", "night-1", {
      type: "text",
      text: { body: "Hi" }
    }, now));
    now = Date.parse("2026-12-16T21:30:00.000Z");
    await req(port, "POST", "/webhook", recentPayload("97455551313", "night-2", {
      type: "text",
      text: { body: "I want flowers" }
    }, now));
    const nightSends = seen.filter((item) => item && item.text && item.text.body === nightText);
    assert.equal(nightSends.length, 1);
    assert.equal(nightSends[0].text.preview_url, false);
    const night = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8")).chats["97455551313"];
    assert.equal(night.mode, "bot");
    assert.equal(night.order, undefined);
    assert.equal(night.suggestions.length, 2);
    assert.equal(night.shadowNightWindow, "2026-12-16");
    assert.match(nightText, /tomorrow between 10 AM and 9 PM/);
  });
});

function listedChat(data, id) {
  return data.chats.find((chat) => chat.id === id);
}

function customerPayload(phone, messages) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        field: "messages",
        value: {
          contacts: [{ profile: { name: "Noura" }, wa_id: phone }],
          messages
        }
      }]
    }]
  });
}

test("customer messages stay unread until a teammate opens the chat", async () => {
  let calls = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-unread-"));
  const baseOpts = {
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "",
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    awaitBot: true,
    allowGraphNetwork: false,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false,
    whatsappRequest: () => {
      calls += 1;
      return acceptedGraph("wamid.UNREAD");
    }
  };
  const stamp = Math.floor(Date.now() / 1000) - 60;
  const textMessage = (id, text, offset) => ({
    from: "97455551212",
    id,
    timestamp: String(stamp + offset),
    type: "text",
    text: { body: text }
  });

  fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({
    receivedAt: "2024-03-01T00:00:00.000Z",
    body: JSON.parse(customerPayload("97455551212", [
      textMessage("wamid.OLD", "Already on the desk", -1000)
    ]))
  }) + "\n");

  const first = createServer(baseOpts);
  const port = await listen(first);
  try {
    const hana = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const rami = await session(port, "staff2", STAFF_PASSWORDS.staff2);
    const before = JSON.parse((await req(port, "GET", "/api/messages", null, hana)).body.toString("utf8"));
    assert.equal(listedChat(before, "wa:97455551212").unread, 0);
    assert.deepEqual(listedChat(before, "wa:97455551212").messages.map((m) => m.text), ["Already on the desk"]);
    assert.equal(JSON.stringify(before).includes("seenCustomerIds"), false);
    assert.equal(JSON.stringify(before).includes("wamid."), false);

    const batch = customerPayload("97455551212", [
      textMessage("wamid.A", "Hello", 1),
      textMessage("wamid.A", "Hello", 1),
      textMessage("wamid.B", "Are you open?", 2)
    ]);
    const posted = await req(port, "POST", "/webhook", batch);
    assert.equal(posted.status, 200);
    const again = await req(port, "POST", "/webhook", batch);
    assert.equal(again.status, 200);
    const other = await req(port, "POST", "/webhook", customerPayload("97455551313", [{
      from: "97455551313",
      id: "wamid.OTHER",
      timestamp: String(stamp + 3),
      type: "text",
      text: { body: "Need roses" }
    }]));
    assert.equal(other.status, 200);

    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, hana)).body.toString("utf8"));
    const refreshed = JSON.parse((await req(port, "GET", "/api/messages", null, rami)).body.toString("utf8"));
    const main = listedChat(listed, "wa:97455551212");
    const second = listedChat(listed, "wa:97455551313");
    assert.equal(main.unread, 2);
    assert.equal(second.unread, 1);
    assert.equal(listedChat(refreshed, "wa:97455551212").unread, 2);
    assert.equal(main.mode, "bot");
    assert.deepEqual(main.messages.map((m) => m.text), ["Already on the desk", "Hello", "Are you open?"]);
    assert.equal(JSON.stringify(listed).includes("seenCustomerIds"), false);
    assert.equal(JSON.stringify(listed).includes("wamid."), false);

    fs.appendFileSync(path.join(dir, "replies.jsonl"), JSON.stringify({
      sentAt: new Date().toISOString(),
      phone: "97455551212",
      text: "Hana is checking",
      link: false,
      staffId: "staff1",
      staffName: "Hana"
    }) + "\n");
    const replied = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "This send is not configured"
    }), hana);
    assert.equal(replied.status, 503);
    const withReply = JSON.parse((await req(port, "GET", "/api/messages", null, hana)).body.toString("utf8"));
    const repliedChat = listedChat(withReply, "wa:97455551212");
    assert.equal(repliedChat.unread, 2);
    assert.equal(repliedChat.messages.some((m) => m.from === "agent" && m.text === "Hana is checking"), true);

    const human = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), hana);
    assert.equal(human.status, 200);
    assert.equal(JSON.parse(human.body.toString("utf8")).unread, 2);
    const assigned = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", assignee: "staff2" }), hana);
    assert.equal(assigned.status, 200);
    assert.equal(JSON.parse(assigned.body.toString("utf8")).unread, 2);

    const system = await req(port, "POST", "/webhook", customerPayload("97455551212", [{
      from: "97455551212",
      id: "wamid.SYS",
      timestamp: String(stamp + 4),
      type: "system",
      system: { body: "Customer changed their number" }
    }]));
    assert.equal(system.status, 200);
    const statusOnly = await req(port, "POST", "/webhook", JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ value: { statuses: [{ id: "wamid.A", status: "delivered", recipient_id: "97455551212", timestamp: String(stamp + 5) }] } }] }]
    }));
    assert.equal(statusOnly.status, 200);

    const hidden = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", read: true }));
    assert.equal(hidden.status, 401);
    const missing = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455559999", read: true }), hana);
    assert.equal(missing.status, 404);
    const bad = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", read: false }), hana);
    assert.equal(bad.status, 400);
    const mixed = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", read: true, mode: "bot" }), hana);
    assert.equal(mixed.status, 400);

    const still = JSON.parse((await req(port, "GET", "/api/messages", null, rami)).body.toString("utf8"));
    const beforeOpen = listedChat(still, "wa:97455551212");
    assert.equal(beforeOpen.unread, 2);
    assert.equal(beforeOpen.mode, "human");
    assert.equal(beforeOpen.assignee, "staff2");
    const systemNotes = beforeOpen.messages.filter((m) => m.from === "system").map((m) => m.text);

    const opened = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", read: true }), rami);
    assert.equal(opened.status, 200);
    assert.equal(JSON.parse(opened.body.toString("utf8")).unread, 0);
    const shared = JSON.parse((await req(port, "GET", "/api/messages", null, hana)).body.toString("utf8"));
    const openedChat = listedChat(shared, "wa:97455551212");
    assert.equal(openedChat.unread, 0);
    assert.equal(listedChat(shared, "wa:97455551313").unread, 1);
    assert.equal(openedChat.mode, "human");
    assert.deepEqual(openedChat.messages.filter((m) => m.from === "system").map((m) => m.text), systemNotes);
    assert.equal(calls, 0);

    const replay = await req(port, "POST", "/webhook", batch);
    assert.equal(replay.status, 200);
    const followed = await req(port, "POST", "/webhook", customerPayload("97455551212", [
      textMessage("wamid.C", "Still there", 6)
    ]));
    assert.equal(followed.status, 200);
    const afterFollow = JSON.parse((await req(port, "GET", "/api/messages", null, hana)).body.toString("utf8"));
    assert.equal(listedChat(afterFollow, "wa:97455551212").unread, 1);
    assert.equal(listedChat(afterFollow, "wa:97455551212").mode, "human");
    assert.equal(listedChat(afterFollow, "wa:97455551313").unread, 1);

    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(disk.chats["97455551212"].unread, 1);
    assert.equal(disk.chats["97455551212"].seenCustomerIds.includes("wamid.A"), true);
    assert.equal(disk.chats["97455551212"].seenCustomerIds.includes("wamid.C"), true);
    assert.equal(JSON.stringify(disk).includes(INBOX_PASSWORD), false);
    assert.equal(JSON.stringify(disk).includes(STAFF_PASSWORDS.staff1), false);
    assert.equal(calls, 0);
  } finally {
    await close(first);
  }

  const secondServer = createServer(baseOpts);
  const port2 = await listen(secondServer);
  try {
    const lina = await session(port2, "staff4", STAFF_PASSWORDS.staff4);
    const kept = JSON.parse((await req(port2, "GET", "/api/messages", null, lina)).body.toString("utf8"));
    assert.equal(listedChat(kept, "wa:97455551212").unread, 1);
    assert.equal(listedChat(kept, "wa:97455551313").unread, 1);
    assert.equal(listedChat(kept, "wa:97455551212").mode, "human");
    assert.equal(listedChat(kept, "wa:97455551212").assignee, "staff2");
    const cleared = await req(port2, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", read: true }), lina);
    assert.equal(cleared.status, 200);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8")).chats["97455551212"].unread, 0);
    assert.equal(calls, 0);
  } finally {
    await close(secondServer);
  }

  const third = createServer(baseOpts);
  const port3 = await listen(third);
  try {
    const owner = await session(port3, "owner", INBOX_PASSWORD);
    const finalList = JSON.parse((await req(port3, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    assert.equal(listedChat(finalList, "wa:97455551212").unread, 0);
    assert.equal(listedChat(finalList, "wa:97455551313").unread, 1);
    assert.equal(calls, 0);
  } finally {
    await close(third);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the inbox page can mute its own chime and does not open the first chat", async () => {
  await withServer({ inboxPassword: INBOX_PASSWORD }, async (port) => {
    const page = (await req(port, "GET", "/", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8");
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const notifyJs = (await req(port, "GET", "/notify.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(page, /id="soundBtn"/);
    assert.match(page, /aria-pressed="true"/);
    assert.match(page, /Mute the new-message sound/);
    assert.match(page, /src="\/notify.js"/);
    assert.match(js, /AudioContext/);
    assert.match(js, /webkitAudioContext/);
    assert.match(js, /read:\s*true/);
    assert.match(js, /Select a conversation/);
    assert.equal((js.match(/selectChat\(/g) || []).length, 2);
    assert.match(js, /hashchange/);
    assert.doesNotMatch(js, /hashchange[\s\S]{0,160}selectChat/);
    assert.doesNotMatch(js, /selectChat\(\s*(?:items|chats|received|visible\(\))\[0\]/);
    assert.doesNotMatch(js, /new Audio\(/);
    assert.match(js, /audio class="voice"/);
    assert.doesNotMatch(notifyJs, /https?:\/\/\S+\.(?:mp3|wav|ogg)/);
    assert.match(css, /\.chat-item\.unread-chat \.chat-name/);
    assert.match(css, /\.unread\{/);
  });
});

test("the inbox sidebar keeps customer chats in view and tucks owner tools away", async () => {
  await withServer({ inboxPassword: INBOX_PASSWORD }, async (port) => {
    const page = (await req(port, "GET", "/", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8");
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(page, /<h1>Grafton<\/h1>/);
    assert.match(page, /id="who"/);
    assert.match(page, /id="chatSearch"/);
    assert.match(page, /id="filterBtn"/);
    assert.match(page, /id="filterMenu"/);
    assert.match(page, /id="ownerSettingsBtn"/);
    assert.match(page, /id="ownerModal"/);
    assert.match(page, /Owner settings/);
    assert.match(page, /id="shadowEnabled"/);
    assert.match(page, /Export comparison/);
    assert.match(page, /Learn lessons/);
    assert.match(page, /id="lessonsList"/);
    assert.match(page, /Needs human/);
    assert.match(page, /Product question/);
    assert.doesNotMatch(page, /Doha · WhatsApp/);
    assert.doesNotMatch(page, /Closed now/);
    assert.doesNotMatch(page, /Sound on/);
    assert.doesNotMatch(page, /New customer messages/);
    assert.doesNotMatch(page, /data-f="whatsapp"/);
    assert.doesNotMatch(page, /class="sound-row"/);
    assert.match(js, /role !== "owner"/);
    assert.match(js, /Filter \("/);
    assert.match(js, /\/api\/shadow-export/);
    assert.match(js, /chatSearch/);
    assert.match(css, /\.modal\[hidden\]\{display:none\}/);
    assert.match(css, /\.filter-menu\[hidden\]\{display:none\}/);
    assert.match(css, /\.shadow-badge\{/);
    assert.match(css, /\.side-head button\.ghost\.head-icon\{[^}]*padding:0/);
    assert.match(css, /\.side-head \.head-icon svg\{[^}]*width:18px;height:18px/);
    assert.match(page, /id="shadowBadge"/);
    assert.match(page, /width="18" height="18"/);
  });
});

const TINY_JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/2gAIAQEAAD8A+//Z", "base64");
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const TINY_WEBP = Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64");

function imageWebhook(phone, id, image, atMs) {
  return recentPayload(phone, id, { type: "image", image }, atMs);
}

function imageReply(id, bytes, mimeType, caption) {
  const body = { id, mimeType, data: bytes.toString("base64") };
  if (caption != null) body.caption = caption;
  return JSON.stringify(body);
}

test("incoming WhatsApp photos are stored, shown, and served only to a signed-in session", async () => {
  const fetched = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: () => acceptedGraph("wamid.BOT"),
    mediaRequest: ({ mediaId, token }) => {
      fetched.push({ mediaId, token });
      if (mediaId === "png-photo") return { mimeType: "image/png", bytes: TINY_PNG };
      if (mediaId === "webp-photo") return { mimeType: "image/webp", base64: TINY_WEBP.toString("base64") };
      if (mediaId === "bad-photo") return { mimeType: "image/jpeg", bytes: Buffer.from("not an image!!") };
      if (mediaId === "boom") throw new Error("meta down");
      return { mimeType: "image/jpeg", bytes: TINY_JPEG };
    }
  }, async (port, dir) => {
    const auth = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const hidden = await req(port, "POST", "/webhook", imageWebhook("97455551212", "wamid.PHOTO", {
      id: "MEDIA_ID_SECRET",
      mime_type: "image/jpeg",
      caption: "Bouquet photo <script>"
    }, now));
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.toString("utf8"), "EVENT_RECEIVED");

    const closed = await req(port, "GET", "/api/messages");
    assert.equal(closed.status, 401);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(chat.unread, 1);
    const photo = chat.messages.find((item) => item.type === "image");
    assert.equal(photo.from, "customer");
    assert.equal(photo.text, "Image: Bouquet photo <script>");
    assert.equal(photo.image.caption, "Bouquet photo <script>");
    assert.match(photo.image.url, /^\/api\/media\/[a-f0-9]{32}\.jpg$/);
    assert.equal(photo.image.mimeType, "image/jpeg");
    const raw = JSON.stringify(listed);
    assert.equal(raw.includes("MEDIA_ID_SECRET"), false);
    assert.equal(raw.includes("unit-test-token"), false);
    assert.equal(raw.includes("wamid."), false);

    const fileUrl = photo.image.url;
    const denied = await req(port, "GET", fileUrl);
    assert.equal(denied.status, 401);
    assert.equal(denied.body.includes(TINY_JPEG), false);
    const headDenied = await req(port, "HEAD", fileUrl);
    assert.equal(headDenied.status, 401);
    assert.equal(headDenied.body.length, 0);
    const served = await req(port, "GET", fileUrl, null, auth);
    assert.equal(served.status, 200);
    assert.equal(served.headers["content-type"], "image/jpeg");
    assert.equal(served.headers["x-content-type-options"], "nosniff");
    assert.match(served.headers["cache-control"], /private/);
    assert.deepEqual(served.body, TINY_JPEG);
    const head = await req(port, "HEAD", fileUrl, null, auth);
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    assert.equal(Number(head.headers["content-length"]), TINY_JPEG.length);

    const again = await req(port, "POST", "/webhook", imageWebhook("97455551212", "wamid.PHOTO", {
      id: "MEDIA_ID_SECRET",
      mime_type: "image/jpeg",
      caption: "Bouquet photo <script>"
    }, now));
    assert.equal(again.status, 200);
    assert.equal(fetched.filter((item) => item.mediaId === "MEDIA_ID_SECRET").length, 1);
    assert.equal(fetched.every((item) => item.token === "unit-test-token"), true);
    const once = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(once.chats[0].messages.filter((item) => item.type === "image").length, 1);
    assert.equal(once.chats[0].unread, 1);

    await req(port, "POST", "/webhook", imageWebhook("97455551212", "wamid.PNG", {
      id: "png-photo",
      mime_type: "image/png"
    }, now + 1000));
    await req(port, "POST", "/webhook", imageWebhook("97455551212", "wamid.WEBP", {
      id: "webp-photo",
      mime_type: "image/webp",
      caption: "Soft pink"
    }, now + 2000));
    const more = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const png = more.chats[0].messages.find((item) => item.image && item.image.mimeType === "image/png");
    const webp = more.chats[0].messages.find((item) => item.image && item.image.mimeType === "image/webp");
    assert.match(png.image.url, /\.png$/);
    assert.equal(png.text, "Image");
    assert.equal(png.image.caption, "");
    assert.deepEqual((await req(port, "GET", png.image.url, null, auth)).body, TINY_PNG);
    assert.match(webp.image.url, /\.webp$/);
    assert.equal(webp.image.caption, "Soft pink");
    assert.deepEqual((await req(port, "GET", webp.image.url, null, auth)).body, TINY_WEBP);

    const outside = path.join(dir, "outside.jpg");
    await req(port, "POST", "/webhook", imageWebhook("97455551313", "wamid.TRAVERSAL", {
      id: "../outside",
      mime_type: "image/jpeg",
      caption: "nope"
    }, now));
    await req(port, "POST", "/webhook", imageWebhook("97455551313", "wamid.BAD", {
      id: "bad-photo",
      mime_type: "image/jpeg",
      caption: "still here"
    }, now));
    await req(port, "POST", "/webhook", imageWebhook("97455551414", "wamid.BOOM", {
      id: "boom",
      mime_type: "image/jpeg"
    }, now));
    assert.equal(fs.existsSync(outside), false);
    const kept = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const broken = kept.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(broken.messages.some((item) => item.text === "Image: nope"), true);
    assert.equal(broken.messages.some((item) => item.text === "Image: still here" && item.type === "image" && !item.image.url), true);
    const boom = kept.chats.find((item) => item.id === "wa:97455551414");
    assert.equal(boom.messages[0].type, "image");
    assert.equal(boom.messages[0].text, "Image");
    assert.equal(boom.unread, 1);
    assert.equal(JSON.stringify(kept).includes("../outside"), false);

    for (const target of [
      "/api/media",
      "/api/media/",
      "/api/media/..%2f..%2foutside.jpg",
      "/api/media/%2e%2e%2foutside.jpg",
      "/api/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg",
      "/api/media/not-a-file",
      fileUrl + ".txt"
    ]) {
      const probed = await req(port, "GET", target, null, auth);
      assert.notEqual(probed.status, 200, target);
      assert.equal(probed.body.includes(TINY_JPEG), false, target);
    }
    const slipped = await req(port, "GET", "/api/media/" + path.basename(fileUrl), null, {});
    assert.equal(slipped.status, 401);

    const mediaRoot = path.join(dir, "media");
    const names = fs.readdirSync(mediaRoot).filter((name) => !name.startsWith("."));
    assert.ok(names.every((name) => /^[a-f0-9]{32}\.(jpg|png|webp)$/.test(name)));
    assert.equal(names.some((name) => name.includes("MEDIA") || name.includes("..")), false);
  });
});

test("a photo download from the Cloud API metadata url is stored without following another host", async () => {
  let mockPort = 0;
  const seen = [];
  const mock = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url === "/v27.0/okgraph1") {
      const body = JSON.stringify({
        url: "http://127.0.0.1:" + mockPort + "/files/rose.jpg",
        mime_type: "image/jpeg",
        file_size: TINY_JPEG.length,
        id: "okgraph1"
      });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (req.url === "/files/rose.jpg") {
      assert.equal(req.headers.authorization, "Bearer unit-test-token");
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": TINY_JPEG.length });
      res.end(TINY_JPEG);
      return;
    }
    if (req.url === "/v27.0/evilgraph") {
      const body = JSON.stringify({ url: "https://evil.example/secret.jpg", mime_type: "image/jpeg", id: "evilgraph" });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (req.url === "/v27.0/hugegraph") {
      const body = JSON.stringify({
        url: "http://127.0.0.1:" + mockPort + "/files/huge.jpg",
        mime_type: "image/jpeg",
        file_size: 6 * 1024 * 1024,
        id: "hugegraph"
      });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end("no");
  });
  mockPort = await listen(mock);
  try {
    const now = Date.parse("2026-12-16T09:00:00.000Z");
    await withServer({
      inboxPassword: INBOX_PASSWORD,
      accessToken: "unit-test-token",
      allowGraphNetwork: true,
      graphBaseUrl: "http://127.0.0.1:" + mockPort + "/v27.0",
      awaitBot: true,
      catalog: [],
      allowCatalogNetwork: false,
      clock: () => now,
      whatsappRequest: () => acceptedGraph("wamid.GRAPH")
    }, async (port) => {
      const auth = await session(port, "inbox", INBOX_PASSWORD);
      for (const [id, imageId, caption] of [
        ["wamid.OK", "okgraph1", "From Meta"],
        ["wamid.EVIL", "evilgraph", "Blocked host"],
        ["wamid.HUGE", "hugegraph", "Too big"]
      ]) {
        const posted = await req(port, "POST", "/webhook", imageWebhook("97455551212", id, {
          id: imageId,
          mime_type: "image/jpeg",
          caption
        }, now));
        assert.equal(posted.status, 200);
      }
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const messages = listed.chats[0].messages.filter((item) => item.from === "customer" && item.type === "image");
      assert.equal(messages.length, 3);
      const ok = messages.find((item) => item.image.caption === "From Meta");
      assert.match(ok.image.url, /\.jpg$/);
      assert.deepEqual((await req(port, "GET", ok.image.url, null, auth)).body, TINY_JPEG);
      assert.equal(messages.find((item) => item.image.caption === "Blocked host").image.url, undefined);
      assert.equal(messages.find((item) => item.image.caption === "Too big").image.url, undefined);
      assert.equal(JSON.stringify(listed).includes("unit-test-token"), false);
      assert.equal(JSON.stringify(listed).includes("okgraph1"), false);
      assert.equal(seen.includes("/files/huge.jpg"), false);
      assert.equal(seen.some((url) => url.includes("evil.example")), false);
    });
  } finally {
    await close(mock);
  }
});

test("staff can send a photo, and a text reply still works", async () => {
  const uploads = [];
  const sent = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    whatsappRequest: (info) => {
      sent.push(info);
      return acceptedGraph("wamid.OUT");
    },
    mediaUpload: (info) => {
      uploads.push(info);
      return { status: 200, body: { id: "uploaded-media-" + uploads.length } };
    }
  }, async (port, dir) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Do you have red roses?");
    const auth = await session(port, "staff2", STAFF_PASSWORDS.staff2);
    const headers = Object.assign({ "Content-Type": "application/json" }, auth);
    const before = sent.length;

    const hidden = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", TINY_JPEG, "image/jpeg", "On the way"));
    assert.equal(hidden.status, 401);
    assert.equal(uploads.length, 0);

    const wrongType = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", TINY_PNG, "image/jpeg", "mismatch"), headers);
    assert.equal(wrongType.status, 400);
    assert.equal(JSON.parse(wrongType.body.toString("utf8")).error, "invalid_image");
    const html = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", Buffer.from("<html>not</html>"), "image/png"), headers);
    assert.equal(html.status, 400);
    const webp = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", TINY_WEBP, "image/webp", ""), headers);
    assert.equal(webp.status, 200);
    const tooBig = Buffer.alloc(5 * 1024 * 1024 + 1, 0);
    tooBig[0] = 0xff; tooBig[1] = 0xd8; tooBig[2] = 0xff;
    const oversized = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", tooBig, "image/jpeg"), headers);
    assert.equal(oversized.status, 400);
    const missing = await req(port, "POST", "/api/reply-image", imageReply("wa:97455559999", TINY_JPEG, "image/jpeg", "Hi"), headers);
    assert.equal(missing.status, 404);
    const caption = "a".repeat(1025);
    const longCaption = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", TINY_JPEG, "image/jpeg", caption), headers);
    assert.equal(longCaption.status, 400);
    assert.equal(uploads.length, 1);

    const jpeg = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", TINY_JPEG, "image/jpeg", "On the way <b>"), headers);
    assert.equal(jpeg.status, 200);
    assert.deepEqual(JSON.parse(jpeg.body.toString("utf8")), { ok: true });
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].mimeType, "image/webp");
    assert.equal(uploads[1].url, "https://graph.facebook.com/v27.0/1441636122374099/media");
    assert.equal(uploads[1].token, "unit-test-token");
    assert.equal(uploads[1].mimeType, "image/jpeg");
    assert.equal(uploads[1].filename, "photo.jpg");
    assert.deepEqual(uploads[1].bytes, TINY_JPEG);
    const imageSend = sent.slice(before).filter((item) => item.payload && item.payload.type === "image");
    assert.equal(imageSend.length, 2);
    assert.equal(imageSend[0].payload.image.id, "uploaded-media-1");
    assert.equal(imageSend[0].payload.image.caption, undefined);
    assert.equal(imageSend[1].payload.to, "+97455551212");
    assert.equal(imageSend[1].payload.image.id, "uploaded-media-2");
    assert.equal(imageSend[1].payload.image.caption, "On the way <b>");

    const text = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "The roses are ready."
    }), headers);
    assert.equal(text.status, 200);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    const photos = chat.messages.filter((item) => item.type === "image");
    assert.equal(photos.length, 2);
    const jpegMsg = photos.find((item) => item.image && item.image.caption === "On the way <b>");
    const webpMsg = photos.find((item) => item.image && item.image.mimeType === "image/webp");
    assert.equal(jpegMsg.from, "agent");
    assert.equal(jpegMsg.staffId, "staff2");
    assert.equal(jpegMsg.staffName, "Rami");
    assert.equal(jpegMsg.text, "Image: On the way <b>");
    assert.match(jpegMsg.image.url, /\.jpg$/);
    assert.deepEqual((await req(port, "GET", jpegMsg.image.url, null, auth)).body, TINY_JPEG);
    assert.equal(webpMsg.image.caption, "");
    assert.match(webpMsg.image.url, /\.webp$/);
    assert.deepEqual((await req(port, "GET", webpMsg.image.url, null, auth)).body, TINY_WEBP);
    assert.equal(chat.messages[chat.messages.length - 1].text, "The roses are ready.");
    assert.equal(JSON.stringify(listed).includes("uploaded-media-"), false);
    assert.equal(JSON.stringify(listed).includes("unit-test-token"), false);
    const replies = fs.readFileSync(path.join(dir, "replies.jsonl"), "utf8");
    assert.match(replies, /"staffId":"staff2"/);
    assert.match(replies, /"staffName":"Rami"/);
    assert.equal(replies.includes("uploaded-media-"), false);
    assert.equal(replies.includes("unit-test-token"), false);
    assert.equal(replies.includes(STAFF_PASSWORDS.staff2), false);

    const method = await req(port, "GET", "/api/reply-image", null, auth);
    assert.equal(method.status, 405);
    const open = await req(port, "GET", "/api/reply-image");
    assert.equal(open.status, 401);
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(js, /\/api\/reply-image/);
    assert.match(js, /Attach photo/);
    assert.match(js, /📷 Photo/);
    assert.match(js, /Choose a JPEG, PNG, or WebP image/);
    assert.match(js, /That image is larger than 5 MB/);
    assert.match(js, /The photo was not sent/);
    assert.match(css, /\.photo-preview\[hidden\]/);
    assert.match(css, /img\.photo/);
  });
});

test("sending a photo is refused when WhatsApp sending is not configured", async () => {
  let uploads = 0;
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "",
    mediaUpload: () => {
      uploads += 1;
      return { status: 200, body: { id: "nope" } };
    }
  }, async (port) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Hello");
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const sent = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", TINY_JPEG, "image/jpeg", "Hi"), Object.assign({
      "Content-Type": "application/json"
    }, auth));
    assert.equal(sent.status, 503);
    assert.equal(JSON.parse(sent.body.toString("utf8")).error, "sending_not_configured");
    assert.equal(uploads, 0);
    const text = await req(port, "POST", "/api/reply", JSON.stringify({ id: "wa:97455551212", text: "Still text" }), auth);
    assert.equal(text.status, 503);
  });
});

test("the media upload posts multipart bytes and then sends the image id", async () => {
  const calls = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      calls.push({
        url: req.url,
        type: String(req.headers["content-type"] || ""),
        authorization: req.headers.authorization || "",
        body
      });
      if (String(req.headers["content-type"] || "").startsWith("multipart/form-data")) {
        const json = Buffer.from(JSON.stringify({ id: "local-media-9" }));
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": json.length });
        res.end(json);
        return;
      }
      const json = Buffer.from(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.LOCAL" }] }));
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": json.length });
      res.end(json);
    });
  });
  const mockPort = await listen(mock);
  try {
    const mediaUrl = "http://127.0.0.1:" + mockPort + "/v27.0/1441636122374099/media";
    const messagesUrl = "http://127.0.0.1:" + mockPort + "/v27.0/1441636122374099/messages";
    await withServer({
      inboxPassword: INBOX_PASSWORD,
      accessToken: "unit-test-token",
      allowGraphNetwork: true,
      graphMediaUrl: mediaUrl,
      graphMessagesUrl: messagesUrl,
      awaitBot: true,
      catalog: [],
      allowCatalogNetwork: false
    }, async (port) => {
      await seedInbound(port, "97455551212", "wamid.IN", "Need a bouquet");
      const auth = await session(port, "inbox", INBOX_PASSWORD);
      const sent = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", TINY_PNG, "image/png", "Pink roses"), Object.assign({
        "Content-Type": "application/json"
      }, auth));
      assert.equal(sent.status, 200, sent.body.toString("utf8"));
      const upload = calls.find((item) => item.url.endsWith("/media"));
      assert.ok(upload);
      assert.equal(upload.authorization, "Bearer unit-test-token");
      assert.match(upload.type, /multipart\/form-data/);
      assert.equal(upload.body.includes(TINY_PNG), true);
      assert.match(upload.body.toString("latin1"), /name="messaging_product"\r\n\r\nwhatsapp/);
      assert.match(upload.body.toString("latin1"), /name="type"\r\n\r\nimage\/png/);
      assert.match(upload.body.toString("latin1"), /filename="photo\.png"/);
      assert.equal(upload.body.includes("unit-test-token"), false);
      const message = calls.filter((item) => item.url.endsWith("/messages")).map((item) => JSON.parse(item.body.toString("utf8"))).find((item) => item.type === "image");
      assert.ok(message);
      assert.equal(message.to, "+97455551212");
      assert.deepEqual(message.image, { id: "local-media-9", caption: "Pink roses" });
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const photo = listed.chats[0].messages.find((item) => item.type === "image");
      assert.equal(photo.staffName, "Owner");
      assert.equal(photo.image.caption, "Pink roses");
      assert.deepEqual((await req(port, "GET", photo.image.url, null, auth)).body, TINY_PNG);
      assert.equal(JSON.stringify(listed).includes("local-media-9"), false);
    });
  } finally {
    await close(mock);
  }
});

test("photos stay in the chat for shadow mode and bot mode and still mark the chat unread", async () => {
  const seen = [];
  const asked = [];
  let now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    typingIndicator: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.MODE");
    },
    mediaRequest: () => ({ mimeType: "image/jpeg", bytes: TINY_JPEG }),
    openaiRequest: (info) => {
      const raw = JSON.stringify(info.payload);
      asked.push(raw);
      if (raw.includes("Required meaning")) {
        return modelBody(JSON.stringify({
          messages: ["Unfortunately this arrangement is unavailable at the moment.", "Pearl is available (QAR 550)."]
        }));
      }
      return modelBody(JSON.stringify({ action: "reply", available: false, suggestions: ["Pearl"] }));
    }
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const enabled = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(enabled.status, 200);
    const day = await req(port, "POST", "/webhook", imageWebhook("97455551212", "shadow-photo", {
      id: "shadow-photo",
      mime_type: "image/jpeg",
      caption: "Do you have this one?"
    }, now));
    assert.equal(day.status, 200);
    assert.equal(seen.some((item) => item && (item.type === "image" || item.type === "text" || item.typing_indicator)), false);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(disk.chats["97455551212"].unread, 1);
    assert.equal(disk.chats["97455551212"].suggestions[0].customerText, "Image: Do you have this one?");
    const staffView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const shadowChat = staffView.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(shadowChat.suggestions, undefined);
    assert.equal(shadowChat.mode, "human");
    assert.equal(shadowChat.unread, 1);
    const shadowPhoto = shadowChat.messages.find((item) => item.type === "image");
    assert.equal(shadowPhoto.text, "Image: Do you have this one?");
    assert.match(shadowPhoto.image.url, /\.jpg$/);
    assert.deepEqual((await req(port, "GET", shadowPhoto.image.url, null, staff)).body, TINY_JPEG);
    const ownerView = JSON.parse((await req(port, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    assert.equal(ownerView.chats[0].suggestions[0].customerText, "Image: Do you have this one?");

    const off = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: false }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(off.status, 200);
    const botPhoto = await req(port, "POST", "/webhook", imageWebhook("97455551313", "bot-photo", {
      id: "bot-photo",
      mime_type: "image/jpeg",
      caption: "Do you have this one?"
    }, now));
    assert.equal(botPhoto.status, 200);
    const botView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const live = botView.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(live.mode, "bot");
    assert.equal(live.unread, 1);
    const customer = live.messages.find((item) => item.from === "customer" && item.type === "image");
    assert.ok(customer);
    assert.equal(customer.image.caption, "Do you have this one?");
    assert.match(customer.image.url, /\.jpg$/);
    assert.ok(live.messages.some((item) => item.from === "agent"));
    assert.ok(asked.some((raw) => raw.includes(TINY_JPEG.toString("base64"))));
    assert.equal(seen.some((item) => item && item.type === "text"), true);

    const read = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551313", read: true }), staff);
    assert.equal(read.status, 200);
    assert.equal(JSON.parse(read.body.toString("utf8")).unread, 0);
    const follow = await req(port, "POST", "/webhook", imageWebhook("97455551313", "bot-photo-2", {
      id: "bot-photo-2",
      mime_type: "image/jpeg"
    }, now + 60000));
    assert.equal(follow.status, 200);
    const after = JSON.parse((await req(port, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    assert.equal(after.chats.find((item) => item.id === "wa:97455551313").unread, 1);
    assert.equal(after.chats.find((item) => item.id === "wa:97455551313").messages.filter((item) => item.type === "image" && item.from === "customer").length, 2);

    const human = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551313", mode: "human" }), staff);
    assert.equal(human.status, 200);
    const before = seen.length;
    const quiet = await req(port, "POST", "/webhook", imageWebhook("97455551313", "human-photo", {
      id: "human-photo",
      mime_type: "image/jpeg",
      caption: "Another bouquet"
    }, now + 120000));
    assert.equal(quiet.status, 200);
    assert.equal(seen.length, before);
    const paused = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const pausedChat = paused.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(pausedChat.mode, "human");
    assert.ok(pausedChat.messages.some((item) => item.image && item.image.caption === "Another bouquet"));
    const page = (await req(port, "GET", "/", null, staff)).body.toString("utf8");
    assert.doesNotMatch(page, /Sample chats are placeholders/);
    assert.doesNotMatch(page, /sample-banner/);
  });
});

const TINY_OGG = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(28, 7)]);
const TINY_MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(28, 3)]);

function audioWebhook(phone, id, audio, atMs) {
  return recentPayload(phone, id, { type: "audio", audio }, atMs);
}

async function waitFor(fn, timeoutMs) {
  const start = Date.now();
  let last;
  while (Date.now() - start < (timeoutMs || 2000)) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return last;
}

test("incoming WhatsApp voice notes are stored, shown, and served only to a signed-in session", async () => {
  const fetched = [];
  const now = Date.parse("2026-12-20T00:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: () => acceptedGraph("wamid.BOT"),
    mediaRequest: ({ mediaId, token, kind }) => {
      fetched.push({ mediaId, token, kind });
      if (mediaId === "mp3-note") return { mimeType: "audio/mpeg", bytes: TINY_MP3 };
      if (mediaId === "bad-note") return { mimeType: "audio/ogg", bytes: Buffer.from("not an audio file") };
      if (mediaId === "boom-note") throw new Error("meta down");
      return { mimeType: "audio/ogg; codecs=opus", bytes: TINY_OGG };
    }
  }, async (port, dir) => {
    const auth = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const hidden = await req(port, "POST", "/webhook", audioWebhook("97455551212", "wamid.VOICE", {
      id: "MEDIA_ID_VOICE",
      mime_type: "audio/ogg; codecs=opus",
      voice: true
    }, now));
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.toString("utf8"), "EVENT_RECEIVED");

    const closed = await req(port, "GET", "/api/messages");
    assert.equal(closed.status, 401);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(chat.unread, 1);
    const voice = chat.messages.find((item) => item.type === "audio");
    assert.equal(voice.from, "customer");
    assert.equal(voice.text, "Voice message");
    assert.match(voice.audio.url, /^\/api\/media\/[a-f0-9]{32}\.ogg$/);
    assert.equal(voice.audio.mimeType, "audio/ogg");
    const raw = JSON.stringify(listed);
    assert.equal(raw.includes("MEDIA_ID_VOICE"), false);
    assert.equal(raw.includes("unit-test-token"), false);
    assert.equal(raw.includes("wamid."), false);

    const fileUrl = voice.audio.url;
    const denied = await req(port, "GET", fileUrl);
    assert.equal(denied.status, 401);
    assert.equal(denied.body.includes(TINY_OGG), false);
    const headDenied = await req(port, "HEAD", fileUrl);
    assert.equal(headDenied.status, 401);
    const served = await req(port, "GET", fileUrl, null, auth);
    assert.equal(served.status, 200);
    assert.equal(served.headers["content-type"], "audio/ogg");
    assert.equal(served.headers["x-content-type-options"], "nosniff");
    assert.match(served.headers["cache-control"], /private/);
    assert.equal(served.headers["accept-ranges"], "bytes");
    assert.deepEqual(served.body, TINY_OGG);
    const ranged = await req(port, "GET", fileUrl, null, Object.assign({ Range: "bytes=0-3" }, auth));
    assert.equal(ranged.status, 206);
    assert.deepEqual(ranged.body, TINY_OGG.subarray(0, 4));
    const head = await req(port, "HEAD", fileUrl, null, auth);
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    assert.equal(Number(head.headers["content-length"]), TINY_OGG.length);

    const again = await req(port, "POST", "/webhook", audioWebhook("97455551212", "wamid.VOICE", {
      id: "MEDIA_ID_VOICE",
      mime_type: "audio/ogg; codecs=opus",
      voice: true
    }, now));
    assert.equal(again.status, 200);
    assert.equal(fetched.filter((item) => item.mediaId === "MEDIA_ID_VOICE").length, 1);
    assert.equal(fetched.every((item) => item.token === "unit-test-token" && item.kind === "audio"), true);

    await req(port, "POST", "/webhook", audioWebhook("97455551212", "wamid.MP3", {
      id: "mp3-note",
      mime_type: "audio/mpeg"
    }, now + 1000));
    const more = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const mp3 = more.chats[0].messages.find((item) => item.audio && item.audio.mimeType === "audio/mpeg");
    assert.match(mp3.audio.url, /\.mp3$/);
    assert.equal(mp3.text, "Voice message");
    assert.deepEqual((await req(port, "GET", mp3.audio.url, null, auth)).body, TINY_MP3);
    assert.equal(more.chats[0].unread, 2);

    const opened = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", read: true }), Object.assign({
      "Content-Type": "application/json"
    }, auth));
    assert.equal(opened.status, 200);
    assert.equal(JSON.parse(opened.body.toString("utf8")).unread, 0);

    const outside = path.join(dir, "outside.ogg");
    await req(port, "POST", "/webhook", audioWebhook("97455551313", "wamid.TRAVERSAL", {
      id: "../outside",
      mime_type: "audio/ogg"
    }, now));
    await req(port, "POST", "/webhook", audioWebhook("97455551313", "wamid.BAD", {
      id: "bad-note",
      mime_type: "audio/ogg"
    }, now));
    await req(port, "POST", "/webhook", audioWebhook("97455551414", "wamid.BOOM", {
      id: "boom-note",
      mime_type: "audio/ogg",
      voice: true
    }, now));
    assert.equal(fs.existsSync(outside), false);
    const kept = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const broken = kept.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(broken.messages.some((item) => item.type === "audio" && item.text === "Voice message" && item.audio && !item.audio.url), true);
    assert.equal(broken.unread, 2);
    const boom = kept.chats.find((item) => item.id === "wa:97455551414");
    assert.equal(boom.messages[0].type, "audio");
    assert.equal(boom.messages[0].text, "Voice message");
    assert.equal(boom.messages[0].audio.url, undefined);
    assert.equal(boom.unread, 1);
    assert.equal(JSON.stringify(kept).includes("../outside"), false);

    for (const target of [
      "/api/media",
      "/api/media/",
      "/api/media/..%2f..%2foutside.ogg",
      "/api/media/%2e%2e%2foutside.ogg",
      "/api/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.ogg",
      "/api/media/not-a-file",
      fileUrl + ".txt"
    ]) {
      const probed = await req(port, "GET", target, null, auth);
      assert.notEqual(probed.status, 200, target);
      assert.equal(probed.body.includes(TINY_OGG), false, target);
    }

    const mediaRoot = path.join(dir, "media");
    const names = fs.readdirSync(mediaRoot).filter((name) => !name.startsWith("."));
    assert.ok(names.every((name) => /^[a-f0-9]{32}\.(ogg|mp3|m4a|aac|amr)$/.test(name)));
    assert.equal(names.some((name) => name.includes("MEDIA") || name.includes("..")), false);

    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(js, /Voice message/);
    assert.match(js, /This voice note couldn\\'t be loaded/);
    assert.match(js, /audio class="voice"/);
    assert.match(css, /audio\.voice/);
    assert.doesNotMatch(js, /reply-audio|Attach voice|Send voice/);
  });
});

test("a voice note download from the Cloud API metadata url is stored without following another host", async () => {
  let mockPort = 0;
  const seen = [];
  const mock = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url === "/v27.0/okvoice1") {
      const body = JSON.stringify({
        url: "http://127.0.0.1:" + mockPort + "/files/note.ogg",
        mime_type: "audio/ogg; codecs=opus",
        file_size: TINY_OGG.length,
        id: "okvoice1"
      });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (req.url === "/files/note.ogg") {
      assert.equal(req.headers.authorization, "Bearer unit-test-token");
      res.writeHead(200, { "Content-Type": "audio/ogg", "Content-Length": TINY_OGG.length });
      res.end(TINY_OGG);
      return;
    }
    if (req.url === "/v27.0/evilvoice") {
      const body = JSON.stringify({ url: "https://evil.example/secret.ogg", mime_type: "audio/ogg", id: "evilvoice" });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (req.url === "/v27.0/hugevoice") {
      const body = JSON.stringify({
        url: "http://127.0.0.1:" + mockPort + "/files/huge.ogg",
        mime_type: "audio/ogg",
        file_size: 17 * 1024 * 1024,
        id: "hugevoice"
      });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end("no");
  });
  mockPort = await listen(mock);
  try {
    const now = Date.parse("2026-12-20T00:00:00.000Z");
    await withServer({
      inboxPassword: INBOX_PASSWORD,
      accessToken: "unit-test-token",
      allowGraphNetwork: true,
      graphBaseUrl: "http://127.0.0.1:" + mockPort + "/v27.0",
      awaitBot: true,
      catalog: [],
      allowCatalogNetwork: false,
      clock: () => now,
      whatsappRequest: () => acceptedGraph("wamid.GRAPH")
    }, async (port) => {
      const auth = await session(port, "inbox", INBOX_PASSWORD);
      for (const [id, audioId] of [
        ["wamid.OK", "okvoice1"],
        ["wamid.EVIL", "evilvoice"],
        ["wamid.HUGE", "hugevoice"]
      ]) {
        const posted = await req(port, "POST", "/webhook", audioWebhook("97455551212", id, {
          id: audioId,
          mime_type: "audio/ogg; codecs=opus",
          voice: true
        }, now));
        assert.equal(posted.status, 200);
      }
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const messages = listed.chats[0].messages.filter((item) => item.from === "customer" && item.type === "audio");
      assert.equal(messages.length, 3);
      const ok = messages.find((item) => item.audio && item.audio.url);
      assert.match(ok.audio.url, /\.ogg$/);
      assert.deepEqual((await req(port, "GET", ok.audio.url, null, auth)).body, TINY_OGG);
      assert.equal(messages.filter((item) => item.audio && item.audio.url).length, 1);
      assert.equal(JSON.stringify(listed).includes("unit-test-token"), false);
      assert.equal(JSON.stringify(listed).includes("okvoice1"), false);
      assert.equal(seen.includes("/files/huge.ogg"), false);
      assert.equal(seen.some((url) => url.includes("evil.example")), false);
    });
  } finally {
    await close(mock);
  }
});

test("a stored voice note can be recovered from the saved media id after restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-voice-recover-"));
  const now = Date.parse("2026-12-19T22:27:00.000Z");
  const payload = JSON.parse(audioWebhook("97455555428", "wamid.OLDVOICE", {
    id: "saved-voice-id",
    mime_type: "audio/ogg; codecs=opus",
    voice: true
  }, now));
  fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({
    receivedAt: new Date(now).toISOString(),
    body: payload
  }) + "\n");
  const fetched = [];
  const server = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    allowGraphNetwork: false,
    allowCatalogNetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false,
    awaitBot: true,
    catalog: [],
    clock: () => now,
    mediaRequest: ({ mediaId, token, kind }) => {
      fetched.push({ mediaId, token, kind });
      return { mimeType: "audio/ogg", bytes: TINY_OGG };
    }
  });
  const port = await listen(server);
  try {
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const recovered = await waitFor(async () => {
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const chat = listed.chats.find((item) => item.id === "wa:97455555428");
      const voice = chat && chat.messages.find((item) => item.type === "audio");
      return voice && voice.audio && voice.audio.url ? { listed, voice } : null;
    });
    assert.ok(recovered);
    assert.equal(recovered.voice.text, "Voice message");
    assert.match(recovered.voice.audio.url, /\.ogg$/);
    assert.deepEqual((await req(port, "GET", recovered.voice.audio.url, null, auth)).body, TINY_OGG);
    assert.equal(fetched.some((item) => item.mediaId === "saved-voice-id" && item.kind === "audio"), true);
    assert.equal(JSON.stringify(recovered.listed).includes("saved-voice-id"), false);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("voice notes stay in the chat for shadow mode and bot mode and still mark the chat unread", async () => {
  const seen = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    typingIndicator: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.MODE");
    },
    mediaRequest: ({ kind }) => kind === "audio"
      ? { mimeType: "audio/ogg", bytes: TINY_OGG }
      : { mimeType: "image/jpeg", bytes: TINY_JPEG },
    openaiRequest: () => modelBody(JSON.stringify({
      messages: ["Kindly type your message so we can assist you."]
    }))
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const enabled = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(enabled.status, 200);
    const day = await req(port, "POST", "/webhook", audioWebhook("97455551212", "shadow-voice", {
      id: "shadow-voice",
      mime_type: "audio/ogg; codecs=opus",
      voice: true
    }, now));
    assert.equal(day.status, 200);
    assert.equal(seen.some((item) => item && (item.type === "audio" || item.type === "text" || item.typing_indicator)), false);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(disk.chats["97455551212"].unread, 1);
    assert.equal(disk.chats["97455551212"].suggestions[0].customerText, "Voice message");
    const staffView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const shadowChat = staffView.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(shadowChat.suggestions, undefined);
    assert.equal(shadowChat.mode, "human");
    assert.equal(shadowChat.unread, 1);
    const shadowVoice = shadowChat.messages.find((item) => item.type === "audio");
    assert.equal(shadowVoice.text, "Voice message");
    assert.match(shadowVoice.audio.url, /\.ogg$/);
    assert.deepEqual((await req(port, "GET", shadowVoice.audio.url, null, staff)).body, TINY_OGG);

    const off = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: false }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(off.status, 200);
    const botVoice = await req(port, "POST", "/webhook", audioWebhook("97455551313", "bot-voice", {
      id: "bot-voice",
      mime_type: "audio/ogg; codecs=opus",
      voice: true
    }, now));
    assert.equal(botVoice.status, 200);
    const botView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const live = botView.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(live.mode, "bot");
    assert.equal(live.unread, 1);
    const customer = live.messages.find((item) => item.from === "customer" && item.type === "audio");
    assert.ok(customer);
    assert.match(customer.audio.url, /\.ogg$/);
    assert.ok(live.messages.some((item) => item.from === "agent"));
    assert.equal(seen.some((item) => item && item.type === "text"), true);

    const photo = await req(port, "POST", "/webhook", imageWebhook("97455551313", "still-photo", {
      id: "still-photo",
      mime_type: "image/jpeg",
      caption: "Roses"
    }, now + 1000));
    assert.equal(photo.status, 200);
    const afterPhoto = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const photoChat = afterPhoto.chats.find((item) => item.id === "wa:97455551313");
    const keptPhoto = photoChat.messages.find((item) => item.type === "image" && item.image && item.image.caption === "Roses");
    assert.ok(keptPhoto);
    assert.match(keptPhoto.image.url, /\.jpg$/);
    assert.deepEqual((await req(port, "GET", keptPhoto.image.url, null, staff)).body, TINY_JPEG);
  });
});

const TINY_PDF = Buffer.from("%PDF-1.1\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

function documentWebhook(phone, id, document, atMs) {
  return recentPayload(phone, id, { type: "document", document }, atMs);
}

function documentReply(id, bytes, mimeType, filename, caption) {
  const body = { id, mimeType, filename, data: bytes.toString("base64") };
  if (caption != null) body.caption = caption;
  return JSON.stringify(body);
}

test("incoming WhatsApp PDFs are stored, shown, and served only to a signed-in session", async () => {
  const fetched = [];
  const now = Date.parse("2026-12-20T09:28:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: () => acceptedGraph("wamid.BOT"),
    mediaRequest: ({ mediaId, token, kind }) => {
      fetched.push({ mediaId, token, kind });
      if (mediaId === "bad-pdf") return { mimeType: "application/pdf", bytes: Buffer.from("not a pdf file") };
      if (mediaId === "boom-pdf") throw new Error("meta down");
      if (mediaId === "word-doc") return { mimeType: "application/msword", bytes: Buffer.from("PK word") };
      return { mimeType: "application/pdf", bytes: TINY_PDF };
    }
  }, async (port, dir) => {
    const auth = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const hidden = await req(port, "POST", "/webhook", documentWebhook("97455551212", "wamid.PDF", {
      id: "MEDIA_ID_PDF",
      mime_type: "application/pdf",
      filename: "invoice<script>.pdf",
      caption: "Please check <b>this</b>"
    }, now));
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.toString("utf8"), "EVENT_RECEIVED");

    const closed = await req(port, "GET", "/api/messages");
    assert.equal(closed.status, 401);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(chat.unread, 1);
    const pdf = chat.messages.find((item) => item.type === "document");
    assert.equal(pdf.from, "customer");
    assert.equal(pdf.text, "Please check <b>this</b>");
    assert.equal(pdf.document.filename, "invoice_script_.pdf");
    assert.equal(pdf.document.caption, "Please check <b>this</b>");
    assert.match(pdf.document.url, /^\/api\/media\/[a-f0-9]{32}\.pdf$/);
    assert.equal(pdf.document.mimeType, "application/pdf");
    const raw = JSON.stringify(listed);
    assert.equal(raw.includes("MEDIA_ID_PDF"), false);
    assert.equal(raw.includes("unit-test-token"), false);
    assert.equal(raw.includes("wamid."), false);

    const fileUrl = pdf.document.url;
    const denied = await req(port, "GET", fileUrl);
    assert.equal(denied.status, 401);
    assert.equal(denied.body.includes(TINY_PDF), false);
    const headDenied = await req(port, "HEAD", fileUrl);
    assert.equal(headDenied.status, 401);
    const served = await req(port, "GET", fileUrl, null, auth);
    assert.equal(served.status, 200);
    assert.equal(served.headers["content-type"], "application/pdf");
    assert.equal(served.headers["x-content-type-options"], "nosniff");
    assert.match(served.headers["cache-control"], /private/);
    assert.match(served.headers["content-disposition"], /filename="invoice_script_\.pdf"/);
    assert.deepEqual(served.body, TINY_PDF);
    const downloaded = await req(port, "GET", fileUrl + "?download=1", null, auth);
    assert.equal(downloaded.status, 200);
    assert.match(downloaded.headers["content-disposition"], /^attachment;/);
    assert.match(downloaded.headers["content-disposition"], /filename="invoice_script_\.pdf"/);
    assert.deepEqual(downloaded.body, TINY_PDF);

    const again = await req(port, "POST", "/webhook", documentWebhook("97455551212", "wamid.PDF", {
      id: "MEDIA_ID_PDF",
      mime_type: "application/pdf",
      filename: "invoice<script>.pdf",
      caption: "Please check <b>this</b>"
    }, now));
    assert.equal(again.status, 200);
    assert.equal(fetched.filter((item) => item.mediaId === "MEDIA_ID_PDF").length, 1);
    assert.equal(fetched.every((item) => item.token === "unit-test-token" && item.kind === "document"), true);

    await req(port, "POST", "/webhook", documentWebhook("97455551212", "wamid.NAMED", {
      id: "named-pdf",
      filename: "order-form.pdf"
    }, now + 1000));
    const more = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const named = more.chats[0].messages.find((item) => item.document && item.document.filename === "order-form.pdf");
    assert.equal(named.text, "Document: order-form.pdf");
    assert.match(named.document.url, /\.pdf$/);
    assert.deepEqual((await req(port, "GET", named.document.url, null, auth)).body, TINY_PDF);
    assert.equal(more.chats[0].unread, 2);

    const opened = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", read: true }), Object.assign({
      "Content-Type": "application/json"
    }, auth));
    assert.equal(opened.status, 200);
    assert.equal(JSON.parse(opened.body.toString("utf8")).unread, 0);

    const outside = path.join(dir, "outside.pdf");
    await req(port, "POST", "/webhook", documentWebhook("97455551313", "wamid.TRAVERSAL", {
      id: "../outside",
      mime_type: "application/pdf",
      filename: "../../outside.pdf"
    }, now));
    await req(port, "POST", "/webhook", documentWebhook("97455551313", "wamid.BAD", {
      id: "bad-pdf",
      mime_type: "application/pdf",
      filename: "broken.pdf",
      caption: "still here"
    }, now));
    await req(port, "POST", "/webhook", documentWebhook("97455551414", "wamid.BOOM", {
      id: "boom-pdf",
      mime_type: "application/pdf",
      filename: "missing.pdf"
    }, now));
    await req(port, "POST", "/webhook", documentWebhook("97455551515", "wamid.WORD", {
      id: "word-doc",
      mime_type: "application/msword",
      filename: "notes.doc"
    }, now));
    assert.equal(fs.existsSync(outside), false);
    const kept = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const broken = kept.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(broken.messages.some((item) => item.type === "document" && item.document && item.document.filename === "outside.pdf" && !item.document.url), true);
    assert.equal(broken.messages.some((item) => item.text === "still here" && item.type === "document" && item.document && !item.document.url), true);
    assert.equal(broken.unread, 2);
    const boom = kept.chats.find((item) => item.id === "wa:97455551414");
    assert.equal(boom.messages[0].type, "document");
    assert.equal(boom.messages[0].document.filename, "missing.pdf");
    assert.equal(boom.messages[0].document.url, undefined);
    assert.equal(boom.unread, 1);
    const word = kept.chats.find((item) => item.id === "wa:97455551515");
    assert.equal(word.messages[0].type, "document");
    assert.equal(word.messages[0].text, "Document: notes.doc");
    assert.equal(word.messages[0].document, undefined);
    assert.equal(fetched.some((item) => item.mediaId === "word-doc"), false);
    assert.equal(JSON.stringify(kept).includes("../outside"), false);

    for (const target of [
      "/api/media",
      "/api/media/",
      "/api/media/..%2f..%2foutside.pdf",
      "/api/media/%2e%2e%2foutside.pdf",
      "/api/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.pdf",
      "/api/media/not-a-file",
      fileUrl + ".txt"
    ]) {
      const probed = await req(port, "GET", target, null, auth);
      assert.notEqual(probed.status, 200, target);
      assert.equal(probed.body.includes(TINY_PDF), false, target);
    }

    const mediaRoot = path.join(dir, "media");
    const names = fs.readdirSync(mediaRoot).filter((name) => !name.startsWith("."));
    assert.ok(names.every((name) => /^[a-f0-9]{32}\.pdf$/.test(name)));
    assert.equal(names.some((name) => name.includes("MEDIA") || name.includes("..")), false);

    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(js, /Attach PDF/);
    assert.match(js, /This PDF couldn\\'t be loaded/);
    assert.match(js, /PDF · /);
    assert.match(css, /\.pdf-preview\[hidden\]/);
  });
});

test("a PDF download from the Cloud API metadata url is stored without following another host", async () => {
  let mockPort = 0;
  const seen = [];
  const mock = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url === "/v27.0/okpdf1") {
      const body = JSON.stringify({
        url: "http://127.0.0.1:" + mockPort + "/files/invoice.pdf",
        mime_type: "application/pdf",
        file_size: TINY_PDF.length,
        id: "okpdf1"
      });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (req.url === "/files/invoice.pdf") {
      assert.equal(req.headers.authorization, "Bearer unit-test-token");
      res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": TINY_PDF.length });
      res.end(TINY_PDF);
      return;
    }
    if (req.url === "/v27.0/evilpdf") {
      const body = JSON.stringify({ url: "https://evil.example/secret.pdf", mime_type: "application/pdf", id: "evilpdf" });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (req.url === "/v27.0/hugepdf") {
      const body = JSON.stringify({
        url: "http://127.0.0.1:" + mockPort + "/files/huge.pdf",
        mime_type: "application/pdf",
        file_size: 101 * 1024 * 1024,
        id: "hugepdf"
      });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end("no");
  });
  mockPort = await listen(mock);
  try {
    const now = Date.parse("2026-12-20T09:28:00.000Z");
    await withServer({
      inboxPassword: INBOX_PASSWORD,
      accessToken: "unit-test-token",
      allowGraphNetwork: true,
      graphBaseUrl: "http://127.0.0.1:" + mockPort + "/v27.0",
      awaitBot: true,
      catalog: [],
      allowCatalogNetwork: false,
      clock: () => now,
      whatsappRequest: () => acceptedGraph("wamid.GRAPH")
    }, async (port) => {
      const auth = await session(port, "inbox", INBOX_PASSWORD);
      for (const [id, documentId, filename] of [
        ["wamid.OK", "okpdf1", "from-meta.pdf"],
        ["wamid.EVIL", "evilpdf", "blocked.pdf"],
        ["wamid.HUGE", "hugepdf", "too-big.pdf"]
      ]) {
        const posted = await req(port, "POST", "/webhook", documentWebhook("97455551212", id, {
          id: documentId,
          mime_type: "application/pdf",
          filename
        }, now));
        assert.equal(posted.status, 200);
      }
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const messages = listed.chats[0].messages.filter((item) => item.from === "customer" && item.type === "document");
      assert.equal(messages.length, 3);
      const ok = messages.find((item) => item.document && item.document.filename === "from-meta.pdf");
      assert.match(ok.document.url, /\.pdf$/);
      assert.deepEqual((await req(port, "GET", ok.document.url, null, auth)).body, TINY_PDF);
      assert.equal(messages.find((item) => item.document.filename === "blocked.pdf").document.url, undefined);
      assert.equal(messages.find((item) => item.document.filename === "too-big.pdf").document.url, undefined);
      assert.equal(JSON.stringify(listed).includes("unit-test-token"), false);
      assert.equal(JSON.stringify(listed).includes("okpdf1"), false);
      assert.equal(seen.includes("/files/huge.pdf"), false);
      assert.equal(seen.some((url) => url.includes("evil.example")), false);
    });
  } finally {
    await close(mock);
  }
});

test("staff can send a PDF, and text replies plus photos still work", async () => {
  const uploads = [];
  const sent = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    whatsappRequest: (info) => {
      sent.push(info);
      return acceptedGraph("wamid.OUT");
    },
    mediaUpload: (info) => {
      uploads.push(info);
      return { status: 200, body: { id: "uploaded-pdf-" + uploads.length } };
    },
    mediaRequest: () => ({ mimeType: "image/jpeg", bytes: TINY_JPEG })
  }, async (port, dir) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Do you have red roses?");
    const auth = await session(port, "staff2", STAFF_PASSWORDS.staff2);
    const headers = Object.assign({ "Content-Type": "application/json" }, auth);
    const before = sent.length;

    const hidden = await req(port, "POST", "/api/reply-document", documentReply("wa:97455551212", TINY_PDF, "application/pdf", "quote.pdf", "Here"));
    assert.equal(hidden.status, 401);
    assert.equal(uploads.length, 0);

    const wrongType = await req(port, "POST", "/api/reply-document", documentReply("wa:97455551212", TINY_PDF, "image/jpeg", "quote.pdf"), headers);
    assert.equal(wrongType.status, 400);
    assert.equal(JSON.parse(wrongType.body.toString("utf8")).error, "invalid_document");
    const html = await req(port, "POST", "/api/reply-document", documentReply("wa:97455551212", Buffer.from("<html>not a pdf</html>"), "application/pdf", "quote.pdf"), headers);
    assert.equal(html.status, 400);
    const missing = await req(port, "POST", "/api/reply-document", documentReply("wa:97455559999", TINY_PDF, "application/pdf", "quote.pdf", "Hi"), headers);
    assert.equal(missing.status, 404);
    const caption = "a".repeat(1025);
    const longCaption = await req(port, "POST", "/api/reply-document", documentReply("wa:97455551212", TINY_PDF, "application/pdf", "quote.pdf", caption), headers);
    assert.equal(longCaption.status, 400);
    assert.equal(uploads.length, 0);

    const traversal = await req(port, "POST", "/api/reply-document", documentReply("wa:97455551212", TINY_PDF, "application/pdf", "../../secret.pdf", "Price list <b>"), headers);
    assert.equal(traversal.status, 200);
    assert.deepEqual(JSON.parse(traversal.body.toString("utf8")), { ok: true });
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].url, "https://graph.facebook.com/v27.0/1441636122374099/media");
    assert.equal(uploads[0].token, "unit-test-token");
    assert.equal(uploads[0].mimeType, "application/pdf");
    assert.equal(uploads[0].filename, "secret.pdf");
    assert.deepEqual(uploads[0].bytes, TINY_PDF);
    const pdfSend = sent.slice(before).filter((item) => item.payload && item.payload.type === "document");
    assert.equal(pdfSend.length, 1);
    assert.equal(pdfSend[0].payload.to, "+97455551212");
    assert.equal(pdfSend[0].payload.document.id, "uploaded-pdf-1");
    assert.equal(pdfSend[0].payload.document.filename, "secret.pdf");
    assert.equal(pdfSend[0].payload.document.caption, "Price list <b>");

    const photo = await req(port, "POST", "/api/reply-image", imageReply("wa:97455551212", TINY_JPEG, "image/jpeg", "On the way"), headers);
    assert.equal(photo.status, 200);
    const text = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "The roses are ready."
    }), headers);
    assert.equal(text.status, 200);

    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    const pdfMsg = chat.messages.find((item) => item.type === "document");
    assert.equal(pdfMsg.from, "agent");
    assert.equal(pdfMsg.staffId, "staff2");
    assert.equal(pdfMsg.staffName, "Rami");
    assert.equal(pdfMsg.document.filename, "secret.pdf");
    assert.equal(pdfMsg.document.caption, "Price list <b>");
    assert.match(pdfMsg.document.url, /\.pdf$/);
    const servedPdf = await req(port, "GET", pdfMsg.document.url, null, auth);
    assert.deepEqual(servedPdf.body, TINY_PDF);
    assert.match(servedPdf.headers["content-disposition"], /filename="secret\.pdf"/);
    const jpegMsg = chat.messages.find((item) => item.type === "image");
    assert.equal(jpegMsg.image.caption, "On the way");
    assert.match(jpegMsg.image.url, /\.jpg$/);
    assert.equal(chat.messages[chat.messages.length - 1].text, "The roses are ready.");
    assert.equal(JSON.stringify(listed).includes("uploaded-pdf-"), false);
    assert.equal(JSON.stringify(listed).includes("unit-test-token"), false);
    const replies = fs.readFileSync(path.join(dir, "replies.jsonl"), "utf8");
    assert.match(replies, /"staffId":"staff2"/);
    assert.match(replies, /"filename":"secret.pdf"/);
    assert.equal(replies.includes("uploaded-pdf-"), false);
    assert.equal(replies.includes("unit-test-token"), false);

    const method = await req(port, "GET", "/api/reply-document", null, auth);
    assert.equal(method.status, 405);
    const open = await req(port, "GET", "/api/reply-document");
    assert.equal(open.status, 401);
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    assert.match(js, /\/api\/reply-document/);
    assert.match(js, /Attach PDF/);
    assert.match(js, /Choose a PDF file/);
    assert.match(js, /That PDF is larger than 100 MB/);
    assert.match(js, /The PDF was not sent/);
    assert.match(js, /Attach photo/);
  });
});

test("sending a PDF is refused when WhatsApp sending is not configured", async () => {
  let uploads = 0;
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "",
    mediaUpload: () => {
      uploads += 1;
      return { status: 200, body: { id: "nope" } };
    }
  }, async (port) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Hello");
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const sent = await req(port, "POST", "/api/reply-document", documentReply("wa:97455551212", TINY_PDF, "application/pdf", "quote.pdf", "Hi"), Object.assign({
      "Content-Type": "application/json"
    }, auth));
    assert.equal(sent.status, 503);
    assert.equal(JSON.parse(sent.body.toString("utf8")).error, "sending_not_configured");
    assert.equal(uploads, 0);
  });
});

test("the PDF media upload posts multipart bytes and then sends the document id", async () => {
  const calls = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      calls.push({
        url: req.url,
        type: String(req.headers["content-type"] || ""),
        authorization: req.headers.authorization || "",
        body
      });
      if (String(req.headers["content-type"] || "").startsWith("multipart/form-data")) {
        const json = Buffer.from(JSON.stringify({ id: "local-pdf-9" }));
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": json.length });
        res.end(json);
        return;
      }
      const json = Buffer.from(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.LOCALPDF" }] }));
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": json.length });
      res.end(json);
    });
  });
  const mockPort = await listen(mock);
  try {
    const mediaUrl = "http://127.0.0.1:" + mockPort + "/v27.0/1441636122374099/media";
    const messagesUrl = "http://127.0.0.1:" + mockPort + "/v27.0/1441636122374099/messages";
    await withServer({
      inboxPassword: INBOX_PASSWORD,
      accessToken: "unit-test-token",
      allowGraphNetwork: true,
      graphMediaUrl: mediaUrl,
      graphMessagesUrl: messagesUrl,
      awaitBot: true,
      catalog: [],
      allowCatalogNetwork: false
    }, async (port) => {
      await seedInbound(port, "97455551212", "wamid.IN", "Need a bouquet");
      const auth = await session(port, "inbox", INBOX_PASSWORD);
      const sent = await req(port, "POST", "/api/reply-document", documentReply("wa:97455551212", TINY_PDF, "application/pdf", "order form.pdf", "Please review"), Object.assign({
        "Content-Type": "application/json"
      }, auth));
      assert.equal(sent.status, 200, sent.body.toString("utf8"));
      const upload = calls.find((item) => item.url.endsWith("/media"));
      assert.ok(upload);
      assert.equal(upload.authorization, "Bearer unit-test-token");
      assert.match(upload.type, /multipart\/form-data/);
      assert.equal(upload.body.includes(TINY_PDF), true);
      assert.match(upload.body.toString("latin1"), /name="messaging_product"\r\n\r\nwhatsapp/);
      assert.match(upload.body.toString("latin1"), /name="type"\r\n\r\napplication\/pdf/);
      assert.match(upload.body.toString("latin1"), /filename="orderform.pdf"/);
      assert.equal(upload.body.includes("unit-test-token"), false);
      const message = calls.filter((item) => item.url.endsWith("/messages")).map((item) => JSON.parse(item.body.toString("utf8"))).find((item) => item.type === "document");
      assert.ok(message);
      assert.equal(message.to, "+97455551212");
      assert.deepEqual(message.document, { id: "local-pdf-9", filename: "order form.pdf", caption: "Please review" });
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const pdf = listed.chats[0].messages.find((item) => item.type === "document");
      assert.equal(pdf.staffName, "Owner");
      assert.equal(pdf.document.filename, "order form.pdf");
      assert.equal(pdf.document.caption, "Please review");
      assert.deepEqual((await req(port, "GET", pdf.document.url, null, auth)).body, TINY_PDF);
      assert.equal(JSON.stringify(listed).includes("local-pdf-9"), false);
    });
  } finally {
    await close(mock);
  }
});

test("PDFs stay in the chat for shadow mode and bot mode and still mark the chat unread", async () => {
  const seen = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    typingIndicator: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.MODE");
    },
    mediaRequest: ({ kind }) => kind === "document"
      ? { mimeType: "application/pdf", bytes: TINY_PDF }
      : { mimeType: "image/jpeg", bytes: TINY_JPEG },
    openaiRequest: () => modelBody(JSON.stringify({
      messages: ["Kindly type your message so we can assist you."]
    }))
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const enabled = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(enabled.status, 200);
    const day = await req(port, "POST", "/webhook", documentWebhook("97455551212", "shadow-pdf", {
      id: "shadow-pdf",
      mime_type: "application/pdf",
      filename: "quote.pdf"
    }, now));
    assert.equal(day.status, 200);
    assert.equal(seen.some((item) => item && (item.type === "document" || item.type === "text" || item.typing_indicator)), false);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(disk.chats["97455551212"].unread, 1);
    assert.equal(disk.chats["97455551212"].suggestions[0].customerText, "Document: quote.pdf");
    const staffView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const shadowChat = staffView.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(shadowChat.suggestions, undefined);
    assert.equal(shadowChat.mode, "human");
    assert.equal(shadowChat.unread, 1);
    const shadowPdf = shadowChat.messages.find((item) => item.type === "document");
    assert.equal(shadowPdf.document.filename, "quote.pdf");
    assert.match(shadowPdf.document.url, /\.pdf$/);
    assert.deepEqual((await req(port, "GET", shadowPdf.document.url, null, staff)).body, TINY_PDF);

    const off = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: false }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(off.status, 200);
    const botPdf = await req(port, "POST", "/webhook", documentWebhook("97455551313", "bot-pdf", {
      id: "bot-pdf",
      mime_type: "application/pdf",
      filename: "menu.pdf"
    }, now));
    assert.equal(botPdf.status, 200);
    const botView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const live = botView.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(live.mode, "bot");
    assert.equal(live.unread, 1);
    const customer = live.messages.find((item) => item.from === "customer" && item.type === "document");
    assert.ok(customer);
    assert.match(customer.document.url, /\.pdf$/);
    assert.ok(live.messages.some((item) => item.from === "agent"));
    assert.equal(seen.some((item) => item && item.type === "text"), true);

    const photo = await req(port, "POST", "/webhook", imageWebhook("97455551313", "still-photo", {
      id: "still-photo",
      mime_type: "image/jpeg",
      caption: "Roses"
    }, now + 1000));
    assert.equal(photo.status, 200);
    const afterPhoto = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const photoChat = afterPhoto.chats.find((item) => item.id === "wa:97455551313");
    const keptPhoto = photoChat.messages.find((item) => item.type === "image" && item.image && item.image.caption === "Roses");
    assert.ok(keptPhoto);
    assert.match(keptPhoto.image.url, /\.jpg$/);
    assert.deepEqual((await req(port, "GET", keptPhoto.image.url, null, staff)).body, TINY_JPEG);
  });
});

test("a stored PDF can be recovered from the saved media id after restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-pdf-recover-"));
  const now = Date.parse("2026-12-20T09:28:00.000Z");
  const payload = JSON.parse(documentWebhook("97455555428", "wamid.OLDPDF", {
    id: "saved-pdf-id",
    mime_type: "application/pdf",
    filename: "receipt.pdf"
  }, now));
  fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({
    receivedAt: new Date(now).toISOString(),
    body: payload
  }) + "\n");
  const fetched = [];
  const server = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    allowGraphNetwork: false,
    allowCatalogNetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false,
    awaitBot: true,
    catalog: [],
    clock: () => now,
    mediaRequest: ({ mediaId, token, kind }) => {
      fetched.push({ mediaId, token, kind });
      return { mimeType: "application/pdf", bytes: TINY_PDF };
    }
  });
  const port = await listen(server);
  try {
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const recovered = await waitFor(async () => {
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const chat = listed.chats.find((item) => item.id === "wa:97455555428");
      const pdf = chat && chat.messages.find((item) => item.type === "document");
      return pdf && pdf.document && pdf.document.url ? { listed, pdf } : null;
    });
    assert.ok(recovered);
    assert.equal(recovered.pdf.document.filename, "receipt.pdf");
    assert.match(recovered.pdf.document.url, /\.pdf$/);
    assert.deepEqual((await req(port, "GET", recovered.pdf.document.url, null, auth)).body, TINY_PDF);
    assert.equal(fetched.some((item) => item.mediaId === "saved-pdf-id" && item.kind === "document"), true);
    assert.equal(JSON.stringify(recovered.listed).includes("saved-pdf-id"), false);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const TINY_MP4 = Buffer.from("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAANMbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAZAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAnZ0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAZAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAGQAAAAAAABAAAAAAHubWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAAFABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABmW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAVlzdGJsAAAAuXN0c2QAAAAAAAAAAQAAAKlhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAAAAABFUxhdmM2MC4zMS4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAL2F2Y0MBQsAK/+EAF2dCwArZBCbARAAAAwAEAAADAMg8SJkgAQAFaMuDyyAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAA6NAAAOjQAAAAYc3R0cwAAAAAAAAABAAAACgAAAgAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAACgAAAAEAAAA8c3RzegAAAAAAAAAAAAAACgAAAo8AAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAUc3RjbwAAAAAAAAABAAADfAAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjAuMTYuMTAwAAAACGZyZWUAAALxbWRhdAAAAnEGBf//bdxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjQgcjMxMDggMzFlMTlmOSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjMgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0wIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDE6MHgxMTEgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTAgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0yIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTI1MCBrZXlpbnRfbWluPTI1IHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAAFmWIhAzyYoAAsLycnJ1111111111114AAAAGQZo4GeEYAAAABkGaVAZ4RgAAAAZBmmAzwjAAAAAGQZqAM8IwAAAABkGaoDPCMAAAAAZBmsAzwjAAAAAGQZrgL8IwAAAABkGbAC/CMAAAAAZBmyArwjA=", "base64");
const TINY_3GP = Buffer.from("AAAAIGZ0eXAzZ3A2AAABADNncDZpc29taXNvMmF2YzEAAAAIZnJlZQAAAvFtZGF0AAACcQYF//9t3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NCByMzEwOCAzMWUxOWY5IC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyMyAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MToweDExMSBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MCBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTIgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0wIHdlaWdodHA9MCBrZXlpbnQ9MjUwIGtleWludF9taW49MjUgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAAWZYiEDPJigACwvJycnXXXXXXXXXXXXgAAAAZBmjgZ4RgAAAAGQZpUBnhGAAAABkGaYDPCMAAAAAZBmoAzwjAAAAAGQZqgM8IwAAAABkGawDPCMAAAAAZBmuAvwjAAAAAGQZsAL8IwAAAABkGbICvCMAAAAtZtb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAABkAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAACYnRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAABkAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAQAAAAEAAAAAAACRlZHRzAAAAHGVsc3QAAAAAAAAAAQAAAZAAAAAAAAEAAAAAAdptZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAADIAAAAUAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAAGFbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAABRXN0YmwAAAClc3RzZAAAAAAAAAABAAAAlWF2YzEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAQABAAEgAAABIAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY//8AAAAvYXZjQwFCwAr/4QAXZ0LACtkEJsBEAAADAAQAAAMAyDxImSABAAVoy4PLIAAAABBwYXNwAAAAAQAAAAEAAAAYc3R0cwAAAAAAAAABAAAACgAAAgAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAACgAAAAEAAAA8c3RzegAAAAAAAAAAAAAACgAAAo8AAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAKAAAACgAAAAoAAAAUc3RjbwAAAAAAAAABAAAAMA==", "base64");

function videoWebhook(phone, id, video, atMs) {
  return recentPayload(phone, id, { type: "video", video }, atMs);
}

function videoReply(id, bytes, mimeType, caption) {
  const body = { id, mimeType, data: bytes.toString("base64") };
  if (caption != null) body.caption = caption;
  return JSON.stringify(body);
}

test("incoming WhatsApp videos are stored, shown, and served only to a signed-in session", async () => {
  const fetched = [];
  const now = Date.parse("2026-12-20T09:28:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: () => acceptedGraph("wamid.BOT"),
    mediaRequest: ({ mediaId, token, kind }) => {
      fetched.push({ mediaId, token, kind });
      if (mediaId === "3gp-clip") return { mimeType: "video/3gpp", bytes: TINY_3GP };
      if (mediaId === "bad-video") return { mimeType: "video/mp4", bytes: Buffer.from("not a video file") };
      if (mediaId === "boom-video") throw new Error("meta down");
      return { mimeType: "video/mp4", bytes: TINY_MP4 };
    }
  }, async (port, dir) => {
    const auth = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const hidden = await req(port, "POST", "/webhook", videoWebhook("97455551212", "wamid.VIDEO", {
      id: "MEDIA_ID_VIDEO",
      mime_type: "video/mp4",
      caption: "Bouquet clip <script>"
    }, now));
    assert.equal(hidden.status, 200);

    const closed = await req(port, "GET", "/api/messages");
    assert.equal(closed.status, 401);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(chat.unread, 1);
    const video = chat.messages.find((item) => item.type === "video");
    assert.equal(video.from, "customer");
    assert.equal(video.text, "Video: Bouquet clip <script>");
    assert.equal(video.video.caption, "Bouquet clip <script>");
    assert.match(video.video.url, /^\/api\/media\/[a-f0-9]{32}\.mp4$/);
    assert.equal(video.video.mimeType, "video/mp4");
    const raw = JSON.stringify(listed);
    assert.equal(raw.includes("MEDIA_ID_VIDEO"), false);
    assert.equal(raw.includes("unit-test-token"), false);

    const fileUrl = video.video.url;
    const denied = await req(port, "GET", fileUrl);
    assert.equal(denied.status, 401);
    assert.equal(denied.body.includes(TINY_MP4), false);
    const served = await req(port, "GET", fileUrl, null, auth);
    assert.equal(served.status, 200);
    assert.equal(served.headers["content-type"], "video/mp4");
    assert.equal(served.headers["x-content-type-options"], "nosniff");
    assert.equal(served.headers["accept-ranges"], "bytes");
    assert.deepEqual(served.body, TINY_MP4);
    const ranged = await req(port, "GET", fileUrl, null, Object.assign({ Range: "bytes=0-3" }, auth));
    assert.equal(ranged.status, 206);
    assert.deepEqual(ranged.body, TINY_MP4.subarray(0, 4));

    await req(port, "POST", "/webhook", videoWebhook("97455551212", "wamid.3GP", {
      id: "3gp-clip",
      mime_type: "video/3gpp"
    }, now + 1000));
    const more = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const clip = more.chats[0].messages.find((item) => item.video && item.video.mimeType === "video/3gpp");
    assert.match(clip.video.url, /\.3gp$/);
    assert.equal(clip.text, "Video");
    assert.deepEqual((await req(port, "GET", clip.video.url, null, auth)).body, TINY_3GP);
    assert.equal(more.chats[0].unread, 2);
    assert.equal(fetched.every((item) => item.token === "unit-test-token" && item.kind === "video"), true);

    const outside = path.join(dir, "outside.mp4");
    await req(port, "POST", "/webhook", videoWebhook("97455551313", "wamid.TRAVERSAL", {
      id: "../outside",
      mime_type: "video/mp4"
    }, now));
    await req(port, "POST", "/webhook", videoWebhook("97455551313", "wamid.BAD", {
      id: "bad-video",
      mime_type: "video/mp4",
      caption: "still here"
    }, now));
    await req(port, "POST", "/webhook", videoWebhook("97455551414", "wamid.BOOM", {
      id: "boom-video",
      mime_type: "video/mp4"
    }, now));
    assert.equal(fs.existsSync(outside), false);
    const kept = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const broken = kept.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(broken.messages.some((item) => item.type === "video" && item.video && !item.video.url), true);
    const boom = kept.chats.find((item) => item.id === "wa:97455551414");
    assert.equal(boom.messages[0].type, "video");
    assert.equal(boom.messages[0].text, "Video");
    assert.equal(boom.messages[0].video.url, undefined);
    assert.equal(boom.unread, 1);
    assert.equal(JSON.stringify(kept).includes("../outside"), false);

    for (const target of [
      "/api/media/..%2f..%2foutside.mp4",
      "/api/media/%2e%2e%2foutside.mp4",
      "/api/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4",
      fileUrl + ".txt"
    ]) {
      const probed = await req(port, "GET", target, null, auth);
      assert.notEqual(probed.status, 200, target);
      assert.equal(probed.body.includes(TINY_MP4), false, target);
    }

    const mediaRoot = path.join(dir, "media");
    const names = fs.readdirSync(mediaRoot).filter((name) => !name.startsWith("."));
    assert.ok(names.every((name) => /^[a-f0-9]{32}\.(mp4|3gp)$/.test(name)));

    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(js, /Attach video/);
    assert.match(js, /This video couldn\\'t be loaded/);
    assert.match(js, /video class="clip"/);
    assert.match(css, /video\.clip/);
  });
});

test("staff can send a video, and text replies plus PDFs still work", async () => {
  const uploads = [];
  const sent = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    whatsappRequest: (info) => {
      sent.push(info);
      return acceptedGraph("wamid.OUT");
    },
    mediaUpload: (info) => {
      uploads.push(info);
      return { status: 200, body: { id: "uploaded-video-" + uploads.length } };
    },
    mediaRequest: () => ({ mimeType: "application/pdf", bytes: TINY_PDF })
  }, async (port, dir) => {
    await seedInbound(port, "97455551212", "wamid.IN", "Do you have red roses?");
    const auth = await session(port, "staff2", STAFF_PASSWORDS.staff2);
    const headers = Object.assign({ "Content-Type": "application/json" }, auth);

    const hidden = await req(port, "POST", "/api/reply-video", videoReply("wa:97455551212", TINY_MP4, "video/mp4", "Here"));
    assert.equal(hidden.status, 401);
    assert.equal(uploads.length, 0);

    const wrongType = await req(port, "POST", "/api/reply-video", videoReply("wa:97455551212", TINY_MP4, "video/webm"), headers);
    assert.equal(wrongType.status, 400);
    assert.equal(JSON.parse(wrongType.body.toString("utf8")).error, "invalid_video");
    const html = await req(port, "POST", "/api/reply-video", videoReply("wa:97455551212", Buffer.from("<html>not a video</html>"), "video/mp4"), headers);
    assert.equal(html.status, 400);
    const missing = await req(port, "POST", "/api/reply-video", videoReply("wa:97455559999", TINY_MP4, "video/mp4", "Hi"), headers);
    assert.equal(missing.status, 404);
    const longCaption = await req(port, "POST", "/api/reply-video", videoReply("wa:97455551212", TINY_MP4, "video/mp4", "a".repeat(1025)), headers);
    assert.equal(longCaption.status, 400);
    assert.equal(uploads.length, 0);

    const mp4 = await req(port, "POST", "/api/reply-video", videoReply("wa:97455551212", TINY_MP4, "video/mp4", "On the way <b>"), headers);
    assert.equal(mp4.status, 200);
    const gp = await req(port, "POST", "/api/reply-video", videoReply("wa:97455551212", TINY_3GP, "video/3gpp", ""), headers);
    assert.equal(gp.status, 200);
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].mimeType, "video/mp4");
    assert.equal(uploads[0].filename, "video.mp4");
    assert.deepEqual(uploads[0].bytes, TINY_MP4);
    assert.equal(uploads[1].mimeType, "video/3gpp");
    assert.equal(uploads[1].filename, "video.3gp");
    const videoSend = sent.filter((item) => item.payload && item.payload.type === "video");
    assert.equal(videoSend.length, 2);
    assert.equal(videoSend[0].payload.video.id, "uploaded-video-1");
    assert.equal(videoSend[0].payload.video.caption, "On the way <b>");
    assert.equal(videoSend[1].payload.video.caption, undefined);

    const pdf = await req(port, "POST", "/api/reply-document", documentReply("wa:97455551212", TINY_PDF, "application/pdf", "quote.pdf", "Price list"), headers);
    assert.equal(pdf.status, 200);
    const text = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "The roses are ready."
    }), headers);
    assert.equal(text.status, 200);

    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    const mp4Msg = chat.messages.find((item) => item.type === "video" && item.video && item.video.caption === "On the way <b>");
    assert.equal(mp4Msg.from, "agent");
    assert.equal(mp4Msg.staffName, "Rami");
    assert.match(mp4Msg.video.url, /\.mp4$/);
    assert.deepEqual((await req(port, "GET", mp4Msg.video.url, null, auth)).body, TINY_MP4);
    const gpMsg = chat.messages.find((item) => item.type === "video" && item.video && item.video.mimeType === "video/3gpp");
    assert.match(gpMsg.video.url, /\.3gp$/);
    assert.ok(chat.messages.some((item) => item.type === "document" && item.document && item.document.filename === "quote.pdf"));
    assert.equal(chat.messages[chat.messages.length - 1].text, "The roses are ready.");
    assert.equal(JSON.stringify(listed).includes("uploaded-video-"), false);
    const replies = fs.readFileSync(path.join(dir, "replies.jsonl"), "utf8");
    assert.match(replies, /"staffName":"Rami"/);
    assert.equal(replies.includes("uploaded-video-"), false);

    const method = await req(port, "GET", "/api/reply-video", null, auth);
    assert.equal(method.status, 405);
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    assert.match(js, /\/api\/reply-video/);
    assert.match(js, /Choose an MP4 or 3GP video/);
    assert.match(js, /That video is larger than 16 MB/);
    assert.match(js, /The video was not sent/);
    assert.match(js, /Attach PDF/);
  });
});

test("a stored video can be recovered from the saved media id after restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-video-recover-"));
  const now = Date.parse("2026-12-20T09:28:00.000Z");
  const payload = JSON.parse(videoWebhook("97455559225", "wamid.OLDVIDEO", {
    id: "saved-video-id",
    mime_type: "video/mp4"
  }, now));
  fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({
    receivedAt: new Date(now).toISOString(),
    body: payload
  }) + "\n");
  const fetched = [];
  const server = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    allowGraphNetwork: false,
    allowCatalogNetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false,
    awaitBot: true,
    catalog: [],
    clock: () => now,
    mediaRequest: ({ mediaId, token, kind }) => {
      fetched.push({ mediaId, token, kind });
      return { mimeType: "video/mp4", bytes: TINY_MP4 };
    }
  });
  const port = await listen(server);
  try {
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const recovered = await waitFor(async () => {
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const chat = listed.chats.find((item) => item.id === "wa:97455559225");
      const video = chat && chat.messages.find((item) => item.type === "video");
      return video && video.video && video.video.url ? { listed, video } : null;
    });
    assert.ok(recovered);
    assert.equal(recovered.video.text, "Video");
    assert.match(recovered.video.video.url, /\.mp4$/);
    assert.deepEqual((await req(port, "GET", recovered.video.video.url, null, auth)).body, TINY_MP4);
    assert.equal(fetched.some((item) => item.mediaId === "saved-video-id" && item.kind === "video"), true);
    assert.equal(JSON.stringify(recovered.listed).includes("saved-video-id"), false);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a stored video without a media id cannot be recovered after restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-video-missing-id-"));
  const now = Date.parse("2026-12-20T09:28:00.000Z");
  const payload = JSON.parse(videoWebhook("97455559225", "wamid.NOID", {
    mime_type: "video/mp4"
  }, now));
  fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({
    receivedAt: new Date(now).toISOString(),
    body: payload
  }) + "\n");
  let fetches = 0;
  const server = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    allowGraphNetwork: false,
    allowCatalogNetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false,
    awaitBot: true,
    catalog: [],
    clock: () => now,
    mediaRequest: () => {
      fetches += 1;
      return { mimeType: "video/mp4", bytes: TINY_MP4 };
    }
  });
  const port = await listen(server);
  try {
    await new Promise((resolve) => setTimeout(resolve, 80));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const video = listed.chats[0].messages.find((item) => item.type === "video");
    assert.equal(video.text, "Video");
    assert.equal(video.video.url, undefined);
    assert.equal(fetches, 0);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("videos stay in the chat for shadow mode and still mark the chat unread", async () => {
  const seen = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.MODE");
    },
    mediaRequest: ({ kind }) => kind === "video"
      ? { mimeType: "video/mp4", bytes: TINY_MP4 }
      : { mimeType: "application/pdf", bytes: TINY_PDF }
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const enabled = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(enabled.status, 200);
    const day = await req(port, "POST", "/webhook", videoWebhook("97455551212", "shadow-video", {
      id: "shadow-video",
      mime_type: "video/mp4",
      caption: "Look"
    }, now));
    assert.equal(day.status, 200);
    assert.equal(seen.some((item) => item && (item.type === "video" || item.type === "text")), false);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(disk.chats["97455551212"].unread, 1);
    const staffView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const shadowChat = staffView.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(shadowChat.unread, 1);
    const shadowVideo = shadowChat.messages.find((item) => item.type === "video");
    assert.equal(shadowVideo.video.caption, "Look");
    assert.match(shadowVideo.video.url, /\.mp4$/);
    assert.deepEqual((await req(port, "GET", shadowVideo.video.url, null, staff)).body, TINY_MP4);
  });
});

function openaiContent(info) {
  const messages = info && info.payload && Array.isArray(info.payload.messages) ? info.payload.messages : [];
  return {
    system: messages[0] && typeof messages[0].content === "string" ? messages[0].content : "",
    user: messages[1] && typeof messages[1].content === "string" ? messages[1].content : ""
  };
}

function arabicKeepingFacts(english) {
  const src = String(english || "");
  const kept = [];
  const placeholders = src.match(/⟦T\d+⟧|\[\[KEEP\d+\]\]/g) || [];
  for (const item of placeholders) kept.push(item);
  const plain = src.replace(/⟦T\d+⟧|\[\[KEEP\d+\]\]/g, " ");
  const urls = plain.match(/https?:\/\/[^\s)]+/gi) || [];
  for (const url of urls) kept.push(url.replace(/[.,;:]+$/, ""));
  const www = plain.match(/\bwww\.[^\s)]+/gi) || [];
  for (const url of www) kept.push(url.replace(/[.,;:]+$/, ""));
  const prices = plain.match(/QAR\s*\d+/gi) || [];
  for (const price of prices) kept.push(price);
  const phones = plain.match(/\+?\d[\d\s-]{6,20}\d/g) || [];
  for (const phone of phones) kept.push(phone);
  const orders = plain.match(/#?[A-Z]{2,}[A-Z0-9]*-\d+/g) || [];
  for (const order of orders) kept.push(order);
  for (const name of ["Pastel", "Cruz", "Pearl", "Melia", "Savannah", "Red Lacey", "100 Red Rose Vase"]) {
    if (plain.indexOf(name) !== -1 && kept.indexOf(name) === -1) kept.push(name);
  }
  const times = plain.match(/\b\d{1,2}:\d{2}(?:\s*[AaPp]\.?[Mm]\.?)?|\b\d{1,2}\s*[AaPp]\.?[Mm]\.?/g) || [];
  for (const stamp of times) kept.push(stamp);
  const digits = plain.match(/\d+/g) || [];
  for (const amount of digits) {
    if (kept.join(" ").indexOf(amount) === -1) kept.push(amount);
  }
  if (/\bAM\b/.test(plain)) kept.push("AM");
  if (/\bpm\b/i.test(plain)) kept.push("pm");
  if (/WhatsApp/i.test(plain)) kept.push("WhatsApp");
  if (src.indexOf("\n") !== -1) {
    return src.split("\n").map((line) => (line.trim() ? arabicKeepingFacts(line) : "")).join("\n");
  }
  return ("أكيد، " + kept.join(" ") + " تمام.").replace(/[^\S\n]+/g, " ").trim();
}

function translationAwareOpenAI(info, next) {
  const parts = openaiContent(info);
  const target = bot.translateTargetText(parts.user) || parts.user;
  if (/back into English/.test(parts.system)) {
    const latin = String(parts.user || "").replace(/[\u0600-\u06FF]/g, " ").replace(/[^\x00-\x7F]/g, " ").replace(/\s+/g, " ").trim();
    return modelBody(JSON.stringify({ translation: latin || "ok" }));
  }
  if (/customer message from Arabic/.test(parts.system)) {
    const mapped = {
      "السلام عليكم": "Hello",
      "كل عام وأنت بخير يا أمي": "Happy birthday Mum",
      "أبي أطلب ورد اليوم": "I want to order flowers today",
      "ممكن اشوف الكرت اذا جهز": "Can I see the card if it's ready?",
      [GULF_CARD_LINE.arabic]: GULF_CARD_LINE.english
    };
    return modelBody(JSON.stringify({ translation: mapped[target] || ("Translated: " + target) }));
  }
  if (/Qatari\/Gulf Arabic/.test(parts.system)) {
    return modelBody(JSON.stringify({ translation: arabicKeepingFacts(target) }));
  }
  if (typeof next === "function") return next(info);
  return modelBody(JSON.stringify({ messages: ["Hello, good afternoon.", "How can I help you?"] }));
}

test("incoming Arabic is translated for agents and the original text is kept", async () => {
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => acceptedGraph("wamid.AR"),
    openaiRequest: (info) => translationAwareOpenAI(info)
  }, async (port, dir) => {
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.AR1", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    assert.equal(posted.status, 200);
    assert.equal(posted.body.toString("utf8"), "EVENT_RECEIVED");
    const events = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8");
    assert.match(events, /السلام عليكم/);
    const translations = fs.readFileSync(path.join(dir, "translations.jsonl"), "utf8");
    assert.match(translations, /"english":"Hello"/);
    assert.match(translations, /السلام عليكم/);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    const customer = chat.messages.find((item) => item.from === "customer");
    assert.equal(customer.text, "السلام عليكم");
    assert.equal(customer.translation, "Hello");
    assert.equal(chat.customerLang, "ar");
    assert.equal(chat.replyLang, "ar");
    assert.equal(JSON.stringify(listed).includes("test-openai-key"), false);
  });
});

test("Gulf dialect gift-card Arabic is translated with glossary and chat context", async () => {
  const asked = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => acceptedGraph("wamid.GULF"),
    openaiRequest: (info) => {
      asked.push(info.payload);
      return translationAwareOpenAI(info);
    }
  }, async (port, dir) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.GULF1", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.GULF2", {
      type: "text",
      text: { body: GULF_CARD_LINE.arabic }
    }));
    assert.equal(posted.status, 200);
    const translations = fs.readFileSync(path.join(dir, "translations.jsonl"), "utf8");
    assert.match(translations, /Write it straight \(in one line\), not two lines\./);
    assert.doesNotMatch(translations, /Write it for a lady/);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    const card = listed.chats[0].messages.find((item) => item.text === GULF_CARD_LINE.arabic);
    assert.equal(card.translation, GULF_CARD_LINE.english);
    const gulfAsk = asked.find((payload) => payload && payload.messages && /customer message from Arabic/.test(payload.messages[0].content) && bot.translateTargetText(payload.messages[1].content) === GULF_CARD_LINE.arabic);
    assert.ok(gulfAsk);
    assert.equal(Object.prototype.hasOwnProperty.call(gulfAsk, "temperature"), false);
    assert.equal(gulfAsk.model, "gpt-6.1-terra");
    assert.equal(typeof gulfAsk.messages[0].content, "string");
    assert.equal(typeof gulfAsk.messages[1].content, "string");
    assert.match(gulfAsk.messages[0].content, /سيده\/سيدا = straight/);
    assert.match(gulfAsk.messages[0].content, /مب\/مو = not/);
    assert.match(gulfAsk.messages[0].content, /Gulf\/Qatari colloquial WhatsApp Arabic/);
    assert.match(gulfAsk.messages[1].content, /gift card message wording/);
    assert.match(gulfAsk.messages[1].content, /السلام عليكم/);
    assert.equal(JSON.stringify(asked).includes("test-openai-key"), false);
  });
});

test("incoming Arabic still stores and shows the original when OpenAI is unavailable", async () => {
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => acceptedGraph("wamid.ARDOWN"),
    openaiRequest: () => {
      throw new Error("openai should not be called");
    }
  }, async (port, dir) => {
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.ARDOWN", {
      type: "text",
      text: { body: "ممكن اشوف الكرت اذا جهز" }
    }));
    assert.equal(posted.status, 200);
    assert.equal(posted.body.toString("utf8"), "EVENT_RECEIVED");
    assert.equal(fs.existsSync(path.join(dir, "translations.jsonl")), false);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    const customer = listed.chats[0].messages.find((item) => item.from === "customer");
    assert.equal(customer.text, "ممكن اشوف الكرت اذا جهز");
    assert.equal(customer.translation, undefined);
    assert.equal(customer.translationPending, true);
    assert.equal(listed.chats[0].customerLang, "ar");
    assert.equal(JSON.stringify(listed).includes("what card"), false);
  });
});

test("an English reply is translated to Qatari Arabic on Send and both texts stay in the inbox", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.OUT");
    },
    openaiRequest: (info) => translationAwareOpenAI(info)
  }, async (port, dir) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.AR2", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const human = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    assert.equal(human.status, 200);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "The roses are ready. Pastel is QAR 460."
    }), auth);
    assert.equal(sent.status, 200);
    const outbound = seen.filter((item) => item && item.text && item.text.body).map((item) => item.text.body);
    assert.match(outbound[outbound.length - 1], /Pastel/);
    assert.match(outbound[outbound.length - 1], /QAR 460/);
    assert.match(outbound[outbound.length - 1], /[\u0600-\u06FF]/);
    assert.doesNotMatch(outbound[outbound.length - 1], /\b(?:The|roses|are|ready)\b/);
    assert.doesNotMatch(outbound[outbound.length - 1], /[٠-٩]/);
    assert.equal((outbound[outbound.length - 1].match(/Pastel/g) || []).length, 1);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const agent = listed.chats[0].messages.filter((item) => item.from === "agent" && item.staffId !== "bot").pop();
    assert.equal(agent.text, outbound[outbound.length - 1]);
    assert.equal(agent.originalEnglish, "The roses are ready. Pastel is QAR 460.");
    const stored = fs.readFileSync(path.join(dir, "replies.jsonl"), "utf8");
    assert.match(stored, /"originalEnglish":"The roses are ready. Pastel is QAR 460."/);
    const pay = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "https://pay.example.com/order/staff",
      link: true
    }), auth);
    assert.equal(pay.status, 200);
    assert.equal(seen[seen.length - 1].text.body, "https://pay.example.com/order/staff");
  });
});

test("the reply language toggle can keep an English send as typed", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.TOGGLE");
    },
    openaiRequest: (info) => translationAwareOpenAI(info)
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.AR3", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    const toggled = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", replyLang: "en" }), auth);
    assert.equal(toggled.status, 200);
    assert.equal(JSON.parse(toggled.body.toString("utf8")).replyLang, "en");
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "We can help with that."
    }), auth);
    assert.equal(sent.status, 200);
    assert.equal(seen[seen.length - 1].text.body, "We can help with that.");
    const arabicTyped = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", replyLang: "ar" }), auth);
    assert.equal(arabicTyped.status, 200);
    const asTyped = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "الورد جاهز"
    }), auth);
    assert.equal(asTyped.status, 200);
    assert.equal(seen[seen.length - 1].text.body, "الورد جاهز");
  });
});

test("outgoing Qatari translation is back-translated and regenerated once when the meaning drifts", async () => {
  const asked = [];
  let arabicAttempts = 0;
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => acceptedGraph("wamid.BACK"),
    openaiRequest: (info) => {
      asked.push(info.payload);
      const parts = openaiContent(info);
      if (/back into English/.test(parts.system)) {
        if (arabicAttempts === 1) return modelBody(JSON.stringify({ translation: "The roses are sold out." }));
        return modelBody(JSON.stringify({ translation: "The roses are ready." }));
      }
      if (/Qatari\/Gulf Arabic/.test(parts.system) && /The roses are ready/.test(parts.user)) {
        arabicAttempts += 1;
        if (arabicAttempts === 1) return modelBody(JSON.stringify({ translation: "الورد خلص." }));
        return modelBody(JSON.stringify({ translation: "الورد جاهز." }));
      }
      return translationAwareOpenAI(info);
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.BACK1", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "The roses are ready."
    }), auth);
    assert.equal(sent.status, 200);
    assert.equal(arabicAttempts, 2);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const agent = listed.chats[0].messages.filter((item) => item.from === "agent" && item.staffId !== "bot").pop();
    assert.equal(agent.text, "الورد جاهز.");
    assert.equal(agent.originalEnglish, "The roses are ready.");
    const outboundAsk = asked.filter((payload) => payload && payload.messages && /Qatari\/Gulf Arabic/.test(payload.messages[0].content) && /The roses are ready/.test(payload.messages[1].content));
    assert.ok(outboundAsk.length >= 2);
    assert.equal(Object.prototype.hasOwnProperty.call(outboundAsk[0], "temperature"), false);
    assert.match(outboundAsk[0].messages[0].content, /Never add, drop, or soften facts/);
    assert.match(outboundAsk[0].messages[1].content, /السلام عليكم/);
    const backAsk = asked.find((payload) => payload && payload.messages && /back into English/.test(payload.messages[0].content));
    assert.ok(backAsk);
    assert.equal(Object.prototype.hasOwnProperty.call(backAsk, "temperature"), false);
  });
});

test("outgoing translation is rejected when English facts are rewritten", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG.concat([{ name: "Melia", url: "https://graftonflowersqatar.com/en/product/melia", image: "https://graftonflowersqatar.com/api/media/melia/640.webp", priceQar: 350 }]),
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.FACTS");
    },
    openaiRequest: (info) => {
      const parts = openaiContent(info);
      if (/Qatari\/Gulf Arabic/.test(parts.system) && /Order/.test(parts.user) && /Call/.test(parts.user)) {
        return modelBody(JSON.stringify({ translation: "ميليا بـ ٣٥٠ ريال." }));
      }
      return translationAwareOpenAI(info);
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.ARFACTS", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    const before = seen.filter((item) => item && item.text && item.text.body).length;
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "Melia is QAR 350. Order #GFTN-1234. Call +974 3348 9933."
    }), auth);
    assert.equal(sent.status, 502);
    assert.equal(JSON.parse(sent.body.toString("utf8")).error, "translation_failed");
    assert.equal(seen.filter((item) => item && item.text && item.text.body).length, before);
  });
});

test("outgoing translation failure does not send the English reply", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.FAIL");
    },
    openaiRequest: (info) => {
      const parts = openaiContent(info);
      if (/Qatari\/Gulf Arabic/.test(parts.system) && /staff reply/.test(parts.user)) {
        return { status: 500, body: { error: "nope" } };
      }
      return translationAwareOpenAI(info);
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.AR4", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    const before = seen.filter((item) => item && item.text && item.text.body).length;
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "This is a staff reply."
    }), auth);
    assert.equal(sent.status, 502);
    assert.equal(JSON.parse(sent.body.toString("utf8")).error, "translation_failed");
    assert.equal(seen.filter((item) => item && item.text && item.text.body).length, before);
  });
});

test("an Arabic gift card in an English chat stays English and the bot replies in that language", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.CARD");
    },
    openaiRequest: (info) => translationAwareOpenAI(info, () => modelBody(JSON.stringify({
      action: "reply",
      available: true,
      productName: "Pastel"
    })))
  }, async (port, dir) => {
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.EN1", {
      type: "text",
      text: { body: "Hello" }
    }));
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.EN2", {
      type: "text",
      text: { body: "I would like the Pastel" }
    }));
    const asked = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(asked.chats[0].customerLang, "en");
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.CARDAR", {
      type: "text",
      text: { body: "كل عام وأنت بخير يا أمي" }
    }));
    assert.equal(posted.status, 200);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats[0];
    assert.equal(chat.customerLang, "en");
    assert.equal(chat.replyLang, "en");
    const card = chat.messages.find((item) => item.text === "كل عام وأنت بخير يا أمي");
    assert.equal(card.translation, "Happy birthday Mum");
    const botTexts = seen.filter((item) => item && item.text && item.text.body).map((item) => item.text.body).join("\n");
    assert.doesNotMatch(botTexts, /Arabic customer service is currently unavailable/);
    assert.doesNotMatch(botTexts, /حاضر\./);
    assert.match(botTexts, /recipient|mobile|time|gift card|noted|delivery/i);
    const state = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(state.chats["97455551212"].order.giftCard, "كل عام وأنت بخير يا أمي");
  });
});

test("the bot replies in Qatari Arabic for an Arabic conversation and shadow suggestions stay hidden", async () => {
  const seen = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    staff: staffOptions(),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.BOTAR");
    },
    openaiRequest: (info) => translationAwareOpenAI(info)
  }, async (port, dir) => {
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.BOTAR", {
      type: "text",
      text: { body: "السلام عليكم" }
    }, now));
    assert.equal(posted.status, 200);
    const botTexts = seen.filter((item) => item && item.text && item.text.body).map((item) => item.text.body);
    assert.ok(botTexts.length >= 1);
    assert.ok(botTexts.every((text) => /[\u0600-\u06FF]/.test(text)));
    assert.equal(botTexts.some((text) => /Arabic customer service is currently unavailable/.test(text)), false);
    assert.ok(botTexts.every((text) => !/[٠-٩]/.test(text)));
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    const botMessages = listed.chats[0].messages.filter((item) => item.staffId === "bot");
    assert.ok(botMessages.length >= 1);
    assert.ok(botMessages.every((item) => item.originalEnglish));
    assert.ok(botMessages.every((item) => /[\u0600-\u06FF]/.test(item.text)));

    const owner = await session(port, "owner", INBOX_PASSWORD);
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    const shadowSeen = seen.length;
    await req(port, "POST", "/webhook", recentPayload("97455551313", "wamid.SHADOWAR", {
      type: "text",
      text: { body: "السلام عليكم" }
    }, now));
    assert.equal(seen.length, shadowSeen);
    const staffView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const shadowChat = staffView.chats.find((item) => item.id === "wa:97455551313");
    assert.equal(shadowChat.suggestions, undefined);
    const ownerView = JSON.parse((await req(port, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    const ownerChat = ownerView.chats.find((item) => item.id === "wa:97455551313");
    assert.ok(ownerChat.suggestions[0].messages.every((text) => /[\u0600-\u06FF]/.test(text)));
    const replied = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551313",
      text: "We can help with that."
    }), staff);
    assert.equal(replied.status, 200);
    assert.equal(seen[seen.length - 1].text.body, arabicKeepingFacts("We can help with that."));
    assert.match(seen[seen.length - 1].text.body, /[\u0600-\u06FF]/);
    assert.doesNotMatch(seen[seen.length - 1].text.body, /\b(?:We|can|help|with|that)\b/);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(disk.chats["97455551313"].customerLang, "ar");
  });
});

test("shadow export keeps suggestions for back-to-back customer messages and Arabic stays free of leftover English", async () => {
  const now = Date.parse("2026-12-22T12:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    staff: staffOptions(),
    clock: () => now,
    whatsappRequest: () => acceptedGraph("wamid.SHADOWFIX"),
    mediaRequest: () => ({ mimeType: "image/jpeg", bytes: TINY_JPEG }),
    openaiRequest: (info) => {
      const raw = JSON.stringify(info.payload);
      if (/Qatari\/Gulf Arabic/.test(raw) && /gift card message sent across/.test(raw)) {
        return modelBody(JSON.stringify({ translation: "تبون بطاقة هدية across؟" }));
      }
      return translationAwareOpenAI(info, () => modelBody(JSON.stringify({
        action: "reply",
        available: true,
        productName: "Pearl"
      })));
    }
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    await req(port, "POST", "/webhook", imageWebhook("97455550021", "price-photo", {
      id: "price-photo",
      mime_type: "image/jpeg",
      caption: "How much is this one"
    }, now));
    await req(port, "POST", "/webhook", recentPayload("97455550021", "asking-card", {
      type: "text",
      text: { body: "Asking card" }
    }, now + 1000));
    await req(port, "POST", "/webhook", recentPayload("97455550022", "missing-order", {
      type: "text",
      text: { body: "I did not receive my order" }
    }, now));
    await req(port, "POST", "/webhook", recentPayload("97455550023", "arabic-hi", {
      type: "text",
      text: { body: "السلام عليكم" }
    }, now));

    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(disk.chats["97455550021"].suggestions.length, 2);
    assert.match(disk.chats["97455550021"].suggestions[0].messages.join("\n"), /Pearl is QAR 550|QAR 550/);
    assert.equal(disk.chats["97455550021"].suggestions[1].messages.join("\n"), "Do you mean a gift card message?");
    assert.match(disk.chats["97455550022"].suggestions[0].messages.join("\n"), /sorry|check|team/i);

    const exported = JSON.parse((await req(port, "GET", "/api/shadow-export", null, owner)).body.toString("utf8"));
    const photoRow = exported.rows.find((row) => row.customerMessage === "Image: How much is this one\nAsking card");
    assert.ok(photoRow);
    assert.ok(photoRow.botSuggestions.length > 0);
    assert.match(photoRow.botSuggestions.join("\n"), /QAR 550/);
    assert.match(photoRow.botSuggestions.join("\n"), /gift card message/);
    const complaintRow = exported.rows.find((row) => row.customerMessage === "I did not receive my order");
    assert.ok(complaintRow.botSuggestions.length > 0);
    const arabicRow = exported.rows.find((row) => row.customerMessage === "السلام عليكم");
    assert.ok(arabicRow.botSuggestions.every((text) => /[\u0600-\u06FF]/.test(text)));
    assert.equal(arabicRow.botSuggestions.some((text) => /\b(?:Hello|good|afternoon|How|can|help)\b/.test(text)), false);
    assert.equal(botHasPaymentLink(arabicRow.botSuggestions.join("\n")), false);
  });
});

function botHasPaymentLink(text) {
  return /pay\.example|checkout\?order_id=|66635344/.test(String(text || ""));
}

function locationWebhook(phone, id, location, atMs) {
  return recentPayload(phone, id, { type: "location", location }, atMs);
}

test("incoming WhatsApp locations are stored with coordinates and a Google Maps link", async () => {
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: () => acceptedGraph("wamid.BOT")
  }, async (port, dir) => {
    const auth = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const posted = await req(port, "POST", "/webhook", locationWebhook("97455551212", "wamid.PIN", {
      latitude: 12.345678,
      longitude: 98.765432,
      name: "West Bay <script>",
      address: "Tower 1, Doha"
    }, now));
    assert.equal(posted.status, 200);
    assert.equal(posted.body.toString("utf8"), "EVENT_RECEIVED");

    const hidden = await req(port, "GET", "/api/messages");
    assert.equal(hidden.status, 401);
    assert.equal(hidden.body.toString("utf8").includes("12.345678"), false);

    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(chat.unread, 1);
    const pin = chat.messages.find((item) => item.type === "location");
    assert.equal(pin.from, "customer");
    assert.equal(pin.location.name, "West Bay <script>");
    assert.equal(pin.location.address, "Tower 1, Doha");
    assert.equal(pin.location.latitude, 12.345678);
    assert.equal(pin.location.longitude, 98.765432);
    assert.equal(pin.location.mapsUrl, "https://www.google.com/maps?q=12.345678,98.765432");
    assert.match(pin.text, /West Bay/);
    assert.match(pin.text, /12\.345678/);
    assert.equal(JSON.stringify(listed).includes("wamid."), false);
    assert.equal(JSON.stringify(listed).includes("unit-test-token"), false);

    await req(port, "POST", "/webhook", locationWebhook("97455551212", "wamid.BARE", {
      latitude: "12.300001",
      longitude: "98.700002"
    }, now + 1000));
    const more = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const bare = more.chats[0].messages.find((item) => item.location && item.location.latitude === 12.300001);
    assert.equal(bare.location.longitude, 98.700002);
    assert.equal(bare.location.name, undefined);
    assert.equal(bare.location.mapsUrl, "https://www.google.com/maps?q=12.300001,98.700002");
    assert.equal(more.chats[0].unread, 2);

    await req(port, "POST", "/webhook", locationWebhook("97455551313", "wamid.BADPIN", {
      latitude: 120,
      longitude: 98.7,
      name: "Nowhere"
    }, now));
    const broken = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const invalid = broken.chats.find((item) => item.id === "wa:97455551313").messages[0];
    assert.equal(invalid.type, "location");
    assert.equal(invalid.location.name, "Nowhere");
    assert.equal(invalid.location.latitude, undefined);
    assert.equal(invalid.location.mapsUrl, undefined);

    const events = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8");
    assert.match(events, /12\.345678/);
    assert.match(events, /98\.765432/);

    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(js, /Open in Google Maps/);
    assert.match(js, /google\.com\/maps\?q=/);
    assert.match(js, /location-coords/);
    assert.match(js, /openstreetmap\.org\/export\/embed\.html/);
    assert.match(js, /iframe class="location-map"/);
    assert.match(js, /marker=/);
    assert.doesNotMatch(js, /maps\.googleapis\.com|api[_-]?key/i);
    assert.match(css, /\.location-card/);
    assert.match(css, /iframe\.location-map/);
  });
});

test("locations already saved in events.jsonl are shown with their coordinates", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-loc-"));
  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          contacts: [{ profile: { name: "Noura" }, wa_id: "97455551212" }],
          messages: [{
            from: "97455551212",
            id: "wamid.OLDLOC",
            timestamp: "1710000120",
            type: "location",
            location: { latitude: 12.111111, longitude: 98.222222, name: "Old Pin", address: "Saved Street" }
          }]
        }
      }]
    }]
  };
  fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({
    receivedAt: "2026-12-16T09:00:00.000Z",
    body: JSON.stringify(payload)
  }) + "\n");
  const server = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "",
    allowGraphNetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false
  });
  const port = await listen(server);
  try {
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    const pin = listed.chats[0].messages.find((item) => item.type === "location");
    assert.equal(pin.location.name, "Old Pin");
    assert.equal(pin.location.address, "Saved Street");
    assert.equal(pin.location.latitude, 12.111111);
    assert.equal(pin.location.longitude, 98.222222);
    assert.equal(pin.location.mapsUrl, "https://www.google.com/maps?q=12.111111,98.222222");
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a shared location is not translated and does not start a bot sales reply", async () => {
  const seen = [];
  const asked = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.LOC");
    },
    openaiRequest: (info) => {
      asked.push(JSON.stringify(info.payload));
      return translationAwareOpenAI(info);
    }
  }, async (port, dir) => {
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    await req(port, "POST", "/webhook", locationWebhook("97455551212", "wamid.ARLOC", {
      latitude: 12.345678,
      longitude: 98.765432,
      name: "الخليج الغربي",
      address: "الدوحة"
    }, now));
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    const pin = chat.messages.find((item) => item.type === "location");
    assert.equal(pin.location.name, "الخليج الغربي");
    assert.equal(pin.location.address, "الدوحة");
    assert.equal(pin.translation, undefined);
    assert.equal(pin.location.mapsUrl, "https://www.google.com/maps?q=12.345678,98.765432");
    assert.equal(fs.existsSync(path.join(dir, "translations.jsonl")), false);
    assert.equal(chat.messages.some((item) => item.from === "agent"), false);
    assert.equal(seen.some((item) => item && item.text && /deliver to this location/i.test(item.text.body || "")), false);
    assert.equal(asked.some((raw) => /الخليج الغربي|12\.345678/.test(raw)), false);
  });
});

test("locations stay in the chat for shadow mode and still mark the chat unread", async () => {
  const seen = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.SHADOWLOC");
    },
    openaiRequest: () => modelBody(JSON.stringify({
      messages: ["Yes, we can deliver to this location."]
    }))
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const enabled = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(enabled.status, 200);
    const day = await req(port, "POST", "/webhook", locationWebhook("97455551212", "shadow-loc", {
      latitude: 12.345678,
      longitude: 98.765432,
      name: "West Bay"
    }, now));
    assert.equal(day.status, 200);
    assert.equal(seen.some((item) => item && (item.type === "text" || item.typing_indicator)), false);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "inbox-state.json"), "utf8"));
    assert.equal(disk.chats["97455551212"].unread, 1);
    const staffView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    const shadowChat = staffView.chats.find((item) => item.id === "wa:97455551212");
    assert.equal(shadowChat.suggestions, undefined);
    assert.equal(shadowChat.unread, 1);
    const pin = shadowChat.messages.find((item) => item.type === "location");
    assert.equal(pin.location.mapsUrl, "https://www.google.com/maps?q=12.345678,98.765432");
    const ownerView = JSON.parse((await req(port, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    const suggestion = (ownerView.chats[0].suggestions || [])[0];
    if (suggestion) {
      assert.equal((suggestion.messages || []).some((text) => /deliver to this location/i.test(text)), false);
    }
  });
});

test("learned lessons stay owner-only, reach the reply prompt, and do not let shadow mode send", async () => {
  const seen = [];
  const prompts = [];
  const now = Date.parse("2026-12-23T10:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.LEARN");
    },
    openaiRequest: (info) => {
      const raw = JSON.stringify(info.payload);
      prompts.push(raw);
      if (/review Grafton Flowers WhatsApp shadow-mode cases/.test(raw)) {
        return modelBody(JSON.stringify({
          lessons: [{
            when: "customer asks for a large size",
            lesson: "Say all arrangements are medium.",
            example: "All our arrangements are medium."
          }]
        }));
      }
      if (raw.includes("Required meaning")) {
        if (/all arrangements are medium/i.test(raw) && /large size/i.test(raw)) {
          return modelBody(JSON.stringify({ messages: ["All our arrangements are medium."] }));
        }
        return modelBody(JSON.stringify({ messages: ["I'll check if there's a larger size."] }));
      }
      return modelBody(JSON.stringify({ action: "reply", available: false, suggestions: [] }));
    }
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    const staff = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    assert.equal((await req(port, "GET", "/api/lessons")).status, 401);
    assert.equal((await req(port, "GET", "/api/lessons", null, staff)).status, 403);
    assert.equal((await req(port, "POST", "/api/lessons/learn", "{}", Object.assign({
      "Content-Type": "application/json"
    }, staff))).status, 403);

    await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    await req(port, "POST", "/webhook", recentPayload("97455551919", "size-1", {
      type: "text",
      text: { body: "You have large size?" }
    }, now));
    assert.equal(seen.some((item) => item && item.text && item.text.body), false);
    const staffView = JSON.parse((await req(port, "GET", "/api/messages", null, staff)).body.toString("utf8"));
    assert.equal(staffView.chats[0].suggestions, undefined);
    const replied = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551919",
      text: "All our arrangements are medium."
    }), staff);
    assert.equal(replied.status, 200);
    seen.length = 0;

    const learned = await req(port, "POST", "/api/lessons/learn", "{}", Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(learned.status, 200);
    const learnedBody = JSON.parse(learned.body.toString("utf8"));
    assert.equal(learnedBody.added.length, 1);
    assert.match(learnedBody.added[0].lesson, /medium/);
    const listed = JSON.parse((await req(port, "GET", "/api/lessons", null, owner)).body.toString("utf8"));
    assert.equal(listed.lessons.length, 1);
    const disk = fs.readFileSync(path.join(dir, "bot-lessons.json"), "utf8");
    assert.equal(disk.includes("97455551919"), false);
    assert.equal(disk.includes("You have large size?"), false);

    const again = JSON.parse((await req(port, "POST", "/api/lessons/learn", "{}", Object.assign({
      "Content-Type": "application/json"
    }, owner))).body.toString("utf8"));
    assert.equal(again.added.length, 0);
    assert.equal(again.lessons.length, 1);

    await req(port, "POST", "/webhook", recentPayload("97455551919", "size-2", {
      type: "text",
      text: { body: "You have large size?" }
    }, now + 2000));
    assert.equal(seen.filter((item) => item && item.text && /larger size|medium/i.test(item.text.body || "")).length, 0);
    const ownerView = JSON.parse((await req(port, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    const latest = ownerView.chats[0].suggestions[ownerView.chats[0].suggestions.length - 1];
    assert.match((latest.messages || []).join("\n"), /All our arrangements are medium/);
    assert.equal(prompts.some((item) => /Learned lessons from staff replies/.test(item) && /large size/.test(item)), true);

    const removed = await req(port, "POST", "/api/lessons/remove", JSON.stringify({ id: listed.lessons[0].id }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(removed.status, 200);
    assert.equal(JSON.parse(removed.body.toString("utf8")).lessons.length, 0);
    assert.equal((await req(port, "POST", "/api/lessons/remove", JSON.stringify({ id: listed.lessons[0].id }), Object.assign({
      "Content-Type": "application/json"
    }, staff))).status, 403);
  });
});

test("a stored lesson is read on the next bot draft without a restart", async () => {
  const prompts = [];
  const sent = [];
  const now = Date.parse("2026-12-23T10:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    staff: staffOptions(),
    clock: () => now,
    whatsappRequest: (info) => {
      sent.push(info.payload);
      return acceptedGraph("wamid.LESSON");
    },
    openaiRequest: (info) => {
      const raw = JSON.stringify(info.payload);
      prompts.push(raw);
      if (raw.includes("Required meaning")) {
        return modelBody(JSON.stringify({
          messages: [/all arrangements are medium/i.test(raw) ? "All our arrangements are medium." : "I'll check if there's a larger size."]
        }));
      }
      return modelBody(JSON.stringify({ action: "reply", available: false }));
    }
  }, async (port, dir) => {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    fs.writeFileSync(path.join(dir, "bot-lessons.json"), JSON.stringify({
      lessons: [{
        id: "l_abcd1234ef",
        when: "customer asks for a large size",
        lesson: "Say all arrangements are medium.",
        example: "All our arrangements are medium.",
        createdAt: "2026-12-24T00:00:00.000Z"
      }],
      seen: [],
      lastRunAt: "",
      lastAdded: []
    }));
    await req(port, "POST", "/webhook", recentPayload("97455551818", "hello-learn", {
      type: "text",
      text: { body: "Hello" }
    }, now));
    sent.length = 0;
    await req(port, "POST", "/webhook", recentPayload("97455551818", "size-learn", {
      type: "text",
      text: { body: "You have large size?" }
    }, now + 1000));
    const bodies = sent.filter((item) => item && item.text).map((item) => item.text.body);
    assert.equal(bodies.some((text) => /All our arrangements are medium/.test(text)), true);
    assert.equal(prompts.some((item) => /Learned lessons from staff replies/.test(item)), true);
    assert.equal(bodies.some((text) => /pay\.example|checkout\?order_id=/.test(text)), false);
  });
});

function contactWebhook(phone, id, contacts, atMs) {
  return recentPayload(phone, id, { type: "contacts", contacts }, atMs);
}

test("incoming WhatsApp contact cards are stored and shown as readable cards", async () => {
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "",
    awaitBot: true,
    catalog: [],
    allowCatalogNetwork: false,
    clock: () => now
  }, async (port, dir) => {
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const posted = await req(port, "POST", "/webhook", contactWebhook("97455551212", "wamid.CARD", [{
      name: { formatted_name: "Lina <script>", first_name: "Lina" },
      phones: [
        { phone: "+974 0000 0000", wa_id: "97400000000", type: "CELL" },
        { phone: "+974 0000 0001", type: "HOME" }
      ],
      emails: [{ email: "lina@example.com", type: "WORK" }],
      org: { company: "Pearl Desk" }
    }], now));
    assert.equal(posted.status, 200);

    const hidden = await req(port, "GET", "/api/messages");
    assert.equal(hidden.status, 401);

    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const chat = listed.chats.find((item) => item.id === "wa:97455551212");
    const card = chat.messages.find((item) => item.type === "contacts");
    assert.equal(card.from, "customer");
    assert.equal(card.contacts[0].name, "Lina <script>");
    assert.deepEqual(card.contacts[0].phones.map((item) => item.phone), ["+974 0000 0000", "+974 0000 0001"]);
    assert.equal(card.contacts[0].emails[0].email, "lina@example.com");
    assert.equal(card.contacts[0].org, "Pearl Desk");
    assert.match(card.text, /Contact card: Lina/);
    assert.match(card.text, /\+974 0000 0000/);
    assert.doesNotMatch(card.text, /Unsupported message/);
    assert.equal(typeof card.mid, "string");
    assert.equal(card.mid.length, 16);
    const raw = listed.body ? listed.body.toString("utf8") : JSON.stringify(listed);
    assert.equal(JSON.stringify(listed).includes("wamid."), false);
    assert.equal(JSON.stringify(listed).includes("Unsupported message"), false);

    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    const page = (await req(port, "GET", "/", null, auth)).body.toString("utf8");
    assert.match(js, /contact-card/);
    assert.match(js, /copy-phone/);
    assert.match(js, /data-copy/);
    assert.match(js, /Contact card/);
    assert.match(css, /\.contact-card/);
    assert.match(page, /id="chatSearch"/);
    assert.match(page, /id="clearFiltersBtn"/);
    assert.equal(fs.readFileSync(path.join(dir, "events.jsonl"), "utf8").includes("+974 0000 0000"), true);
  });
});

test("contact cards already saved in events.jsonl are shown from the raw payload", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-card-"));
  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          contacts: [{ profile: { name: "Noura" }, wa_id: "97455551212" }],
          messages: [{
            from: "97455551212",
            id: "wamid.OLDCARD",
            timestamp: "1710000120",
            type: "contacts",
            contacts: [{
              name: { formatted_name: "Old Contact" },
              phones: [{ phone: "+974 0000 0000", wa_id: "97400000000" }]
            }]
          }]
        }
      }]
    }]
  };
  fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({
    receivedAt: "2026-12-16T09:00:00.000Z",
    body: JSON.stringify(payload)
  }) + "\n");
  const server = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "",
    allowGraphNetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false
  });
  const port = await listen(server);
  try {
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    const card = listed.chats[0].messages.find((item) => item.type === "contacts");
    assert.equal(card.contacts[0].name, "Old Contact");
    assert.equal(card.contacts[0].phones[0].phone, "+974 0000 0000");
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("custom labels appear in the filter catalog and keyword search finds message text", async () => {
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "",
    awaitBot: true,
    allowCatalogNetwork: false,
    staff: staffOptions(["Hana", "Rami", "Noor", "Lina"]),
    clock: () => now
  }, async (port, dir) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.ROSE", {
      type: "text",
      text: { body: "Please deliver the crimson bouquet" }
    }, now));
    await req(port, "POST", "/webhook", recentPayload("97455551313", "wamid.AR", {
      type: "text",
      text: { body: "هل الورود متوفرة اليوم" }
    }, now + 1000));
    const auth = await session(port, "staff1", STAFF_PASSWORDS.staff1);
    const added = await req(port, "POST", "/api/chat", JSON.stringify({
      id: "wa:97455551212",
      addLabel: "Wedding rush"
    }), auth);
    assert.equal(added.status, 200);
    const labeled = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(labeled.labels.includes("Wedding rush"), true);
    assert.deepEqual(labeled.chats.find((chat) => chat.id === "wa:97455551212").labels, ["Wedding rush"]);

    const hidden = await req(port, "GET", "/api/search?q=crimson");
    assert.equal(hidden.status, 401);

    const found = JSON.parse((await req(port, "GET", "/api/search?q=CRIMSON", null, auth)).body.toString("utf8"));
    assert.equal(found.hits.length, 1);
    assert.equal(found.hits[0].id, "wa:97455551212");
    assert.match(found.hits[0].snippet, /crimson bouquet/i);
    assert.equal(typeof found.hits[0].mid, "string");
    assert.equal(JSON.stringify(found).includes("wamid."), false);

    const arabic = JSON.parse((await req(port, "GET", "/api/search?q=" + encodeURIComponent("الورود"), null, auth)).body.toString("utf8"));
    assert.equal(arabic.hits.some((hit) => hit.id === "wa:97455551313"), true);

    fs.appendFileSync(path.join(dir, "translations.jsonl"), JSON.stringify({
      phone: "97455551313",
      id: "wamid.AR",
      english: "Are the roses available today",
      original: "هل الورود متوفرة اليوم"
    }) + "\n");
    const translated = JSON.parse((await req(port, "GET", "/api/search?q=roses%20available", null, auth)).body.toString("utf8"));
    assert.equal(translated.hits.some((hit) => hit.id === "wa:97455551313"), true);
    assert.match(translated.hits.find((hit) => hit.id === "wa:97455551313").snippet, /roses available/i);

    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    assert.match(js, /\/api\/search\?q=/);
    assert.match(js, /search-hit/);
    assert.match(js, /catalogNames/);
    assert.match(js, /Filter \("/);
    assert.match(js, /clearFiltersBtn/);

    const removed = await req(port, "POST", "/api/chat", JSON.stringify({
      id: "wa:97455551212",
      removeLabel: "Wedding rush"
    }), auth);
    assert.equal(removed.status, 200);
    const cleared = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    assert.equal(cleared.labels.includes("Wedding rush"), false);
  });
});

test("shadow mode reads a recipient number from a contact card and sends nothing", async () => {
  const seen = [];
  const now = Date.parse("2026-12-16T09:00:00.000Z");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-shadow-card-"));
  fs.writeFileSync(path.join(dir, "events.jsonl"), JSON.stringify({
    receivedAt: "2026-12-16T08:50:00.000Z",
    body: JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        changes: [{
          value: {
            contacts: [{ profile: { name: "Noura" }, wa_id: "97455551212" }],
            messages: [{
              from: "97455551212",
              id: "wamid. earlier",
              timestamp: String(Math.floor(Date.parse("2026-12-16T08:50:00.000Z") / 1000)),
              type: "text",
              text: { body: "No gift card" }
            }]
          }
        }]
      }]
    })
  }) + "\n");
  fs.writeFileSync(path.join(dir, "inbox-state.json"), JSON.stringify({
    chats: {
      "97455551212": {
        mode: "bot",
        assignee: "",
        labels: [],
        notes: [],
        unread: 0,
        customerLang: "en",
        replyLang: "en",
        order: {
          productName: "Pastel",
          productUrl: "https://graftonflowersqatar.com/en/product/pastel-legacy-20",
          priceQar: 460,
          giftCard: "",
          stage: "details",
          recipient: "",
          deliveryTime: ""
        }
      }
    },
    labels: []
  }));
  const server = createServer({
    dataDir: dir,
    tokenFile: path.join(dir, "missing-token"),
    verifyToken: "",
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowGraphNetwork: false,
    replyDelayMs: 0,
    bubbleDelayMs: 0,
    typingIndicator: false,
    clock: () => now,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.SHADOWCARD");
    }
  });
  const port = await listen(server);
  try {
    const owner = await session(port, "owner", INBOX_PASSWORD);
    const enabled = await req(port, "POST", "/api/shadow", JSON.stringify({ enabled: true }), Object.assign({
      "Content-Type": "application/json"
    }, owner));
    assert.equal(enabled.status, 200);
    const posted = await req(port, "POST", "/webhook", contactWebhook("97455551212", "wamid.SHADOWCARD", [{
      name: { formatted_name: "Lina" },
      phones: [{ phone: "+974 0000 0000", wa_id: "97400000000" }]
    }], now));
    assert.equal(posted.status, 200);
    assert.equal(seen.some((item) => item && item.type === "text"), false);
    const ownerView = JSON.parse((await req(port, "GET", "/api/messages", null, owner)).body.toString("utf8"));
    const chat = ownerView.chats.find((item) => item.id === "wa:97455551212");
    const suggestion = (chat.suggestions || [])[0];
    assert.ok(suggestion);
    const text = (suggestion.messages || []).join("\n");
    assert.match(text, /time you would like it delivered|mobile number|payment link/i);
    assert.doesNotMatch(text, /type the recipient's mobile number/i);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("outgoing Arabic keeps a timed order summary without leftover product or time fragments", async () => {
  const seen = [];
  let arabicAttempts = 0;
  const source = [
    "Order summary",
    "Delivery: 10:00 AM",
    "100 Red Rose Vase × 1",
    "Call 97400000000"
  ].join("\n");
  const bad = [
    "ملخص الطلب",
    "التوصيل: 10:00 AM",
    "مزهرية ورد أحمر × 1",
    "اتصل 97400000000",
    "100 Red Rose Vase 00 AM"
  ].join("\n");
  const good = [
    "ملخص الطلب",
    "التوصيل: 10:00 AM",
    "100 Red Rose Vase × 1",
    "اتصل 97400000000"
  ].join("\n");
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG.concat([{ name: "100 Red Rose Vase", url: "https://graftonflowersqatar.com/en/product/red-rose-vase", image: "https://graftonflowersqatar.com/api/media/red-rose/640.webp", priceQar: 350 }]),
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.SUMMARY");
    },
    openaiRequest: (info) => {
      const parts = openaiContent(info);
      const target = bot.translateTargetText(parts.user) || parts.user;
      if (/back into English/.test(parts.system) && /ملخص الطلب/.test(parts.user)) {
        return modelBody(JSON.stringify({ translation: source }));
      }
      if (/Qatari\/Gulf Arabic/.test(parts.system) && /Order summary/.test(target)) {
        arabicAttempts += 1;
        return modelBody(JSON.stringify({ translation: arabicAttempts === 1 ? bad : good }));
      }
      return translationAwareOpenAI(info);
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97400000000", "wamid.SUM1", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97400000000", mode: "human" }), auth);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97400000000",
      text: source
    }), auth);
    assert.equal(sent.status, 200);
    assert.equal(arabicAttempts, 2);
    const outbound = seen.filter((item) => item && item.text && item.text.body).map((item) => item.text.body);
    const arabic = outbound[outbound.length - 1];
    assert.equal(arabic, good);
    assert.equal(arabic.split("\n").length, 4);
    assert.equal((arabic.match(/100 Red Rose Vase/g) || []).length, 1);
    assert.match(arabic, /10:00 AM/);
    assert.doesNotMatch(arabic, /00 AM$/);
    assert.doesNotMatch(arabic, /مزهرية ورد أحمر/);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const agent = listed.chats[0].messages.filter((item) => item.from === "agent" && item.staffId !== "bot").pop();
    assert.equal(agent.text, good);
    assert.equal(agent.originalEnglish, source);
    const js = (await req(port, "GET", "/app.js")).body.toString("utf8");
    const css = (await req(port, "GET", "/style.css")).body.toString("utf8");
    assert.match(js, /dir="auto"/);
    assert.match(js, /bidi-line/);
    assert.match(css, /unicode-bidi:\s*plaintext/);
    assert.doesNotMatch(js, /sent-text" dir="rtl"/);
  });
});

test("outgoing Arabic keeps both delivery times without trailing split fragments", async () => {
  const seen = [];
  let arabicAttempts = 0;
  const source = "Please deliver at 9:52 PM or 8:45 PM. Call 97400000000.";
  const bad = "يرجى التوصيل الساعة 9:52 PM أو 8:45 PM 52 PM 45 PM";
  const good = "يرجى التوصيل الساعة 9:52 PM أو 8:45 PM. اتصل 97400000000.";
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.TIMES");
    },
    openaiRequest: (info) => {
      const parts = openaiContent(info);
      const target = bot.translateTargetText(parts.user) || parts.user;
      if (/back into English/.test(parts.system) && /يرجى التوصيل/.test(parts.user)) {
        return modelBody(JSON.stringify({ translation: source }));
      }
      if (/Qatari\/Gulf Arabic/.test(parts.system) && /Please deliver at/.test(target)) {
        arabicAttempts += 1;
        return modelBody(JSON.stringify({ translation: arabicAttempts === 1 ? bad : good }));
      }
      return translationAwareOpenAI(info);
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97400000000", "wamid.TIME1", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97400000000", mode: "human" }), auth);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97400000000",
      text: source
    }), auth);
    assert.equal(sent.status, 200);
    assert.equal(arabicAttempts, 2);
    const outbound = seen.filter((item) => item && item.text && item.text.body).map((item) => item.text.body);
    const arabic = outbound[outbound.length - 1];
    assert.equal(arabic, good);
    assert.match(arabic, /9:52 PM/);
    assert.match(arabic, /8:45 PM/);
    assert.doesNotMatch(arabic, /52 PM 45 PM/);
    assert.equal((arabic.match(/9:52 PM/g) || []).length, 1);
    assert.equal((arabic.match(/8:45 PM/g) || []).length, 1);
  });
});

function gpt61TerraOpenAI(info, next) {
  const payload = info && info.payload ? info.payload : {};
  if (payload.model === "gpt-6.1-terra") {
    if (Object.prototype.hasOwnProperty.call(payload, "temperature") && payload.reasoning_effort !== "none") {
      return {
        status: 400,
        body: {
          error: {
            message: "Unsupported parameter: 'temperature' is not supported with this model.",
            type: "invalid_request_error",
            param: "temperature",
            code: "unsupported_parameter"
          }
        }
      };
    }
    if (Object.prototype.hasOwnProperty.call(payload, "top_p") && payload.reasoning_effort !== "none") {
      return {
        status: 400,
        body: {
          error: {
            message: "Unsupported parameter: 'top_p' is not supported with this model.",
            type: "invalid_request_error",
            param: "top_p",
            code: "unsupported_parameter"
          }
        }
      };
    }
  }
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  if (!messages.length || messages.some((item) => !item || typeof item.role !== "string" || typeof item.content !== "string" || !item.content)) {
    return {
      status: 400,
      body: {
        error: {
          message: "Invalid type for 'messages': expected a string content value.",
          type: "invalid_request_error",
          param: "messages"
        }
      }
    };
  }
  if (payload.response_format && payload.response_format.type && payload.response_format.type !== "json_object" && payload.response_format.type !== "json_schema" && payload.response_format.type !== "text") {
    return {
      status: 400,
      body: {
        error: {
          message: "Invalid response_format.",
          type: "invalid_request_error",
          param: "response_format"
        }
      }
    };
  }
  if (typeof next === "function") return next(info);
  return translationAwareOpenAI(info);
}

test("Qatari Arabic send succeeds when the model rejects temperature like gpt-6.1-terra", async () => {
  const seen = [];
  const asked = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.TEMP");
    },
    openaiRequest: (info) => {
      asked.push(info.payload);
      return gpt61TerraOpenAI(info, (request) => {
        const parts = openaiContent(request);
        if (/Qatari\/Gulf Arabic/.test(parts.system) && /We will check with our delivery team/.test(parts.user)) {
          return modelBody(JSON.stringify({ translation: "راح نتأكد مع فريق التوصيل." }));
        }
        if (/back into English/.test(parts.system)) {
          return modelBody(JSON.stringify({ translation: "We will check with our delivery team." }));
        }
        return translationAwareOpenAI(request);
      });
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.TEMP1", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.TEMPIMG", {
      type: "image",
      image: { id: "media-temp", mime_type: "image/jpeg", caption: "Red roses please" }
    }));
    await req(port, "POST", "/webhook", contactWebhook("97455551212", "wamid.TEMPCARD", [{
      name: { formatted_name: "Lina" },
      phones: [{ phone: "+97455550000", type: "CELL" }]
    }]));
    const arabicMode = await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", replyLang: "ar" }), auth);
    assert.equal(arabicMode.status, 200);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "We will check with our delivery team"
    }), auth);
    assert.equal(sent.status, 200);
    const outbound = seen.filter((item) => item && item.text && item.text.body).map((item) => item.text.body);
    assert.equal(outbound[outbound.length - 1], "راح نتأكد مع فريق التوصيل.");
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const agent = listed.chats[0].messages.filter((item) => item.from === "agent" && item.staffId !== "bot").pop();
    assert.equal(agent.originalEnglish, "We will check with our delivery team");
    const translationAsks = asked.filter((payload) => payload && payload.messages && /Translate this Grafton Flowers/.test(payload.messages[0].content));
    assert.ok(translationAsks.length >= 1);
    for (const payload of asked) {
      assert.equal(Object.prototype.hasOwnProperty.call(payload, "temperature"), false);
      assert.equal(payload.model, "gpt-6.1-terra");
      assert.equal(typeof payload.messages[0].content, "string");
      assert.equal(typeof payload.messages[1].content, "string");
    }
    const outboundAsk = translationAsks.find((payload) => /We will check with our delivery team/.test(payload.messages[1].content));
    assert.ok(outboundAsk);
    assert.doesNotMatch(outboundAsk.messages[1].content, /Red roses please|Contact: Lina|Lina/);
    assert.match(outboundAsk.messages[1].content, /السلام عليكم/);
    assert.equal(JSON.stringify(asked).includes("test-openai-key"), false);
  });
});

test("a failed translation logs the OpenAI status and message without customer text", async () => {
  const reasons = [];
  const original = console.error;
  console.error = (line) => reasons.push(String(line));
  try {
    await withServer({
      inboxPassword: INBOX_PASSWORD,
      accessToken: "unit-test-token",
      openaiApiKey: "test-openai-key",
      awaitBot: true,
      catalog: BOT_CATALOG,
      allowCatalogNetwork: false,
      allowOpenAINetwork: false,
      whatsappRequest: () => acceptedGraph("wamid.LOG"),
      openaiRequest: (info) => {
        const parts = openaiContent(info);
        if (/Qatari\/Gulf Arabic/.test(parts.system) && /staff delivery check/.test(parts.user)) {
          return {
            status: 400,
            body: {
              error: {
                message: "Unsupported parameter: 'temperature' is not supported with this model.",
                type: "invalid_request_error",
                param: "temperature",
                code: "unsupported_parameter"
              }
            }
          };
        }
        return translationAwareOpenAI(info);
      }
    }, async (port) => {
      await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.LOG1", {
        type: "text",
        text: { body: "السلام عليكم" }
      }));
      const auth = await session(port, "inbox", INBOX_PASSWORD);
      await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
      const sent = await req(port, "POST", "/api/reply", JSON.stringify({
        id: "wa:97455551212",
        text: "This is a staff delivery check."
      }), auth);
      assert.equal(sent.status, 502);
    });
    assert.ok(reasons.some((line) => line === "translation fallback: model_error 400 Unsupported parameter: 'temperature' is not supported with this model."));
    assert.equal(reasons.some((line) => /staff delivery check|97455551212|test-openai-key|السلام عليكم/.test(line)), false);
  } finally {
    console.error = original;
  }
});

test("translation retries once after a timeout and still sends the Arabic reply", async () => {
  let outboundCalls = 0;
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.RETRY");
    },
    openaiRequest: (info) => {
      const parts = openaiContent(info);
      if (/Qatari\/Gulf Arabic/.test(parts.system) && /The roses are ready/.test(parts.user)) {
        outboundCalls += 1;
        if (outboundCalls === 1) return Promise.reject(new Error("timeout"));
        return modelBody(JSON.stringify({ translation: "الورد جاهز." }));
      }
      if (/back into English/.test(parts.system)) {
        return modelBody(JSON.stringify({ translation: "The roses are ready." }));
      }
      return translationAwareOpenAI(info);
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.RETRY1", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "The roses are ready."
    }), auth);
    assert.equal(sent.status, 200);
    assert.equal(outboundCalls, 2);
    const outbound = seen.filter((item) => item && item.text && item.text.body).map((item) => item.text.body);
    assert.equal(outbound[outbound.length - 1], "الورد جاهز.");
  });
});

test("a back-translation API error still sends the first Arabic translation", async () => {
  const seen = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: (info) => {
      seen.push(info.payload);
      return acceptedGraph("wamid.BACKFAIL");
    },
    openaiRequest: (info) => {
      const parts = openaiContent(info);
      if (/back into English/.test(parts.system)) {
        return Promise.reject(new Error("timeout"));
      }
      if (/Qatari\/Gulf Arabic/.test(parts.system) && /The roses are ready/.test(parts.user)) {
        return modelBody(JSON.stringify({ translation: "الورد جاهز." }));
      }
      return translationAwareOpenAI(info);
    }
  }, async (port) => {
    await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.BACKFAIL1", {
      type: "text",
      text: { body: "السلام عليكم" }
    }));
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    await req(port, "POST", "/api/chat", JSON.stringify({ id: "wa:97455551212", mode: "human" }), auth);
    const sent = await req(port, "POST", "/api/reply", JSON.stringify({
      id: "wa:97455551212",
      text: "The roses are ready."
    }), auth);
    assert.equal(sent.status, 200);
    const outbound = seen.filter((item) => item && item.text && item.text.body).map((item) => item.text.body);
    assert.equal(outbound[outbound.length - 1], "الورد جاهز.");
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const agent = listed.chats[0].messages.filter((item) => item.from === "agent" && item.staffId !== "bot").pop();
    assert.equal(agent.originalEnglish, "The roses are ready.");
  });
});

test("the card-ready Arabic question is translated in full and a failed model never shows a glossary guess", async () => {
  const asked = [];
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => acceptedGraph("wamid.CARDQ"),
    openaiRequest: (info) => {
      asked.push(info.payload);
      return gpt61TerraOpenAI(info);
    }
  }, async (port, dir) => {
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.CARDQ1", {
      type: "text",
      text: { body: "ممكن اشوف الكرت اذا جهز" }
    }));
    assert.equal(posted.status, 200);
    const translations = fs.readFileSync(path.join(dir, "translations.jsonl"), "utf8");
    assert.match(translations, /Can I see the card if it's ready\?/);
    assert.doesNotMatch(translations, /what card/);
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, await session(port, "inbox", INBOX_PASSWORD))).body.toString("utf8"));
    const customer = listed.chats[0].messages.find((item) => item.text === "ممكن اشوف الكرت اذا جهز");
    assert.equal(customer.translation, "Can I see the card if it's ready?");
    assert.equal(customer.translationPending, undefined);
    const cardAsk = asked.find((payload) => payload && payload.messages && /customer message from Arabic/.test(payload.messages[0].content));
    assert.ok(cardAsk);
    assert.equal(Object.prototype.hasOwnProperty.call(cardAsk, "temperature"), false);
  });
});

test("a failed incoming translation shows the original and retries instead of a partial guess", async () => {
  let failModel = true;
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => acceptedGraph("wamid.CARDFAIL"),
    openaiRequest: (info) => {
      const parts = openaiContent(info);
      if (failModel && /customer message from Arabic/.test(parts.system)) {
        return {
          status: 400,
          body: {
            error: {
              message: "Unsupported parameter: 'temperature' is not supported with this model.",
              type: "invalid_request_error"
            }
          }
        };
      }
      if (/customer message from Arabic/.test(parts.system) && /ممكن اشوف الكرت اذا جهز/.test(parts.user)) {
        return modelBody(JSON.stringify({ translation: "what card" }));
      }
      return translationAwareOpenAI(info);
    }
  }, async (port, dir) => {
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.CARDFAIL1", {
      type: "text",
      text: { body: "ممكن اشوف الكرت اذا جهز" }
    }));
    assert.equal(posted.status, 200);
    assert.equal(fs.existsSync(path.join(dir, "translations.jsonl")), false);
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const pending = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const waiting = pending.chats[0].messages.find((item) => item.from === "customer");
    assert.equal(waiting.text, "ممكن اشوف الكرت اذا جهز");
    assert.equal(waiting.translation, undefined);
    assert.equal(waiting.translationPending, true);
    failModel = false;
    await req(port, "GET", "/api/messages", null, auth);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const customer = listed.chats[0].messages.find((item) => item.from === "customer");
    assert.equal(customer.translation, undefined);
    assert.equal(customer.translationPending, true);
    const stored = fs.existsSync(path.join(dir, "translations.jsonl")) ? fs.readFileSync(path.join(dir, "translations.jsonl"), "utf8") : "";
    assert.doesNotMatch(stored, /what card/);
  });
});

test("an incoming Arabic translation is retried on view after the model recovers", async () => {
  let failModel = true;
  await withServer({
    inboxPassword: INBOX_PASSWORD,
    accessToken: "unit-test-token",
    openaiApiKey: "test-openai-key",
    awaitBot: true,
    catalog: BOT_CATALOG,
    allowCatalogNetwork: false,
    allowOpenAINetwork: false,
    whatsappRequest: () => acceptedGraph("wamid.CARDRETRY"),
    openaiRequest: (info) => {
      const parts = openaiContent(info);
      if (failModel && /customer message from Arabic/.test(parts.system)) {
        return { status: 500, body: { error: { message: "temporary model error" } } };
      }
      return translationAwareOpenAI(info);
    }
  }, async (port) => {
    const posted = await req(port, "POST", "/webhook", recentPayload("97455551212", "wamid.CARDRETRY1", {
      type: "text",
      text: { body: "ممكن اشوف الكرت اذا جهز" }
    }));
    assert.equal(posted.status, 200);
    const auth = await session(port, "inbox", INBOX_PASSWORD);
    const pending = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
    const waiting = pending.chats[0].messages.find((item) => item.from === "customer");
    assert.equal(waiting.translationPending, true);
    failModel = false;
    const translated = await waitFor(async () => {
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, auth)).body.toString("utf8"));
      const customer = listed.chats[0].messages.find((item) => item.from === "customer");
      return customer && customer.translation === "Can I see the card if it's ready?" ? listed : null;
    }, 4000);
    assert.ok(translated);
    const customer = translated.chats[0].messages.find((item) => item.from === "customer");
    assert.equal(customer.text, "ممكن اشوف الكرت اذا جهز");
    assert.equal(customer.translation, "Can I see the card if it's ready?");
    assert.equal(customer.translationPending, undefined);
  });
});
