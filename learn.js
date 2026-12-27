// Shadow-mode learning. Lessons live on DATA_DIR, never in the repository.
// Pure helpers plus a learning pass that can call the existing OpenAI connection.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const bot = require("./bot");

const LESSONS_FILE = "bot-lessons.json";
const MAX_LESSONS = 20;
const MAX_CASES = 24;
const MAX_SEEN = 400;
const MAX_LESSON_CHARS = 220;
const MAX_EXAMPLE_CHARS = 280;
const MAX_WHEN_CHARS = 160;
const SHOP_HOSTS = /(?:^|\.)graftonflowersqatar\.com$|(?:^|\.)instagram\.com$/i;

const FIXED_RULES = [
  "Fixed rules that learned lessons can never override:",
  "Never send a payment link, checkout URL, or order URL. Staff send payment links manually.",
  "Keep product names, QAR prices, links, order numbers, and phone numbers in English exactly as written.",
  "A complaint, refund, cancellation, missing order, or delivery problem is handed to staff. Do not keep selling.",
  "If the customer says thank you or is closing, reply only with a short welcome. Do not sell.",
  "If an order is already in progress, do not restart the sales pitch.",
  "Never say the shop is closed during Asia/Qatar opening hours, 8 AM until 9 PM.",
  "Arabic replies stay fully Arabic, except product names, QAR prices, links, order numbers, and phone numbers, which stay in English as written."
].join(" ");

const LEARN_PROMPT = [
  "You review Grafton Flowers WhatsApp shadow-mode cases from Qatar.",
  "Each case has a customer message, the bot suggestion that was not sent, and the staff reply.",
  "Pick only cases where the staff reply handled the customer better than the bot.",
  "Skip cases where the staff reply looks wrong, rude, incomplete, or is only a payment link.",
  "Skip internal coordination, drivers, and suppliers.",
  "For each kept case, write one short lesson the bot can follow next time, plus the staff wording as a style example.",
  "Generalise. Do not copy customer names, phone numbers, addresses, order numbers, gift-card names, or other personal details.",
  "Do not write a payment link. Do not tell the bot to send a payment link.",
  "Do not tell the bot to handle a complaint or delivery problem itself.",
  "Return JSON only: {\"lessons\":[{\"when\":\"...\",\"lesson\":\"...\",\"example\":\"...\"}]}."
].join(" ");

const PRODUCT_ALLOW = new Set([
  "grafton", "qatar", "doha", "whatsapp", "instagram", "pastel", "cruz", "pearl", "melia",
  "savannah", "dover", "qar", "english", "arabic"
]);

const COMMON_WORDS = new Set([
  "gift", "card", "website", "flower", "flowers", "order", "orders", "delivery", "deliver",
  "delivered", "photo", "photos", "picture", "pictures", "price", "prices", "available",
  "unavailable", "arrangement", "arrangements", "bouquet", "message", "payment", "link",
  "shop", "store", "today", "tomorrow", "tonight", "morning", "evening", "afternoon",
  "please", "thank", "thanks", "sorry", "hello", "welcome", "customer", "staff",
  "recipient", "mobile", "number", "address", "location", "video", "ready", "confirm",
  "confirmed", "cancel", "complaint", "refund", "standard", "minutes", "hour", "hours",
  "open", "closed", "visit", "check", "share", "send", "help", "need", "want", "like"
]);

function lessonsPath(dataDir) {
  return path.join(dataDir, LESSONS_FILE);
}

function emptyStore() {
  return { lessons: [], seen: [], lastRunAt: "", lastAdded: [] };
}

function clip(value, max) {
  if (typeof value !== "string") return "";
  const clean = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max).trim() : clean;
}

function normalizeLessonText(value) {
  return clip(String(value || "").toLowerCase().replace(/[^a-z0-9\u0600-\u06FF\s]/g, " "), 400);
}

