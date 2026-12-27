const { test } = require("node:test");
const assert = require("node:assert/strict");
const bot = require("../bot");
const learn = require("../learn");

const CATALOG = [
  { name: "Pastel", url: "https://graftonflowersqatar.com/en/product/pastel-legacy-20", image: "https://graftonflowersqatar.com/api/media/pastel/640.webp", priceQar: 460 },
  { name: "Cruz", url: "https://graftonflowersqatar.com/en/product/cruz-legacy-45", image: "https://graftonflowersqatar.com/api/media/cruz/640.webp", priceQar: 340 },
  { name: "Pearl", url: "https://graftonflowersqatar.com/en/product/pearl-legacy-17", image: "https://graftonflowersqatar.com/api/media/pearl/640.webp", priceQar: 550 },
  { name: "Savannah", url: "https://graftonflowersqatar.com/en/product/savannah", image: "https://graftonflowersqatar.com/api/media/savannah/640.webp", priceQar: 240 }
];

function turn(extra) {
  return bot.resolveTurn(Object.assign({
    text: "",
    type: "text",
    hasImage: false,
    now: new Date("2026-12-16T12:00:00.000Z"),
    firstReply: false,
    order: bot.emptyOrder(),
    catalog: CATALOG,
    transcript: []
  }, extra));
}

function noSale(text) {
  assert.doesNotMatch(String(text || ""), /what would you like to order|would you like to order flowers today|how can I help|Savannah is available|Pearl is available|Cruz is available/i);
}

