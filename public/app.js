(function () {
  const KEY = "grafton-inbox-sample-v1";
  let chats = load();
  let received = [];
  let lastPayload = "";
  let selected = parseSelected();
  let filter = "all";
  let sendingConfigured = false;
  let replyInFlight = false;
  let focusAfter = null;
  const paymentLink = /^https?:\/\/\S+\.\S+$/i;
  const $ = (id) => document.getElementById(id);

  function load() {
    try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) return s; } catch (e) {}
    return structuredClone(window.SAMPLE_CHATS);
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(chats)); }
  function visible() { return chats.concat(received); }
  const byId = (id) => visible().find((c) => c.id === id);
  const last = (c) => c.messages[c.messages.length - 1];
  const needsHuman = (c) => c.source !== "whatsapp" && c.stage === "payment" && !c.paymentSent;
  const fmt = (t) => {
    const d = new Date(t), n = new Date();
    return d.toDateString() === n.toDateString()
      ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleDateString([], { day: "numeric", month: "short" }) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function previewOf(m) {
    if (!m) return "";
    if (m.from === "system") return m.text || "";
    const prefix = m.from === "customer" ? "" : "You: ";
    return prefix + (m.link ? "Payment link sent" : (m.text || ""));
  }
  function parseSelected() {
    const m = (location.hash || "").match(/^#chat=(.+)$/);
    if (!m) return null;
    try {
      const v = decodeURIComponent(m[1]);
      return /^\d+$/.test(v) ? Number(v) : v;
    } catch (e) {
      return null;
    }
  }

  function push(c, from, text, extra) { c.messages.push(Object.assign({ from, text, t: Date.now() }, extra || {})); }

  function inFilter(c) {
    if (filter === "all") return true;
    if (filter === "whatsapp") return c.source === "whatsapp";
    if (c.source === "whatsapp") return false;
    if (filter === "needs") return needsHuman(c);
    return filter === c.mode;
  }

  function renderList() {
    const items = visible().filter(inFilter).sort((a, b) => last(b).t - last(a).t);
    $("chatList").innerHTML = items.map((c) => {
      const l = last(c);
      const wa = c.source === "whatsapp";
      return '<li class="chat-item' + (c.id === selected ? " selected" : "") + '" data-id="' + esc(c.id) + '" data-source="' + (wa ? "whatsapp" : "sample") + '">' +
        '<div class="row"><span class="chat-name">' + esc(c.name) + ' <span class="chat-time">' + esc(c.phone) + '</span></span><span class="chat-time">' + fmt(l.t) + '</span></div>' +
        '<div class="chat-prev">' + esc(previewOf(l)) + '</div>' +
        '<div class="badges"><span class="badge ' + (wa ? "wa" : c.mode) + '">' + (wa ? "WhatsApp" : (c.mode === "bot" ? "Bot" : "Human")) + '</span>' +
        (!wa && needsHuman(c) ? '<span class="badge pay">Payment stage</span>' : "") +
        (!wa && c.unread ? '<span class="unread">' + esc(c.unread) + '</span>' : "") + '</div></li>';
    }).join("") || '<li class="chat-item static">' + (filter === "whatsapp" ? "No WhatsApp messages received yet." : "No chats in this filter.") + '</li>';
  }

  function messageHtml(c, m) {
    if (m.from === "system") return '<div class="msg system">' + esc(m.text) + '</div>';
    const who = { customer: c.name, bot: "Bot", agent: "Agent" }[m.from] || c.name;
    const body = m.link ? 'Payment link:<br><a href="' + esc(m.text) + '" target="_blank" rel="noopener">' + esc(m.text) + '</a>' : esc(m.text);
    return '<div class="msg ' + esc(m.from) + (m.link ? " link" : "") + '"><div class="who">' + esc(who) + '</div>' + body + '<div class="time">' + fmt(m.t) + '</div></div>';
  }

  function composerHtml(opts) {
    const off = opts.enabled === false ? " disabled" : "";
    const highlight = opts.highlight ? " highlight" : "";
    const replyErr = opts.replyError ? '<div class="err" id="replyErr"></div>' : "";
    return '<div class="composer">' +
      '<div class="pay-box' + highlight + '"><label for="payUrl">Send manual payment link</label>' +
      '<div class="line"><input id="payUrl" type="url" placeholder="Paste payment link, e.g. https://example.com/pay/sample"' + off + '><button class="green" id="sendPay"' + off + '>Send payment link</button></div><div class="err" id="payErr"></div></div>' +
      '<div><label for="reply">Reply</label><div class="line"><textarea id="reply" placeholder="Type a reply (Enter to send, Shift+Enter for a new line)"' + off + '></textarea><button class="primary" id="sendReply"' + off + '>Send</button></div>' + replyErr + '</div></div>';
  }

  function renderWhatsApp(c, el) {
    const via = sendingConfigured ? " · replies send from +974 3348 9933" : " · received message";
    el.innerHTML = '<div class="t-head"><div><h2>' + esc(c.name) + ' <span class="badge wa">WhatsApp</span></h2><div class="phone">' + esc(c.phone) + via + '</div></div></div>' +
      '<div class="msgs" id="msgs">' + c.messages.map((m) => messageHtml(c, m)).join("") + '</div>' +
      (sendingConfigured ? "" : '<div class="locked">Sending is not configured.</div>') +
      composerHtml({ enabled: sendingConfigured, replyError: true });
    const ms = $("msgs");
    ms.scrollTop = ms.scrollHeight;
  }

  function renderThread() {
    const c = byId(selected), el = $("thread");
    if (!c) { el.innerHTML = '<div class="empty">Select a conversation</div>'; return; }
    if (c.source === "whatsapp") { renderWhatsApp(c, el); return; }
    const human = c.mode === "human";
    let html = '<div class="t-head"><div><h2>' + esc(c.name) + ' <span class="badge ' + c.mode + '">' + (human ? "Human" : "Bot") + '</span></h2><div class="phone">' + esc(c.phone) + ' · sample customer</div></div>' +
      '<div class="controls"><div class="seg" role="group" aria-label="Chat handler">' +
      '<button class="bot' + (!human ? " on" : "") + '" data-mode="bot">Bot</button>' +
      '<button class="human' + (human ? " on" : "") + '" data-mode="human">Human</button></div>' +
      (human ? '<button class="ghost" id="handBack">Hand back to bot</button>' : "") + '</div></div>';
    if (needsHuman(c)) html += '<div class="alert">⚠ Payment stage: agent to send link' + (human ? "" : " — switch to Human to reply (the bot is paused in this chat once you take over)") + '</div>';
    else if (human) html += '<div class="alert info">Bot is paused for this chat. You are replying as a human.</div>';
    html += '<div class="msgs" id="msgs">' + c.messages.map((m) => messageHtml(c, m)).join("") + '</div>';
    if (!human) {
      html += '<div class="locked">🤖 The bot is handling this chat. Switch to <b>Human</b> to reply or send a payment link.</div>';
    } else {
      html += composerHtml({ highlight: needsHuman(c) });
    }
    el.innerHTML = html;
    const ms = $("msgs"); ms.scrollTop = ms.scrollHeight;
  }

  function render() { renderList(); renderThread(); }

  function setMode(c, mode) {
    if (!c || c.source === "whatsapp" || c.mode === mode) return;
    c.mode = mode;
    push(c, "system", mode === "human" ? "Agent took over this chat. Bot paused." : "Chat handed back to the bot.");
    save(); render();
  }
  function sendReply(c) {
    if (!c || c.source === "whatsapp") return;
    const ta = $("reply"), v = ta.value.trim(); if (!v) return;
    push(c, "agent", v); save(); render(); $("reply").focus();
  }
  function sendPay(c) {
    if (!c || c.source === "whatsapp") return;
    const v = $("payUrl").value.trim();
    if (!/^https?:\/\/\S+\.\S+/i.test(v)) { $("payErr").textContent = "Enter a valid link starting with http:// or https://"; return; }
    push(c, "agent", v, { link: true });
    c.paymentSent = true; save(); render();
  }

  function selectChat(id) {
    selected = /^\d+$/.test(String(id)) ? Number(id) : id;
    const c = byId(selected);
    if (c && typeof c.unread === "number") c.unread = 0;
    history.replaceState(null, "", "#chat=" + encodeURIComponent(selected));
    save();
    render();
  }

  $("chatList").addEventListener("click", (e) => {
    const li = e.target.closest(".chat-item[data-id]"); if (!li) return;
    selectChat(li.dataset.id);
  });
  function showSendError(id, message) {
    const el = $(id);
    if (el) el.textContent = message;
  }
  async function deliverWhatsApp(c, text, link) {
    if (!c || c.source !== "whatsapp" || typeof c.id !== "string" || replyInFlight) return;
    const errId = link ? "payErr" : "replyErr";
    if (link) {
      if (!paymentLink.test(text)) {
        showSendError("payErr", "Enter a valid link starting with http:// or https://");
        return;
      }
    } else if (!text) return;
    if (!sendingConfigured) {
      showSendError(errId, "Sending is not configured.");
      return;
    }
    replyInFlight = true;
    showSendError(errId, "");
    const button = $(link ? "sendPay" : "sendReply");
    if (button) button.disabled = true;
    try {
      const r = await fetch("/api/reply", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.id, text: text, link: link === true })
      });
      let data = null;
      try { data = await r.json(); } catch (err) { data = null; }
      if (r.status === 503 || (data && data.error === "sending_not_configured")) {
        sendingConfigured = false;
        render();
        return;
      }
      if (!r.ok) {
        showSendError(errId, data && data.error === "invalid_link"
          ? "Enter a valid link starting with http:// or https://"
          : data && data.error === "store_failed"
            ? "The reply was sent, but it could not be saved in the inbox."
            : "The reply was not sent.");
        if (button) button.disabled = false;
        return;
      }
      const keepReply = link && $("reply") ? $("reply").value : "";
      const keepPay = !link && $("payUrl") ? $("payUrl").value : "";
      focusAfter = link ? "payUrl" : "reply";
      await refreshReceived(true);
      if (keepReply && $("reply")) $("reply").value = keepReply;
      if (keepPay && $("payUrl")) $("payUrl").value = keepPay;
    } catch (err) {
      showSendError(errId, "The reply was not sent.");
      if (button) button.disabled = false;
    } finally {
      replyInFlight = false;
    }
  }
  function sendWhatsAppReply(c) {
    const ta = $("reply");
    if (!ta) return;
    deliverWhatsApp(c, ta.value.trim(), false);
  }
  function sendWhatsAppPay(c) {
    const input = $("payUrl");
    if (!input) return;
    deliverWhatsApp(c, input.value.trim(), true);
  }

  $("thread").addEventListener("click", (e) => {
    const c = byId(selected); if (!c) return;
    const t = e.target;
    if (c.source === "whatsapp") {
      if (t.id === "sendReply") sendWhatsAppReply(c);
      else if (t.id === "sendPay") sendWhatsAppPay(c);
      return;
    }
    if (t.dataset.mode) setMode(c, t.dataset.mode);
    else if (t.id === "handBack") setMode(c, "bot");
    else if (t.id === "sendReply") sendReply(c);
    else if (t.id === "sendPay") sendPay(c);
  });
  $("thread").addEventListener("keydown", (e) => {
    const c = byId(selected);
    if (!c) return;
    if (c.source === "whatsapp") {
      if (!sendingConfigured) return;
      if (e.target.id === "reply" && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendWhatsAppReply(c); }
      if (e.target.id === "payUrl" && e.key === "Enter") { e.preventDefault(); sendWhatsAppPay(c); }
      return;
    }
    if (e.target.id === "reply" && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendReply(c); }
    if (e.target.id === "payUrl" && e.key === "Enter") { e.preventDefault(); sendPay(c); }
  });
  $("filters").addEventListener("click", (e) => {
    if (!e.target.dataset.f) return; filter = e.target.dataset.f;
    document.querySelectorAll("#filters button").forEach((b) => b.classList.toggle("active", b === e.target)); renderList();
  });
  $("resetBtn").addEventListener("click", () => {
    chats = structuredClone(window.SAMPLE_CHATS);
    if (typeof selected !== "string") {
      selected = null;
      history.replaceState(null, "", "#");
    }
    save();
    render();
  });
  window.addEventListener("hashchange", () => { selected = parseSelected(); render(); });

  async function refreshReceived(force) {
    try {
      const r = await fetch("/api/messages", { cache: "no-store", credentials: "same-origin" });
      if (!r.ok) return;
      const text = await r.text();
      let data;
      try { data = JSON.parse(text); } catch (err) { return; }
      if (!data || !Array.isArray(data.chats)) return;
      const configured = data.sendingConfigured === true;
      const changed = text !== lastPayload || configured !== sendingConfigured;
      sendingConfigured = configured;
      if (!changed && force !== true) return;
      lastPayload = text;
      received = data.chats.filter((c) => c && c.source === "whatsapp" && typeof c.id === "string" && Array.isArray(c.messages) && c.messages.length);
      const typing = force !== true && document.activeElement && (document.activeElement.id === "reply" || document.activeElement.id === "payUrl");
      if (typing) renderList();
      else render();
      if (focusAfter) {
        const el = $(focusAfter);
        focusAfter = null;
        if (el) el.focus();
      }
    } catch (e) {}
  }

  render();
  refreshReceived();
  setInterval(refreshReceived, 8000);
})();