function tokens(value) {
  return normalizeLessonText(value).split(/\s+/).filter((word) => word.length > 2 || /^\d+$/.test(word));
}

function similarText(a, b) {
  const left = new Set(tokens(a));
  const right = new Set(tokens(b));
  if (!left.size || !right.size) return normalizeLessonText(a) === normalizeLessonText(b);
  let hit = 0;
  for (const word of left) if (right.has(word)) hit += 1;
  return hit / Math.max(left.size, right.size) >= 0.9;
}

function scrubPii(text) {
  let value = String(text || "");
  value = value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]");
  value = value.replace(/https?:\/\/[^\s)]+/gi, (url) => {
    try {
      const host = new URL(url.replace(/[.,;:]+$/, "")).hostname;
      return SHOP_HOSTS.test(host) ? url : "[link]";
    } catch (err) {
      return "[link]";
    }
  });
  value = value.replace(/\b(?:checkout|pay)\.[^\s)]+/gi, "[link]");
  value = value.replace(/#?[A-Z]{2,}[A-Z0-9]*-\d{2,}/g, "[order]");
  value = value.replace(/\border(?:\s*(?:number|no\.?|#))?\s*[:#]?\s*\d{3,}\b/gi, "[order]");
  value = value.replace(/\+?\d[\d\s().-]{6,20}\d/g, "[phone]");
  value = value.replace(/\b-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\b/g, "[location]");
  value = value.replace(/\b(?:location|address|deliver(?:y)? to)\s*[:\-]\s*[^\n]+/gi, "[address]");
  value = value.replace(/\b(?:villa|building|street|st\.|apartment|apt\.?|tower|floor|zone|compound)\b[^\n,]{0,40}/gi, "[address]");
  value = value.replace(/\b(?:my name is|i am|i'm|this is)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?/gi, "[name]");
  value = value.replace(/\b((?:happy birthday|happy anniversary|congratulations|get well soon)\s+)([A-Z][a-z]{2,})\b/gi, "$1[name]");
  value = value.replace(/\b(for\s+)([A-Z][a-z]{2,})\b/g, (full, prefix, word) => {
    if (isOrdinaryWord(word)) return full;
    return prefix + "[name]";
  });
  value = value.replace(/\b([A-Z][a-z]{2,})(?:\s+[A-Z][a-z]{2,})+\b/g, (full) => {
    const parts = full.split(/\s+/);
    if (parts.every((part) => isOrdinaryWord(part))) return full;
    return "[name]";
  });
  value = value.replace(/\b[A-Z][a-z]{2,}\b/g, (word, offset) => {
    if (isOrdinaryWord(word)) return word;
    if (offset === 0) return word;
    return "[name]";
  });
  return value.replace(/[ \t]{2,}/g, " ").trim();
}

const NAME_ALLOW = new Set([
  "all", "say", "when", "customer", "staff", "never", "keep", "arabic", "english",
  "hello", "please", "thank", "thanks", "sorry", "okay", "would", "could", "should",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"
]);

function isOrdinaryWord(word) {
  const lower = String(word || "").toLowerCase();
  return PRODUCT_ALLOW.has(lower) || NAME_ALLOW.has(lower) || COMMON_WORDS.has(lower);
}

function stillHasPersonalData(text) {
  const value = String(text || "");
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(value)) return true;
  if (/\+?\d[\d\s().-]{6,20}\d/.test(value)) return true;
  if (/#?[A-Z]{2,}[A-Z0-9]*-\d{2,}/.test(value)) return true;
  if (/\b-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\b/.test(value)) return true;
  return false;
}

function looksInternalChat(text) {
  const value = String(text || "");
  return /\b(?:driver|supplier|florist pickup|wholesale|stock arrived|on my way to (?:the )?(?:shop|customer)|i(?:'m| am) the driver|collect(?:ion)? from supplier|internal)\b/i.test(value);
}

function looksWrongStaffReply(text) {
  const value = String(text || "").trim();
  if (!value) return true;
  if (value.length < 2) return true;
  if (/^(?:asdf|test|lol|ok+|k+)$/i.test(value)) return true;
  if (bot.containsPaymentLink(value)) return true;
  if (/https?:\/\/\S*(?:pay|checkout|payment)/i.test(value)) return true;
  if (/\b(?:idiot|stupid|shut up)\b/i.test(value)) return true;
  return false;
}

function staffLooksLikePaymentLinkOnly(replies) {
  const joined = (Array.isArray(replies) ? replies : []).join("\n").trim();
  if (!joined) return true;
  if (bot.containsPaymentLink(joined) && joined.replace(/https?:\/\/\S+/g, "").trim().length < 12) return true;
  return false;
}

function repliesSimilar(staffReplies, botSuggestions) {
  const staff = (Array.isArray(staffReplies) ? staffReplies : []).join("\n");
  const suggestion = (Array.isArray(botSuggestions) ? botSuggestions : []).join("\n");
  if (!staff || !suggestion) return false;
  return similarText(staff, suggestion);
}

function caseHash(row) {
  const raw = [
    clip(row && row.customerMessage, 500),
    (row && Array.isArray(row.staffReplies) ? row.staffReplies.join("\n") : ""),
    (row && Array.isArray(row.botSuggestions) ? row.botSuggestions.join("\n") : "")
  ].join("\n---\n");
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 20);
}

function lessonViolatesFixedRules(lesson) {
  const text = [lesson && lesson.when, lesson && lesson.lesson, lesson && lesson.example].join("\n");
  if (bot.containsPaymentLink(text)) return true;
  if (/\bsend (?:you |them )?(?:the |a )?payment link\b/i.test(text) && !/\b(?:never|do not|don't|staff|person|manually)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:do not|don't) hand (?:it |this )?(?:over|to staff)\b/i.test(text)) return true;
  if (/\bhandle (?:the )?(?:complaint|refund|delivery problem) yourself\b/i.test(text)) return true;
  if (/\btranslate (?:the )?(?:product names?|prices?|qar)\b/i.test(text)) return true;
  if (/\b(?:what would you like to order|would you like to order flowers today)\b/i.test(text) && /\b(?:thank you|thanks|complaint|cancel|existing order)\b/i.test(text)) {
    return true;
  }
  if (/\b(?:we are closed|we're closed|closed at the moment)\b/i.test(text) && /\b(?:during opening|while open|8 AM)\b/i.test(text) === false && /\bopen hours\b/i.test(text)) {
    return true;
  }
  return false;
}

function normalizeLesson(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const lesson = {
    id: typeof src.id === "string" && /^l_[a-f0-9]{8,32}$/.test(src.id) ? src.id : "",
    when: scrubPii(clip(src.when, MAX_WHEN_CHARS)),
    lesson: scrubPii(clip(src.lesson, MAX_LESSON_CHARS)),
    example: scrubPii(clip(src.example, MAX_EXAMPLE_CHARS)),
    createdAt: typeof src.createdAt === "string" ? src.createdAt : ""
  };
  if (!lesson.lesson || !lesson.example) return null;
  if (!lesson.when) lesson.when = lesson.lesson;
  if (stillHasPersonalData(lesson.when + " " + lesson.lesson + " " + lesson.example)) return null;
  if (lessonViolatesFixedRules(lesson)) return null;
  if (!bot.isSafeBotText(lesson.example)) return null;
  return lesson;
}

function duplicateLesson(list, candidate) {
  return (Array.isArray(list) ? list : []).some((item) => (
    similarText(item.lesson, candidate.lesson) || similarText(item.when + " " + item.lesson, candidate.when + " " + candidate.lesson)
  ));
}

function capLessons(list) {
  const lessons = Array.isArray(list) ? list.slice() : [];
  if (lessons.length <= MAX_LESSONS) return lessons;
  return lessons.slice(lessons.length - MAX_LESSONS);
}

function loadStore(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lessonsPath(dataDir), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyStore();
    const lessons = [];
    for (const item of Array.isArray(parsed.lessons) ? parsed.lessons : []) {
      const lesson = normalizeLesson(item);
      if (!lesson) continue;
      if (!lesson.id) lesson.id = "l_" + crypto.randomBytes(8).toString("hex");
      if (!lesson.createdAt) lesson.createdAt = new Date().toISOString();
      if (!duplicateLesson(lessons, lesson)) lessons.push(lesson);
    }
    return {
      lessons: capLessons(lessons),
      seen: Array.isArray(parsed.seen) ? parsed.seen.filter((item) => typeof item === "string").slice(-MAX_SEEN) : [],
      lastRunAt: typeof parsed.lastRunAt === "string" ? parsed.lastRunAt : "",
      lastAdded: Array.isArray(parsed.lastAdded) ? parsed.lastAdded.filter((item) => typeof item === "string") : []
    };
  } catch (err) {
    return emptyStore();
  }
}

function saveStore(dataDir, store) {
  fs.mkdirSync(dataDir, { recursive: true });
  const body = {
    lessons: capLessons(store.lessons || []),
    seen: (store.seen || []).slice(-MAX_SEEN),
    lastRunAt: store.lastRunAt || "",
    lastAdded: store.lastAdded || []
  };
  const tmp = path.join(dataDir, ".bot-lessons-" + process.pid + ".tmp");
  fs.writeFileSync(tmp, JSON.stringify(body, null, 2));
  fs.renameSync(tmp, lessonsPath(dataDir));
  return body;
}

function publicLessons(store) {
  return (store && Array.isArray(store.lessons) ? store.lessons : []).map((item) => ({
    id: item.id,
    when: item.when,
    lesson: item.lesson,
    example: item.example,
    createdAt: item.createdAt
  }));
}

function lessonPromptBlock(lessons) {
  const list = Array.isArray(lessons) ? lessons : [];
  if (!list.length) return "";
  const lines = [
    "Learned lessons from staff replies. Follow a lesson when it applies to this customer message.",
    "If a lesson conflicts with the fixed rules or the required meaning, follow the fixed rules and the required meaning.",
    "Write one short answer for this moment. Do not stack several different replies.",
    FIXED_RULES
  ];
  list.forEach((item, index) => {
    lines.push((index + 1) + ". When " + item.when + ": " + item.lesson);
    lines.push("   Staff example: " + item.example);
  });
  return lines.join("\n");
}

function lastCustomerText(transcript) {
  const list = Array.isArray(transcript) ? transcript : [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] && list[i].from === "customer" && list[i].text) return String(list[i].text);
  }
  return "";
}

function lessonApplies(lesson, customerText, transcript) {
  if (!lesson) return false;
  const hay = normalizeLessonText([customerText, lastCustomerText(transcript), transcriptText(transcript)].join(" "));
  const needles = tokens(lesson.when).concat(tokens(lesson.lesson)).filter((word) => (
    !/^(when|customer|asks|ask|the|and|for|with|from|that|this|reply|say|staff)$/.test(word)
  ));
  if (!needles.length) return false;
  let hit = 0;
  for (const word of needles) if (hay.indexOf(word) !== -1) hit += 1;
  if (/\bphoto|picture|image\b/i.test(lesson.when) && /\bimage:|photo|picture\b/i.test(String(customerText || "") + transcriptText(transcript))) {
    hit += 1;
  }
  return hit >= Math.min(2, needles.length) || (needles.length === 1 && hit === 1);
}

function transcriptText(transcript) {
  return (Array.isArray(transcript) ? transcript : []).map((item) => item && item.text).join(" ");
}

function applicableLessons(lessons, customerText, transcript) {
  return (Array.isArray(lessons) ? lessons : []).filter((item) => lessonApplies(item, customerText, transcript));
}

function wordingFollowsLesson(messages, spec) {
  const body = (Array.isArray(messages) ? messages : []).join("\n");
  if (!body.trim()) return false;
  const customerText = spec && spec.customerText ? spec.customerText : lastCustomerText(spec && spec.transcript);
  const lessons = applicableLessons(spec && spec.lessons, customerText, spec && spec.transcript);
  if (!lessons.length) return false;
  const hay = normalizeLessonText(body);
  return lessons.some((lesson) => {
    const example = normalizeLessonText(lesson.example);
    if (example && hay.indexOf(example) !== -1) return true;
    const needed = tokens(lesson.example).concat(tokens(lesson.lesson)).slice(0, 8);
    if (!needed.length) return false;
    const hit = needed.filter((word) => hay.indexOf(word) !== -1).length;
    return hit >= Math.min(2, needed.length);
  });
}

function complaintOrDelivery(text) {
  return Boolean(bot.blockReason(text));
}

function selectLearningCases(rows, store, sinceMs) {
  const seen = new Set(store && Array.isArray(store.seen) ? store.seen : []);
  const cases = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue;
    const customerMessage = clip(row.customerMessage, 2000);
    const staffReplies = Array.isArray(row.staffReplies) ? row.staffReplies.map((item) => clip(item, 1000)).filter(Boolean) : [];
    const botSuggestions = Array.isArray(row.botSuggestions) ? row.botSuggestions.map((item) => clip(item, 1000)).filter(Boolean) : [];
    if (!customerMessage || !staffReplies.length || !botSuggestions.length) continue;
    const stamp = row.timestamps && row.timestamps.customer ? Date.parse(row.timestamps.customer) : 0;
    if (sinceMs && Number.isFinite(stamp) && stamp < sinceMs) continue;
    const blob = customerMessage + "\n" + staffReplies.join("\n") + "\n" + botSuggestions.join("\n");
    if (looksInternalChat(blob)) continue;
    if (staffReplies.some(looksWrongStaffReply) || staffLooksLikePaymentLinkOnly(staffReplies)) continue;
    if (repliesSimilar(staffReplies, botSuggestions)) continue;
    const hash = caseHash({ customerMessage, staffReplies, botSuggestions });
    if (seen.has(hash)) continue;
    cases.push({
      hash,
      customerMessage: scrubPii(customerMessage),
      staffReply: scrubPii(staffReplies.join("\n")),
      botSuggestion: scrubPii(botSuggestions.join("\n"))
    });
    if (cases.length >= MAX_CASES) break;
  }
  return cases;
}

function parseLearnedLessons(raw) {
  const parsed = typeof raw === "string" ? bot.parseModelContent(raw) : raw;
  const list = parsed && Array.isArray(parsed.lessons) ? parsed.lessons : [];
  const lessons = [];
  for (const item of list) {
    const lesson = normalizeLesson(item);
    if (lesson) lessons.push(lesson);
  }
  return lessons;
}

function mergeLessons(store, incoming, nowIso) {
  const next = {
    lessons: (store.lessons || []).slice(),
    seen: (store.seen || []).slice(),
    lastRunAt: nowIso,
    lastAdded: []
  };
  for (const item of incoming) {
    const lesson = normalizeLesson(item);
    if (!lesson) continue;
    if (duplicateLesson(next.lessons, lesson)) continue;
    lesson.id = "l_" + crypto.randomBytes(8).toString("hex");
    lesson.createdAt = nowIso;
    next.lessons.push(lesson);
    next.lastAdded.push(lesson.id);
  }
  next.lessons = capLessons(next.lessons);
  const kept = new Set(next.lessons.map((item) => item.id));
  next.lastAdded = next.lastAdded.filter((id) => kept.has(id));
  return next;
}

function buildLearnRequest(cases, model) {
  const lines = (Array.isArray(cases) ? cases : []).map((item, index) => (
    "Case " + (index + 1) + ":\nCustomer: " + item.customerMessage + "\nBot suggestion: " + item.botSuggestion + "\nStaff reply: " + item.staffReply
  ));
  return {
    model: bot.validModel(model),
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: LEARN_PROMPT + " " + FIXED_RULES },
      { role: "user", content: (lines.join("\n\n") || "No cases.") + "\n\nReturn JSON only." }
    ]
  };
}

async function runLearningPass(options) {
  const dataDir = options.dataDir;
  const nowIso = new Date(options.nowMs || Date.now()).toISOString();
  const store = loadStore(dataDir);
  const cases = selectLearningCases(options.rows, store, options.sinceMs || 0);
  const seen = store.seen.slice();
  for (const item of cases) seen.push(item.hash);
  if (!cases.length) {
    const saved = saveStore(dataDir, Object.assign({}, store, { seen, lastRunAt: nowIso, lastAdded: [] }));
    return { ok: true, added: [], lessons: publicLessons(saved), considered: 0 };
  }
  if (typeof options.askLessons !== "function") {
    return { ok: false, error: "openai_unavailable", added: [], lessons: publicLessons(store), considered: cases.length };
  }
  let learned = [];
  try {
    learned = parseLearnedLessons(await options.askLessons(cases));
  } catch (err) {
    return { ok: false, error: "learn_failed", added: [], lessons: publicLessons(store), considered: cases.length };
  }
  const merged = mergeLessons(store, learned, nowIso);
  merged.seen = seen.slice(-MAX_SEEN);
  const saved = saveStore(dataDir, merged);
  const added = publicLessons(saved).filter((item) => saved.lastAdded.indexOf(item.id) !== -1);
  return { ok: true, added, lessons: publicLessons(saved), considered: cases.length };
}

function removeLesson(dataDir, id) {
  const store = loadStore(dataDir);
  const before = store.lessons.length;
  store.lessons = store.lessons.filter((item) => item.id !== id);
  store.lastAdded = (store.lastAdded || []).filter((item) => item !== id);
  if (store.lessons.length === before) return { ok: false, error: "not_found", lessons: publicLessons(store) };
  const saved = saveStore(dataDir, store);
  return { ok: true, lessons: publicLessons(saved) };
}

function readJsonl(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter((line) => line.trim());
  } catch (err) {
    return [];
  }
}

