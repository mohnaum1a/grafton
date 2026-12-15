(function () {
  const KEY = "grafton-inbox-sample-v1";
  let chats = load();
  let selected = Number((location.hash.match(/chat=(\d+)/) || [])[1]) || null;
  let filter = "all";
  const $ = (id) => document.getElementById(id);

  function load() {
    try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) return s; } catch (e) {}
    return structuredClone(window.SAMPLE_CHATS);
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(chats)); }
  const byId = (id) => chats.find((c) => c.id === id);
  const last = (c) => c.messages[c.messages.length - 1];
  const needsHuman = (c) => c.stage === "payment" && !c.paymentSent;
  const fmt = (t) => {
    const d = new Date(t), n = new Date();
    return d.toDateString() === n.toDateString()
      ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleDateString([], { day: "numeric", month: "short" }) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function previewOf(m) { return m.from === "system" ? m.text : (m.from === "customer" ? "" : "You: ") + (m.link ? "Payment link sent" : m.text); }

  function push(c, from, text, extra) { c.messages.push(Object.assign({ from, text, t: Date.now() }, extra || {})); }

  function renderList() {
    const items = chats
      .filter((c) => filter === "all" || (filter === "needs" && needsHuman(c)) || filter === c.mode)
      .sort((a, b) => last(b).t - last(a).t);
    $("chatList").innerHTML = items.map((c) => {
      const l = last(c);
      return '<li class="chat-item' + (c.id === selected ? " selected" : "") + '" data-id="' + c.id + '">' +
        '<div class="row"><span class="chat-name">' + esc(c.name) + ' <span class="chat-time">' + esc(c.phone) + '</span></span><span class="chat-time">' + fmt(l.t) + '</span></div>' +
        '<div class="chat-prev">' + esc(previewOf(l)) + '</div>' +
        '<div class="badges"><span class="badge ' + c.mode + '">' + (c.mode === "bot" ? "Bot" : "Human") + '</span>' +
        (needsHuman(c) ? '<span class="badge pay">Payment stage</span>' : "") +
        (c.unread ? '<span class="unread">' + c.unread + '</span>' : "") + '</div></li>';
    }).join("") || '<li class="chat-item">No chats in this filter.</li>';
  }

  function renderThread() {
    const c = byId(selected), el = $("thread");
    if (!c) { el.innerHTML = '<div class="empty">Select a conversation (sample data)</div>'; return; }
    const human = c.mode === "human";
    let html = '<div class="t-head"><div><h2>' + esc(c.name) + ' <span class="badge ' + c.mode + '">' + (human ? "Human" : "Bot") + '</span></h2><div class="phone">' + esc(c.phone) + ' · sample customer</div></div>' +
      '<div class="controls"><div class="seg" role="group" aria-label="Chat handler">' +
      '<button class="bot' + (!human ? " on" : "") + '" data-mode="bot">Bot</button>' +
      '<button class="human' + (human ? " on" : "") + '" data-mode="human">Human</button></div>' +
      (human ? '<button class="ghost" id="handBack">Hand back to bot</button>' : "") + '</div></div>';
    if (needsHuman(c)) html += '<div class="alert">⚠ Payment stage: agent to send link' + (human ? "" : " — switch to Human to reply (the bot is paused in this chat once you take over)") + '</div>';
    else if (human) html += '<div class="alert info">Bot is paused for this chat. You are replying as a human.</div>';
    html += '<div class="msgs" id="msgs">' + c.messages.map((m) => {
      if (m.from === "system") return '<div class="msg system">' + esc(m.text) + '</div>';
      const who = { customer: c.name, bot: "Bot", agent: "Agent" }[m.from];
      const body = m.link ? 'Payment link:<br><a href="' + esc(m.text) + '" target="_blank" rel="noopener">' + esc(m.text) + '</a>' : esc(m.text);
      return '<div class="msg ' + m.from + (m.link ? " link" : "") + '"><div class="who">' + who + '</div>' + body + '<div class="time">' + fmt(m.t) + '</div></div>';
    }).join("") + '</div>';
    if (!human) {
      html += '<div class="locked">🤖 The bot is handling this chat. Switch to <b>Human</b> to reply or send a payment link.</div>';
    } else {
      html += '<div class="composer">' +
        '<div class="pay-box' + (needsHuman(c) ? " highlight" : "") + '"><label for="payUrl">Send manual payment link</label>' +
        '<div class="line"><input id="payUrl" type="url" placeholder="Paste payment link, e.g. https://example.com/pay/sample"><button class="green" id="sendPay">Send payment link</button></div><div class="err" id="payErr"></div></div>' +
        '<div><label for="reply">Reply</label><div class="line"><textarea id="reply" placeholder="Type a reply (Enter to send, Shift+Enter for a new line)"></textarea><button class="primary" id="sendReply">Send</button></div></div></div>';
    }
    el.innerHTML = html;
    const ms = $("msgs"); ms.scrollTop = ms.scrollHeight;
  }

  function render() { renderList(); renderThread(); }

  function setMode(c, mode) {
    if (c.mode === mode) return;
    c.mode = mode;
    push(c, "system", mode === "human" ? "Agent took over this chat. Bot paused." : "Chat handed back to the bot.");
    save(); render();
  }
  function sendReply(c) {
    const ta = $("reply"), v = ta.value.trim(); if (!v) return;
    push(c, "agent", v); save(); render(); $("reply").focus();
  }
  function sendPay(c) {
    const v = $("payUrl").value.trim();
    if (!/^https?:\/\/\S+\.\S+/i.test(v)) { $("payErr").textContent = "Enter a valid link starting with http:// or https://"; return; }
    push(c, "agent", v, { link: true });
    c.paymentSent = true; save(); render();
  }

  $("chatList").addEventListener("click", (e) => {
    const li = e.target.closest(".chat-item[data-id]"); if (!li) return;
    selected = Number(li.dataset.id); const c = byId(selected); c.unread = 0; history.replaceState(null, "", "#chat=" + selected); save(); render();
  });
  $("thread").addEventListener("click", (e) => {
    const c = byId(selected); if (!c) return;
    const t = e.target;
    if (t.dataset.mode) setMode(c, t.dataset.mode);
    else if (t.id === "handBack") setMode(c, "bot");
    else if (t.id === "sendReply") sendReply(c);
    else if (t.id === "sendPay") sendPay(c);
  });
  $("thread").addEventListener("keydown", (e) => {
    const c = byId(selected);
    if (c && e.target.id === "reply" && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendReply(c); }
    if (c && e.target.id === "payUrl" && e.key === "Enter") { e.preventDefault(); sendPay(c); }
  });
  $("filters").addEventListener("click", (e) => {
    if (!e.target.dataset.f) return; filter = e.target.dataset.f;
    document.querySelectorAll("#filters button").forEach((b) => b.classList.toggle("active", b === e.target)); renderList();
  });
  $("resetBtn").addEventListener("click", () => { chats = structuredClone(window.SAMPLE_CHATS); selected = null; history.replaceState(null, "", "#"); save(); render(); });
  window.addEventListener("hashchange", () => { selected = Number((location.hash.match(/chat=(\d+)/) || [])[1]) || null; render(); });
  render();
})();
