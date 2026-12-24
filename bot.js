// Automatic WhatsApp replies. New chats start in Bot. A person can switch a chat to Human.
// Catalog photos are webp. WhatsApp image messages accept jpeg and png, and this
// server has no image converter, so arrangements are named in text instead of sent as photos.
// Pure helpers: no network, no secrets, and no customer records.
const DEFAULT_MODEL = "gpt-6.1-terra";
const WINDOW_MS = 24 * 60 * 60 * 1000;
const SHOP_ORIGIN = "https://graftonflowersqatar.com";
const WEBSITE_URL = "https://graftonflowersqatar.com/";
const INSTAGRAM_URL = "https://www.instagram.com/graftonflowers_qatar/";
const WEBSITE_LINE = "Would you like to visit " + WEBSITE_URL + " to check the flowers available for delivery today.";
const WEBSITE_HELP = "If you have trouble purchasing online, then please contact me again with the order image and I will process your order on WhatsApp.";
const PAYMENT_SOON = "Okay, now that we have all the details with us, I'm just going to send you a payment link over for you to make the payment, and then we can process the order. Please note that the payment link will be active for 15 minutes. Once the payment is done, the order can be confirmed and preparation of the arrangement can start.";
const SHADOW_NIGHT_TEXT = "Thank you for contacting us. We are closed at the moment. You can place your order on www.graftonflowersqatar.com for delivery tomorrow between 10 AM and 9 PM. Thank you.";
const AR_EN_PROMPT = [
  "Translate this Grafton Flowers WhatsApp customer message from Arabic into clear English.",
  "Keep names, numbers, QAR prices, URLs, product names, and order details exactly.",
  "If the message is a gift card note, translate the meaning and keep any names.",
  "Return JSON only: {\"translation\":\"...\"}."
].join(" ");
const KEEP_ENGLISH_FACTS = [
  "Keep product names, QAR prices, URLs, payment links, order numbers, and phone numbers in English exactly as they appear.",
  "Do not translate those items into Arabic, do not transliterate product names into Arabic script, and do not convert digits to Arabic-Indic numerals.",
  "Keep prices as Western digits plus QAR, for example Melia and QAR 350.",
  "Keep order numbers such as #GFTN-1234, phone numbers such as +974 3348 9933, and URLs verbatim.",
  "Translate every other English word into Arabic. Do not leave leftover English at the start, middle, or end of the Arabic sentence.",
  "Do not append English words such as today, please, okay, or across after the Arabic."
].join(" ");
const EN_QA_PROMPT = [
  "Translate this Grafton Flowers WhatsApp reply from English into natural, warm, polite Qatari/Gulf Arabic.",
  "Use everyday polite Qatari customer-service tone, not stiff textbook Modern Standard Arabic.",
  KEEP_ENGLISH_FACTS,
  "Return JSON only: {\"translation\":\"...\"}."
].join(" ");
const BOT_QA_PROMPT = [
  "Translate this Grafton Flowers automated WhatsApp bot reply from English into natural, warm, polite Qatari/Gulf Arabic.",
  "Use everyday polite Qatari customer-service tone, not stiff textbook Modern Standard Arabic.",
  KEEP_ENGLISH_FACTS,
  "Return JSON only: {\"translation\":\"...\"}."
].join(" ");
const LATIN_ALLOW = new Set([
  "qar", "am", "pm", "whatsapp", "instagram", "grafton", "http", "https", "www", "com", "qa"
]);
const COMMON_ENGLISH = new Set([
  "a", "an", "the", "and", "or", "but", "if", "to", "for", "of", "in", "on", "at", "by", "with", "from",
  "is", "are", "was", "were", "be", "been", "am", "do", "does", "did", "can", "could", "would", "will",
  "shall", "should", "may", "might", "must", "have", "has", "had", "i", "you", "we", "they", "he", "she",
  "it", "me", "my", "your", "our", "their", "this", "that", "these", "those", "here", "there", "what",
  "which", "who", "when", "where", "why", "how", "please", "kindly", "hello", "hi", "hey", "thanks",
  "thank", "sorry", "yes", "okay", "ok", "sure", "welcome", "you're", "i'll", "we'll", "don't",
  "good", "morning", "afternoon", "evening", "today", "tomorrow", "tonight", "now", "then", "just",
  "also", "very", "really", "some", "any", "all", "more", "much", "many", "few", "lot", "one",
  "order", "orders", "flower", "flowers", "bouquet", "gift", "card", "message", "delivery", "deliver",
  "delivered", "time", "available", "unavailable", "price", "website", "photo", "photos", "picture",
  "help", "check", "noted", "closed", "open", "visit", "see", "send", "share", "type", "like",
  "want", "need", "take", "get", "make", "process", "payment", "link", "active", "minutes",
  "across", "again", "once", "after", "before", "about", "into", "over", "under", "than",
  "lovely", "great", "perfect", "fine", "right", "correct", "mean", "asked", "asking"
]);
const NUDGE_DELAY_MS = 60 * 60 * 1000;
const NUDGE_TEXT = "Hi, it's just been some time. Have you had a chance to look at the website and decide what you like?";
const SENDS_ARRANGEMENT_PHOTOS = false;
const OPENERS = [
  "How can I help you?",
  "Would you like to order some flowers today?",
  "Can I help you order some flowers today?",
  "Can I help you order some flowers and gifts today?",
  "Would you like to order some flowers and gifts today?",
  "Can I help you?"
];

const SYSTEM_PROMPT = [
  "You compare a Grafton Flowers WhatsApp message with the shop catalog.",
  "Every arrangement in the catalog is available. If the customer's photo or request does not match one of them, it is not available. Do not invent stock, sold-out status, prices, or opening hours.",
  "Never write a payment link, checkout URL, order URL, or access token. A person sends the payment link.",
  "Do not say an order is paid, confirmed, delivered, or ready.",
  "Do not ask for a delivery date. The shop is open from 8 AM until 9 PM Qatar time, and delivery is today during those hours. From 9 PM until 8 AM the shop is closed. Delivery then starts at 10 AM on the coming morning. The shop asks about a gift card before the recipient mobile number and delivery time.",
  "A complaint, a refund, or a custom arrangement that is not in the catalog must be handed to a person.",
  "Return JSON only with keys action, available, productName, suggestions.",
  "action is reply, handover_complaint, handover_refund, or handover_custom.",
  "available is true only when productName is exactly one catalog name and the photo or the customer's words match that one arrangement.",
  "available is false only when the customer sent a photo or named one specific arrangement that is not in the catalog. A general request to order flowers, with no photo and no arrangement name, is not an unavailable item.",
  "suggestions is up to 3 catalog names when a specific item is unavailable, otherwise an empty array."
].join("\n");

function emptyOrder() {
  return {
    productName: "",
    productUrl: "",
    priceQar: null,
    giftCard: null,
    recipient: "",
    deliveryTime: "",
    stage: "",
    waitingPayment: false,
    closedWindow: ""
  };
}

function clipText(value, max) {
  if (typeof value !== "string") return "";
  const clean = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return clean.length > max ? clean.slice(0, max) : clean;
}

function normalizeOrder(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  let giftCard = null;
  if (src.giftCard === "") giftCard = "";
  else if (typeof src.giftCard === "string") giftCard = clipText(src.giftCard, 500);
  const price = Number(src.priceQar);
  return {
    productName: clipText(src.productName, 80),
    productUrl: safeProductUrl(src.productUrl),
    priceQar: Number.isFinite(price) && price > 0 && price < 100000 ? Math.round(price) : null,
    giftCard,
    recipient: digitsOnly(src.recipient),
    deliveryTime: clipText(src.deliveryTime, 40),
    stage: knownStage(src.stage),
    waitingPayment: src.waitingPayment === true,
    closedWindow: /^\d{4}-\d{2}-\d{2}$/.test(src.closedWindow) ? src.closedWindow : ""
  };
}

function knownStage(value) {
  return value === "greeted" || value === "ask-item" || value === "browsing" || value === "quoted" || value === "gift-ask" || value === "gift-text" || value === "details"
    ? value
    : "";
}

function safeProductUrl(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^https:\/\/graftonflowersqatar\.com\/en\/product\/[a-z0-9-]+$/i.test(text)) return "";
  return text;
}

function digitsOnly(value) {
  const digits = String(value == null ? "" : value).replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return "";
  if (digits.endsWith("33489933") || digits.endsWith("66635344")) return "";
  return digits;
}

function parseCatalog(html) {
  if (typeof html !== "string" || !html) return [];
  const re = /aria-label="([^"]+)" href="(\/en\/product\/[^"]+)"/g;
  const matches = [];
  let found;
  while ((found = re.exec(html))) matches.push(found);
  const products = [];
  const seen = new Set();
  for (let i = 0; i < matches.length; i++) {
    const path = matches[i][2];
    if (seen.has(path)) continue;
    seen.add(path);
    const start = matches[i].index;
    const end = i + 1 < matches.length ? matches[i + 1].index : Math.min(html.length, start + 80000);
    const chunk = html.slice(start, end);
    const name = decodeEntities(matches[i][1]);
    if (!name) continue;
    const image = mediaPath(chunk);
    const price = chunk.match(/QAR\s*([0-9]{2,5})/);
    products.push({
      name,
      path,
      url: SHOP_ORIGIN + path,
      image: image ? SHOP_ORIGIN + image : "",
      priceQar: price ? Number(price[1]) : null
    });
  }
  return products;
}

function mediaPath(chunk) {
  const encoded = chunk.match(/%2Fapi%2Fmedia%2F([a-z0-9-]+)%2F(\d+)\.webp/i);
  if (encoded) return "/api/media/" + encoded[1] + "/" + encoded[2] + ".webp";
  const plain = chunk.match(/\/api\/media\/[a-z0-9-]+\/\d+\.webp/);
  return plain ? plain[0] : "";
}

function decodeEntities(value) {
  return clipText(String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">"), 80);
}