function suggestionForRow(suggestions, customerMessage) {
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
  return { t: hits[hits.length - 1].t, at: hits[hits.length - 1].at, messages };
}

function eventMessages(lines) {
  const items = [];
  for (const line of lines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      continue;
    }
    const body = parsed && parsed.body;
    if (!body || typeof body !== "object") continue;
    const entries = Array.isArray(body.entry) ? body.entry : [];
    for (const entry of entries) {
      const changes = entry && Array.isArray(entry.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change && change.value;
        if (!value || !Array.isArray(value.messages)) continue;
        for (const msg of value.messages) {
          if (!msg || typeof msg !== "object") continue;
          const phone = String(msg.from || "").replace(/\D/g, "");
          if (!phone || phone.endsWith("66635344")) continue;
          const t = Number(msg.timestamp) ? Number(msg.timestamp) * 1000 : Date.parse(parsed.receivedAt) || 0;
          items.push({ phone, from: "customer", text: inboundText(msg), t, staffId: "" });
        }
      }
    }
  }
  return items;
}

function inboundText(msg) {
  const type = typeof msg.type === "string" ? msg.type : "text";
  if (type === "text") return clip(msg.text && msg.text.body, 2000) || "Message";
  if (type === "image") {
    const caption = clip(msg.image && msg.image.caption, 2000);
    return caption ? "Image: " + caption : "Image";
  }
  if (type === "audio") return "Voice message";
  if (type === "document") return "PDF";
  if (type === "video") {
    const caption = clip(msg.video && msg.video.caption, 2000);
    return caption ? "Video: " + caption : "Video";
  }
  if (type === "location") return "Location";
  return "Message";
}

