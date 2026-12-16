const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { createServer } = require("../server");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function basic(user, password) {
  return { Authorization: "Basic " + Buffer.from(user + ":" + password).toString("base64") };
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
    allowGraphNetwork: false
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
      const inbox = await fetch(base + "/");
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
  assert.equal(out.inbox, 401);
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

    const listed = await req(port, "GET", "/api/messages", null, basic("inbox", "test-only-inbox-password"));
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
      "Location: West Bay"
    ]);
    const raw = listed.body.toString("utf8");
    assert.equal(raw.includes("PHONE_NUMBER_ID_999"), false);
    assert.equal(raw.includes("MEDIA_ID_SECRET"), false);
    assert.equal(raw.includes("wamid."), false);
    assert.equal(raw.includes("12.345678"), false);
    assert.equal(raw.includes("expected-token"), false);
    assert.equal(raw.includes("98.765432"), false);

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

    for (const page of ["/", "/index.html", "/api/messages", "/api/messages/"]) {
      const res = await req(port, "GET", page);
      assert.equal(res.status, 401, page);
      assert.equal(res.body.toString("utf8"), "Authentication required");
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

    const wrong = await req(port, "GET", "/api/messages", null, basic("inbox", "wrong-password"));
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.toString("utf8").includes("Locked rose order"), false);
    assert.equal(wrong.body.toString("utf8").includes("test-only-inbox-password"), false);

    const page = await req(port, "GET", "/", null, basic("staff", "test-only-inbox-password"));
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /text\/html/);
    assert.match(page.body.toString("utf8"), /requires the inbox password/);
    assert.doesNotMatch(page.body.toString("utf8"), /no login/i);

    const listed = await req(port, "GET", "/api/messages", null, basic("someone", "test-only-inbox-password"));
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
      const good = "Basic " + Buffer.from("any:test-only-inbox-password").toString("base64");
      const bad = "Basic " + Buffer.from("any:wrong-password").toString("base64");
      const denied = await fetch(base + "/api/messages");
      const wrong = await fetch(base + "/", { headers: { Authorization: bad } });
      const ok = await fetch(base + "/api/messages", { headers: { Authorization: good } });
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
    const auth = basic("staff", INBOX_PASSWORD);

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
    }), basic("staff", "wrong-password"));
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
    const auth = basic("inbox", INBOX_PASSWORD);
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
    const auth = basic("inbox", INBOX_PASSWORD);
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
    const auth = basic("inbox", INBOX_PASSWORD);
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
    assert.match(js, /source === "whatsapp"/);
    assert.doesNotMatch(js, /does not send a reply/);
    assert.doesNotMatch(js, /6663 5344|66635344/);
    const page = await req(port, "GET", "/", null, basic("inbox", INBOX_PASSWORD));
    assert.equal(page.status, 401);
  });
  await withServer({ inboxPassword: INBOX_PASSWORD }, async (port) => {
    const page = await req(port, "GET", "/", null, basic("inbox", INBOX_PASSWORD));
    assert.equal(page.status, 200);
    assert.match(page.body.toString("utf8"), /requires the inbox password/);
    assert.match(page.body.toString("utf8"), /A reply in a WhatsApp chat is sent from that number/);
    assert.match(page.body.toString("utf8"), /\+974 3348 9933/);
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
      }), basic("inbox", INBOX_PASSWORD));
      assert.equal(sent.status, 200);
      assert.deepEqual(JSON.parse(sent.body.toString("utf8")), { ok: true });
      assert.deepEqual(fs.readFileSync(path.join(dir, "events.jsonl")), eventsBefore);
      const listed = JSON.parse((await req(port, "GET", "/api/messages", null, basic("inbox", INBOX_PASSWORD))).body.toString("utf8"));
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
        const auth = { Authorization: "Basic " + Buffer.from("any:test-only-inbox-password").toString("base64") };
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
        const call = calls[0] || {};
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
          calls: calls.length,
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
      const auth = { Authorization: "Basic " + Buffer.from("any:test-only-inbox-password").toString("base64") };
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