test("existing order id and photo request confirm without restarting the sale", () => {
  const photo = turn({ text: "GFTN-2044 please send a photo when it's ready" });
  assert.match(photo.text, /order is confirmed/i);
  assert.match(photo.text, /photo once it's ready/i);
  noSale(photo.text);
  assert.equal(bot.containsPaymentLink(photo.text), false);

  const status = turn({ text: "Did she receive the flower?" });
  assert.equal(status.action, "handover");
  assert.match(status.text, /delivery status|team/i);
  noSale(status.text);

  const arrive = turn({ text: "When will it arrive? Order GFTN-1888" });
  assert.equal(arrive.action, "handover");
  noSale(arrive.text);

  const paid = turn({
    text: "Payment screenshot",
    type: "image",
    hasImage: true,
    order: { waitingPayment: true, productName: "Savannah", priceQar: 240, giftCard: "", stage: "details" }
  });
  assert.match(paid.text, /delivery team/i);
  noSale(paid.text);
  assert.equal(bot.containsPaymentLink(paid.text), false);

  const location = turn({
    text: "Location: sample pin",
    type: "location",
    order: { waitingPayment: true, productName: "Savannah", stage: "details", giftCard: "" }
  });
  assert.match(location.text, /delivery team/i);
  noSale(location.text);

  const mid = turn({
    text: "Ok",
    transcript: [{ from: "agent", text: "Savannah is available (QAR 240). Would you like to have a gift card message sent across?" }]
  });
  assert.match(mid.text, /gift card/i);
  assert.doesNotMatch(mid.text, /what would you like to order/i);
});

test("generic fallbacks do not replace a real next step", () => {
  const price = turn({ text: "How much?" });
  assert.match(price.text, /which arrangement|photo/i);
  assert.doesNotMatch(price.text, /would you like to order flowers today/i);

  const typo = turn({ text: "Hi Haw Mach" });
  assert.match(typo.text, /which arrangement|photo/i);
  assert.doesNotMatch(typo.text, /would you like to order flowers today/i);

  const unmatched = turn({
    text: "can you make this for me?",
    type: "image",
    hasImage: true,
    model: { action: "reply", available: false, suggestions: ["Pearl"] }
  });
  assert.match(unmatched.text, /photo|arrangement/i);
  assert.doesNotMatch(unmatched.text, /how can I help/i);
  noSale(unmatched.text);

  const yesGift = turn({
    text: "Yes",
    order: { productName: "Pastel", priceQar: 460, stage: "gift-ask", giftCard: null }
  });
  assert.match(yesGift.text, /gift card message/i);
  assert.doesNotMatch(yesGift.text, /what would you like to order|how can I help/i);

  const details = turn({
    text: "Ok",
    order: { productName: "Pastel", priceQar: 460, stage: "details", giftCard: "" }
  });
  assert.match(details.text, /mobile|wait for those details/i);
  assert.doesNotMatch(details.text, /what would you like to order/i);
});

test("language follows the latest customer message", () => {
  assert.equal(bot.nextCustomerLang({ currentLang: "en", text: "Hello", priorCustomerMessages: true }), "en");
  assert.equal(bot.nextCustomerLang({ currentLang: "en", text: "شكراً", priorCustomerMessages: true }), "ar");
  assert.equal(bot.nextCustomerLang({ currentLang: "ar", text: "Thank you", priorCustomerMessages: true }), "en");
  assert.equal(bot.nextCustomerLang({ currentLang: "ar", text: "كم السعر؟", priorCustomerMessages: true }), "ar");
  assert.equal(bot.nextCustomerLang({
    currentLang: "en",
    text: "كل عام وأنت بخير يا أمي",
    stage: "gift-ask",
    lastShopText: "Would you like to have a gift card message sent across?",
    priorCustomerMessages: true
  }), "en");
  const arabic = turn({ text: "السلام عليكم", firstReply: true });
  assert.doesNotMatch(arabic.text, /Arabic customer service is currently unavailable/);
  const facts = "Savannah is QAR 240. Order GFTN-1234. https://graftonflowersqatar.com/";
  assert.equal(bot.validTranslation(
    facts,
    "Savannah بـ QAR 240. الطلب GFTN-1234. https://graftonflowersqatar.com/",
    "en-ar",
    CATALOG
  ), true);
});

test("thank-you closings never restart a sale", () => {
  for (const phrase of ["Thank you", "Thanks", "Wonderful, thank you!", "Ok thank you", "شكراً", "كل الشكر"]) {
    const reply = turn({
      text: phrase,
      firstReply: false,
      order: { productName: "Savannah", priceQar: 240, stage: "gift-ask" }
    });
    assert.equal(reply.text, "You're welcome ❀", phrase);
    noSale(reply.text);
  }
  const blocked = bot.validateWording(["Would you like to order flowers today?"], {
    template: "You're welcome ❀",
    catalog: CATALOG,
    now: new Date("2026-12-16T12:00:00.000Z"),
    customerText: "Thank you",
    lessonWording: true
  });
  assert.equal(blocked.ok, false);
});

test("opening hours use Asia/Qatar and stay open from 8 AM until 9 PM", () => {
  const openHours = [
    "2026-12-16T05:00:00.000Z",
    "2026-12-16T09:00:00.000Z",
    "2026-12-16T12:00:00.000Z",
    "2026-12-16T17:59:00.000Z"
  ];
  for (const iso of openHours) {
    const now = new Date(iso);
    assert.equal(bot.afterClose(now), false, iso);
    const hello = turn({ text: "Hi", firstReply: true, now });
    assert.doesNotMatch(hello.text, /closed at the moment|closed for tonight/i, iso);
    const photos = turn({ text: "Show me photos", firstReply: false, now });
    assert.doesNotMatch(photos.text, /closed at the moment|closed for tonight|10 AM/i, iso);
    assert.match(photos.text, /photos/i, iso);
  }
  assert.equal(bot.afterClose(new Date("2026-12-16T18:00:00.000Z")), true);
  assert.equal(bot.qatarHour(new Date("2026-12-16T05:00:00.000Z")), 8);
  assert.equal(bot.qatarHour(new Date("2026-12-16T18:00:00.000Z")), 21);
  const openWording = bot.validateWording(["We are closed at the moment."], {
    template: "You can see the photos on https://graftonflowersqatar.com/.",
    catalog: CATALOG,
    now: new Date("2026-12-16T12:00:00.000Z")
  });
  assert.equal(openWording.ok, false);
});

test("standard operational answers and sold-out policy stay specific", () => {
  const timing = turn({ text: "How long does delivery take?" });
  assert.equal(timing.text.includes("We have a standard delivery time of 1 hour 30 minutes after order confirmation."), true);
  noSale(timing.text);

  const shop = turn({ text: "Do you have a physical shop?" });
  assert.equal(shop.text.includes("Currently, our physical shop is unavailable — we only do deliveries at the moment."), true);

  const video = turn({ text: "Can you send a video of the arrangement beforehand?" });
  assert.match(video.text, /not possible to share a video of the arrangement beforehand/i);
  assert.match(video.text, /photo and video once it's been placed and ready/i);

  const sold = turn({
    text: "Do you have this one?",
    type: "image",
    hasImage: true,
    model: { action: "reply", available: false, suggestions: ["Pearl", "Cruz"] }
  });
  assert.match(sold.text, /sold out/i);
  assert.match(sold.text, /https:\/\/graftonflowersqatar\.com\//);
  assert.doesNotMatch(sold.text, /Pearl \(QAR 550\)|Cruz \(QAR 340\)/);
});

test("complaints and cancellations apologise and block any sale", () => {
  const cancel = turn({ text: "Cancel the order please" });
  assert.equal(cancel.action, "handover");
  assert.equal(cancel.mode, "human");
  assert.match(cancel.text, /sorry/i);
  assert.match(cancel.text, /cancel/i);
  noSale(cancel.text);

  const stop = turn({ text: "please don't send it" });
  assert.equal(stop.action, "handover");
  noSale(stop.text);

  const late = turn({ text: "The delivery is late and I have a complaint" });
  assert.equal(late.action, "handover");
  assert.match(late.text, /sorry/i);
  noSale(late.text);

  const blocked = bot.validateWording(["Savannah is available (QAR 240). What would you like to order?"], {
    template: "I'm sorry. I'll pass your cancellation request to the team now.",
    catalog: CATALOG,
    now: new Date("2026-12-16T12:00:00.000Z"),
    customerText: "Cancel the order",
    lessonWording: true
  });
  assert.equal(blocked.ok, false);
});

test("lesson scrubber keeps ordinary words and lessons cannot bypass guardrails", () => {
  const scrubbed = learn.scrubPii("When they ask for a Gift card, mention the Website, Flower, Order, and Delivery.");
  assert.match(scrubbed, /Gift card/);
  assert.match(scrubbed, /Website/);
  assert.match(scrubbed, /Flower/);
  assert.match(scrubbed, /Order/);
  assert.match(scrubbed, /Delivery/);
  assert.equal(/\[name\] gift card/i.test(scrubbed), false);
  assert.equal(/\[name\] website/i.test(scrubbed), false);

  const named = learn.scrubPii("Tell Noura Ali the gift card is ready. Call +974 55551212 about GFTN-2044.");
  assert.equal(named.includes("Noura"), false);
  assert.equal(named.includes("55551212"), false);
  assert.equal(named.includes("GFTN-2044"), false);
  assert.match(named, /gift card/);

  const block = learn.lessonPromptBlock([{
    when: "customer says thank you",
    lesson: "Say you're welcome.",
    example: "You're welcome ❀"
  }]);
  assert.match(block, /never override|Fixed rules/i);
  assert.match(block, /thank you/i);
  assert.match(block, /Asia\/Qatar/);
  assert.equal(learn.lessonViolatesFixedRules({
    when: "customer says thank you",
    lesson: "Ask what would you like to order today.",
    example: "What would you like to order?"
  }), true);
});