function replyMessages(lines) {
  const items = [];
  for (const line of lines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const phone = String(parsed.phone || "").replace(/\D/g, "");
    if (!phone) continue;
    items.push({
      phone,
      from: "agent",
      text: clip(parsed.originalEnglish || parsed.text, 2000),
      t: Date.parse(parsed.sentAt) || 0,
      staffId: typeof parsed.staffId === "string" ? parsed.staffId : ""
    });
  }
  return items;
}

function rowsFromDataDir(dataDir, sinceMs) {
  let state = { chats: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, "inbox-state.json"), "utf8"));
    if (parsed && parsed.chats && typeof parsed.chats === "object") state = parsed;
  } catch (err) {
    state = { chats: {} };
  }
  const messages = eventMessages(readJsonl(path.join(dataDir, "events.jsonl")))
    .concat(replyMessages(readJsonl(path.join(dataDir, "replies.jsonl"))));
  messages.sort((a, b) => a.t - b.t || a.phone.localeCompare(b.phone));
  const groups = new Map();
  for (const item of messages) {
    if (!groups.has(item.phone)) groups.set(item.phone, []);
    groups.get(item.phone).push(item);
  }
  const rows = [];
  for (const [phone, msgs] of groups) {
    const saved = state.chats && state.chats[phone];
    const suggestions = saved && Array.isArray(saved.suggestions) ? saved.suggestions : [];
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
      const match = suggestionForRow(suggestions, customerMessage);
      const suggestionT = match && Number.isFinite(match.t) ? match.t : 0;
      if (sinceMs && customerT < sinceMs && suggestionT < sinceMs) continue;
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

function postOpenAI(token, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: "api.openai.com",
      path: "/v1/chat/completions",
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "Content-Length": body.length
      }
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        let parsed = null;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch (err) {
          parsed = null;
        }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on("error", reject);
    req.setTimeout(30000, () => {
      req.destroy();
      reject(new Error("timeout"));
    });
    req.end(body);
  });
}

