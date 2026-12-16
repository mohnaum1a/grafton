// Automatic WhatsApp replies for chats a person has switched to Bot.
// Pure helpers: no network, no secrets, and no customer records.
const DEFAULT_MODEL = "gpt-6.1-terra";
const WINDOW_MS = 24 * 60 * 60 * 1000;
const SHOP_ORIGIN = "https://graftonflowersqatar.com";
const WEBSITE_URL = "https://graftonflowersqatar.com/";
const INSTAGRAM_URL = "https://www.instagram.com/graftonflowers_qatar/";
const WEBSITE_LINE = "Would you like to visit " + WEBSITE_URL + " to check the flowers available for delivery today.";
const WEBSITE_HELP = "If you have trouble purchasing online, then please contact me again with the order image and I will process your order on WhatsApp.";
const ARABIC_LINE = "Unfortunately, Arabic customer service is currently unavailable at the moment.";
const PAYMENT_SOON = "The payment link will be sent shortly. Please note that the payment link will be active for 15 minutes. Once the payment is done, the order can be confirmed and preparation of the arrangement can start.";

const SYSTEM_PROMPT = [
  "You compare a Grafton Flowers WhatsApp message with the shop catalog.",
  "Every arrangement in the catalog is available. If the customer's photo or request does not match one of them, it is not available. Do not invent stock, sold-out status, prices, or opening hours.",
  "Never write a payment link, checkout URL, order URL, or access token. A person sends the payment link.",
  "Do not say an order is paid, confirmed, delivered, or ready.",
  "Do not ask for a delivery date. Delivery is today. The shop collects a gift card message, the recipient's mobile number, and a delivery time.",
  "A complaint, a refund, or a custom arrangement that is not in the catalog must be handed to a person.",
  "Return JSON only with keys action, available, productName, suggestions.",
  "action is reply, handover_complaint, handover_refund, or handover_custom.",
  "available is true only when productName is exactly one catalog name and the photo or words match it. Otherwise available is false and productName is empty.",
  "suggestions is up to 3 catalog names when available is false, otherwise an empty array."
].join("\n");

function emptyOrder() {
  return {
    productName: "",
    productUrl: "",
    priceQar: null,
    giftCard: null,
    recipient: "",
    deliveryTime: ""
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
    deliveryTime: clipText(src.deliveryTime, 40)
  };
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
  if (/\bcustoms?\b|\bbespoke\b|\bmake (?:this |it |one )?for me\b|\bmake me\b|\bartificial\b|\bgarlands?\b|\bspecial request\b/i.test(value)) {
    return "custom";
  }
  return "";
}

