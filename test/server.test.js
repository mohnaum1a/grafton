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
    inboxPassword: ""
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