async function runCli() {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, "webhook-data");
  const key = String(process.env.OPENAI_API_KEY || "").trim();
  const model = process.env.OPENAI_MODEL || "";
  const sinceRaw = process.argv[2] || "";
  const sinceMs = sinceRaw ? Date.parse(sinceRaw) : 0;
  if (sinceRaw && !Number.isFinite(sinceMs)) {
    console.error("invalid since timestamp");
    process.exit(1);
  }
  if (!key) {
    console.error("OPENAI_API_KEY is missing");
    process.exit(1);
  }
  const result = await runLearningPass({
    dataDir,
    rows: rowsFromDataDir(dataDir, sinceMs),
    sinceMs,
    nowMs: Date.now(),
    askLessons: async (cases) => {
      const payload = buildLearnRequest(cases, model);
      const response = await postOpenAI(key, payload);
      if (!response || response.status < 200 || response.status >= 300) throw new Error("model_error");
      return bot.completionText(response.body);
    }
  });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.ok) process.exit(1);
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error(err && err.message ? err.message : "learn_failed");
    process.exit(1);
  });
}

module.exports = {
  LESSONS_FILE,
  MAX_LESSONS,
  FIXED_RULES,
  LEARN_PROMPT,
  scrubPii,
  stillHasPersonalData,
  looksInternalChat,
  looksWrongStaffReply,
  lessonViolatesFixedRules,
  normalizeLesson,
  duplicateLesson,
  capLessons,
  loadStore,
  saveStore,
  publicLessons,
  lessonPromptBlock,
  lessonApplies,
  applicableLessons,
  wordingFollowsLesson,
  complaintOrDelivery,
  selectLearningCases,
  parseLearnedLessons,
  mergeLessons,
  buildLearnRequest,
  runLearningPass,
  removeLesson,
  rowsFromDataDir,
  caseHash
};