function pauseReason(text) {
  const value = String(text || "");
  if (/\b(?:i(?:'ve| have)? paid|payment (?:is )?done|already paid|just paid|i transferred)\b/i.test(value)) return "paid";
  if (/\b(?:where is my order|track my order|has it been delivered|order status|check my order)\b/i.test(value)) return "order_status";
  return "";
}

function blockReason(text) {
  return handoverReason(text) || pauseReason(text);
}

function hasArabic(text) {
  return /[\u0600-\u06FF]/.test(String(text || ""));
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
  if (hour >= 5 && hour < 12) return "Hello and good morning!";
  if (hour >= 12 && hour < 17) return "Hi, good day!";
  return "Hello and good evening!";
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
  return /\b(?:no need (?:a )?gift card|no gift card|without (?:a )?gift card|no need (?:a )?card|don'?t need (?:a )?(?:gift )?card|no card)\b/i.test(String(text || ""));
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
  if (giftCardDeclined(text)) return "";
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
  if (input && input.arabic) lines.push(ARABIC_LINE);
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

function askDetailsText(order, introduce, declined) {
  const lines = [];
  if (introduce && order.productName) {
    const price = order.priceQar ? " (QAR " + order.priceQar + ")" : "";
    lines.push("Okay, sure. " + order.productName + " is available for delivery today" + price + ".");
  }
  if (declined) lines.push("Okay, noted.");
  const missing = missingDetails(order);
  if (missing.indexOf("time") !== -1) {
    lines.push("The order will be delivered today.");
    lines.push("Please note that our standard delivery time is 90 minutes after your order has been confirmed.");
  }
  lines.push(askSentence(missing));
  return lines.join("\n");
}

function paymentSoonText(order) {
  const lines = ["Okay, noted."];
  if (order.giftCard === "") lines.push("No gift card.");
  const when = order.deliveryTime ? "The order will be delivered today at " + order.deliveryTime + "." : "The order will be delivered today.";
  lines.push(when);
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

function welcomeText() {
  return [
    "Would you like to order any flowers for delivery today?",
    WEBSITE_LINE,
    WEBSITE_HELP
  ].join("\n");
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
  if (!value) return false;
  if (/^(?:hi|hello|hey|good morning|good afternoon|good evening|good day|salam|salaam)[!.\s,]*$/i.test(value)) return true;
  return /^[\u0600-\u06FF\s!.?,]+$/.test(value) && value.length < 80;
}

function isShopQuestion(text) {
  return /\b(?:physical store|where (?:are|is) (?:the |your )?(?:shop|store)|do you have a (?:shop|store)|st\.?\s*regis)\b/i.test(String(text || ""));
}

function applyProduct(order, product) {
  order.productName = product.name;
  order.productUrl = safeProductUrl(product.url);
  order.priceQar = product.priceQar || null;
}

function finishOrder(order, input) {
  if (detailsComplete(order)) {
    return sendDecision(order, withTone(paymentSoonText(order), input), "human", "Payment", "Waiting for a person to send the payment link. Bot paused.");
  }
  return null;
}

function sendDecision(order, text, mode, label, note) {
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

function handoverDecision(order, reason) {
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
    text: "",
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

function resolveTurn(input) {
  const text = typeof input.text === "string" ? input.text : "";
  const tone = {
    firstReply: input.firstReply === true,
    now: input.now,
    arabic: input.arabic === true || hasArabic(text)
  };
  const order = normalizeOrder(input.order);
  const catalog = Array.isArray(input.catalog) ? input.catalog : [];
  const reason = blockReason(text);
  if (reason) return handoverDecision(order, reason);
  if (input.type === "reaction" || input.type === "system") {
    return { needsModel: false, action: "ignore", order, text: "", mode: "bot", label: "", note: "", reason: "" };
  }
  if (input.type === "audio" || text === "Voice message") {
    return sendDecision(order, withTone("Kindly type your message so we can assist you.", tone));
  }
  if (isShopQuestion(text)) return sendDecision(order, withTone(shopText(), tone));

  const named = findNamedProducts(text, catalog);
  if (named.length > 1) return sendDecision(order, withTone(whichText(named), tone));
  const hadProduct = Boolean(order.productName);
  if (named.length === 1) applyProduct(order, named[0]);
  const introduced = named.length === 1 && !hadProduct;
  const absorbed = absorbDetails(order, text, Boolean(order.productName));
  const done = finishOrder(order, tone);
  if (done) return done;
  if (order.productName) {
    return sendDecision(order, withTone(askDetailsText(order, introduced, absorbed.declined), tone));
  }
  if (isGreetingOnly(text) && !input.hasImage) return sendDecision(order, withTone(welcomeText(), tone));
  if (input.type === "location" || /^Location\b/.test(text)) {
    return sendDecision(order, withTone("Yes, we can deliver to this location.\n" + WEBSITE_LINE, tone));
  }
  if (input.model === undefined) return { needsModel: true, action: "model", order, text: "", mode: "bot", label: "", note: "", reason: "" };

  const applied = applyModelResult(input.model, catalog);
  if (applied.action === "handover") return handoverDecision(order, applied.reason);
  if (applied.action === "available" && input.imageMissing && !findNamedProducts(text, catalog).length) {
    return sendDecision(order, withTone("Kindly send the photo again, or tell us the name of the arrangement.\n" + WEBSITE_LINE, tone));
  }
  if (applied.action === "available") {
    applyProduct(order, applied.product);
    absorbDetails(order, text, true);
    const afterModel = finishOrder(order, tone);
    if (afterModel) return afterModel;
    return sendDecision(order, withTone(askDetailsText(order, true, false), tone));
  }
  if (applied.action === "unavailable") {
    return sendDecision(order, withTone(unavailableText(applied.suggestions), tone));
  }
  return sendDecision(order, withTone(welcomeText(), tone));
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
  const messages = [{
    role: "system",
    content: SYSTEM_PROMPT + "\n\nCatalog:\n" + (catalogLines.join("\n") || "- none loaded")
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
  windowOpen,
  greetingFor,
  containsPaymentLink,
  isSafeBotText,
  redactForModel,
  giftCardDeclined,
  extractRecipient,
  extractDeliveryTime,
  detailsComplete,
  missingDetails,
  resolveTurn,
  parseModelContent,
  completionText,
  buildModelRequest,
  validModel,
  labelForReason,
  isAllowedShopUrl
};
