(function () {
  const KEY = "grafton-inbox-sample-v1";
  const STARTER_LABELS = ["Product question", "Order help", "Payment", "Complaint"];
  let chats = load();
  let received = [];
  let lastPayload = "";
  let selected = parseSelected();
  let filter = "all";
  let labelFilter = "";
  let searchQuery = "";
  let searchHits = null;
  let searchTimer = null;
  let searchGen = 0;
  let pendingJump = null;
  let filterMenuOpen = false;
  let ownerModalOpen = false;
  let shadowOn = false;
  let sendingConfigured = false;
  let replyInFlight = false;
  let chatInFlight = false;
  let pendingPhoto = null;
  let pendingPdf = null;
  let pendingVideo = null;
  let attachMenuOpen = false;
  let payPopoverOpen = false;
  let focusAfter = null;
  let me = null;
  let staffList = [];
  let labelCatalog = STARTER_LABELS.slice();
  const pendingRead = new Set();
  const SOUND_KEY = "grafton-inbox-sound";
  let customerBaseline = null;
  let refreshGen = 0;
  let soundOn = loadSoundPref();
  let audioCtx = null;
  const notify = window.graftonNotify || {
    customerCounts: function () { return new Map(); },
    hasNewCustomerMessage: function () { return false; }
  };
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
  function hasArabicText(text) {
    return /[\u0600-\u06FF]/.test(String(text || ""));
  }
  function bidiHtml(text, className) {
    const value = String(text == null ? "" : text);
    if (!hasArabicText(value)) {
      return className ? '<div class="' + className + '">' + esc(value) + "</div>" : esc(value);
    }
    const lines = value.split("\n").map((line) => '<div class="bidi-line" dir="auto">' + (line ? esc(line) : "<br>") + "</div>").join("");
    return className ? '<div class="' + className + '">' + lines + "</div>" : lines;
  }
  function imageCaption(m) {
    if (!m) return "";
    if (m.image && typeof m.image.caption === "string") return m.image.caption;
    const text = typeof m.text === "string" ? m.text : "";
    if (text === "Image") return "";
    if (text.indexOf("Image: ") === 0) return text.slice(7);
    return "";
  }
  function safePhotoUrl(url) {
    return typeof url === "string" && /^\/api\/media\/[a-f0-9]{32}\.(?:jpg|png|webp)$/.test(url) ? url : "";
  }
  function safeAudioUrl(url) {
    return typeof url === "string" && /^\/api\/media\/[a-f0-9]{32}\.(?:ogg|mp3|m4a|aac|amr)$/.test(url) ? url : "";
  }
  function safePdfUrl(url) {
    return typeof url === "string" && /^\/api\/media\/[a-f0-9]{32}\.pdf$/.test(url) ? url : "";
  }
  function safeVideoUrl(url) {
    return typeof url === "string" && /^\/api\/media\/[a-f0-9]{32}\.(?:mp4|3gp)$/.test(url) ? url : "";
  }
  function videoCaption(m) {
    if (m && m.video && typeof m.video.caption === "string") return m.video.caption;
    const text = typeof m.text === "string" ? m.text : "";
    if (text === "Video") return "";
    if (text.indexOf("Video: ") === 0) return text.slice(7);
    return "";
  }
  function pdfFilename(m) {
    if (m && m.document && typeof m.document.filename === "string" && m.document.filename) return m.document.filename;
    const text = typeof m.text === "string" ? m.text : "";
    if (text.indexOf("Document: ") === 0) return text.slice(10);
    if (text.indexOf("PDF: ") === 0 && /\.pdf$/i.test(text.slice(5))) return text.slice(5);
    return "";
  }
  function pdfCaption(m) {
    if (m && m.document && typeof m.document.caption === "string") return m.document.caption;
    const text = typeof m.text === "string" ? m.text : "";
    if (text.indexOf("PDF: ") === 0 && !/\.pdf$/i.test(text.slice(5))) return text.slice(5);
    return "";
  }
  function isPdfMessage(m) {
    return Boolean(m && m.type === "document" && (m.document || /\.pdf$/i.test(pdfFilename(m)) || (typeof m.text === "string" && (m.text === "PDF" || m.text.indexOf("PDF: ") === 0 || /\.pdf$/i.test(m.text)))));
  }
  function locationFields(m) {
    const loc = m && m.location && typeof m.location === "object" ? m.location : {};
    const name = typeof loc.name === "string" ? loc.name : "";
    const address = typeof loc.address === "string" ? loc.address : "";
    const latitude = Number(loc.latitude);
    const longitude = Number(loc.longitude);
    const hasCoords = Number.isFinite(latitude) && Number.isFinite(longitude);
    const mapsUrl = safeMapsUrl(loc.mapsUrl) || (hasCoords ? safeMapsUrl(mapsUrlFor(latitude, longitude)) : "");
    return { name, address, latitude, longitude, hasCoords, mapsUrl };
  }
  function mapsUrlFor(latitude, longitude) {
    return "https://www.google.com/maps?q=" + String(latitude) + "," + String(longitude);
  }
  function safeMapsUrl(url) {
    return typeof url === "string" && /^https:\/\/www\.google\.com\/maps\?q=-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(url) ? url : "";
  }
  function osmEmbedUrl(latitude, longitude) {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return "";
    const pad = 0.01;
    const minLat = roundCoord(Math.max(-90, latitude - pad));
    const maxLat = roundCoord(Math.min(90, latitude + pad));
    const minLng = roundCoord(Math.max(-180, longitude - pad));
    const maxLng = roundCoord(Math.min(180, longitude + pad));
    return "https://www.openstreetmap.org/export/embed.html?bbox=" +
      minLng + "," + minLat + "," + maxLng + "," + maxLat +
      "&layer=mapnik&marker=" + latitude + "," + longitude;
  }
  function roundCoord(value) {
    return String(Number(value.toFixed(6)));
  }
  function safeOsmEmbedUrl(url) {
    return typeof url === "string" && /^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?bbox=-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?&layer=mapnik&marker=-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(url) ? url : "";
  }
  function locationPreview(m) {
    const loc = locationFields(m);
    if (loc.name) return "📍 " + loc.name;
    if (loc.hasCoords) return "📍 Location";
    return (m && m.text) || "📍 Location";
  }
  function locationHtml(m) {
    const loc = locationFields(m);
    const live = m && m.type === "live_location";
    let html = '<div class="location-card"><div class="location-kicker">' + (live ? "Live location" : "Location") + "</div>";
    if (loc.name) html += '<div class="location-name">' + esc(loc.name) + "</div>";
    if (loc.address) html += '<div class="location-address">' + esc(loc.address) + "</div>";
    if (loc.hasCoords) html += '<div class="location-coords">' + esc(String(loc.latitude) + ", " + String(loc.longitude)) + "</div>";
    const embed = loc.hasCoords ? safeOsmEmbedUrl(osmEmbedUrl(loc.latitude, loc.longitude)) : "";
    if (embed) html += '<iframe class="location-map" title="Map preview" src="' + esc(embed) + '" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>';
    if (loc.mapsUrl) html += '<a class="location-maps" href="' + esc(loc.mapsUrl) + '" target="_blank" rel="noopener noreferrer">Open in Google Maps</a>';
    if (!loc.name && !loc.address && !loc.hasCoords) html += '<div class="location-missing">' + esc((m && m.text) || "Location") + "</div>";
    return html + "</div>";
  }
  function previewOf(m) {
    if (!m) return "";
    if (m.from === "system") return m.text || "";
    const who = m.from === "agent" && m.staffName ? m.staffName : "";
    const prefix = m.from === "customer" ? "" : (who ? who + ": " : "You: ");
    if (m.type === "image") {
      const caption = imageCaption(m);
      return prefix + (caption ? "📷 " + caption : "📷 Photo");
    }
    if (m.type === "audio") return prefix + "Voice message";
    if (m.type === "video") {
      const caption = videoCaption(m);
      return prefix + (caption ? "Video · " + caption : "Video");
    }
    if (isPdfMessage(m)) {
      const filename = pdfFilename(m);
      return prefix + (filename ? "PDF · " + filename : "PDF");
    }
    if (m.type === "document") return prefix + (m.text || "Document");
    if (m.type === "location" || m.type === "live_location") return prefix + locationPreview(m);
    if (isContactMessage(m)) return prefix + contactPreview(m);
    const shown = m.from === "customer" && m.translation ? m.translation : (m.text || "");
    return prefix + (m.link ? "Payment link sent" : shown);
  }
  function isContactMessage(m) {
    return Boolean(m && (m.type === "contacts" || (Array.isArray(m.contacts) && m.contacts.length)));
  }
  function contactCards(m) {
    if (m && Array.isArray(m.contacts) && m.contacts.length) return m.contacts;
    return [];
  }
  function contactPreview(m) {
    const cards = contactCards(m);
    if (cards.length) {
      const card = cards[0] || {};
      const name = card.name || "Contact";
      const phone = card.phones && card.phones[0] && card.phones[0].phone ? card.phones[0].phone : "";
      return phone ? "Contact · " + name + " · " + phone : "Contact · " + name;
    }
    const text = typeof (m && m.text) === "string" ? m.text : "";
    if (text && text !== "Unsupported message") return text.indexOf("Contact") === 0 ? text : "Contact card";
    return "Contact card";
  }
  function contactHtml(m) {
    const cards = contactCards(m);
    if (!cards.length) {
      const text = typeof (m && m.text) === "string" && m.text !== "Unsupported message" ? m.text : "Contact card";
      return '<div class="contact-card"><div class="contact-kicker">Contact card</div><div class="contact-name">' + esc(text) + "</div></div>";
    }
    return cards.map((card) => {
      const name = (card && card.name) || "Contact";
      let html = '<div class="contact-card"><div class="contact-kicker">Contact card</div><div class="contact-name">' + esc(name) + "</div>";
      if (card && card.org) html += '<div class="contact-org">' + esc(card.org) + "</div>";
      const phones = card && Array.isArray(card.phones) ? card.phones : [];
      phones.forEach((entry) => {
        const number = entry && entry.phone ? String(entry.phone) : "";
        if (!number) return;
        html += '<div class="contact-phone"><span>' + esc(number) + (entry.type ? ' <span class="contact-kind">' + esc(entry.type) + "</span>" : "") +
          '</span><button type="button" class="ghost small copy-phone" data-copy="' + esc(number) + '">Copy</button></div>';
      });
      const emails = card && Array.isArray(card.emails) ? card.emails : [];
      emails.forEach((entry) => {
        const email = entry && entry.email ? String(entry.email) : "";
        if (!email) return;
        html += '<div class="contact-email">' + esc(email) + (entry.type ? ' <span class="contact-kind">' + esc(entry.type) + "</span>" : "") + "</div>";
      });
      if (!phones.length) html += '<div class="contact-missing">No phone number on this card.</div>';
      return html + "</div>";
    }).join("");
  }
  function foldSearch(value) {
    return String(value == null ? "" : value).normalize("NFC").toLowerCase();
  }
  function messageHaystack(m) {
    if (!m) return "";
    const bits = [m.text, m.translation, m.originalEnglish];
    contactCards(m).forEach((card) => {
      if (!card) return;
      bits.push(card.name, card.org);
      (card.phones || []).forEach((phone) => bits.push(phone && phone.phone));
      (card.emails || []).forEach((email) => bits.push(email && email.email));
    });
    return bits.map((part) => String(part || "")).join("\n");
  }
  function localSnippet(c, query) {
    const q = foldSearch(query).trim();
    if (!q) return "";
    const messages = c && Array.isArray(c.messages) ? c.messages : [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const hay = messageHaystack(messages[i]);
      if (foldSearch(hay).indexOf(q) === -1) continue;
      const shown = messages[i].translation || messages[i].originalEnglish || messages[i].text || hay;
      return snippetAround(shown, query);
    }
    return "";
  }
  function snippetAround(text, query) {
    const source = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
    if (!source) return "";
    const folded = foldSearch(source);
    const needle = foldSearch(query).trim();
    const at = needle ? folded.indexOf(needle) : -1;
    if (at === -1) return source.length > 90 ? source.slice(0, 89) + "…" : source;
    const start = Math.max(0, at - 24);
    const end = Math.min(source.length, at + needle.length + 48);
    let snippet = source.slice(start, end);
    if (start > 0) snippet = "…" + snippet;
    if (end < source.length) snippet += "…";
    return snippet;
  }
  function localMatchMid(c, query) {
    const q = foldSearch(query).trim();
    if (!q) return "";
    const messages = c && Array.isArray(c.messages) ? c.messages : [];
    for (let i = messages.length - 1; i >= 0; i--) {
      if (foldSearch(messageHaystack(messages[i])).indexOf(q) !== -1) return messages[i].mid || "";
    }
    return "";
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

  function modeOf(c) {
    if (c && c.source === "whatsapp") return c.mode === "human" ? "human" : "bot";
    return c && c.mode === "human" ? "human" : "bot";
  }

  function matchesSearch(c) {
    const q = foldSearch(searchQuery).trim();
    if (!q) return true;
    const bits = [c.name, c.phone, previewOf(last(c))];
    (c.messages || []).forEach((m) => {
      bits.push(messageHaystack(m));
    });
    if (bits.map((part) => foldSearch(part)).join(" ").indexOf(q) !== -1) return true;
    return Boolean(c && c.source === "whatsapp" && searchHits && searchHits.has(String(c.id)));
  }

  function searchPreview(c) {
    const q = searchQuery.trim();
    if (!q) return previewOf(last(c));
    if (c && c.source === "whatsapp" && searchHits && searchHits.has(String(c.id))) {
      const hit = searchHits.get(String(c.id));
      if (hit && hit.snippet) return hit.snippet;
    }
    return localSnippet(c, q) || previewOf(last(c));
  }

  function inFilter(c) {
    if (!matchesSearch(c)) return false;
    if (labelFilter && !(c.source === "whatsapp" && Array.isArray(c.labels) && c.labels.indexOf(labelFilter) !== -1)) return false;
    if (filter === "all") return true;
    if (filter === "needs") return needsHuman(c);
    if (filter === "bot" || filter === "human") return modeOf(c) === filter;
    return false;
  }

  function activeFilterCount() {
    return (filter !== "all" ? 1 : 0) + (labelFilter ? 1 : 0);
  }

  function renderWho() {
    const el = $("who");
    if (!el) return;
    if (me && me.name) {
      el.textContent = "Signed in as " + me.name;
      el.classList.add("signed-in");
    }
  }

  function renderOwnerChrome() {
    const owner = Boolean(me && me.role === "owner");
    const gear = $("ownerSettingsBtn");
    const badge = $("shadowBadge");
    const modal = $("ownerModal");
    if (gear) {
      gear.hidden = !owner;
      gear.setAttribute("aria-expanded", owner && ownerModalOpen ? "true" : "false");
      const gearLabel = owner && shadowOn ? "Owner settings, shadow mode on" : "Owner settings";
      gear.setAttribute("aria-label", gearLabel);
      gear.title = gearLabel;
    }
    if (badge) badge.hidden = !(owner && shadowOn);
    if (!owner && ownerModalOpen) closeOwnerModal();
    else if (modal) modal.hidden = !(owner && ownerModalOpen);
  }

  function renderFilterChrome() {
    const count = activeFilterCount();
    const btn = $("filterBtn");
    const clear = $("clearFiltersBtn");
    const menu = $("filterMenu");
    if (btn) {
      btn.textContent = count ? "Filter (" + count + ")" : "Filter";
      btn.classList.toggle("has-filters", count > 0);
      btn.setAttribute("aria-expanded", filterMenuOpen ? "true" : "false");
    }
    if (clear) clear.hidden = count === 0;
    if (menu) menu.hidden = !filterMenuOpen;
    document.querySelectorAll("#filters button").forEach((b) => b.classList.toggle("active", b.dataset.f === filter));
    document.querySelectorAll("#labelFilters button").forEach((b) => b.classList.toggle("active", b.dataset.label === labelFilter));
  }

  function catalogNames() {
    const names = [];
    const add = (name) => {
      if (typeof name === "string" && name && names.indexOf(name) === -1) names.push(name);
    };
    (labelCatalog.length ? labelCatalog : STARTER_LABELS).forEach(add);
    visible().forEach((chat) => {
      (chat && Array.isArray(chat.labels) ? chat.labels : []).forEach(add);
    });
    return names;
  }

  function renderLabelFilters() {
    const el = $("labelFilters");
    if (!el) return;
    const names = catalogNames();
    el.innerHTML = '<div class="filter-label">Label</div>' + names.map((name) =>
      '<button type="button" data-label="' + esc(name) + '"' + (labelFilter === name ? ' class="active"' : "") + ">" + esc(name) + "</button>"
    ).join("");
  }

  function unreadCount(c) {
    const n = Number(c && c.unread);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function renderList() {
    const items = visible().filter(inFilter).sort((a, b) => last(b).t - last(a).t);
    $("chatList").innerHTML = items.map((c) => {
      const l = last(c);
      const wa = c.source === "whatsapp";
      const mode = modeOf(c);
      const labels = wa && Array.isArray(c.labels) ? c.labels : [];
      const unread = unreadCount(c);
      return '<li class="chat-item' + (c.id === selected ? " selected" : "") + (unread ? " unread-chat" : "") + '" data-id="' + esc(c.id) + '" data-source="' + (wa ? "whatsapp" : "sample") + '">' +
        '<div class="row"><span class="chat-name">' + esc(c.name) + ' <span class="chat-time">' + esc(c.phone) + '</span></span><span class="chat-time">' + fmt(l.t) + '</span></div>' +
        '<div class="chat-prev">' + esc(searchPreview(c)) + '</div>' +
        '<div class="badges">' +
        (wa ? '<span class="badge wa">WhatsApp</span>' : "") +
        '<span class="badge ' + mode + '">' + (mode === "bot" ? "Bot" : "Human") + "</span>" +
        (wa ? '<span class="badge assign">' + esc(c.assigneeName || "Unassigned") + "</span>" : "") +
        labels.map((name) => '<span class="badge label">' + esc(name) + "</span>").join("") +
        (!wa && needsHuman(c) ? '<span class="badge pay">Payment stage</span>' : "") +
        (unread ? '<span class="unread" title="Unread customer messages">' + esc(unread) + "</span>" : "") + "</div></li>";
    }).join("") || '<li class="chat-item static">' + (searchQuery.trim() ? "No chats match this search." : labelFilter ? "No chats with this label." : "No chats in this filter.") + "</li>";
  }

  function suggestionHtml(c) {
    if (!me || me.role !== "owner" || !c || !Array.isArray(c.suggestions) || !c.suggestions.length) return "";
    return c.suggestions.map((item) => {
      const lines = Array.isArray(item.messages) ? item.messages.filter((line) => line) : [];
      const text = lines.length ? lines.join("\n\n") : "(no message)";
      return '<div class="msg suggestion"><div class="who">Bot suggestion (not sent)</div>' + esc(text) + '<div class="time">' + fmt(item.t || Date.now()) + "</div></div>";
    }).join("");
  }

  function messageHtml(c, m) {
    if (m.from === "system") return '<div class="msg system">' + esc(m.text) + "</div>";
    const who = m.from === "agent" ? (m.staffName || "Agent") : ({ customer: c.name, bot: "Bot" }[m.from] || c.name);
    let body;
    if (m.type === "image") {
      const caption = imageCaption(m);
      const shownCaption = translatedCaption(m, caption, "Image: ");
      const url = m.image ? safePhotoUrl(m.image.url) : "";
      const photo = url
        ? '<a class="photo-link" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" title="View full size"><img class="photo" src="' + esc(url) + '" alt="' + esc(shownCaption || caption || "Photo") + '"></a>'
        : '<div class="photo-missing">📷 Photo</div>';
      body = photo + captionBlock(shownCaption, caption, m);
    } else if (m.type === "audio") {
      const url = m.audio ? safeAudioUrl(m.audio.url) : "";
      body = url
        ? '<audio class="voice" controls preload="metadata" src="' + esc(url) + '"></audio>'
        : '<div class="voice-missing">This voice note couldn\'t be loaded.</div>';
    } else if (m.type === "video") {
      const caption = videoCaption(m);
      const url = m.video ? safeVideoUrl(m.video.url) : "";
      body = url
        ? '<video class="clip" controls preload="metadata" src="' + esc(url) + '"></video>'
        : '<div class="video-missing">This video couldn\'t be loaded.</div>';
      if (caption || m.translation) body += captionBlock(translatedCaption(m, caption, "Video: "), caption, m, "video-caption");
    } else if (isPdfMessage(m)) {
      const filename = pdfFilename(m) || "document.pdf";
      const caption = pdfCaption(m);
      const url = m.document ? safePdfUrl(m.document.url) : "";
      const file = url
        ? '<div class="pdf-file"><span class="pdf-name">' + esc(filename) + '</span><span class="pdf-actions"><a class="pdf-open" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Open</a><a class="pdf-download" href="' + esc(url) + '?download=1" download="' + esc(filename) + '">Download</a></span></div>'
        : '<div class="pdf-missing">This PDF couldn\'t be loaded.</div><div class="pdf-name">' + esc(filename) + "</div>";
      body = file + captionBlock(translatedCaption(m, caption, "PDF: "), caption, m, "pdf-caption");
    } else if (m.type === "location" || m.type === "live_location") {
      body = locationHtml(m);
    } else if (isContactMessage(m)) {
      body = contactHtml(m);
    } else if (m.link) {
      body = 'Payment link:<br><a href="' + esc(m.text) + '" target="_blank" rel="noopener">' + esc(m.text) + "</a>";
    } else if (m.from === "customer" && m.translation) {
      body = '<div class="translated">' + esc(m.translation) + "</div>" + bidiHtml(m.text, "original");
    } else if (m.from === "customer" && m.translationPending) {
      body = bidiHtml(m.text) + '<div class="original">Translation unavailable, retrying</div>';
    } else if (m.from === "agent" && m.originalEnglish) {
      body = bidiHtml(m.text, "sent-text") + '<div class="original">' + esc(m.originalEnglish) + "</div>";
    } else if (hasArabicText(m.text)) {
      body = bidiHtml(m.text);
    } else {
      body = esc(m.text);
    }
    const hit = pendingJump && pendingJump.mid && m.mid === pendingJump.mid ? " search-hit" : "";
    return '<div class="msg ' + esc(m.from) + hit + (m.link ? " link" : "") + (m.type === "image" ? " photo-msg" : "") + (m.type === "audio" ? " voice-msg" : "") + (m.type === "video" ? " video-msg" : "") + (isPdfMessage(m) ? " pdf-msg" : "") + (m.type === "location" || m.type === "live_location" ? " location-msg" : "") + (isContactMessage(m) ? " contact-msg" : "") + '"' + (m.mid ? ' data-mid="' + esc(m.mid) + '"' : "") + '><div class="who">' + esc(who) + "</div>" + body + '<div class="time">' + fmt(m.t) + "</div></div>";
  }

  function composerHtml(opts) {
    const off = opts.enabled === false ? " disabled" : "";
    const highlight = opts.highlight ? " highlight" : "";
    const replyErr = opts.replyError ? '<div class="err" id="replyErr"></div>' : "";
    const lang = opts.replyLang === "ar" ? "ar" : "en";
    const langToggle = opts.langToggle
      ? '<div class="lang-row"><span class="lang-label">Reply language</span><div class="seg" role="group" aria-label="Reply language">' +
        '<button type="button" class="lang' + (lang === "en" ? " on" : "") + '" data-reply-lang="en"' + off + ">English</button>" +
        '<button type="button" class="lang' + (lang === "ar" ? " on" : "") + '" data-reply-lang="ar"' + off + ">Qatari Arabic</button></div></div>"
      : "";
    const translateHint = opts.langToggle
      ? '<div class="translate-hint" id="translateHint"' + (lang === "ar" ? "" : " hidden") + ">This reply will be translated to Qatari Arabic on Send.</div>"
      : "";
    const attach = opts.attach
      ? '<div class="attach-wrap">' +
        '<input id="photoInput" type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden aria-label="Choose a photo">' +
        '<input id="pdfInput" type="file" accept="application/pdf,.pdf" hidden aria-label="Choose a PDF">' +
        '<input id="videoInput" type="file" accept="video/mp4,video/3gpp,.mp4,.3gp" hidden aria-label="Choose a video">' +
        '<button type="button" class="ghost icon-btn" id="attachMenuBtn"' + off + ' aria-haspopup="menu" aria-expanded="' + (attachMenuOpen ? "true" : "false") + '" aria-controls="attachMenu" aria-label="Attach a file" title="Attach a file">' +
        '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M16.5 6.5v10.25a4.25 4.25 0 1 1-8.5 0V6.75a2.75 2.75 0 0 1 5.5 0v9.5a1.25 1.25 0 1 1-2.5 0V8h-1.5v8.25a2.75 2.75 0 1 0 5.5 0v-9.5a4.25 4.25 0 1 0-8.5 0v10a5.75 5.75 0 1 0 11.5 0V6.5H16.5z"/></svg>' +
        "</button>" +
        '<div id="attachMenu" class="attach-menu" role="menu"' + (attachMenuOpen ? "" : " hidden") + ">" +
        '<button type="button" class="attach-option" id="attachPhoto"' + off + ' role="menuitem">Attach photo<span class="hint">JPEG, PNG, or WebP up to 5 MB</span></button>' +
        '<button type="button" class="attach-option" id="attachPdf"' + off + ' role="menuitem">Attach PDF<span class="hint">PDF up to 100 MB</span></button>' +
        '<button type="button" class="attach-option" id="attachVideo"' + off + ' role="menuitem">Attach video<span class="hint">MP4 or 3GP up to 16 MB</span></button>' +
        "</div></div>"
      : "";
    const previews = opts.attach
      ? '<div id="photoPreview" class="photo-preview" hidden><img id="photoPreviewImg" alt="Selected photo"><div class="photo-preview-meta"><span id="photoPreviewName"></span><button type="button" class="ghost small" id="removePhoto">Remove</button></div></div>' +
        '<div id="pdfPreview" class="pdf-preview" hidden><div class="pdf-preview-meta"><span id="pdfPreviewName"></span><button type="button" class="ghost small" id="removePdf">Remove</button></div></div>' +
        '<div id="videoPreview" class="video-preview" hidden><video id="videoPreviewPlayer" class="video-preview-player" controls muted preload="metadata"></video><div class="video-preview-meta"><span id="videoPreviewName"></span><button type="button" class="ghost small" id="removeVideo">Remove</button></div></div>'
      : "";
    const placeholder = opts.attach
      ? "Type a reply, or a caption for a photo, PDF, or video (Enter to send, Shift+Enter for a new line)"
      : "Type a reply (Enter to send, Shift+Enter for a new line)";
    return '<div class="composer">' +
      previews + translateHint +
      '<label for="reply">Reply' + (me && me.name ? " as " + esc(me.name) : "") + "</label>" +
      '<textarea id="reply" rows="4" placeholder="' + placeholder + '"' + off + "></textarea>" +
      '<div class="composer-bar">' + attach +
      '<div class="pay-wrap"><button type="button" class="ghost small' + highlight + '" id="payToggle"' + off + ' aria-expanded="' + (payPopoverOpen ? "true" : "false") + '" aria-controls="payBox">Payment link</button>' +
      '<div id="payBox" class="pay-box' + highlight + '"' + (payPopoverOpen ? "" : " hidden") + '><label for="payUrl">Send manual payment link</label>' +
      '<div class="line"><input id="payUrl" type="url" placeholder="Paste payment link"' + off + '><button class="green" id="sendPay"' + off + ">Send payment link</button></div><div class=\"err\" id=\"payErr\"></div></div></div>" +
      langToggle +
      '<button class="primary" id="sendReply"' + off + ">Send</button></div>" + replyErr + "</div>";
  }

  function paintComposerMenus() {
    const menu = $("attachMenu");
    const attachBtn = $("attachMenuBtn");
    if (menu) menu.hidden = !attachMenuOpen;
    if (attachBtn) attachBtn.setAttribute("aria-expanded", attachMenuOpen ? "true" : "false");
    const box = $("payBox");
    const payBtn = $("payToggle");
    if (box) box.hidden = !payPopoverOpen;
    if (payBtn) payBtn.setAttribute("aria-expanded", payPopoverOpen ? "true" : "false");
  }

  function closeComposerMenus() {
    attachMenuOpen = false;
    payPopoverOpen = false;
    paintComposerMenus();
  }

  function translatedCaption(m, caption, prefix) {
    if (m && m.from === "agent" && m.originalEnglish) return caption;
    if (!m || !m.translation) return caption;
    const translated = m.translation;
    if (prefix && translated.indexOf(prefix) === 0) return translated.slice(prefix.length);
    if (translated === "Image" || translated === "Video" || translated === "PDF") return "";
    return translated;
  }

  function captionBlock(shown, original, m, className) {
    const cls = className || "photo-caption";
    if (m && m.from === "agent" && m.originalEnglish) {
      return (shown ? bidiHtml(shown, cls) : "") +
        '<div class="original">' + esc(m.originalEnglish) + "</div>";
    }
    if (m && m.from === "customer" && m.translation && original && original !== shown) {
      return '<div class="' + cls + '">' + esc(shown) + "</div>" + bidiHtml(original, "original");
    }
    if (m && m.from === "customer" && m.translationPending && original) {
      return (hasArabicText(original) ? bidiHtml(original, cls) : '<div class="' + cls + '">' + esc(original) + "</div>") +
        '<div class="original">Translation unavailable, retrying</div>';
    }
    return shown ? (hasArabicText(shown) ? bidiHtml(shown, cls) : '<div class="' + cls + '">' + esc(shown) + "</div>") : "";
  }

  function modeControls(human) {
    return '<button type="button" class="ghost small back-chats" id="backToList">Chats</button><div class="controls"><div class="seg" role="group" aria-label="Chat handler">' +
      '<button class="bot' + (!human ? " on" : "") + '" data-mode="bot">Bot</button>' +
      '<button class="human' + (human ? " on" : "") + '" data-mode="human">Human</button></div>' +
      (human ? '<button class="ghost" id="handBack">Hand back to bot</button>' : "") + "</div>";
  }

  function metaHtml(c) {
    const staff = staffList.length ? staffList : [
      { id: "staff1", name: "Ironman" },
      { id: "staff2", name: "Aquaman" },
      { id: "staff3", name: "Wolverine" },
      { id: "staff4", name: "Hulk" }
    ];
    const applied = Array.isArray(c.labels) ? c.labels : [];
    const options = '<option value="">Unassigned</option>' + staff.map((member) =>
      '<option value="' + esc(member.id) + '"' + (c.assignee === member.id ? " selected" : "") + ">" + esc(member.name) + "</option>"
    ).join("");
    const chips = applied.map((name) =>
      '<button type="button" class="badge label" data-remove-label="' + esc(name) + '" title="Remove label">' + esc(name) + " ×</button>"
    ).join("");
    const catalog = catalogNames();
    const addOptions = '<option value="">Add label</option>' + catalog.filter((name) => applied.indexOf(name) === -1).map((name) =>
      '<option value="' + esc(name) + '">' + esc(name) + "</option>"
    ).join("");
    return '<div class="chat-meta"><label class="assign-label">Assigned to <select id="assignee">' + options + "</select></label>" +
      '<div class="label-row">' + chips + '<select id="addLabel">' + addOptions + "</select>" +
      '<input id="newLabel" maxlength="40" placeholder="New label" aria-label="New label"><button type="button" class="ghost small" id="addCustomLabel">Add</button></div>' +
      '<div class="err" id="chatErr"></div></div>';
  }

  function renderWhatsApp(c, el) {
    const human = modeOf(c) === "human";
    const via = sendingConfigured ? " · replies send from +974 3348 9933" : " · received message";
    let html = '<div class="t-head"><div class="t-head-main"><div class="t-title"><h2>' + esc(c.name) + ' <span class="badge wa">WhatsApp</span> <span class="badge ' + (human ? "human" : "bot") + '">' + (human ? "Human" : "Bot") + "</span></h2>" +
      '<div class="phone">' + esc(c.phone) + via + "</div></div>" + modeControls(human) + '</div><div class="t-tools">' + metaHtml(c) + "</div></div>";
    if (human) html += '<div class="alert info">Bot is paused for this chat. You are replying as ' + esc(me && me.name ? me.name : "a human") + ".</div>";
    else html += '<div class="alert info">The bot is set for this chat. It can reply to a new customer message. It does not send a payment link. Switch to Human to reply or to send the payment link yourself. Handing a chat back to Bot does not send a WhatsApp message.</div>';
    html += '<div class="msgs" id="msgs">' + c.messages.map((m) => messageHtml(c, m)).join("") + suggestionHtml(c) + "</div>";
    if (!human) {
      html += '<div class="locked">🤖 The bot is handling this chat. It does not send a payment link. Switch to <b>Human</b> to reply or send a payment link.</div>';
    } else {
      if (!sendingConfigured) html += '<div class="locked">Sending is not configured.</div>';
      html += composerHtml({ enabled: sendingConfigured, replyError: true, attach: true, langToggle: true, replyLang: c.replyLang === "ar" ? "ar" : "en" });
    }
    const keptMaps = takeLocationMaps();
    el.innerHTML = html;
    restoreLocationMaps(keptMaps);
    paintPhotoPreview();
    paintPdfPreview();
    paintVideoPreview();
    paintComposerMenus();
    jumpToSearchHit();
  }

  function jumpToSearchHit() {
    const ms = $("msgs");
    if (!ms) return;
    const mid = pendingJump && String(pendingJump.chatId) === String(selected) ? pendingJump.mid : "";
    if (mid) {
      const node = ms.querySelector('.msg[data-mid="' + mid.replace(/"/g, "") + '"]');
      if (node) {
        node.classList.add("search-hit");
        node.scrollIntoView({ block: "center" });
        pendingJump = null;
        return;
      }
    }
    ms.scrollTop = ms.scrollHeight;
  }

  function takeLocationMaps() {
    const kept = new Map();
    document.querySelectorAll("#thread iframe.location-map").forEach((frame) => {
      const src = frame.getAttribute("src") || "";
      if (safeOsmEmbedUrl(src) && !kept.has(src)) kept.set(src, frame);
    });
    return kept;
  }

  function restoreLocationMaps(kept) {
    if (!kept || !kept.size) return;
    document.querySelectorAll("#thread iframe.location-map").forEach((frame) => {
      const src = frame.getAttribute("src") || "";
      const prev = kept.get(src);
      if (prev && prev !== frame) frame.replaceWith(prev);
    });
  }

  function renderThread() {
    const c = byId(selected), el = $("thread");
    if (!c) { el.innerHTML = '<div class="empty">Select a conversation</div>'; return; }
    if (c.source === "whatsapp") { renderWhatsApp(c, el); return; }
    const human = c.mode === "human";
    let html = '<div class="t-head"><div class="t-title"><h2>' + esc(c.name) + ' <span class="badge ' + c.mode + '">' + (human ? "Human" : "Bot") + "</span></h2><div class=\"phone\">" + esc(c.phone) + " · sample customer</div></div>" +
      modeControls(human) + "</div>";
    if (needsHuman(c)) html += '<div class="alert">⚠ Payment stage: agent to send link' + (human ? "" : " — switch to Human to reply (the bot is paused in this chat once you take over)") + "</div>";
    else if (human) html += '<div class="alert info">Bot is paused for this chat. You are replying as a human.</div>';
    html += '<div class="msgs" id="msgs">' + c.messages.map((m) => messageHtml(c, m)).join("") + "</div>";
    if (!human) {
      html += '<div class="locked">🤖 The bot is handling this chat. Switch to <b>Human</b> to reply or send a payment link.</div>';
    } else {
      html += composerHtml({ highlight: needsHuman(c) });
    }
    el.innerHTML = html;
    paintComposerMenus();
    jumpToSearchHit();
  }

  function renderSound() {
    const btn = $("soundBtn");
    if (!btn) return;
    btn.setAttribute("aria-pressed", soundOn ? "true" : "false");
    btn.title = soundOn ? "Mute the new-message sound" : "Play a sound for new customer messages";
    btn.setAttribute("aria-label", btn.title);
  }

  function render() {
    document.body.classList.toggle("chat-open", Boolean(byId(selected)));
    renderWho();
    renderSound();
    renderOwnerChrome();
    renderLabelFilters();
    renderFilterChrome();
    renderList();
    renderThread();
  }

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
    c.paymentSent = true;
    payPopoverOpen = false;
    save(); render();
  }

  function selectChat(id) {
    const next = /^\d+$/.test(String(id)) ? Number(id) : id;
    if (String(next) !== String(selected)) {
      clearPendingPhoto();
      clearPendingPdf();
      clearPendingVideo();
      attachMenuOpen = false;
      payPopoverOpen = false;
    }
    selected = next;
    if (pendingJump && String(pendingJump.chatId) !== String(selected)) pendingJump = null;
    const c = byId(selected);
    if (c && c.source !== "whatsapp" && typeof c.unread === "number") c.unread = 0;
    if (c && c.source === "whatsapp") {
      pendingRead.add(String(c.id));
      c.unread = 0;
      markChatRead(c);
    }
    history.replaceState(null, "", "#chat=" + encodeURIComponent(selected));
    save();
    render();
  }

  async function markChatRead(c) {
    if (!c || c.source !== "whatsapp" || typeof c.id !== "string") return;
    const id = c.id;
    try {
      const r = await fetch("/api/chat", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: id, read: true })
      });
      pendingRead.delete(String(id));
      if (!r.ok) return;
      await refreshReceived();
    } catch (err) {
      pendingRead.delete(String(id));
    }
  }

  $("chatList").addEventListener("click", (e) => {
    const li = e.target.closest(".chat-item[data-id]"); if (!li) return;
    const chat = byId(/^\d+$/.test(li.dataset.id) ? Number(li.dataset.id) : li.dataset.id);
    const q = searchQuery.trim();
    if (q && chat) {
      const hit = chat.source === "whatsapp" && searchHits ? searchHits.get(String(chat.id)) : null;
      pendingJump = { chatId: chat.id, mid: (hit && hit.mid) || localMatchMid(chat, q) };
    } else {
      pendingJump = null;
    }
    selectChat(li.dataset.id);
  });
  function showSendError(id, message) {
    const el = $(id);
    if (el) el.textContent = message;
  }
  async function deliverWhatsApp(c, text, link) {
    if (!c || c.source !== "whatsapp" || modeOf(c) !== "human" || typeof c.id !== "string" || replyInFlight) return;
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
            : data && data.error === "translation_failed"
              ? "The reply was not translated, so it was not sent. Switch to English to send it as typed."
              : "The reply was not sent.");
        if (button) button.disabled = false;
        return;
      }
      const keepReply = link && $("reply") ? $("reply").value : "";
      const keepPay = !link && $("payUrl") ? $("payUrl").value : "";
      if (link) payPopoverOpen = false;
      focusAfter = link ? "reply" : "reply";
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
  function imageKind(file) {
    const type = String(file && file.type || "").toLowerCase();
    if (type === "image/jpg" || type === "image/jpeg" || type === "image/pjpeg") return "image/jpeg";
    if (type === "image/png") return "image/png";
    if (type === "image/webp") return "image/webp";
    const name = String(file && file.name || "").toLowerCase();
    if (/\.jpe?g$/.test(name)) return "image/jpeg";
    if (name.endsWith(".png")) return "image/png";
    if (name.endsWith(".webp")) return "image/webp";
    return "";
  }
  function clearPendingPhoto() {
    if (pendingPhoto && pendingPhoto.url) URL.revokeObjectURL(pendingPhoto.url);
    pendingPhoto = null;
    const box = $("photoPreview");
    if (box) box.hidden = true;
    const img = $("photoPreviewImg");
    if (img) img.removeAttribute("src");
    const btn = $("sendReply");
    if (btn && btn.textContent === "Send photo") btn.textContent = "Send";
  }
  function paintPhotoPreview() {
    const box = $("photoPreview");
    if (!box || !pendingPhoto) return;
    box.hidden = false;
    const img = $("photoPreviewImg");
    if (img) img.src = pendingPhoto.url;
    const name = $("photoPreviewName");
    if (name) name.textContent = pendingPhoto.name || "Photo";
    const btn = $("sendReply");
    if (btn) btn.textContent = "Send photo";
    const ta = $("reply");
    if (ta && typeof pendingPhoto.caption === "string" && ta.value !== pendingPhoto.caption) ta.value = pendingPhoto.caption;
  }
  function onPhotoChosen(file) {
    if (!file) return;
    const mime = imageKind(file);
    if (!mime) {
      showSendError("replyErr", "Choose a JPEG, PNG, or WebP image.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      showSendError("replyErr", "That image is larger than 5 MB.");
      return;
    }
    if (pendingPhoto && pendingPhoto.url) URL.revokeObjectURL(pendingPhoto.url);
    clearPendingPdf();
    clearPendingVideo();
    pendingPhoto = {
      file,
      url: URL.createObjectURL(file),
      mimeType: mime,
      name: file.name || "Photo",
      caption: $("reply") ? $("reply").value : ""
    };
    showSendError("replyErr", "");
    attachMenuOpen = false;
    paintComposerMenus();
    paintPhotoPreview();
  }
  function readFileBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = String(reader.result || "");
        const comma = raw.indexOf(",");
        resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
      };
      reader.onerror = () => reject(new Error("read"));
      reader.readAsDataURL(file);
    });
  }
  async function deliverWhatsAppImage(c, photo, caption) {
    if (!c || c.source !== "whatsapp" || modeOf(c) !== "human" || typeof c.id !== "string" || replyInFlight || !photo) return;
    if (!sendingConfigured) {
      showSendError("replyErr", "Sending is not configured.");
      return;
    }
    replyInFlight = true;
    showSendError("replyErr", "");
    const button = $("sendReply");
    if (button) button.disabled = true;
    try {
      const data = await readFileBase64(photo.file);
      const r = await fetch("/api/reply-image", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.id, caption: caption, mimeType: photo.mimeType, data: data })
      });
      let body = null;
      try { body = await r.json(); } catch (err) { body = null; }
      if (r.status === 503 || (body && body.error === "sending_not_configured")) {
        sendingConfigured = false;
        render();
        return;
      }
      if (!r.ok) {
        showSendError("replyErr", body && body.error === "invalid_image"
          ? "Choose a JPEG, PNG, or WebP image up to 5 MB."
          : body && body.error === "store_failed"
            ? "The photo was sent, but it could not be saved in the inbox."
            : body && body.error === "translation_failed"
              ? "The caption was not translated, so the photo was not sent. Switch to English to send it as typed."
              : "The photo was not sent.");
        if (button) button.disabled = false;
        return;
      }
      clearPendingPhoto();
      focusAfter = "reply";
      await refreshReceived(true);
    } catch (err) {
      showSendError("replyErr", "The photo was not sent.");
      if (button) button.disabled = false;
    } finally {
      replyInFlight = false;
    }
  }
  function pdfKind(file) {
    const type = String(file && file.type || "").toLowerCase();
    if (type === "application/pdf" || type === "application/x-pdf") return "application/pdf";
    const name = String(file && file.name || "").toLowerCase();
    if (name.endsWith(".pdf")) return "application/pdf";
    return "";
  }
  function clearPendingPdf() {
    pendingPdf = null;
    const box = $("pdfPreview");
    if (box) box.hidden = true;
    const btn = $("sendReply");
    if (btn && btn.textContent === "Send PDF") btn.textContent = "Send";
  }
  function paintPdfPreview() {
    const box = $("pdfPreview");
    if (!box || !pendingPdf) return;
    box.hidden = false;
    const name = $("pdfPreviewName");
    if (name) name.textContent = pendingPdf.name || "document.pdf";
    const btn = $("sendReply");
    if (btn) btn.textContent = "Send PDF";
    const ta = $("reply");
    if (ta && typeof pendingPdf.caption === "string" && ta.value !== pendingPdf.caption) ta.value = pendingPdf.caption;
  }
  function onPdfChosen(file) {
    if (!file) return;
    const mime = pdfKind(file);
    if (!mime) {
      showSendError("replyErr", "Choose a PDF file.");
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      showSendError("replyErr", "That PDF is larger than 100 MB.");
      return;
    }
    clearPendingPhoto();
    clearPendingVideo();
    pendingPdf = {
      file,
      mimeType: mime,
      name: file.name || "document.pdf",
      caption: $("reply") ? $("reply").value : ""
    };
    showSendError("replyErr", "");
    attachMenuOpen = false;
    paintComposerMenus();
    paintPdfPreview();
  }
  async function deliverWhatsAppPdf(c, pdf, caption) {
    if (!c || c.source !== "whatsapp" || modeOf(c) !== "human" || typeof c.id !== "string" || replyInFlight || !pdf) return;
    if (!sendingConfigured) {
      showSendError("replyErr", "Sending is not configured.");
      return;
    }
    replyInFlight = true;
    showSendError("replyErr", "");
    const button = $("sendReply");
    if (button) button.disabled = true;
    try {
      const data = await readFileBase64(pdf.file);
      const r = await fetch("/api/reply-document", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.id, caption: caption, mimeType: pdf.mimeType, filename: pdf.name, data: data })
      });
      let body = null;
      try { body = await r.json(); } catch (err) { body = null; }
      if (r.status === 503 || (body && body.error === "sending_not_configured")) {
        sendingConfigured = false;
        render();
        return;
      }
      if (!r.ok) {
        showSendError("replyErr", body && body.error === "invalid_document"
          ? "Choose a PDF file up to 100 MB."
          : body && body.error === "document_too_large"
            ? "That PDF is larger than 100 MB."
            : body && body.error === "store_failed"
              ? "The PDF was sent, but it could not be saved in the inbox."
              : body && body.error === "translation_failed"
                ? "The caption was not translated, so the PDF was not sent. Switch to English to send it as typed."
                : "The PDF was not sent.");
        if (button) button.disabled = false;
        return;
      }
      clearPendingPdf();
      focusAfter = "reply";
      await refreshReceived(true);
    } catch (err) {
      showSendError("replyErr", "The PDF was not sent.");
      if (button) button.disabled = false;
    } finally {
      replyInFlight = false;
    }
  }
  function videoKind(file) {
    const type = String(file && file.type || "").toLowerCase();
    if (type === "video/mp4") return "video/mp4";
    if (type === "video/3gpp" || type === "video/3gp") return "video/3gpp";
    const name = String(file && file.name || "").toLowerCase();
    if (name.endsWith(".mp4")) return "video/mp4";
    if (name.endsWith(".3gp") || name.endsWith(".3gpp")) return "video/3gpp";
    return "";
  }
  function clearPendingVideo() {
    if (pendingVideo && pendingVideo.url) URL.revokeObjectURL(pendingVideo.url);
    pendingVideo = null;
    const box = $("videoPreview");
    if (box) box.hidden = true;
    const player = $("videoPreviewPlayer");
    if (player) player.removeAttribute("src");
    const btn = $("sendReply");
    if (btn && btn.textContent === "Send video") btn.textContent = "Send";
  }
  function paintVideoPreview() {
    const box = $("videoPreview");
    if (!box || !pendingVideo) return;
    box.hidden = false;
    const player = $("videoPreviewPlayer");
    if (player) player.src = pendingVideo.url;
    const name = $("videoPreviewName");
    if (name) name.textContent = pendingVideo.name || "Video";
    const btn = $("sendReply");
    if (btn) btn.textContent = "Send video";
    const ta = $("reply");
    if (ta && typeof pendingVideo.caption === "string" && ta.value !== pendingVideo.caption) ta.value = pendingVideo.caption;
  }
  function onVideoChosen(file) {
    if (!file) return;
    const mime = videoKind(file);
    if (!mime) {
      showSendError("replyErr", "Choose an MP4 or 3GP video.");
      return;
    }
    if (file.size > 16 * 1024 * 1024) {
      showSendError("replyErr", "That video is larger than 16 MB.");
      return;
    }
    if (pendingVideo && pendingVideo.url) URL.revokeObjectURL(pendingVideo.url);
    clearPendingPhoto();
    clearPendingPdf();
    pendingVideo = {
      file,
      url: URL.createObjectURL(file),
      mimeType: mime,
      name: file.name || "Video",
      caption: $("reply") ? $("reply").value : ""
    };
    showSendError("replyErr", "");
    attachMenuOpen = false;
    paintComposerMenus();
    paintVideoPreview();
  }
  async function deliverWhatsAppVideo(c, clip, caption) {
    if (!c || c.source !== "whatsapp" || modeOf(c) !== "human" || typeof c.id !== "string" || replyInFlight || !clip) return;
    if (!sendingConfigured) {
      showSendError("replyErr", "Sending is not configured.");
      return;
    }
    replyInFlight = true;
    showSendError("replyErr", "");
    const button = $("sendReply");
    if (button) button.disabled = true;
    try {
      const data = await readFileBase64(clip.file);
      const r = await fetch("/api/reply-video", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.id, caption: caption, mimeType: clip.mimeType, data: data })
      });
      let body = null;
      try { body = await r.json(); } catch (err) { body = null; }
      if (r.status === 503 || (body && body.error === "sending_not_configured")) {
        sendingConfigured = false;
        render();
        return;
      }
      if (!r.ok) {
        showSendError("replyErr", body && body.error === "invalid_video"
          ? "Choose an MP4 or 3GP video up to 16 MB."
          : body && body.error === "video_too_large"
            ? "That video is larger than 16 MB."
            : body && body.error === "store_failed"
              ? "The video was sent, but it could not be saved in the inbox."
              : body && body.error === "translation_failed"
                ? "The caption was not translated, so the video was not sent. Switch to English to send it as typed."
                : "The video was not sent.");
        if (button) button.disabled = false;
        return;
      }
      clearPendingVideo();
      focusAfter = "reply";
      await refreshReceived(true);
    } catch (err) {
      showSendError("replyErr", "The video was not sent.");
      if (button) button.disabled = false;
    } finally {
      replyInFlight = false;
    }
  }
  function sendWhatsAppReply(c) {
    const ta = $("reply");
    if (!ta) return;
    if (pendingVideo) deliverWhatsAppVideo(c, pendingVideo, ta.value.trim());
    else if (pendingPdf) deliverWhatsAppPdf(c, pendingPdf, ta.value.trim());
    else if (pendingPhoto) deliverWhatsAppImage(c, pendingPhoto, ta.value.trim());
    else deliverWhatsApp(c, ta.value.trim(), false);
  }
  function sendWhatsAppPay(c) {
    const input = $("payUrl");
    if (!input) return;
    deliverWhatsApp(c, input.value.trim(), true);
  }

  async function updateChat(c, body) {
    if (!c || c.source !== "whatsapp" || typeof c.id !== "string" || chatInFlight) return;
    chatInFlight = true;
    showSendError("chatErr", "");
    try {
      const r = await fetch("/api/chat", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.assign({ id: c.id }, body))
      });
      if (!r.ok) {
        showSendError("chatErr", "That change was not saved.");
        chatInFlight = false;
        return;
      }
      await refreshReceived(true);
    } catch (err) {
      showSendError("chatErr", "That change was not saved.");
    } finally {
      chatInFlight = false;
    }
  }

  $("thread").addEventListener("click", (e) => {
    const t = e.target;
    if (t.id === "backToList") {
      selected = null;
      attachMenuOpen = false;
      payPopoverOpen = false;
      history.replaceState(null, "", "#");
      render();
      return;
    }
    const c = byId(selected); if (!c) return;
    const langBtn = t.closest ? t.closest("[data-reply-lang]") : (t.dataset && t.dataset.replyLang ? t : null);
    if (c.source === "whatsapp") {
      if (t.dataset.mode) updateChat(c, { mode: t.dataset.mode });
      else if (t.id === "handBack") updateChat(c, { mode: "bot" });
      else if (langBtn && langBtn.dataset.replyLang) updateChat(c, { replyLang: langBtn.dataset.replyLang });
      else if (t.id === "sendReply") sendWhatsAppReply(c);
      else if (t.id === "sendPay") sendWhatsAppPay(c);
      else if (t.id === "attachMenuBtn" || (t.closest && t.closest("#attachMenuBtn"))) {
        attachMenuOpen = !attachMenuOpen;
        if (attachMenuOpen) payPopoverOpen = false;
        paintComposerMenus();
      } else if (t.id === "payToggle") {
        payPopoverOpen = !payPopoverOpen;
        if (payPopoverOpen) attachMenuOpen = false;
        paintComposerMenus();
        if (payPopoverOpen && $("payUrl")) $("payUrl").focus();
      } else if (t.id === "attachPhoto" || (t.closest && t.closest("#attachPhoto"))) {
        const input = $("photoInput");
        if (input && !input.disabled) input.click();
      } else if (t.id === "removePhoto") clearPendingPhoto();
      else if (t.id === "attachPdf" || (t.closest && t.closest("#attachPdf"))) {
        const input = $("pdfInput");
        if (input && !input.disabled) input.click();
      } else if (t.id === "removePdf") clearPendingPdf();
      else if (t.id === "attachVideo" || (t.closest && t.closest("#attachVideo"))) {
        const input = $("videoInput");
        if (input && !input.disabled) input.click();
      } else if (t.id === "removeVideo") clearPendingVideo();
      else if (t.dataset.copy) copyPhone(t.dataset.copy, t);
      else if (t.dataset.removeLabel) updateChat(c, { removeLabel: t.dataset.removeLabel });
      else if (t.id === "addCustomLabel") {
        const input = $("newLabel");
        const value = input ? input.value.trim() : "";
        if (value) updateChat(c, { addLabel: value });
      }
      return;
    }
    if (t.dataset.mode) setMode(c, t.dataset.mode);
    else if (t.id === "handBack") setMode(c, "bot");
    else if (t.id === "payToggle") {
      payPopoverOpen = !payPopoverOpen;
      paintComposerMenus();
      if (payPopoverOpen && $("payUrl")) $("payUrl").focus();
    }
    else if (t.id === "sendReply") sendReply(c);
    else if (t.id === "sendPay") sendPay(c);
  });
  $("thread").addEventListener("change", (e) => {
    const c = byId(selected);
    if (!c || c.source !== "whatsapp") return;
    if (e.target.id === "assignee") updateChat(c, { assignee: e.target.value });
    else if (e.target.id === "addLabel" && e.target.value) updateChat(c, { addLabel: e.target.value });
    else if (e.target.id === "photoInput") {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      onPhotoChosen(file);
    } else if (e.target.id === "pdfInput") {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      onPdfChosen(file);
    } else if (e.target.id === "videoInput") {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      onVideoChosen(file);
    }
  });
  $("thread").addEventListener("input", (e) => {
    if (e.target.id === "reply" && pendingPhoto) pendingPhoto.caption = e.target.value;
    if (e.target.id === "reply" && pendingPdf) pendingPdf.caption = e.target.value;
    if (e.target.id === "reply" && pendingVideo) pendingVideo.caption = e.target.value;
  });
  $("thread").addEventListener("keydown", (e) => {
    const c = byId(selected);
    if (!c) return;
    if (c.source === "whatsapp") {
      if (e.target.id === "newLabel" && e.key === "Enter") {
        e.preventDefault();
        const value = e.target.value.trim();
        if (value) updateChat(c, { addLabel: value });
      }
      if (e.key === "Escape") { closeComposerMenus(); closeFilterMenu(); closeOwnerModal(); return; }
      if (modeOf(c) !== "human" || !sendingConfigured) return;
      if (e.target.id === "reply" && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendWhatsAppReply(c); }
      if (e.target.id === "payUrl" && e.key === "Enter") { e.preventDefault(); sendWhatsAppPay(c); }
      return;
    }
    if (e.key === "Escape") { closeComposerMenus(); closeFilterMenu(); closeOwnerModal(); return; }
    if (e.target.id === "reply" && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendReply(c); }
    if (e.target.id === "payUrl" && e.key === "Enter") { e.preventDefault(); sendPay(c); }
  });
  document.addEventListener("click", (e) => {
    if (attachMenuOpen || payPopoverOpen) {
      if (!(e.target && e.target.closest && (e.target.closest(".attach-wrap") || e.target.closest(".pay-wrap")))) closeComposerMenus();
    }
    if (filterMenuOpen && !(e.target && e.target.closest && e.target.closest(".filter-wrap"))) closeFilterMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    closeComposerMenus();
    closeFilterMenu();
    closeOwnerModal();
  });
  function closeFilterMenu() {
    if (!filterMenuOpen) return;
    filterMenuOpen = false;
    renderFilterChrome();
  }
  function openFilterMenu() {
    filterMenuOpen = true;
    renderFilterChrome();
  }
  function clearFilters() {
    filter = "all";
    labelFilter = "";
    renderFilterChrome();
    renderList();
  }
  function closeOwnerModal() {
    ownerModalOpen = false;
    const modal = $("ownerModal");
    const gear = $("ownerSettingsBtn");
    if (modal) modal.hidden = true;
    if (gear) gear.setAttribute("aria-expanded", "false");
  }
  function openOwnerModal() {
    if (!me || me.role !== "owner") return;
    ownerModalOpen = true;
    const modal = $("ownerModal");
    const gear = $("ownerSettingsBtn");
    if (modal) modal.hidden = false;
    if (gear) gear.setAttribute("aria-expanded", "true");
    loadLessons();
    const closeBtn = $("ownerModalClose");
    if (closeBtn) closeBtn.focus();
  }
  $("filterBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    if (filterMenuOpen) closeFilterMenu();
    else openFilterMenu();
  });
  $("clearFiltersBtn").addEventListener("click", () => clearFilters());
  $("filterMenuClear").addEventListener("click", () => clearFilters());
  $("chatSearch").addEventListener("input", () => {
    searchQuery = $("chatSearch").value || "";
    renderList();
    scheduleSearch();
  });
  function scheduleSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    const q = searchQuery.trim();
    if (!q) {
      searchHits = null;
      renderList();
      return;
    }
    searchTimer = setTimeout(runSearch, 180);
  }
  async function runSearch() {
    const q = searchQuery.trim();
    const gen = ++searchGen;
    if (!q) {
      searchHits = null;
      renderList();
      return;
    }
    try {
      const r = await fetch("/api/search?q=" + encodeURIComponent(q), { cache: "no-store", credentials: "same-origin" });
      if (gen !== searchGen) return;
      if (!r.ok) return;
      const data = await r.json();
      if (gen !== searchGen) return;
      const hits = new Map();
      (Array.isArray(data.hits) ? data.hits : []).forEach((hit) => {
        if (hit && typeof hit.id === "string") hits.set(hit.id, hit);
      });
      searchHits = hits;
      renderList();
    } catch (err) {}
  }
  async function copyPhone(value, button) {
    const text = String(value || "");
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
      else {
        const input = document.createElement("textarea");
        input.value = text;
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        input.remove();
      }
      if (button) {
        const prev = button.textContent;
        button.textContent = "Copied";
        setTimeout(() => { if (button) button.textContent = prev || "Copy"; }, 1200);
      }
    } catch (err) {}
  }
  $("filters").addEventListener("click", (e) => {
    if (!e.target.dataset.f) return;
    filter = e.target.dataset.f;
    renderFilterChrome();
    renderList();
  });
  $("labelFilters").addEventListener("click", (e) => {
    const name = e.target && e.target.dataset ? e.target.dataset.label : "";
    if (!name) return;
    labelFilter = labelFilter === name ? "" : name;
    closeFilterMenu();
    renderFilterChrome();
    renderList();
  });
  async function saveShadow(body) {
    const r = await fetch("/api/shadow", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (r.ok) await refreshReceived(true);
  }
  const shadowEnabled = $("shadowEnabled");
  if (shadowEnabled) shadowEnabled.addEventListener("change", () => saveShadow({ enabled: shadowEnabled.checked }));
  const ownerSettingsBtn = $("ownerSettingsBtn");
  if (ownerSettingsBtn) ownerSettingsBtn.addEventListener("click", () => {
    if (ownerModalOpen) closeOwnerModal();
    else openOwnerModal();
  });
  const ownerModalClose = $("ownerModalClose");
  if (ownerModalClose) ownerModalClose.addEventListener("click", () => closeOwnerModal());
  const ownerModal = $("ownerModal");
  if (ownerModal) ownerModal.addEventListener("click", (e) => {
    if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-close-owner")) closeOwnerModal();
  });
  const exportBtn = $("exportBtn");
  if (exportBtn) exportBtn.addEventListener("click", async () => {
    exportBtn.disabled = true;
    try {
      const r = await fetch("/api/shadow-export", { cache: "no-store", credentials: "same-origin" });
      if (!r.ok) return;
      const data = await r.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "grafton-shadow-export.json";
      link.click();
      URL.revokeObjectURL(url);
    } finally {
      exportBtn.disabled = false;
    }
  });
  async function loadLessons() {
    const box = $("lessonsBox");
    const list = $("lessonsList");
    if (!box || !list) return;
    const owner = me && me.role === "owner";
    if (!owner) return;
    try {
      const r = await fetch("/api/lessons", { cache: "no-store", credentials: "same-origin" });
      if (!r.ok) return;
      const data = await r.json();
      const lessons = Array.isArray(data.lessons) ? data.lessons : [];
      list.innerHTML = lessons.map((item) => (
        "<li><div>" + esc(item.lesson || "") + "</div><div class=\"sub\">" + esc(item.example || "") +
        "</div><div class=\"lesson-actions\"><button class=\"ghost small\" type=\"button\" data-lesson=\"" +
        esc(item.id || "") + "\">Remove</button></div></li>"
      )).join("") || "<li class=\"sub\">No lessons yet.</li>";
    } catch (err) {}
  }
  const learnBtn = $("learnBtn");
  if (learnBtn) learnBtn.addEventListener("click", async () => {
    learnBtn.disabled = true;
    try {
      await fetch("/api/lessons/learn", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      });
      await loadLessons();
    } finally {
      learnBtn.disabled = false;
    }
  });
  const lessonsList = $("lessonsList");
  if (lessonsList) lessonsList.addEventListener("click", async (e) => {
    const id = e.target && e.target.dataset ? e.target.dataset.lesson : "";
    if (!id) return;
    await fetch("/api/lessons/remove", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id })
    });
    await loadLessons();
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

  function threadBusy() {
    if (attachMenuOpen || payPopoverOpen) return true;
    const playing = document.querySelector("#thread audio.voice");
    if (playing && !playing.paused && !playing.ended) return true;
    const clip = document.querySelector("#thread video.clip");
    if (clip && !clip.paused && !clip.ended) return true;
    const el = document.activeElement;
    if (!el || !el.closest || !el.closest("#thread")) return false;
    return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.tagName === "AUDIO" || el.tagName === "VIDEO" || el.tagName === "IFRAME";
  }

  async function refreshReceived(force) {
    const gen = ++refreshGen;
    try {
      const r = await fetch("/api/messages", { cache: "no-store", credentials: "same-origin" });
      if (gen !== refreshGen) return;
      if (r.status === 401) { location.href = "/login"; return; }
      if (!r.ok) return;
      const text = await r.text();
      let data;
      try { data = JSON.parse(text); } catch (err) { return; }
      if (gen !== refreshGen) return;
      if (!data || !Array.isArray(data.chats)) return;
      const nextCustomers = notify.customerCounts(data.chats);
      const playCustomerSound = notify.hasNewCustomerMessage(customerBaseline, nextCustomers);
      customerBaseline = nextCustomers;
      if (playCustomerSound) playChime();
      const configured = data.sendingConfigured === true;
      const changed = text !== lastPayload || configured !== sendingConfigured;
      sendingConfigured = configured;
      if (data.me && typeof data.me.name === "string") me = { id: data.me.id, name: data.me.name, role: data.me.role };
      loadLessons();
      if (Array.isArray(data.staff)) {
        staffList = data.staff.filter((member) => member && typeof member.id === "string" && typeof member.name === "string");
      }
      if (Array.isArray(data.labels)) {
        labelCatalog = data.labels.filter((name) => typeof name === "string" && name);
      }
      const owner = data.me && data.me.role === "owner";
      shadowOn = Boolean(owner && data.shadow && data.shadow.enabled === true);
      if (owner && data.shadow && $("shadowEnabled")) $("shadowEnabled").checked = data.shadow.enabled === true;
      renderOwnerChrome();
      if (!changed && force !== true) {
        renderWho();
        renderOwnerChrome();
        renderLabelFilters();
        renderFilterChrome();
        return;
      }
      lastPayload = text;
      received = data.chats.filter((c) => c && c.source === "whatsapp" && typeof c.id === "string" && Array.isArray(c.messages) && c.messages.length);
      received.forEach((c) => {
        if (pendingRead.has(String(c.id))) c.unread = 0;
      });
      const typing = force !== true && threadBusy();
      if (typing) renderList();
      else render();
      if (focusAfter) {
        const el = $(focusAfter);
        focusAfter = null;
        if (el) el.focus();
      }
    } catch (e) {}
  }

  $("signOutBtn").addEventListener("click", async () => {
    try {
      await fetch("/api/logout", { method: "POST", credentials: "same-origin", cache: "no-store" });
    } catch (e) {}
    location.href = "/login";
  });

  function loadSoundPref() {
    try { return localStorage.getItem(SOUND_KEY) !== "off"; } catch (e) { return true; }
  }
  function saveSoundPref(on) {
    try { localStorage.setItem(SOUND_KEY, on ? "on" : "off"); } catch (e) {}
  }
  function unlockAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return Promise.resolve(false);
    try {
      if (!audioCtx) audioCtx = new Ctx();
    } catch (e) {
      return Promise.resolve(false);
    }
    const pending = audioCtx.state === "suspended" ? audioCtx.resume() : Promise.resolve();
    return Promise.resolve(pending).then(() => audioCtx.state === "running").catch(() => false);
  }
  function startChime() {
    if (!audioCtx || audioCtx.state !== "running") return;
    const now = audioCtx.currentTime;
    const notes = [523.25, 659.25];
    for (let i = 0; i < notes.length; i++) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const start = now + i * 0.11;
      osc.type = "sine";
      osc.frequency.value = notes[i];
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.05, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.36);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + 0.38);
    }
  }
  function playChime() {
    if (!soundOn) return;
    unlockAudio().then((ok) => {
      if (!ok || !soundOn) return;
      try { startChime(); } catch (e) {}
    }).catch(() => {});
  }
  function armAudioUnlock() {
    const once = () => {
      document.removeEventListener("pointerdown", once, true);
      document.removeEventListener("keydown", once, true);
      unlockAudio();
    };
    document.addEventListener("pointerdown", once, true);
    document.addEventListener("keydown", once, true);
  }

  armAudioUnlock();
  const soundBtn = $("soundBtn");
  if (soundBtn) {
    soundBtn.addEventListener("click", () => {
      soundOn = !soundOn;
      saveSoundPref(soundOn);
      renderSound();
      if (soundOn) playChime();
    });
  }

  render();
  refreshReceived();
  setInterval(refreshReceived, 8000);
})();