function lookupProduct(name, catalog) {
  const wanted = clipText(name, 80).toLowerCase();
  if (!wanted || !Array.isArray(catalog)) return null;
  for (const product of catalog) {
    if (product && typeof product.name === "string" && product.name.toLowerCase() === wanted) return product;
  }
  return null;
}

function findNamedProducts(text, catalog) {
  const found = [];
  if (!Array.isArray(catalog)) return found;
  for (const product of catalog) {
    if (!product || !product.name) continue;
    const re = new RegExp("\\b" + escapeRegExp(product.name) + "\\b", "i");
    if (re.test(text) && !found.some((item) => item.name === product.name)) found.push(product);
  }
  return found;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function handoverReason(text) {
  const value = String(text || "");
  if (/\brefunds?\b|\bmoney back\b|\breturn my money\b/i.test(value)) return "refund";
  if (/\bcomplaints?\b|\bcomplain(?:ing|ed)?\b|\bunhappy\b|\bdisappointed\b|\bdamaged\b|\bwilted\b|\bterrible service\b|\bworst service\b/i.test(value)) {
    return "complaint";
  }
  if (isMissingOrder(value) || isDeliveryProblem(value)) return "complaint";
  if (/\bcustoms?\b|\bbespoke\b|\bmake (?:this |it |one )?for me\b|\bmake me\b|\bartificial\b|\bgarlands?\b|\bspecial request\b/i.test(value)) {
    return "custom";
  }
  return "";
}

function pauseReason(text) {
  const value = String(text || "");
  if (/\b(?:i(?:'ve| have)? paid|payment (?:is )?done|already paid|just paid|i transferred)\b/i.test(value)) return "paid";
  if (/\b(?:where is my order|track my order|has it been delivered|order status|check my order)\b/i.test(value)) return "order_status";
  if (isMissingOrder(value)) return "order_status";
  return "";
}

function isMissingOrder(text) {
  return /\b(?:did(?:n't| not) receive|have(?:n't| not) received|not received|never (?:arrived|received|came)|missing order|where(?:'s| is) my (?:order|flowers?|bouquet)|order (?:has not|hasn't) (?:arrived|come))\b/i.test(String(text || ""));
}

function isDeliveryProblem(text) {
  const value = String(text || "");
  if (/\b(?:extra|additional)\b.{0,24}\b(?:deliver(?:y)?|charge|riyal|qar)\b/i.test(value)) return true;
  if (/\b(?:deliver(?:y)? charge|charge.{0,20}deliver)/i.test(value)) return true;
  if (/\bnobody (?:was |is )?there\b|\bno one (?:was |is )?there\b|\bnobody (?:at|home)\b/i.test(value)) return true;
  if (/\bwrong (?:location|address|pin)\b|\bcould(?:n't| not) (?:find|deliver)\b/i.test(value)) return true;
  return false;
}

function blockReason(text) {
  return handoverReason(text) || pauseReason(text);
}

function hasArabic(text) {
  return /[\u0600-\u06FF]/.test(String(text || ""));
}

function arabicLetterCount(text) {
  const matches = String(text || "").match(/[\u0600-\u06FF]/g);
  return matches ? matches.length : 0;
}

function latinLetterCount(text) {
  const matches = String(text || "").match(/[A-Za-z]/g);
  return matches ? matches.length : 0;
}

function stripArabicMarks(text) {
  return String(text || "").replace(/[\u064B-\u065F\u0670]/g, "").replace(/\s+/g, " ").trim();
}

function isArabicGreeting(text) {
  const value = stripArabicMarks(text);
  if (!value || value.length > 80) return false;
  return /^(?:السلام عليكم(?: ورحمة الله(?: وبركاته)?)?|وعليكم السلام|مرحبا|مرحباً|هلا(?: والله)?|اهلين|أهلين|اهلا|أهلا|اهلا وسهلا|أهلاً وسهلاً|صباح الخير|مساء الخير|صباح النور|مساء النور|هاي|هلو)(?:$|[!.؟?،,\s])/.test(value);
}

function askedForGiftCard(text) {
  const value = String(text || "");
  return /gift card/i.test(value) || /بطاقة/.test(value);
}

function giftCardTurn(stage, lastShopText) {
  return stage === "gift-ask" || stage === "gift-text" || askedForGiftCard(lastShopText);
}

function arabicConversation(text) {
  if (isArabicGreeting(text)) return true;
  const arabic = arabicLetterCount(text);
  const latin = latinLetterCount(text);
  if (arabic < 8) return false;
  return arabic >= latin;
}

function normalizeLang(value) {
  return value === "ar" ? "ar" : "en";
}

function nextCustomerLang(input) {
  const current = normalizeLang(input && input.currentLang);
  const text = input && typeof input.text === "string" ? input.text : "";
  if (!hasArabic(text)) return current;
  if (current === "ar") return "ar";
  const prior = input && input.priorCustomerMessages === true;
  const stage = input && typeof input.stage === "string" ? input.stage : "";
  const lastShop = input && typeof input.lastShopText === "string" ? input.lastShopText : "";
  if (giftCardTurn(stage, lastShop)) return "en";
  if (!prior) return "ar";
  if (arabicConversation(text)) return "ar";
  return "en";
}

function englishStandIn(text) {
  const value = String(text || "").trim();
  if (!hasArabic(value)) return value;
  const plain = stripArabicMarks(value);
  if (isArabicGreeting(plain)) return "Hello";
  if (/^(?:شكرا|شكراً|مشكور|مشكورين|تسلم|تسلمين)[.!؟?\s]*$/.test(plain)) return "Thank you";
  if (/^(?:اوكي|أوكي|اوك|تم|طيب)[.!؟?\s]*$/.test(plain)) return "Ok";
  if (/^(?:نعم|اي|أي|ايوه|أيوه|ايه|أيه|تمام|حسنا|حسناً)[.!؟?\s]*$/.test(plain)) return "yes";
  if (/^(?:لا|لأ|لاء)[.!؟?\s]*$/.test(plain)) return "no";
  if (/(?:لا أحتاج|ما أحتاج|بدون|ما أبي|ما ابي).{0,24}بطاقة|لا بطاقة/.test(plain)) return "No need gift card";
  if (/(?:أبي|ابي|أبغى|ابغى|أريد|اريد).{0,24}(?:أطلب|اطلب|ورد|زهور)/.test(plain)) return "I want to order flowers";
  if (/(?:بكم|كم السعر|كم سعر)/.test(plain)) return "How much";
  if (/(?:وش عندكم|شو عندكم|ماذا لديكم|ايش عندكم|إيش عندكم)/.test(plain)) return "What do you have";
  return value;
}

function shouldTranslateOutgoing(replyLang, text, link) {
  if (link === true) return false;
  if (normalizeLang(replyLang) !== "ar") return false;
  const value = String(text || "");
  if (!value) return false;
  if (hasArabic(value)) return false;
  return /[A-Za-z]/.test(value);
}

function buildTranslateRequest(input) {
  const direction = input && input.direction === "en-ar" ? "en-ar" : "ar-en";
  const text = clipText(input && input.text, 4096);
  const prompt = direction === "en-ar"
    ? (input && input.bot === true ? BOT_QA_PROMPT : EN_QA_PROMPT)
    : AR_EN_PROMPT;
  return {
    model: validModel(input && input.model),
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: prompt },
      { role: "user", content: text }
    ]
  };
}

function parseTranslation(raw) {
  const parsed = parseModelContent(raw);
  if (!parsed) return "";
  return clipText(typeof parsed.translation === "string" ? parsed.translation : "", 4096);
}

function hasArabicIndicDigits(text) {
  return /[\u0660-\u0669\u06F0-\u06F9]/.test(String(text || ""));
}

function preservedUrls(text) {
  const found = urlsIn(text).map((url) => url.replace(/[.,;:]+$/, ""));
  const www = String(text || "").match(/\bwww\.[^\s)]+/gi) || [];
  for (const url of www) {
    const clean = url.replace(/[.,;:]+$/, "");
    if (found.indexOf(clean) === -1) found.push(clean);
  }
  return found;
}

function preservedProductNames(source, catalog) {
  const names = [];
  const src = String(source || "");
  if (Array.isArray(catalog)) {
    for (const product of catalog) {
      const name = product && typeof product.name === "string" ? product.name : "";
      if (name && new RegExp("\\b" + escapeRegExp(name) + "\\b").test(src) && names.indexOf(name) === -1) {
        names.push(name);
      }
    }
  }
  const words = src.match(/\b[A-Z][A-Za-z0-9'-]{2,}\b/g) || [];
  for (const word of words) {
    if (NAME_STOP.has(word.toLowerCase()) || COMMON_ENGLISH.has(word.toLowerCase())) continue;
    if (/^(The|This|That|These|Those|Please|Would|Hello|Okay|Yes|Kindly|Sorry|Thanks|Thank|Qatar|Call|Send|Visit)$/i.test(word)) continue;
    if (names.indexOf(word) === -1) names.push(word);
  }
  return names;
}

function translationKeepsFacts(source, translated, catalog) {
  const out = String(translated || "");
  if (!out) return false;
  const src = String(source || "");
  if (/\d/.test(src) && hasArabicIndicDigits(out)) return false;
  for (const url of preservedUrls(src)) {
    if (out.indexOf(url) === -1) return false;
  }
  const prices = src.match(/QAR\s*\d+/gi) || [];
  for (const price of prices) {
    if (out.indexOf(price) === -1) return false;
  }
  const phones = src.match(/\+?\d[\d\s-]{6,20}\d/g) || [];
  for (const phone of phones) {
    if (out.indexOf(phone) === -1) return false;
  }
  const orders = src.match(/#?[A-Z]{2,}[A-Z0-9]*-\d+/g) || [];
  for (const order of orders) {
    if (out.indexOf(order) === -1) return false;
  }
  for (const name of preservedProductNames(src, catalog)) {
    if (!new RegExp("\\b" + escapeRegExp(name) + "\\b").test(out)) return false;
  }
  const digits = src.match(/\d+/g) || [];
  for (const amount of digits) {
    if (out.indexOf(amount) === -1) return false;
  }
  return true;
}

function allowedLatinTokens(source, catalog) {
  const allowed = new Set(LATIN_ALLOW);
  const src = String(source || "");
  for (const name of preservedProductNames(src, catalog)) {
    for (const part of String(name).split(/\s+/)) {
      if (part) allowed.add(part.toLowerCase());
    }
  }
  if (Array.isArray(catalog)) {
    for (const product of catalog) {
      const name = product && typeof product.name === "string" ? product.name : "";
      if (!name || !new RegExp("\\b" + escapeRegExp(name) + "\\b").test(src)) continue;
      for (const part of name.split(/\s+/)) {
        if (part) allowed.add(part.toLowerCase());
      }
    }
  }
  const urls = preservedUrls(src);
  for (const url of urls) {
    const bits = String(url).match(/[A-Za-z0-9._-]+/g) || [];
    for (const bit of bits) allowed.add(bit.toLowerCase());
  }
  return allowed;
}

function leftoverEnglishWords(source, translated, catalog) {
  let text = String(translated || "");
  for (const url of preservedUrls(text).concat(preservedUrls(source))) {
    text = text.split(url).join(" ");
  }
  text = text.replace(/\bwww\.[^\s)]+/gi, " ");
  text = text.replace(/QAR\s*\d+/gi, " ");
  text = text.replace(/\+?\d[\d\s-]{6,20}\d/g, " ");
  text = text.replace(/#?[A-Z]{2,}[A-Z0-9]*-\d+/g, " ");
  const allowed = allowedLatinTokens(source, catalog);
  const words = text.match(/[A-Za-z]{2,}/g) || [];
  const leftover = [];
  for (const word of words) {
    if (allowed.has(word.toLowerCase())) continue;
    leftover.push(word);
  }
  return leftover;
}

function translationIsCleanArabic(source, translated, catalog) {
  return leftoverEnglishWords(source, translated, catalog).length === 0;
}

function validTranslation(source, translated, direction, catalog) {
  const text = clipText(translated, 4096);
  if (!text) return false;
  if (!translationKeepsFacts(source, text, catalog)) return false;
  if (direction === "en-ar" && /[A-Za-z]/.test(String(source || "")) && !hasArabic(text)) return false;
  if (direction === "en-ar" && !translationIsCleanArabic(source, text, catalog)) return false;
  if (containsPaymentLink(text) && !containsPaymentLink(source)) return false;
  return true;
}

function windowOpen(messageTime, now) {
  const t = Number(messageTime);
  const current = Number(now);
  if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(current)) return false;
  if (t > current + 5 * 60 * 1000) return false;
  return current - t <= WINDOW_MS;
}

function qatarHour(date) {
  const value = date instanceof Date ? date : new Date(date);
  const shifted = new Date(value.getTime() + 3 * 60 * 60 * 1000);
  return shifted.getUTCHours();
}

function greetingFor(date) {
  const hour = qatarHour(date);
  if (hour >= 5 && hour < 12) return "Hello, good morning.";
  if (hour >= 12 && hour < 17) return "Hello, good afternoon.";
  return "Hello, good evening.";
}

function afterClose(date) {
  const hour = qatarHour(date);
  return hour >= 21 || hour < 8;
}

function comingDelivery(date) {
  return qatarHour(date) >= 21 ? "10 AM tomorrow" : "10 AM this morning";
}

function closedWindowKey(date) {
  if (!afterClose(date)) return "";
  const shifted = new Date(date.getTime() + 3 * 60 * 60 * 1000);
  let day = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  if (shifted.getUTCHours() < 8) day -= 24 * 60 * 60 * 1000;
  const stamp = new Date(day);
  const month = String(stamp.getUTCMonth() + 1).padStart(2, "0");
  const dateNum = String(stamp.getUTCDate()).padStart(2, "0");
  return stamp.getUTCFullYear() + "-" + month + "-" + dateNum;
}

function toldClosed(order, now) {
  const key = closedWindowKey(now);
  return Boolean(key && order && order.closedWindow === key);
}

function openerIndex(date) {
  return qatarHour(date) % OPENERS.length;
}

function urlsIn(text) {
  return String(text || "").match(/https?:\/\/[^\s)]+/gi) || [];
}

function isAllowedShopUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  const path = (parsed.pathname + parsed.search + parsed.hash).toLowerCase();
  if (path.includes("checkout") || path.includes("order_id=") || path.includes("access=") || /\/order\/[a-z0-9]/.test(path)) {
    return false;
  }
  if (host === "graftonflowersqatar.com" || host === "www.graftonflowersqatar.com") return true;
  if ((host === "instagram.com" || host === "www.instagram.com") && /graftonflowers_qatar/i.test(path)) return true;
  return false;
}

function containsPaymentLink(text) {
  const value = String(text || "");
  if (/6663\s*5344|66635344/.test(value)) return true;
  if (/\bwa\.me\b/i.test(value)) return true;
  for (const url of urlsIn(value)) {
    if (!isAllowedShopUrl(url)) return true;
  }
  return false;
}

function isSafeBotText(text) {
  const value = clipText(text, 4096);
  if (!value) return false;
  return !containsPaymentLink(value);
}

function redactForModel(text) {
  return String(text || "").replace(/https?:\/\/[^\s)]+/gi, (url) => (isAllowedShopUrl(url) ? url : "[link removed]"));
}

function giftCardDeclined(text) {
  return /\b(?:no need (?:a )?(?:gift )?card|no gift card|without (?:a )?(?:gift )?card|don'?t (?:need|want) (?:a )?(?:gift )?card|no card|card (?:is )?not needed)\b/i.test(String(text || ""));
}

function extractRecipient(text) {
  const matches = String(text || "").match(/\+?\d[\d\s-]{6,20}\d/g) || [];
  for (const raw of matches) {
    const digits = digitsOnly(raw);
    if (digits) return digits;
  }
  return "";
}

function extractDeliveryTime(text) {
  const value = String(text || "");
  const ampm = value.match(/\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
  if (ampm) {
    const hour = Number(ampm[1]);
    if (hour >= 1 && hour <= 12) {
      const suffix = ampm[3].replace(/\./g, "").toLowerCase();
      return ampm[1] + (ampm[2] ? ":" + ampm[2] : "") + " " + suffix;
    }
  }
  const clock = value.match(/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/);
  if (clock) return clock[0];
  const at = value.match(/\b(?:at|around|by|before)\s+([01]?\d|2[0-3])\b(?!\s*(?:a\.?m\.?|p\.?m\.?|\d))/i);
  if (at) return at[1];
  return "";
}

function giftCardFromMessage(text, order) {
  if (giftCardDeclined(text) || looksLikeOrderConfirm(text) || isPriceQuestion(text)) return giftCardDeclined(text) ? "" : null;
  let value = String(text || "");
  value = value.replace(/\+?\d[\d\s-]{6,20}\d/g, " ");
  value = value.replace(/\b\d{1,2}:\d{2}\b/g, " ");
  value = value.replace(/\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b/gi, " ");
  value = value.replace(/\b(?:at|around|by|before)\s+\d{1,2}\b/gi, " ");
  if (order && order.productName) {
    value = value.replace(new RegExp("\\b" + escapeRegExp(order.productName) + "\\b", "ig"), " ");
  }
  value = value.replace(/\b(?:i want|i would like|i'd like|this one|that one|please|kindly|can i order|do you have|is it|is this|how much|how many|available|the arrangement|arrangements?|bouquet|flowers?|order|today|delivery|time|gift card|message)\b/gi, " ");
  value = value.replace(/[?!.]+/g, " ");
  value = value.replace(/\s+/g, " ").trim();
  if (!isGiftCardText(value)) return null;
  const asking = /\?|\b(?:available|how much|do you have)\b/i.test(String(text || ""));
  if (asking && value.length < 24) return null;
  return value.slice(0, 500);
}

function isGiftCardText(text) {
  const value = text.trim();
  if (value.length < 8) return false;
  if (/[?]/.test(value)) return false;
  if (/^(?:ok|okay|yes|yeah|yep|sure|thanks|thank you|hi|hello|good morning|good evening|good afternoon)[.!\s]*$/i.test(value)) {
    return false;
  }
  if (/\b(?:available|how much|payment link|checkout|refund|complaint)\b/i.test(value)) return false;
  return true;
}

function absorbDetails(order, text, allowCard) {
  const declined = giftCardDeclined(text);
  if (declined) order.giftCard = "";
  const phone = extractRecipient(text);
  if (phone) order.recipient = phone;
  const time = extractDeliveryTime(text);
  if (time) order.deliveryTime = time;
  if (allowCard && order.giftCard === null && !declined) {
    const card = giftCardFromMessage(text, order);
    if (card) order.giftCard = card;
  }
  return { declined };
}

function detailsComplete(order) {
  return Boolean(order.productName) && order.giftCard !== null && order.recipient.length >= 8 && Boolean(order.deliveryTime);
}

function missingDetails(order) {
  const missing = [];
  if (order.giftCard === null) missing.push("giftCard");
  if (!order.recipient || order.recipient.length < 8) missing.push("recipient");
  if (!order.deliveryTime) missing.push("time");
  return missing;
}

function joinAnd(items) {
  if (items.length <= 1) return items[0] || "";
  if (items.length === 2) return items[0] + " and " + items[1];
  return items.slice(0, -1).join(", ") + ", and " + items[items.length - 1];
}

function formatProduct(product) {
  if (!product) return "";
  return product.priceQar ? product.name + " (QAR " + product.priceQar + ")" : product.name;
}

function withTone(body, input) {
  const lines = [];
  if (input && input.firstReply) lines.push(greetingFor(input.now || new Date()));
  lines.push(body);
  return lines.join("\n");
}

function askSentence(missing) {
  if (missing.length === 1 && missing[0] === "time") return "What time would you like it delivered?";
  if (missing.length === 1 && missing[0] === "recipient") return "Kindly share the recipient's mobile number.";
  if (missing.length === 1 && missing[0] === "giftCard") {
    return "Kindly share your gift card message. If you do not need a gift card, let me know.";
  }
  const parts = [];
  if (missing.indexOf("giftCard") !== -1) parts.push("your gift card message");
  if (missing.indexOf("recipient") !== -1) parts.push("the recipient's mobile number");
  if (missing.indexOf("time") !== -1) parts.push("the time you would like it delivered");
  let sentence = "Kindly share " + joinAnd(parts) + ".";
  if (missing.indexOf("giftCard") !== -1) sentence += " If you do not need a gift card, let me know.";
  return sentence;
}

function closedLine(now) {
  const when = comingDelivery(now);
  const day = qatarHour(now) >= 21 ? "tomorrow" : "this morning";
  return "We are closed at the moment, but you can place an order now and it can be delivered " + day + ". Delivery starts from " + when + ". Would you like to visit " + WEBSITE_URL + " to make the purchase?";
}

function deliveryAsk(now, order) {
  const when = afterClose(now)
    ? "Delivery starts from " + comingDelivery(now) + "."
    : "It'll be delivered today.";
  const missing = [];
  if (!order.recipient) missing.push("the recipient's mobile number");
  if (!order.deliveryTime) missing.push("the time you would like it delivered");
  if (!missing.length) return when;
  return when + " Could you share " + joinAnd(missing) + "?";
}

function asapLine(now) {
  if (afterClose(now)) return closedLine(now);
  return "Okay, sure, but we do have a standard delivery time of 90 minutes, but we will try and deliver it as soon as possible.";
}

function giftAskText(order) {
  const lines = [];
  if (order.productName) {
    const price = order.priceQar ? " (QAR " + order.priceQar + ")" : "";
    lines.push(order.productName + " is available" + price + ".");
  }
  lines.push("Would you like to have a gift card message sent across?");
  return lines.join(" ");
}

function priceQuoteText(order) {
  const name = order.productName || "That arrangement";
  const cost = order.priceQar ? name + " is QAR " + order.priceQar + "." : name + " is available.";
  return cost + " Would you like to order it?";
}

function clockPhrase(value) {
  const match = String(value || "").match(/\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
  if (!match) return "";
  return match[1] + (match[2] ? ":" + match[2] : "") + " " + match[3].replace(/\./g, "").toLowerCase();
}

function deliveryMinutes(value) {
  const phrase = clockPhrase(value);
  const match = phrase.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  if (hour < 1 || hour > 12) return null;
  if (match[3] === "pm" && hour < 12) hour += 12;
  if (match[3] === "am" && hour === 12) hour = 0;
  return hour * 60 + minute;
}

function closedDeliverySentence(order, now) {
  const day = qatarHour(now) >= 21 ? "tomorrow" : "this morning";
  const minutes = deliveryMinutes(order && order.deliveryTime);
  if (minutes != null && minutes >= 10 * 60) {
    return "We'll deliver it " + day + " at " + clockPhrase(order.deliveryTime) + ".";
  }
  return "Delivery starts from " + comingDelivery(now) + ".";
}

function paymentSoonText(order, now) {
  const lines = [];
  if (order.deliveryTime && /as soon as possible/i.test(order.deliveryTime) && !afterClose(now)) lines.push(asapLine(now));
  else if (afterClose(now)) lines.push(closedDeliverySentence(order, now));
  else if (order.deliveryTime) lines.push("It'll be delivered today at " + order.deliveryTime + ".");
  else lines.push("It'll be delivered today.");
  lines.push(PAYMENT_SOON);
  return lines.join("\n");
}

function unavailableText(suggestions) {
  const lines = ["Unfortunately this arrangement is unavailable at the moment."];
  if (suggestions.length) {
    lines.push("These are the arrangements we have available now: " + suggestions.map(formatProduct).join(", ") + ". Please let me know which one you would like to order.");
  }
  lines.push(WEBSITE_LINE);
  lines.push(WEBSITE_HELP);
  return lines.join("\n");
}

function openingBody(now) {
  const lines = [];
  if (afterClose(now)) lines.push(closedLine(now));
  lines.push(OPENERS[openerIndex(now)]);
  return lines.join("\n");
}

function sampleArrangements(catalog) {
  const list = (catalog || []).filter((product) => product && product.name);
  if (list.length <= 3) return list.slice();
  const sorted = list.slice().sort((a, b) => (a.priceQar || 0) - (b.priceQar || 0));
  const mid = sorted[Math.floor(sorted.length / 2)];
  const picked = [];
  for (const product of [sorted[0], mid, sorted[sorted.length - 1]]) {
    if (product && !picked.some((item) => item.name === product.name)) picked.push(product);
  }
  return picked;
}

function orderIntentBody(catalog, now, order) {
  const lines = ["What would you like to order?"];
  const samples = sampleArrangements(catalog);
  if (samples.length) lines.push("These are available: " + samples.map(formatProduct).join(", ") + ".");
  lines.push("There are a lot more arrangements on the website.");
  lines.push(WEBSITE_URL);
  if (afterClose(now) && !toldClosed(order, now)) {
    return "We're closed for tonight, but I can take your order now for delivery tomorrow from 10 AM.\n" + lines.join("\n");
  }
  return lines.join("\n");
}

function photoText() {
  return "You can see the photos on " + WEBSITE_URL + ".";
}

function tonightText() {
  return "Sorry, we can't deliver tonight as we're closed. Delivery starts from 10 AM tomorrow.";
}

function browseText(products) {
  const lines = [];
  if (products.length) {
    lines.push("These are available: " + products.map(formatProduct).join(", ") + ".");
    lines.push("Would you like to place an order?");
  }
  lines.push("There are a lot more arrangements on the website. Would you like to see some?");
  lines.push(WEBSITE_URL);
  return lines.join("\n");
}

function shopText() {
  return [
    "Unfortunately, we do not have a physical store. At the moment, we are only available for delivery.",
    WEBSITE_LINE,
    WEBSITE_HELP
  ].join("\n");
}

function whichText(products) {
  return "Please let me know which one you would like to order: " + products.map(formatProduct).join(", ") + ".";
}

function isGreetingOnly(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 80) return false;
  if (/\b(?:order|flower|bouquet|available|price|refund|complaint|picture|photo)\b/i.test(value)) return false;
  if (isThanks(value) || isOkAck(value) || isStatusUpdate(value)) return false;
  if (/^(?:hi|hello|hey|good\s+(?:morning|afternoon|evening|day)|salam|salaam)[!.?\s,]*$/i.test(value)) return true;
  if (/^(?:hi|hello|hey)[,!.\s]+how(?:'s|s| is) it going[!.?\s]*$/i.test(value)) return true;
  if (/^how(?:'s|s| is) it going[!.?\s]*$/i.test(value)) return true;
  if (isArabicGreeting(value)) return true;
  return false;
}

function isYes(text) {
  return /^(?:yes|yeah|yep|yup|sure|please)[.!\s]*$/i.test(String(text || "").trim());
}

function isOkAck(text) {
  return /^(?:ok|okay|okey|k|alright|all right)[.!\s]*$/i.test(String(text || "").trim());
}

function isThanks(text) {
  return /^(?:thanks|thank you|thank u|thank yo|thx|ty)(?:\s+(?:so much|a lot))?[.!\s]*$/i.test(String(text || "").trim());
}

function isStatusUpdate(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value || value.length > 80) return false;
  if (/^(?:done|sent|already sent)[.!\s]*$/i.test(value)) return true;
  if (/^(?:i(?:'ve| have)? )?already (?:send|sent)(?: it| that| this)?[.!\s]*$/i.test(value)) return true;
  if (/^\d{3,6}\s+done[.!\s]*$/i.test(value)) return true;
  if (/^(?:order\s+)?(?:#?\d{3,6}|[A-Z]{2,}-\d+)\s+done[.!\s]*$/i.test(value)) return true;
  return false;
}

function isConfirmQuestion(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value || value.length > 80) return false;
  if (isPriceQuestion(value) || wantsToBrowse(value) || wantsGeneralOrder(value)) return false;
  return /(?:\bright|\bcorrect|\byes)\s*\??$/i.test(value) && !/^(?:yes|yeah|yep|yup)[.!\s]*$/i.test(value);
}

function asksAboutCard(text) {
  return /^(?:asking (?:for )?(?:a |the )?(?:gift )?card|(?:gift )?card\??|the card\??)$/i.test(String(text || "").trim());
}

function askingAboutArrangement(text, hasImage, catalog) {
  if (hasImage) return true;
  if (findNamedProducts(text, catalog).length) return true;
  if (isPriceQuestion(text) || wantsThis(text) || refersToSpecificArrangement(text, catalog)) return true;
  return /\b(?:available|do you have|is this|is that|this one|that one)\b/i.test(String(text || ""));
}

function collectingOrder(order) {
  const stage = order && order.stage ? order.stage : "";
  return stage === "quoted" || stage === "gift-ask" || stage === "gift-text" || stage === "details";
}

function isPriceQuestion(text) {
  return /\b(?:how much|what(?:'s| is) the price|price of|what does .{0,40} cost)\b/i.test(String(text || ""));
}

function looksLikeOrderConfirm(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value || value.length > 80) return false;
  if (isYes(value) || isOkAck(value)) return true;
  return /^(?:ok(?:ay)?[,!]?\s+)?(?:i(?:'ll| will) (?:take|have) (?:it|that|this|the \w+)|i want (?:it|that|this|the \w+)|i(?:'d| would) like (?:it|that|this|the \w+)|can i get (?:it|that|the \w+)|let'?s go with (?:it|that|this|the \w+)|yes(?: please)?)[.!\s]*$/i.test(value);
}

function isBareProductPick(text, catalog) {
  if (isPriceQuestion(text)) return false;
  const named = findNamedProducts(text, catalog);
  if (named.length !== 1) return false;
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (/\b(?:i(?:'ll| will) have|i(?:'d| would) like|i want|let'?s go with|that one|this one)\b/i.test(value)) return true;
  const rest = value
    .replace(new RegExp("\\b" + escapeRegExp(named[0].name) + "\\b", "ig"), " ")
    .replace(/\b(?:please|thanks|thank you|ok|okay|yes|yeah|the|a)\b/gi, " ")
    .replace(/[^a-z0-9\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return rest === "";
}

function wantsGeneralOrder(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value || value.length > 180) return false;
  const stripped = value
    .replace(/^(?:hi|hello|hey|good\s+(?:morning|afternoon|evening|day))[,!.\s]+/i, "")
    .replace(/\s+(?:for\s+)?(?:tomorrow|today|tonight)\b/ig, "");
  return /^(?:i want to order(?:\s+(?:some\s+)?(?:flowers?|a bouquet))?|i(?:'d| would) like to order(?:\s+(?:some\s+)?(?:flowers?|a bouquet))?|can i order(?:\s+(?:some\s+)?flowers?)?|i want to send(?:\s+(?:some\s+)?flowers?)?|i(?:'d| would) like to send(?:\s+(?:some\s+)?flowers?)?|order please|please order)[.!?\s]*$/i.test(stripped);
}

function refersToSpecificArrangement(text, catalog) {
  if (findNamedProducts(text, catalog).length) return true;
  if (/\b(?:this|that)\s+(?:one|arrangement|bouquet|flower|design)\b/i.test(text)) return true;
  if (/\b(?:this one|that one)\b/i.test(text)) return true;
  if (/https?:\/\/\S+/i.test(text)) return true;
  return false;
}

function wantsToBrowse(text) {
  return /\b(?:what (?:do )?you have|can i see|show me what|see what you have|what(?:'s| is) available|what can i (?:order|get)|catalogue|catalog)\b/i.test(String(text || ""));
}

function wantsPhotos(text) {
  return /\b(?:photos?|pictures?|pics|images?)\b/i.test(String(text || ""));
}

function asksTiming(text) {
  return /\b(?:tonight|how soon|how long|what time|when\b|right now|can (?:it|they|this) come|deliver tonight|come tonight)\b/i.test(String(text || ""));
}

function isShortAck(text) {
  return /^(?:ok|okay|okey|k|sure|alright|all right|one sec|one second|one moment|hold on|got it|cool|thanks|thank you|thank u|thank yo)[.!\s]*$/i.test(String(text || "").trim());
}

function wantsThis(text) {
  return /\b(?:this is what i want|i want this|i'?ll take this|i will take this|i'?ll have this|yep this|yes this|this one|that one|i'?d like this|i would like this)\b/i.test(String(text || ""));
}

function isAsap(text) {
  return /\b(?:as soon as possible|asap|as soon as you can|right away)\b/i.test(String(text || ""));
}

function isShopQuestion(text) {
  return /\b(?:physical store|where (?:are|is) (?:the |your )?(?:shop|store)|do you have a (?:shop|store)|st\.?\s*regis)\b/i.test(String(text || ""));
}

function applyProduct(order, product) {
  order.productName = product.name;
  order.productUrl = safeProductUrl(product.url);
  order.priceQar = product.priceQar || null;
}

function finishOrder(order, tone) {
  if (!detailsComplete(order)) return null;
  order.stage = "details";
  order.waitingPayment = true;
  const decision = sendDecision(order, withTone(paymentSoonText(order, tone.now), tone), "human", "Payment", "Waiting for a person to send the payment link. Bot paused.");
  decision.waitingPayment = true;
  return decision;
}

function logisticsReply(order, tone, asap) {
  const done = finishOrder(order, tone);
  if (done) return done;
  const lines = [];
  if (order.giftCard === "") lines.push("Okay, noted.");
  if (asap) lines.push(asapLine(tone.now));
  lines.push(deliveryAsk(tone.now, order));
  return sendDecision(order, withTone(lines.join("\n"), tone));
}

function rememberLogistics(order, text) {
  const declined = giftCardDeclined(text);
  if (declined) order.giftCard = "";
  const phone = extractRecipient(text);
  if (phone) order.recipient = phone;
  if (isAsap(text)) order.deliveryTime = "as soon as possible";
  else {
    const time = extractDeliveryTime(text);
    if (time) order.deliveryTime = time;
  }
  return { declined, asap: isAsap(text) };
}

function sendDecision(order, text, mode, label, note) {
  if (order && order._window && /closed|10\s*AM/i.test(String(text))) order.closedWindow = order._window;
  if (order) delete order._window;
  return {
    needsModel: false,
    action: "send",
    order,
    text,
    mode: mode || "bot",
    label: label || "",
    note: note || "",
    reason: ""
  };
}

function handoverText(reason) {
  if (reason === "refund") return "I'll check that refund with the team.";
  if (reason === "custom") return "I'll check that request with the team.";
  if (reason === "paid") return "Thanks, I'll check the payment with the team.";
  if (reason === "order_status" || reason === "complaint") return "I'll check that for you.";
  return "I'll check that for you.";
}

function handoverDecision(order, reason) {
  if (order) delete order._window;
  const notes = {
    complaint: "Complaint handed to the team. Bot paused.",
    refund: "Refund request handed to the team. Bot paused.",
    custom: "Custom request handed to the team. Bot paused.",
    paid: "Customer says they paid. Bot paused.",
    order_status: "Order update handed to the team. Bot paused."
  };
  const labels = {
    complaint: "Complaint",
    refund: "Complaint",
    paid: "Payment",
    order_status: "Order help"
  };
  return {
    needsModel: false,
    action: "handover",
    order,
    text: handoverText(reason),
    mode: "human",
    label: labels[reason] || "",
    note: notes[reason] || "Handed to the team. Bot paused.",
    reason
  };
}

function suggestionProducts(names, catalog) {
  const picked = [];
  const list = Array.isArray(names) ? names : [];
  for (const name of list) {
    const product = lookupProduct(name, catalog);
    if (product && !picked.some((item) => item.name === product.name)) picked.push(product);
    if (picked.length === 3) return picked;
  }
  if (picked.length) return picked;
  return (catalog || []).slice(0, 3);
}

function applyModelResult(parsed, catalog) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { action: "fallback" };
  const action = String(parsed.action || "");
  if (action === "handover_complaint") return { action: "handover", reason: "complaint" };
  if (action === "handover_refund") return { action: "handover", reason: "refund" };
  if (action === "handover_custom") return { action: "handover", reason: "custom" };
  const product = lookupProduct(parsed.productName, catalog);
  const suggestions = suggestionProducts(parsed.suggestions, catalog);
  if (parsed.available === true && product) return { action: "available", product };
  if (parsed.available === false) return { action: "unavailable", suggestions };
  return { action: "fallback" };
}

function startGift(order, tone) {
  order.stage = "gift-ask";
  return sendDecision(order, withTone(giftAskText(order), tone));
}

function resolveTurn(input) {
  const text = typeof input.text === "string" ? input.text : "";
  const tone = {
    firstReply: input.firstReply === true,
    now: input.now || new Date()
  };
  const order = normalizeOrder(input.order);
  order._window = closedWindowKey(tone.now);
  const catalog = Array.isArray(input.catalog) ? input.catalog : [];
  const reason = blockReason(text);
  if (reason) return handoverDecision(order, reason);
  if (input.type === "reaction" || input.type === "system" || input.type === "location" || input.type === "live_location") {
    return { needsModel: false, action: "ignore", order, text: "", mode: "bot", label: "", note: "", reason: "" };
  }
  if (input.type === "audio" || text === "Voice message") {
    return sendDecision(order, withTone("Kindly type your message so we can assist you.", tone));
  }
  if (isShopQuestion(text)) return sendDecision(order, withTone(shopText(), tone));

  if (!collectingOrder(order) && !input.hasImage) {
    if (isThanks(text)) return sendDecision(order, "You're welcome!");
    if (isStatusUpdate(text)) return sendDecision(order, /done/i.test(text) ? "Ok" : "Thanks");
    if (isOkAck(text)) return sendDecision(order, "Okay");
    if (asksAboutCard(text)) return sendDecision(order, "Do you mean a gift card message?");
    if (isConfirmQuestion(text) && !findNamedProducts(text, catalog).length) {
      return sendDecision(order, "I'll check that for you.");
    }
  }

  if (order.stage === "gift-text") {
    if (giftCardDeclined(text)) {
      order.giftCard = "";
      order.stage = "details";
      const remembered = rememberLogistics(order, text);
      return logisticsReply(order, tone, remembered.asap);
    }
    if (isYes(text) || looksLikeOrderConfirm(text)) return sendDecision(order, withTone("Kindly type the gift card message.", tone));
    const card = giftCardFromMessage(text, order) || clipText(text, 500);
    if (card && !isYes(card)) order.giftCard = card;
    order.stage = "details";
    const remembered = rememberLogistics(order, text);
    return logisticsReply(order, tone, remembered.asap);
  }

  if (order.stage === "gift-ask" || (order.productName && order.giftCard === null && order.stage !== "details" && order.stage !== "quoted" && order.stage !== "browsing" && order.stage !== "greeted" && order.stage !== "ask-item")) {
    if (giftCardDeclined(text) || (order.stage === "gift-ask" && /\bno\b/i.test(text) && text.length < 40 && !looksLikeOrderConfirm(text))) {
      order.giftCard = "";
      order.stage = "details";
      const remembered = rememberLogistics(order, text);
      return logisticsReply(order, tone, remembered.asap);
    }
    if (order.stage === "gift-ask" && (isYes(text) || isOkAck(text) || /^(?:yes|yeah|yep|sure)(?:[,.\s]+(?:please|i do|gift card))?[.!\s]*$/i.test(text))) {
      order.stage = "gift-text";
      return sendDecision(order, withTone("Kindly type the gift card message.", tone));
    }
    const card = giftCardFromMessage(text, order);
    if (card) {
      order.giftCard = card;
      order.stage = "details";
      const remembered = rememberLogistics(order, text);
      return logisticsReply(order, tone, remembered.asap);
    }
    if (order.stage === "gift-ask") {
      order.giftCard = "";
      order.stage = "details";
      const remembered = rememberLogistics(order, text);
      return logisticsReply(order, tone, remembered.asap);
    }
  }

  if (order.stage === "details" || (order.productName && order.giftCard !== null)) {
    order.stage = "details";
    if (isShortAck(text) && !detailsComplete(order)) {
      return sendDecision(order, "Thanks, I'll wait for those details.");
    }
    const remembered = rememberLogistics(order, text);
    if (order.giftCard === null) {
      const card = giftCardFromMessage(text, order);
      if (card) order.giftCard = card;
    }
    return logisticsReply(order, tone, remembered.asap);
  }

  if (asksTiming(text) && !input.hasImage && afterClose(tone.now)) {
    return sendDecision(order, withTone(tonightText(), tone));
  }

  if (wantsPhotos(text) && !input.hasImage) {
    const body = toldClosed(order, tone.now) ? photoText() : closedLine(tone.now) + "\n" + photoText();
    order.stage = order.stage || "browsing";
    return sendDecision(order, withTone(body, tone));
  }

  if (wantsToBrowse(text) && !input.hasImage && !isPriceQuestion(text)) {
    order.stage = "browsing";
    order.productName = "";
    order.priceQar = null;
    return sendDecision(order, withTone(browseText(sampleArrangements(catalog)), tone));
  }

  if (isPriceQuestion(text) && !input.hasImage) {
    const priced = findNamedProducts(text, catalog);
    if (priced.length > 1) return sendDecision(order, withTone(whichText(priced), tone));
    const product = priced[0] || lookupProduct(order.productName, catalog);
    if (product) {
      applyProduct(order, product);
      order.stage = "quoted";
      order.giftCard = null;
      return sendDecision(order, withTone(priceQuoteText(order), tone));
    }
  }
  if (isPriceQuestion(text) && input.hasImage && input.model === undefined) {
    delete order._window;
    return { needsModel: true, action: "model", order, text: "", mode: "bot", label: "", note: "", reason: "" };
  }

  if (order.stage === "quoted" && order.productName && !isPriceQuestion(text)) {
    const picked = looksLikeOrderConfirm(text) || wantsThis(text) || isBareProductPick(text, catalog);
    const answered = giftCardDeclined(text) || extractRecipient(text) || extractDeliveryTime(text) || isAsap(text) || giftCardFromMessage(text, order);
    if (picked && !answered) return startGift(order, tone);
    if (picked || answered) {
      absorbDetails(order, text, true);
      if (isAsap(text)) order.deliveryTime = "as soon as possible";
      if (order.giftCard === null) return startGift(order, tone);
      order.stage = "details";
      return logisticsReply(order, tone, isAsap(text));
    }
  }

  const named = findNamedProducts(text, catalog);
  if (named.length > 1) return sendDecision(order, withTone(whichText(named), tone));
  if (named.length === 1) {
    applyProduct(order, named[0]);
    if (input.hasImage || wantsThis(text) || looksLikeOrderConfirm(text) || isBareProductPick(text, catalog)) return startGift(order, tone);
    order.stage = "quoted";
    order.giftCard = null;
    return sendDecision(order, withTone(priceQuoteText(order), tone));
  }
  if (order.productName && (wantsThis(text) || input.hasImage)) return startGift(order, tone);

  if (!order.productName && !input.hasImage && wantsGeneralOrder(text)) {
    order.stage = "ask-item";
    return sendDecision(order, withTone(orderIntentBody(catalog, tone.now, order), tone));
  }
  if (!order.productName && isYes(text) && !input.hasImage) {
    order.stage = "ask-item";
    return sendDecision(order, withTone("What would you like to order?", tone));
  }
  if (isGreetingOnly(text) && !input.hasImage) {
    order.stage = "greeted";
    return sendDecision(order, withTone(openingBody(tone.now), tone));
  }
  if (input.model === undefined) {
    delete order._window;
    return { needsModel: true, action: "model", order, text: "", mode: "bot", label: "", note: "", reason: "" };
  }

  const applied = applyModelResult(input.model, catalog);
  if (applied.action === "handover") return handoverDecision(order, applied.reason);
  if ((applied.action === "available" || applied.action === "fallback") && input.hasImage && isPriceQuestion(text) && !applied.product) {
    return sendDecision(order, withTone("Kindly send the photo again, or tell us the name of the arrangement.\n" + WEBSITE_LINE, tone));
  }
  if (applied.action === "available" && input.imageMissing && !findNamedProducts(text, catalog).length) {
    return sendDecision(order, withTone("Kindly send the photo again, or tell us the name of the arrangement.\n" + WEBSITE_LINE, tone));
  }
  if (applied.action === "available") {
    if (!askingAboutArrangement(text, input.hasImage, catalog) && !isPriceQuestion(text)) {
      order.stage = order.stage || "greeted";
      return sendDecision(order, withTone("How can I help you?", tone));
    }
    applyProduct(order, applied.product);
    if (isPriceQuestion(text)) {
      order.stage = "quoted";
      order.giftCard = null;
      return sendDecision(order, withTone(priceQuoteText(order), tone));
    }
    return startGift(order, tone);
  }
  if (applied.action === "unavailable") {
    if (isConfirmQuestion(text) || isThanks(text) || isOkAck(text) || isStatusUpdate(text) || asksAboutCard(text)) {
      return sendDecision(order, withTone(isThanks(text) ? "You're welcome!" : "I'll check that for you.", tone));
    }
    if (!input.hasImage && !refersToSpecificArrangement(text, catalog)) {
      order.stage = "ask-item";
      return sendDecision(order, withTone(orderIntentBody(catalog, tone.now, order), tone));
    }
    order.stage = "browsing";
    return sendDecision(order, withTone(unavailableText(applied.suggestions), tone));
  }
  order.stage = order.stage || "greeted";
  return sendDecision(order, withTone(openingBody(tone.now), tone));
}

function intentionalHuman(chat) {
  if (!chat || chat.mode !== "human") return false;
  if (chat.waitingPayment === true) return true;
  const order = chat.order && typeof chat.order === "object" ? chat.order : null;
  if (order && order.waitingPayment === true) return true;
  const notes = Array.isArray(chat.notes) ? chat.notes : [];
  let latest = "";
  for (const note of notes) {
    const text = note && typeof note.text === "string" ? note.text.trim() : "";
    if (/took over this chat/.test(text) || /Bot paused/.test(text)) latest = "human";
    else if (/handed back to the bot\.$/i.test(text)) latest = "bot";
  }
  return latest === "human";
}

function shouldNudge(chat, now, delayMs) {
  if (!chat || chat.mode === "human" || chat.waitingPayment) return false;
  if (chat.nudgeSent) return false;
  const order = chat.order && typeof chat.order === "object" ? chat.order : null;
  if (order && order.waitingPayment) return false;
  if (order && order.productName && order.giftCard !== null && order.recipient && order.deliveryTime) return false;
  const lastBot = Number(chat.lastBotAt);
  const lastCustomer = Number(chat.lastCustomerAt);
  if (!lastBot || !lastCustomer) return false;
  if (lastCustomer > lastBot) return false;
  if (!windowOpen(lastCustomer, now)) return false;
  return now - lastBot >= delayMs;
}

function nudgeText() {
  return NUDGE_TEXT;
}

function parseModelContent(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  const attempts = [trimmed];
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) attempts.push(fenced[1]);
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) attempts.push(trimmed.slice(start, end + 1));
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch (err) {
      // Try the next shape. A bad model reply must not be sent to the customer.
    }
  }
  return null;
}

function completionText(body) {
  const choice = body && Array.isArray(body.choices) ? body.choices[0] : null;
  const message = choice && choice.message;
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content.map((part) => (part && typeof part.text === "string" ? part.text : "")).join("");
  }
  return "";
}

function buildModelRequest(input) {
  const catalog = Array.isArray(input.catalog) ? input.catalog : [];
  const lines = (Array.isArray(input.transcript) ? input.transcript : []).slice(-12).map((item) => {
    const who = item && item.from === "agent" ? "Grafton" : item && item.from === "system" ? "Note" : "Customer";
    return who + ": " + redactForModel(item && item.text);
  });
  const catalogLines = catalog.map((product) => "- " + formatProduct(product) + " " + (product.url || ""));
  const lessonBlock = typeof input.lessonBlock === "string" ? input.lessonBlock.trim() : "";
  const messages = [{
    role: "system",
    content: SYSTEM_PROMPT + "\n\nCatalog:\n" + (catalogLines.join("\n") || "- none loaded") + (lessonBlock ? "\n\n" + lessonBlock : "")
  }];
  let prologue = (lines.join("\n") || "Customer: (empty)") + "\n\nReply as JSON only.";
  if (input.imageMissing) {
    prologue += "\nThe customer sent a photo that could not be loaded. Set available to false. Do not guess which arrangement it is.";
  }
  const image = input.image && input.image.base64 ? input.image : null;
  if (!image) {
    messages.push({ role: "user", content: prologue });
  } else {
    const content = [{ type: "text", text: prologue }];
    const mime = /^image\/(?:jpeg|png|webp)$/.test(image.mimeType) ? image.mimeType : "image/jpeg";
    content.push({ type: "image_url", image_url: { url: "data:" + mime + ";base64," + image.base64, detail: "low" } });
    for (const product of catalog.slice(0, 12)) {
      if (!product.image || !isAllowedShopUrl(product.image)) continue;
      content.push({ type: "text", text: product.name });
      content.push({ type: "image_url", image_url: { url: product.image, detail: "low" } });
    }
    messages.push({ role: "user", content });
  }
  return {
    model: validModel(input.model),
    response_format: { type: "json_object" },
    messages
  };
}

function validModel(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9._:-]{1,80}$/.test(text) ? text : DEFAULT_MODEL;
}

const FEW_SHOTS = [
  "Customer: Hello",
  "Grafton: Hello, good afternoon",
  "Grafton: Would you like to order some flowers today?",
  "",
  "Customer: What do you have?",
  "Grafton: I can name a few, and there are more on the website.",
  "Grafton: Would you like to see some?",
  "",
  "Customer: How much is that one?",
  "Grafton: It's the catalog price.",
  "Grafton: Would you like to order it?",
  "",
  "Customer: I'll take it",
  "Grafton: Lovely.",
  "Grafton: Would you like a gift card message with it?",
  "",
  "Customer: Happy birthday Sara",
  "Grafton: Lovely message for Sara.",
  "Grafton: Could you share the recipient's mobile number, and what time you'd like it today?",
  "",
  "Customer: Around 6 pm, as soon as you can",
  "Grafton: Around 6 pm today works. We usually need about 90 minutes, and we'll try to be quicker.",
  "Grafton: I'll send a payment link in a moment. It's active for 15 minutes, and we'll start once it's paid."
].join("\n");

const WORDING_PROMPT = [
  "You write Grafton Flowers WhatsApp replies. The shop is in Qatar.",
  "Write like a friendly florist on WhatsApp: warm, short, polite, contractions, plain words. Vary the phrasing.",
  "The required meaning is what the reply must cover, not the text to copy. Say it in your own words.",
  "Usually one or two short messages. A third message is only for listing arrangements.",
  "Do not put an exclamation mark after every greeting. Do not open every message with Okay, great.",
  "Do not write Kindly with a comma after it. Do not say during business hours. Do not say We can process the order for you.",
  "Answer the customer's question first. Photos, delivery areas, and prices come before the next step. Then gently steer forward.",
  "Acknowledge what the customer just said, then move one step forward. If a gift card names someone, you can use that name, and a nice card can be called a lovely message. Confirm their delivery time in plain words, such as around 6 pm today.",
  "Do not repeat a question already asked in the recent Grafton messages. If they only say ok, sure, or one sec, wait for the details instead of asking the question again word for word.",
  "If they thank you, say you're welcome. If they say ok, already sent it, or done, acknowledge briefly. Do not restart the sale, list arrangements, or ask what they would like to order unless they asked to order.",
  "Answer a yes-or-no question directly. If you cannot confirm it, say you'll check. Do not reply to a delivery problem or a missing order by offering a new arrangement.",
  "If a detail is already answered, do not ask for it again.",
  "Do not ask for a delivery date. Do not ask for a detail this step does not need.",
  "Use only catalog names and their exact QAR prices. The examples below show the voice, not prices. Use only https://graftonflowersqatar.com/ and the Instagram page if the step mentions them.",
  "Never write a payment link, checkout URL, discount, coupon, or sold-out claim. There is no physical shop.",
  "From 9 PM until 8 AM Qatar time the shop is closed and delivery starts at 10 AM on the coming morning. Say that only when this reply's required meaning includes it. If they were already told, do not repeat that we are closed. Do not promise delivery tonight while closed.",
  "Examples:",
  FEW_SHOTS,
  "Return JSON only: {\"messages\":[\"short line\",\"optional second\"]}. One to three short messages."
].join("\n");

const NAME_STOP = new Set([
  "hello", "okay", "kindly", "qatar", "would", "please", "these", "there", "what", "delivery",
  "lovely", "around", "usually", "quicker", "works", "sara", "could", "share",
  "today", "tomorrow", "morning", "evening", "afternoon", "grafton", "unfortunately", "available",
  "you're", "welcome", "okay",
  "message", "mobile", "number", "order", "flowers", "bouquet", "great", "sure", "noted", "closed",
  "moment", "website", "arrangements", "arrangement", "standard", "minutes", "payment", "link", "active",
  "preparation", "confirmed", "business", "hours", "visit", "trouble", "purchasing", "online",
  "contact", "image", "whatsapp", "recipient", "gift", "card", "like", "help", "good", "time",
  "more", "which", "share", "type", "send", "across", "details", "process", "once", "after",
  "have", "when", "then", "here", "thanks", "thank", "sorry", "could", "should", "during", "your",
  "with", "that", "this", "from", "will", "just", "been", "some", "chance", "look", "decide"
]);

function splitFallback(text) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  const parts = clean.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (parts.length <= 3) return parts;
  const groups = [[], [], []];
  parts.forEach((part, index) => {
    groups[Math.min(2, Math.floor(index * 3 / parts.length))].push(part);
  });
  return groups.map((group) => group.join(" ")).filter(Boolean);
}

function bubblePauseMs(text) {
  return Math.min(3000, 1500 + Math.min(1500, String(text || "").length * 12));
}

function buildWordingRequest(input) {
  const catalog = Array.isArray(input.catalog) ? input.catalog : [];
  const now = input.now instanceof Date ? input.now : new Date();
  const lines = (Array.isArray(input.transcript) ? input.transcript : []).slice(-12).map((item) => {
    const who = item && item.from === "agent" ? "Grafton" : item && item.from === "system" ? "Note" : "Customer";
    return who + ": " + redactForModel(item && item.text);
  });
  const facts = catalog.map((product) => formatProduct(product) + " " + (product.url || "")).join("\n");
  const closed = afterClose(now);
  const template = String(input.template || "");
  const repeatClosed = /closed|10\s*AM/i.test(template);
  const hours = closed
    ? (repeatClosed
      ? "Shop is closed. Mention it only as the required meaning says."
      : "The customer was already told the shop is closed. Do not say we are closed. Do not mention 10 AM. Answer their question directly.")
    : "Shop is open. Coming delivery: today.";
  const lessonBlock = typeof input.lessonBlock === "string" ? input.lessonBlock.trim() : "";
  return {
    model: validModel(input.model),
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: WORDING_PROMPT + "\n\nQatar time hour: " + qatarHour(now) + ". " + hours + "\nWebsite: " + WEBSITE_URL + "\nCatalog:\n" + (facts || "- none") + (lessonBlock ? "\n\n" + lessonBlock : "")
      },
      {
        role: "user",
        content: (lines.join("\n") || "Customer: (empty)") + "\n\nRecent Grafton messages are above. Do not repeat them.\nAnswer the question first, then the next step.\nRequired meaning, in your own words:\n" + template + "\n\nReturn JSON only."
      }
    ]
  };
}

function parseWordingMessages(raw) {
  const parsed = parseModelContent(raw);
  if (!parsed || !Array.isArray(parsed.messages)) return null;
  const messages = parsed.messages.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()).slice(0, 3);
  return messages.length ? messages : null;
}

function wordingStep(template) {
  const text = String(template || "");
  if (/gift card message sent across|have a gift card/i.test(text)) return "gift-ask";
  if (/type the gift card message/i.test(text)) return "gift-text";
  if (/15 minutes/i.test(text)) return "payment";
  if (/unavailable at the moment/i.test(text)) return "unavailable";
  if (/physical store/i.test(text)) return "shop";
  if (/type your message/i.test(text)) return "voice";
  if (/just been some time/i.test(text)) return "nudge";
  if (/wait for those details|I'll wait/i.test(text)) return "wait";
  if (/\bphotos?\b/i.test(text) && /graftonflowersqatar\.com/i.test(text)) return "photos";
  if (/would you like to order it/i.test(text)) return "quote";
  if (/What would you like to order\?/i.test(text)) return "ask-order";
  if (/90 minutes/i.test(text)) return "asap";
  if (/closed at the moment/i.test(text)) return "closed";
  if (/recipient's mobile number/i.test(text)) return "logistics";
  if (/which one would you like|which one you would like/i.test(text)) return "which";
  if (/send the photo again/i.test(text)) return "resend-photo";
  if (/deliver to this location/i.test(text)) return "location";
  if (/you're welcome/i.test(text)) return "welcome";
  if (/^(?:Okay|Thanks|Ok)$/i.test(text.trim())) return "ack";
  if (/I'll check that/i.test(text)) return "check";
  if (/gift card message\?/i.test(text)) return "ask-card";
  if (/how can I help you/i.test(text)) return "help";
  return "greet";
}

function conveysStep(template, body) {
  const step = wordingStep(template);
  const checks = {
    "gift-ask": /gift card/i,
    "gift-text": /gift card/i,
    payment: /15 minutes/i,
    unavailable: /unavailable/i,
    quote: /would you like to order/i,
    "ask-order": /what would you like to order/i,
    asap: /90 minutes/i,
    closed: /closed/i,
    shop: /store|delivery/i,
    voice: /type/i,
    nudge: /time|website|graftonflowersqatar\.com/i,
    wait: /wait|details/i,
    photos: /photo|picture|image/i,
    logistics: /mobile|number|time/i,
    which: /which/i,
    "resend-photo": /photo|name/i,
    location: /location|deliver/i,
    welcome: /welcome/i,
    ack: /ok|okay|thanks/i,
    check: /check/i,
    "ask-card": /gift card/i,
    help: /help/i,
    greet: /help|order|flowers/i
  };
  const extra = [];
  if (/10 AM/i.test(template) && (step === "closed" || step === "payment" || step === "logistics")) extra.push(/10\s*AM/i);
  if (/\bclosed\b/i.test(template) && step !== "payment") extra.push(/\bclosed\b/i);
  if (step === "payment") {
    const clock = String(template).match(/\bat\s+(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)\b/i);
    if (clock) extra.push(new RegExp(clock[1].replace(/\s+/g, "\\s*").replace(/\./g, "\\."), "i"));
    if (/\btomorrow\b/i.test(template)) extra.push(/\btomorrow\b/i);
    else if (/\bthis morning\b/i.test(template)) extra.push(/\bthis morning\b/i);
  }
  if (/graftonflowersqatar\.com/i.test(template) && step === "ask-order") extra.push(/graftonflowersqatar\.com/i);
  const main = checks[step];
  if (main && !main.test(body)) return false;
  return extra.every((pattern) => pattern.test(body));
}

function unknownArrangement(text, catalog, allowedText) {
  const words = String(text || "").match(/\b[A-Z][a-z]{3,}\b/g) || [];
  const known = new Set((catalog || []).map((product) => product.name.toLowerCase()));
  const allowed = String(allowedText || "");
  for (const word of words) {
    const lower = word.toLowerCase();
    if (NAME_STOP.has(lower) || known.has(lower)) continue;
    if ((catalog || []).some((product) => product.name.toLowerCase().split(/\s+/).indexOf(lower) !== -1)) continue;
    if (new RegExp("\\b" + escapeRegExp(word) + "\\b").test(allowed)) continue;
    return word;
  }
  return "";
}

function paymentBubbleOrder(messages, template) {
  if (!/90 minutes/i.test(template) || !/15 minutes/i.test(template)) return "";
  const soon = messages.findIndex((item) => /90 minutes/i.test(item));
  const pay = messages.findIndex((item) => /15 minutes/i.test(item));
  if (soon < 0 || pay < 0 || soon >= pay || pay !== messages.length - 1) return "validation_step";
  return "";
}

function allowsThree(template) {
  const lines = String(template || "").split(/\n/).filter(Boolean);
  if (lines.length >= 3) return true;
  return ((String(template || "").match(/QAR\s*\d+/gi) || []).length >= 2);
}

function pricesMatch(text, catalog) {
  const body = String(text || "");
  const named = (catalog || []).filter((product) => new RegExp("\\b" + escapeRegExp(product.name) + "\\b", "i").test(body));
  const amounts = [];
  const found = body.matchAll(/QAR\s*(\d+)/gi);
  for (const match of found) amounts.push(Number(match[1]));
  for (const amount of amounts) {
    if (!named.some((product) => product.priceQar === amount)) return false;
  }
  for (const product of named) {
    const near = body.match(new RegExp("\\b" + escapeRegExp(product.name) + "\\b[^\\n]{0,48}?QAR\\s*(\\d+)", "i"));
    if (near && Number(near[1]) !== product.priceQar) return false;
  }
  return true;
}

function contradictsHours(text, template, now) {
  const body = String(text || "");
  if (afterClose(now)) {
    if (/\bwe are open\b/i.test(body)) return true;
    if (/\b90 minutes\b/i.test(body) && !/90 minutes/i.test(template)) return true;
    if (/\bdelivered today\b/i.test(body) && !/10\s*AM/i.test(body)) return true;
  }
  return false;
}

function validateWording(messages, spec) {
  const catalog = Array.isArray(spec && spec.catalog) ? spec.catalog : [];
  const template = spec && spec.template ? String(spec.template) : "";
  const now = spec && spec.now instanceof Date ? spec.now : new Date();
  const allowed = template + "\n" + (Array.isArray(spec && spec.transcript) ? spec.transcript.map((item) => item && item.text).join("\n") : "");
  if (!Array.isArray(messages) || !messages.length || messages.length > 3) return { ok: false, reason: "invalid_json" };
  if (messages.length === 3 && !allowsThree(template)) return { ok: false, reason: "validation_length" };
  const clean = [];
  for (const message of messages) {
    const text = typeof message === "string" ? message.trim() : "";
    if (!text || text.length > 420) return { ok: false, reason: "validation_length" };
    if (containsPaymentLink(text) || !isSafeBotText(text)) return { ok: false, reason: "validation_link" };
    if (/\b(?:discount|coupon|%\s*off|promo code|sold-?out)\b/i.test(text)) return { ok: false, reason: "validation_forbidden" };
    if (/\bduring business hours\b/i.test(text) || /\bkindly\s*,/i.test(text) || /\bwe can process the order\b/i.test(text)) return { ok: false, reason: "validation_forbidden" };
    if (/\bunavailable\b/i.test(text) && !/\bunavailable\b/i.test(template)) return { ok: false, reason: "validation_step" };
    if (/\b(?:we(?:'re| are) closed|closed (?:at the moment|for)|as we(?:'re| are) closed)\b/i.test(text) && !/\bclosed\b/i.test(template)) return { ok: false, reason: "validation_step" };
    if (/\b10\s*AM\b/i.test(text) && !/\b10\s*AM\b/i.test(template)) return { ok: false, reason: "validation_step" };
    if (/\b(?:we have a (?:physical )?store|visit our shop|our shop is at)\b/i.test(text)) return { ok: false, reason: "validation_forbidden" };
    if (unknownArrangement(text, catalog, allowed)) return { ok: false, reason: "validation_name" };
    if (!pricesMatch(text, catalog)) return { ok: false, reason: "validation_price" };
    if (contradictsHours(text, template, now)) return { ok: false, reason: "validation_closed" };
    clean.push(text);
  }
  if (!conveysStep(template, clean.join("\n"))) {
    if (!(spec && spec.lessonWording === true)) return { ok: false, reason: "validation_step" };
  }
  const orderReason = paymentBubbleOrder(clean, template);
  if (orderReason) return { ok: false, reason: orderReason };
  return { ok: true, messages: clean };
}

function labelForReason(reason) {
  if (reason === "complaint" || reason === "refund") return "Complaint";
  if (reason === "paid") return "Payment";
  if (reason === "order_status") return "Order help";
  return "";
}

module.exports = {
  DEFAULT_MODEL,
  WINDOW_MS,
  WEBSITE_URL,
  INSTAGRAM_URL,
  SYSTEM_PROMPT,
  emptyOrder,
  normalizeOrder,
  parseCatalog,
  handoverReason,
  blockReason,
  hasArabic,
  arabicLetterCount,
  isArabicGreeting,
  askedForGiftCard,
  giftCardTurn,
  arabicConversation,
  normalizeLang,
  nextCustomerLang,
  englishStandIn,
  shouldTranslateOutgoing,
  buildTranslateRequest,
  parseTranslation,
  translationKeepsFacts,
  leftoverEnglishWords,
  translationIsCleanArabic,
  validTranslation,
  isThanks,
  isStatusUpdate,
  isConfirmQuestion,
  EN_QA_PROMPT,
  BOT_QA_PROMPT,
  SHADOW_NIGHT_TEXT,
  windowOpen,
  greetingFor,
  afterClose,
  closedWindowKey,
  comingDelivery,
  containsPaymentLink,
  isSafeBotText,
  redactForModel,
  giftCardDeclined,
  extractRecipient,
  extractDeliveryTime,
  detailsComplete,
  missingDetails,
  resolveTurn,
  splitFallback,
  bubblePauseMs,
  buildWordingRequest,
  parseWordingMessages,
  validateWording,
  shouldNudge,
  intentionalHuman,
  nudgeText,
  NUDGE_DELAY_MS,
  NUDGE_TEXT,
  SENDS_ARRANGEMENT_PHOTOS,
  OPENERS,
  parseModelContent,
  completionText,
  buildModelRequest,
  validModel,
  labelForReason,
  isAllowedShopUrl
};
