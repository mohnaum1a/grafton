const { test } = require("node:test");
const assert = require("node:assert/strict");
const bot = require("../bot");

const CATALOG = [
  { name: "Pastel", url: "https://graftonflowersqatar.com/en/product/pastel-legacy-20", image: "https://graftonflowersqatar.com/api/media/pastel/640.webp", priceQar: 460 },
  { name: "Cruz", url: "https://graftonflowersqatar.com/en/product/cruz-legacy-45", image: "https://graftonflowersqatar.com/api/media/cruz/640.webp", priceQar: 340 },
  { name: "Pearl", url: "https://graftonflowersqatar.com/en/product/pearl-legacy-17", image: "https://graftonflowersqatar.com/api/media/pearl/640.webp", priceQar: 550 }
];

function turn(extra) {
  return bot.resolveTurn(Object.assign({
    text: "",
    type: "text",
    hasImage: false,
    now: new Date("2026-12-16T15:00:00.000Z"),
    firstReply: true,
    arabic: false,
    order: bot.emptyOrder(),
    catalog: CATALOG
  }, extra));
}

test("catalog parser reads name, price, and image from a product card", () => {
  const filler = "x".repeat(4000);
  const html = [
    '<a aria-label="Pastel" href="/en/product/pastel-legacy-20"><img alt="Pastel" src="/_next/image?url=%2Fapi%2Fmedia%2Fpastel-id%2F640.webp&amp;w=640">',
    filler,
    "<p>QAR 460</p>",
    '<a aria-label="Red Lacey" href="/en/product/red-lacey"><img alt="Red Lacey" src="/api/media/lacey-id/640.webp">',
    filler,
    "<p>QAR 360</p>"
  ].join("");
  const products = bot.parseCatalog(html);
  assert.equal(products.length, 2);
  assert.equal(products[0].name, "Pastel");
  assert.equal(products[0].priceQar, 460);
  assert.equal(products[0].url, "https://graftonflowersqatar.com/en/product/pastel-legacy-20");
  assert.equal(products[0].image, "https://graftonflowersqatar.com/api/media/pastel-id/640.webp");
  assert.equal(products[1].name, "Red Lacey");
  assert.equal(products[1].priceQar, 360);
});

test("greeting follows Qatar time and the service window is 24 hours", () => {
  assert.equal(bot.greetingFor(new Date("2026-12-16T06:00:00.000Z")), "Hello, good morning.");
  assert.equal(bot.greetingFor(new Date("2026-12-16T09:00:00.000Z")), "Hello, good afternoon.");
  assert.equal(bot.greetingFor(new Date("2026-12-16T18:00:00.000Z")), "Hello, good evening.");
  assert.equal(bot.greetingFor(new Date("2026-12-16T22:30:00.000Z")), "Hello, good evening.");
  const now = Date.parse("2026-12-16T15:00:00.000Z");
  assert.equal(bot.windowOpen(now - 23 * 60 * 60 * 1000, now), true);
  assert.equal(bot.windowOpen(now - 25 * 60 * 60 * 1000, now), false);
  assert.equal(bot.windowOpen(0, now), false);
});

test("payment links and the other shop number are not safe to send", () => {
  assert.equal(bot.isSafeBotText("Okay, sure. Pastel is available for delivery today."), true);
  assert.equal(bot.isSafeBotText("Would you like to visit https://graftonflowersqatar.com/ to check the flowers available for delivery today."), true);
  assert.equal(bot.isSafeBotText("See https://www.instagram.com/graftonflowers_qatar/"), true);
  assert.equal(bot.containsPaymentLink("https://pay.example.com/order/1"), true);
  assert.equal(bot.containsPaymentLink("https://graftonflowersqatar.com/en/checkout?order_id=GFTN-1#access=abc"), true);
  assert.equal(bot.containsPaymentLink("https://graftonflowersqatar.com/order/GFTN-1"), true);
  assert.equal(bot.containsPaymentLink("Please message +974 6663 5344"), true);
  assert.equal(bot.isSafeBotText("https://graftonflowersqatar.com/en/checkout?order_id=GFTN-1"), false);
  assert.equal(bot.redactForModel("Paid at https://graftonflowersqatar.com/en/checkout?order_id=GFTN-1#access=secret"), "Paid at [link removed]");
});

test("complaints, refunds, and custom requests hand over with a short check", () => {
  const refund = turn({ text: "I want a refund please" });
  assert.equal(refund.action, "handover");
  assert.equal(refund.reason, "refund");
  assert.equal(refund.mode, "human");
  assert.match(refund.text, /check that refund/i);
  assert.equal(refund.label, "Complaint");

  const complaint = turn({ text: "I have a complaint about the flowers" });
  assert.equal(complaint.reason, "complaint");
  assert.equal(complaint.mode, "human");
  assert.match(complaint.text, /sorry/i);
  assert.match(complaint.text, /team/i);
  assert.doesNotMatch(complaint.text, /what would you like to order|how can I help/i);

  const custom = turn({ text: "Can you make a custom bouquet for me" });
  assert.equal(custom.reason, "custom");
  assert.equal(custom.mode, "human");
  assert.match(custom.text, /check that request/i);
});

test("an available arrangement asks about a gift card before the mobile number", () => {
  const asked = turn({ text: "I would like the Pastel", now: new Date("2026-12-16T12:00:00.000Z") });
  assert.equal(asked.action, "send");
  assert.equal(asked.mode, "bot");
  assert.match(asked.text, /Hello, good afternoon/);
  assert.match(asked.text, /Pastel is available \(QAR 460\)/);
  assert.match(asked.text, /Would you like to have a gift card message sent across\?/);
  assert.doesNotMatch(asked.text, /recipient's mobile number|delivery date|\bdate\b/i);
  assert.equal(bot.containsPaymentLink(asked.text), false);
  assert.equal(asked.order.productName, "Pastel");
  assert.equal(asked.order.stage, "gift-ask");
});

test("declining the card and giving a mobile and time waits for a person to send the link", () => {
  const order = bot.normalizeOrder({ productName: "Pastel", productUrl: "https://graftonflowersqatar.com/en/product/pastel-legacy-20", priceQar: 460 });
  const declined = turn({ text: "No need gift card", order, firstReply: false });
  assert.equal(declined.action, "send");
  assert.match(declined.text, /Okay, noted/);
  assert.match(declined.text, /mobile number/);
  assert.match(declined.text, /time you would like it delivered/);
  assert.match(declined.text, /delivered today/);
  assert.doesNotMatch(declined.text, /during business hours/);
  assert.equal(declined.order.giftCard, "");
  assert.doesNotMatch(declined.text, /https?:\/\//);
  assert.doesNotMatch(declined.text, /\bdate\b/i);

  const ready = turn({
    text: "55551212 at 5 pm",
    order: declined.order,
    firstReply: false,
    now: new Date("2026-12-16T12:00:00.000Z")
  });
  assert.equal(ready.action, "send");
  assert.equal(ready.mode, "human");
  assert.equal(ready.label, "Payment");
  assert.match(ready.text, /send you a payment link over/);
  assert.match(ready.text, /active for 15 minutes/);
  assert.match(ready.text, /preparation of the arrangement can start/);
  assert.match(ready.text, /today at 5 pm/);
  assert.doesNotMatch(ready.text, /during business hours/);
  const readyParts = ready.text.split(/\n+/);
  assert.match(readyParts[readyParts.length - 1], /15 minutes/);
  assert.doesNotMatch(ready.text, /https?:\/\/|\bdate\b/i);
  assert.equal(bot.containsPaymentLink(ready.text), false);
  assert.equal(ready.waitingPayment, true);
});

test("a model payment link is ignored and a photo match uses the catalog price", () => {
  const matched = turn({
    text: "Is this available?",
    hasImage: true,
    model: {
      action: "reply",
      available: true,
      productName: "Cruz",
      text: "Pay here https://graftonflowersqatar.com/en/checkout?order_id=GFTN-1#access=secret"
    }
  });
  assert.equal(matched.order.productName, "Cruz");
  assert.match(matched.text, /QAR 340/);
  assert.match(matched.text, /gift card message sent across/);
  assert.doesNotMatch(matched.text, /checkout|access=|order_id|pay\.example/i);
  assert.equal(bot.containsPaymentLink(matched.text), false);

  const unseen = turn({
    text: "Is this available?",
    hasImage: true,
    imageMissing: true,
    model: { action: "reply", available: true, productName: "Cruz" }
  });
  assert.equal(unseen.order.productName, "");
  assert.match(unseen.text, /send the photo again/);
  assert.doesNotMatch(unseen.text, /Cruz is available/);

  const unavailable = turn({
    text: "Do you have this one?",
    hasImage: true,
    model: { action: "reply", available: false, productName: "", suggestions: ["Pearl", "Not A Real Flower"] }
  });
  assert.match(unavailable.text, /sold out/i);
  assert.doesNotMatch(unavailable.text, /Pearl \(QAR 550\)|Not A Real Flower/);
  assert.match(unavailable.text, /https:\/\/graftonflowersqatar\.com\//);
});

test("wording is rejected when the price, name, or link is wrong", () => {
  const now = new Date("2026-12-16T12:00:00.000Z");
  const template = bot.resolveTurn({
    text: "Hi I want to order flowers",
    now: now,
    firstReply: true,
    catalog: CATALOG,
    order: bot.emptyOrder()
  }).text;
  const price = bot.validateWording(["Cruz is QAR 999. What would you like to order? https://graftonflowersqatar.com/"], { template, catalog: CATALOG, now });
  assert.equal(price.ok, false);
  assert.equal(price.reason, "validation_price");
  const name = bot.validateWording(["Roseville is lovely. What would you like to order? https://graftonflowersqatar.com/"], { template, catalog: CATALOG, now });
  assert.equal(name.ok, false);
  assert.equal(name.reason, "validation_name");
  const foreign = bot.validateWording(["What would you like to order? https://pay.example.com/order/1"], { template, catalog: CATALOG, now });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.reason, "validation_link");
  const pay = bot.validateWording(["What would you like to order? https://graftonflowersqatar.com/en/checkout?order_id=GFTN-1"], { template, catalog: CATALOG, now });
  assert.equal(pay.ok, false);
  assert.equal(pay.reason, "validation_link");
  const unavailable = bot.validateWording(["Unfortunately this is unavailable. What would you like to order? https://graftonflowersqatar.com/"], { template, catalog: CATALOG, now });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.reason, "validation_step");
  const parts = bot.splitFallback("Hello, good afternoon.\nWhat would you like to order?\nhttps://graftonflowersqatar.com/");
  assert.deepEqual(parts, ["Hello, good afternoon.", "What would you like to order?", "https://graftonflowersqatar.com/"]);
  assert.ok(bot.bubblePauseMs("Hi") >= 1500 && bot.bubblePauseMs("Hi") <= 3000);
});

test("a general order request does not say the arrangement is unavailable", () => {
  const phrases = [
    "Hi I want to order flowers",
    "I want to order flowers",
    "can I order flowers",
    "I'd like to order a bouquet",
    "I want to send flowers",
    "order please",
    "Hello, I want to order flowers"
  ];
  for (const phrase of phrases) {
    const reply = turn({
      text: phrase,
      firstReply: true,
      now: new Date("2026-12-16T12:00:00.000Z"),
      model: { action: "reply", available: false, productName: "", suggestions: ["Cruz"] }
    });
    assert.equal(reply.needsModel, false, phrase);
    assert.equal(reply.order.stage, "ask-item", phrase);
    assert.match(reply.text, /Hello, good afternoon/, phrase);
    assert.match(reply.text, /What would you like to order\?/, phrase);
    assert.match(reply.text, /Cruz \(QAR 340\)/, phrase);
    assert.match(reply.text, /https:\/\/graftonflowersqatar\.com\//, phrase);
    assert.doesNotMatch(reply.text, /unavailable/i, phrase);
  }
  const photo = turn({
    text: "Do you have this one?",
    hasImage: true,
    model: { action: "reply", available: false, suggestions: ["Pearl"] }
  });
  assert.match(photo.text, /sold out/i);
  assert.doesNotMatch(photo.text, /Pearl \(QAR 550\)/);
  const namedMiss = turn({
    text: "Is this arrangement available?",
    hasImage: false,
    model: { action: "reply", available: false, suggestions: ["Melia"] }
  });
  assert.match(namedMiss.text, /sold out/i);
});

test("arabic greeting is answered without an unavailable fallback and a bare model url is not copied through", () => {
  const arabic = turn({ text: "السلام عليكم" });
  assert.doesNotMatch(arabic.text, /Arabic customer service is currently unavailable/);
  assert.match(arabic.text, /How can I help you\?/);
  assert.equal(bot.containsPaymentLink(arabic.text), false);

  const parsed = bot.parseModelContent("https://pay.example.com/order/9");
  assert.equal(parsed, null);
  const fallback = turn({ text: "Something unclear", model: parsed });
  assert.doesNotMatch(fallback.text, /pay\.example/);
});

test("the model request names gpt-6.1-terra and does not include a payment link", () => {
  const payload = bot.buildModelRequest({
    model: "",
    catalog: CATALOG,
    transcript: [{ from: "agent", text: "https://graftonflowersqatar.com/en/checkout?order_id=GFTN-1#access=secret" }],
    image: null
  });
  assert.equal(payload.model, "gpt-6.1-terra");
  const raw = JSON.stringify(payload);
  assert.equal(raw.includes("order_id"), false);
  assert.equal(raw.includes("access="), false);
  assert.match(raw, /\[link removed\]/);
  assert.match(raw, /Pastel/);
  assert.equal(bot.validModel("shop-test-model"), "shop-test-model");
  assert.equal(bot.validModel("bad model"), "gpt-6.1-terra");
});

test("a greeting uses a daytime opener and yes asks what to order", () => {
  const hi = turn({ text: "hi, how's it going?", now: new Date("2026-12-16T09:00:00.000Z") });
  assert.match(hi.text, /Hello, good afternoon\./);
  assert.match(hi.text, /How can I help you\?/);
  assert.doesNotMatch(hi.text, /graftonflowersqatar\.com/);
  assert.equal(hi.order.stage, "greeted");
  const yes = turn({ text: "Yes", order: hi.order, firstReply: false, now: new Date("2026-12-16T09:00:00.000Z") });
  assert.match(yes.text, /What would you like to order\?/);
  assert.equal(yes.order.stage, "ask-item");
});

test("can I see what you have names a few arrangements and the website, without photos", () => {
  const seen = turn({ text: "can I see what you have?", now: new Date("2026-12-16T09:00:00.000Z") });
  assert.match(seen.text, /These are available:/);
  assert.match(seen.text, /Cruz \(QAR 340\)/);
  assert.match(seen.text, /Pastel \(QAR 460\)/);
  assert.match(seen.text, /Pearl \(QAR 550\)/);
  assert.match(seen.text, /Would you like to place an order\?/);
  assert.match(seen.text, /a lot more arrangements on the website/);
  assert.match(seen.text, /https:\/\/graftonflowersqatar\.com\//);
  assert.equal(bot.SENDS_ARRANGEMENT_PHOTOS, false);
  assert.equal(bot.containsPaymentLink(seen.text), false);
});

test("a gift card yes waits for the message, and as soon as possible mentions 90 minutes", () => {
  const asked = turn({ text: "Yes", order: { productName: "Pastel", priceQar: 460, stage: "gift-ask" }, firstReply: false, now: new Date("2026-12-16T09:00:00.000Z") });
  assert.match(asked.text, /Kindly type the gift card message/);
  assert.equal(asked.order.stage, "gift-text");
  const card = turn({ text: "Happy birthday my dear sister", order: asked.order, firstReply: false, now: new Date("2026-12-16T09:00:00.000Z") });
  assert.equal(card.order.giftCard, "Happy birthday my dear sister");
  assert.match(card.text, /recipient's mobile number/);
  const asap = turn({ text: "55551212 as soon as possible", order: card.order, firstReply: false, now: new Date("2026-12-16T09:00:00.000Z") });
  assert.equal(asap.mode, "human");
  assert.match(asap.text, /standard delivery time of 90 minutes/);
  assert.match(asap.text, /as soon as possible/);
  assert.match(asap.text, /active for 15 minutes/);
  assert.doesNotMatch(asap.text, /https?:\/\/|\bdate\b/i);
  const asapParts = asap.text.split(/\n+/);
  const soonAt = asapParts.findIndex((line) => /90 minutes/.test(line));
  const payAt = asapParts.findIndex((line) => /15 minutes/.test(line));
  assert.ok(soonAt >= 0 && payAt > soonAt);
  assert.equal(payAt, asapParts.length - 1);
});

test("a price question quotes the arrangement and a later yes asks about the gift card", () => {
  const now = new Date("2026-12-16T12:30:00.000Z");
  const listed = turn({ text: "yes what do you have", now, firstReply: false, order: { stage: "greeted" } });
  assert.equal(listed.order.stage, "browsing");
  assert.match(listed.text, /These are available/);
  assert.doesNotMatch(listed.text, /gift card/);

  const quote = turn({ text: "how much is Pearl", now, firstReply: false, order: { stage: "browsing" } });
  assert.equal(quote.order.stage, "quoted");
  assert.equal(quote.order.productName, "Pearl");
  assert.equal(quote.order.giftCard, null);
  assert.match(quote.text, /Pearl is QAR 550/);
  assert.match(quote.text, /Would you like to order it\?/);
  assert.doesNotMatch(quote.text, /gift card|recipient's mobile/i);

  const take = turn({ text: "ok I will take it", order: quote.order, firstReply: false, now });
  assert.equal(take.order.stage, "gift-ask");
  assert.match(take.text, /gift card/i);
  assert.doesNotMatch(take.text, /recipient's mobile/);

  const still = turn({ text: "ok I will take it", order: take.order, firstReply: false, now });
  assert.equal(still.order.stage, "details");
  assert.equal(still.order.giftCard, "");
  assert.match(still.text, /mobile/);
  assert.doesNotMatch(still.text, /gift card message sent across/);

  const declined = turn({ text: "no card needed", order: take.order, firstReply: false, now });
  assert.equal(declined.order.giftCard, "");
  assert.equal(declined.order.stage, "details");
  assert.match(declined.text, /mobile/);
  assert.doesNotMatch(declined.text, /gift card message sent across/);

  const cruz = turn({ text: "Can I get the Cruz", now, firstReply: false });
  assert.equal(cruz.order.stage, "gift-ask");
  assert.match(cruz.text, /Cruz is available \(QAR 340\)/);
  assert.match(cruz.text, /gift card/i);
  assert.doesNotMatch(cruz.text, /Kindly,/);

  const timed = turn({
    text: "55512345, around 6pm",
    order: { productName: "Cruz", priceQar: 340, giftCard: "", stage: "details" },
    firstReply: false,
    now
  });
  assert.match(timed.text, /today at 6 pm/);
  assert.doesNotMatch(timed.text, /during business hours/);
  const timedParts = timed.text.split(/\n+/);
  assert.match(timedParts[timedParts.length - 1], /15 minutes/);
});

test("a closed-hours pick goes to the gift card once, then payment for 11 am tomorrow", () => {
  const now = new Date("2026-12-16T18:30:00.000Z");
  const catalog = CATALOG.concat([{
    name: "Savannah",
    url: "https://graftonflowersqatar.com/en/product/savannah",
    image: "https://graftonflowersqatar.com/api/media/savannah/640.webp",
    priceQar: 240
  }]);
  const hello = turn({ text: "Hi, can I order flowers for tomorrow?", now, firstReply: true, catalog });
  assert.equal(hello.needsModel, false);
  assert.equal(hello.order.stage, "ask-item");
  assert.match(hello.text, /closed for tonight/);
  assert.match(hello.text, /10 AM/);
  assert.doesNotMatch(hello.text, /gift card/);

  const picked = turn({ text: "Savannah please", order: hello.order, now, firstReply: false, catalog });
  assert.equal(picked.order.stage, "gift-ask");
  assert.equal(picked.order.productName, "Savannah");
  assert.equal(picked.order.priceQar, 240);
  assert.match(picked.text, /gift card/i);
  assert.doesNotMatch(picked.text, /Would you like to order it\?/);
  for (const phrase of ["Savannah", "I'll have Savannah", "I'd like Savannah", "let's go with Savannah"]) {
    const choice = turn({ text: phrase, order: hello.order, now, firstReply: false, catalog });
    assert.equal(choice.order.stage, "gift-ask", phrase);
    assert.doesNotMatch(choice.text, /Would you like to order it\?/, phrase);
  }

  const card = turn({ text: "no card", order: picked.order, now, firstReply: false, catalog });
  assert.equal(card.order.giftCard, "");
  assert.equal(card.order.stage, "details");
  assert.match(card.text, /recipient's mobile number/);
  assert.match(card.text, /10 AM tomorrow/);
  assert.doesNotMatch(card.text, /gift card message sent across/);
  const movedOn = bot.validateWording([
    "Of course, no card. Savannah is available for QAR 240.",
    "Could you share the recipient's mobile number and your preferred delivery time? Delivery starts from 10 AM tomorrow."
  ], { template: card.text, catalog, now });
  assert.equal(movedOn.ok, true, movedOn.reason);
  const wrongStep = bot.validateWording([
    "Of course, no card. Savannah is available for QAR 240.",
    "Could you share the recipient's mobile number and your preferred delivery time tomorrow?"
  ], { template: picked.text, catalog, now });
  assert.equal(wrongStep.ok, false);
  assert.equal(wrongStep.reason, "validation_step");

  const paid = turn({ text: "66778899 at 11am", order: card.order, now, firstReply: false, catalog });
  assert.equal(paid.mode, "human");
  assert.equal(paid.waitingPayment, true);
  assert.match(paid.text, /We'll deliver it tomorrow at 11 am\./);
  assert.doesNotMatch(paid.text, /from 10 AM tomorrow, at/);
  assert.match(paid.text, /15 minutes/);
  assert.doesNotMatch(paid.text, /gift card/i);
  const paidParts = paid.text.split(/\n+/);
  assert.match(paidParts[paidParts.length - 1], /15 minutes/);
  const again = turn({ text: "66778899 at 11am", order: card.order, now, firstReply: false, catalog });
  assert.doesNotMatch(again.text, /gift card message sent across/);
});

test("a 7 pm delivery tomorrow does not require the 10 AM phrase", () => {
  const now = new Date("2026-12-16T18:30:00.000Z");
  const catalog = CATALOG.concat([{
    name: "Melia",
    url: "https://graftonflowersqatar.com/en/product/melia",
    image: "https://graftonflowersqatar.com/api/media/melia/640.webp",
    priceQar: 350
  }]);
  const paid = turn({
    text: "50011223, 7pm",
    order: { productName: "Melia", priceQar: 350, giftCard: "To Mum, with love", stage: "details" },
    firstReply: false,
    now,
    catalog
  });
  assert.equal(paid.mode, "human");
  assert.match(paid.text, /We'll deliver it tomorrow at 7 pm\./);
  assert.match(paid.text, /15 minutes/);
  assert.doesNotMatch(paid.text, /from 10 AM tomorrow/);
  const messages = [
    "Thanks, we’ve got her number. Delivery will be at 7 pm tomorrow.",
    "I’ll send you a payment link shortly. It’s active for 15 minutes; once paid, we’ll confirm your order and start preparing Melia."
  ];
  const accepted = bot.validateWording(messages, {
    template: paid.text,
    catalog,
    now,
    transcript: [{ from: "customer", text: "To Mum, with love" }, { from: "customer", text: "50011223, 7pm" }]
  });
  assert.equal(accepted.ok, true, accepted.reason);
  const tooEarly = turn({
    text: "50011223 at 9am",
    order: { productName: "Melia", priceQar: 350, giftCard: "", stage: "details" },
    firstReply: false,
    now,
    catalog
  });
  assert.match(tooEarly.text, /Delivery starts from 10 AM tomorrow\./);
  assert.doesNotMatch(tooEarly.text, /We'll deliver it tomorrow at 9 am/);
});

test("the payment message stays after the 90 minute line", () => {
  const now = new Date("2026-12-16T12:30:00.000Z");
  const asap = turn({
    text: "33445566 asap",
    order: { productName: "Pearl", priceQar: 550, giftCard: "", stage: "details" },
    firstReply: false,
    now
  });
  const parts = asap.text.split(/\n+/);
  const soonAt = parts.findIndex((line) => /90 minutes/.test(line));
  const payAt = parts.findIndex((line) => /15 minutes/.test(line));
  assert.ok(soonAt >= 0 && payAt > soonAt);
  assert.equal(payAt, parts.length - 1);
  const template = asap.text;
  const reversed = bot.validateWording([
    "I'll send a payment link over. It's active for 15 minutes.",
    "We usually need about 90 minutes."
  ], { template, catalog: CATALOG, now });
  assert.equal(reversed.ok, false);
  assert.equal(reversed.reason, "validation_step");
  const natural = bot.validateWording([
    "We usually need about 90 minutes, and we'll try to be quicker.",
    "I'll send a payment link over in a moment. It's active for 15 minutes, and we'll start once it's paid."
  ], { template, catalog: CATALOG, now });
  assert.equal(natural.ok, true);
  const stiff = bot.validateWording([
    "We can process the order for you during business hours. Kindly, share a time. The link is active for 15 minutes."
  ], { template, catalog: CATALOG, now });
  assert.equal(stiff.ok, false);
  const request = bot.buildWordingRequest({ model: "", transcript: [{ from: "agent", text: "Pearl is QAR 550." }], template, catalog: CATALOG, now });
  const prompt = JSON.stringify(request);
  assert.match(prompt, /not the text to copy|in your own words/);
  assert.match(prompt, /Would you like a gift card message with it/);
  assert.match(prompt, /around 6 pm today/);
  assert.match(prompt, /Pearl is QAR 550/);
});

test("closed hours are said once, then a pick goes to the gift card", () => {
  const now = new Date("2026-12-16T18:50:00.000Z");
  const catalog = CATALOG.concat([{
    name: "Melia",
    url: "https://graftonflowersqatar.com/en/product/melia",
    image: "https://graftonflowersqatar.com/api/media/melia/640.webp",
    priceQar: 350
  }]);
  const hello = turn({ text: "Hi", now, firstReply: true, catalog });
  assert.match(hello.text, /closed at the moment/);
  assert.match(hello.text, /10 AM tomorrow/);
  assert.equal(hello.order.closedWindow, "2026-12-16");

  const today = turn({ text: "I want to order flowers today", order: hello.order, now, firstReply: false, catalog });
  assert.match(today.text, /What would you like to order\?/);
  assert.doesNotMatch(today.text, /closed|10 AM/i);

  const photos = turn({ text: "Show me photos", order: hello.order, now, firstReply: false, catalog });
  assert.match(photos.text, /photos/);
  assert.match(photos.text, /https:\/\/graftonflowersqatar\.com\//);
  assert.doesNotMatch(photos.text, /closed|10 AM/i);
  const repeated = bot.validateWording([
    "You can see photos at https://graftonflowersqatar.com/. We're closed at the moment, so delivery starts at 10 AM tomorrow."
  ], { template: photos.text, catalog, now });
  assert.equal(repeated.ok, false);
  assert.equal(repeated.reason, "validation_step");
  const brief = JSON.stringify(bot.buildWordingRequest({ template: photos.text, now, catalog, transcript: [] }));
  assert.match(brief, /Do not say we are closed/);
  assert.match(brief, /Answer the customer's question first/);

  const tonight = turn({ text: "Can it come tonight?", order: hello.order, now, firstReply: false, catalog });
  assert.match(tonight.text, /can't deliver tonight/);
  assert.match(tonight.text, /closed/);
  assert.match(tonight.text, /10 AM tomorrow/);

  for (const phrase of ["I want melia", "I'd like melia", "melia please", "melia"]) {
    const pick = turn({ text: phrase, order: hello.order, now, firstReply: false, catalog });
    assert.equal(pick.order.stage, "gift-ask", phrase);
    assert.match(pick.text, /gift card/i, phrase);
    assert.doesNotMatch(pick.text, /Would you like to order it\?/, phrase);
  }

  const waiting = turn({
    text: "Ok",
    order: { productName: "Melia", priceQar: 350, giftCard: "", stage: "details", closedWindow: hello.order.closedWindow },
    now,
    firstReply: false,
    catalog
  });
  assert.equal(waiting.text, "Thanks, I'll wait for those details.");
  assert.doesNotMatch(waiting.text, /recipient's mobile number/);
  const accepted = bot.validateWording(["Thanks, I'll wait for those details."], { template: waiting.text, catalog, now });
  assert.equal(accepted.ok, true, accepted.reason);

  const firstToday = turn({ text: "I want to order flowers today", now, firstReply: true, catalog });
  assert.match(firstToday.text, /closed for tonight/);
  assert.match(firstToday.text, /tomorrow from 10 AM/);
  assert.match(firstToday.text, /What would you like to order\?/);
  const later = turn({ text: "Show me photos", order: firstToday.order, now, firstReply: false, catalog });
  assert.doesNotMatch(later.text, /closed|10 AM/i);
});

test("the shop is closed from 9 PM until 8 AM Qatar time", () => {
  const hours = [
    ["2026-12-16T18:00:00.000Z", true, "10 AM tomorrow"],
    ["2026-12-16T20:00:00.000Z", true, "10 AM tomorrow"],
    ["2026-12-16T21:00:00.000Z", true, "10 AM this morning"],
    ["2026-12-16T00:00:00.000Z", true, "10 AM this morning"],
    ["2026-12-16T04:59:00.000Z", true, "10 AM this morning"],
    ["2026-12-16T05:00:00.000Z", false, ""],
    ["2026-12-16T09:00:00.000Z", false, ""]
  ];
  for (const [iso, closed, when] of hours) {
    const now = new Date(iso);
    assert.equal(bot.afterClose(now), closed, iso);
    const reply = turn({ text: "Hi", now: now });
    assert.doesNotMatch(reply.text, /7:30|7\.30/, iso);
    if (closed) {
      assert.equal(bot.comingDelivery(now), when, iso);
      assert.match(reply.text, /closed at the moment/, iso);
      assert.match(reply.text, new RegExp(when.replace(" ", "\\s")), iso);
      assert.match(reply.text, /https:\/\/graftonflowersqatar\.com\//, iso);
      assert.match(reply.text, /place an order/, iso);
    } else {
      assert.doesNotMatch(reply.text, /closed at the moment/, iso);
      assert.match(reply.text, /Hello, good /, iso);
    }
  }
  const early = turn({
    text: "55551212 at 11 am",
    order: { productName: "Cruz", priceQar: 340, giftCard: "", stage: "details" },
    firstReply: false,
    now: new Date("2026-12-16T00:00:00.000Z")
  });
  assert.match(early.text, /We'll deliver it this morning at 11 am\./);
  assert.doesNotMatch(early.text, /10 AM tomorrow|from 10 AM/);
});

test("after 9 PM the bot is closed but takes an order for tomorrow", () => {
  const late = turn({ text: "Hi", now: new Date("2026-12-16T18:30:00.000Z") });
  assert.match(late.text, /Hello, good evening/);
  assert.match(late.text, /closed at the moment/);
  assert.match(late.text, /delivered tomorrow/);
  assert.match(late.text, /10 AM tomorrow/);
  assert.match(late.text, /https:\/\/graftonflowersqatar\.com\//);
  assert.doesNotMatch(late.text, /7:30|7\.30/);
  const order = turn({
    text: "55551212 at 5 pm",
    order: { productName: "Cruz", priceQar: 340, giftCard: "", stage: "details", recipient: "", deliveryTime: "" },
    firstReply: false,
    now: new Date("2026-12-16T18:30:00.000Z")
  });
  assert.match(order.text, /We'll deliver it tomorrow at 5 pm\./);
  assert.doesNotMatch(order.text, /from 10 AM tomorrow, at|https?:\/\/|7:30/);
});

test("only a deliberate Human pause is kept when older defaults move to Bot", () => {
  assert.equal(bot.intentionalHuman({ mode: "human", assignee: "staff2", labels: ["Order help"], notes: [] }), false);
  assert.equal(bot.intentionalHuman({ mode: "human", notes: [{ text: "Ironman took over this chat. Bot paused." }] }), true);
  assert.equal(bot.intentionalHuman({ mode: "human", waitingPayment: true, notes: [] }), true);
  assert.equal(bot.intentionalHuman({ mode: "human", order: { waitingPayment: true }, notes: [] }), true);
  assert.equal(bot.intentionalHuman({ mode: "human", notes: [{ text: "Waiting for a person to send the payment link. Bot paused." }] }), true);
  assert.equal(bot.intentionalHuman({ mode: "human", notes: [{ text: "Complaint handed to the team. Bot paused." }] }), true);
  assert.equal(bot.intentionalHuman({ mode: "human", notes: [{ text: "Refund request handed to the team. Bot paused." }] }), true);
  assert.equal(bot.intentionalHuman({ mode: "human", notes: [{ text: "Custom request handed to the team. Bot paused." }] }), true);
  assert.equal(bot.intentionalHuman({ mode: "human", notes: [{ text: "Bot paused before sending a reply that was not safe. A person needs to answer." }] }), true);
  assert.equal(bot.intentionalHuman({
    mode: "human",
    notes: [
      { text: "Ironman took over this chat. Bot paused." },
      { text: "Chat handed back to the bot." }
    ]
  }), false);
  assert.equal(bot.intentionalHuman({ mode: "bot", notes: [{ text: "Ironman took over this chat. Bot paused." }] }), false);
});

test("a nudge is sent once after an hour in bot mode and not while waiting for payment", () => {
  const start = Date.parse("2026-12-16T12:00:00.000Z");
  const quiet = {
    mode: "bot",
    nudgeSent: false,
    lastCustomerAt: start,
    lastBotAt: start,
    order: { stage: "greeted" }
  };
  assert.equal(bot.shouldNudge(quiet, start + 30 * 60 * 1000, bot.NUDGE_DELAY_MS), false);
  assert.equal(bot.shouldNudge(quiet, start + bot.NUDGE_DELAY_MS, bot.NUDGE_DELAY_MS), true);
  assert.equal(bot.NUDGE_DELAY_MS, 60 * 60 * 1000);
  assert.match(bot.nudgeText(), /just been some time/);
  assert.equal(bot.shouldNudge(Object.assign({}, quiet, { nudgeSent: true }), start + bot.NUDGE_DELAY_MS + 1, bot.NUDGE_DELAY_MS), false);
  assert.equal(bot.shouldNudge(Object.assign({}, quiet, { mode: "human" }), start + bot.NUDGE_DELAY_MS, bot.NUDGE_DELAY_MS), false);
  assert.equal(bot.shouldNudge(Object.assign({}, quiet, { waitingPayment: true }), start + bot.NUDGE_DELAY_MS, bot.NUDGE_DELAY_MS), false);
  assert.equal(bot.shouldNudge(quiet, start + 25 * 60 * 60 * 1000, bot.NUDGE_DELAY_MS), false);
});

test("language detection keeps an English chat in English when an Arabic gift card arrives", () => {
  assert.equal(bot.hasArabic("Hello"), false);
  assert.equal(bot.hasArabic("السلام عليكم"), true);
  assert.equal(bot.isArabicGreeting("السلام عليكم"), true);
  assert.equal(bot.nextCustomerLang({ currentLang: "en", text: "Hello", priorCustomerMessages: false }), "en");
  assert.equal(bot.nextCustomerLang({ currentLang: "en", text: "السلام عليكم", priorCustomerMessages: false }), "ar");
  assert.equal(bot.nextCustomerLang({
    currentLang: "en",
    text: "كل عام وأنت بخير يا أمي",
    stage: "gift-ask",
    lastShopText: "Would you like to have a gift card message sent across?",
    priorCustomerMessages: true
  }), "en");
  assert.equal(bot.nextCustomerLang({
    currentLang: "en",
    text: "كل عام وأنت بخير يا أمي",
    lastShopText: "Kindly type the gift card message.",
    priorCustomerMessages: true
  }), "en");
  assert.equal(bot.nextCustomerLang({
    currentLang: "en",
    text: "أبي أطلب ورد اليوم لو سمحت",
    priorCustomerMessages: true
  }), "ar");
  assert.equal(bot.englishStandIn("السلام عليكم"), "Hello");
  assert.equal(bot.confidentEnglishStandIn("السلام عليكم"), "Hello");
  assert.equal(bot.confidentEnglishStandIn("ممكن اشوف الكرت اذا جهز"), "");
  assert.equal(bot.englishStandIn("ممكن اشوف الكرت اذا جهز"), "ممكن اشوف الكرت اذا جهز");
  assert.equal(bot.translationIsFragment("ممكن اشوف الكرت اذا جهز", "what card"), true);
  assert.equal(bot.translationIsFragment("ممكن اشوف الكرت اذا جهز", "Can I see the card if it's ready?"), false);
  assert.equal(bot.validTranslation("ممكن اشوف الكرت اذا جهز", "what card", "ar-en"), false);
  assert.equal(bot.validTranslation("ممكن اشوف الكرت اذا جهز", "Can I see the card if it's ready?", "ar-en"), true);
  assert.equal(bot.shouldTranslateOutgoing("ar", "The roses are ready.", false), true);
  assert.equal(bot.shouldTranslateOutgoing("en", "The roses are ready.", false), false);
  assert.equal(bot.shouldTranslateOutgoing("ar", "الورد جاهز", false), false);
  assert.equal(bot.shouldTranslateOutgoing("ar", "https://pay.example.com/order/staff", true), false);
});

test("translation requests keep Qatari tone instructions and preserved facts", () => {
  const toEnglish = bot.buildTranslateRequest({
    model: "",
    direction: "ar-en",
    text: "كل عام وأنت بخير يا أمي"
  });
  assert.equal(toEnglish.model, "gpt-6.1-terra");
  assert.equal(Object.prototype.hasOwnProperty.call(toEnglish, "temperature"), false);
  assert.equal(typeof toEnglish.messages[0].content, "string");
  assert.equal(typeof toEnglish.messages[1].content, "string");
  assert.match(JSON.stringify(toEnglish), /clear English/);
  const toArabic = bot.buildTranslateRequest({
    model: "",
    direction: "en-ar",
    text: "Pastel is QAR 460. https://graftonflowersqatar.com/"
  });
  assert.equal(Object.prototype.hasOwnProperty.call(toArabic, "temperature"), false);
  assert.match(JSON.stringify(toArabic), /Qatari\/Gulf Arabic/);
  assert.match(JSON.stringify(toArabic), /not stiff textbook Modern Standard Arabic/);
  assert.match(JSON.stringify(toArabic), /exactly as they appear/);
  assert.match(JSON.stringify(toArabic), /do not transliterate product names into Arabic script/);
  assert.match(JSON.stringify(toArabic), /do not convert digits to Arabic-Indic numerals/);
  assert.match(JSON.stringify(toArabic), /QAR 350/);
  assert.match(JSON.stringify(toArabic), /Never add, drop, or soften facts/);
  const botArabic = bot.buildTranslateRequest({
    model: "",
    direction: "en-ar",
    bot: true,
    text: "Melia is QAR 350."
  });
  assert.equal(Object.prototype.hasOwnProperty.call(botArabic, "temperature"), false);
  assert.match(JSON.stringify(botArabic), /automated WhatsApp bot reply/);
  assert.match(JSON.stringify(botArabic), /Keep product names, QAR prices/);
  assert.equal(bot.parseTranslation("{\"translation\":\"Happy birthday Mum\"}"), "Happy birthday Mum");
  const source = "Melia is QAR 350. Order #GFTN-1234. Call +974 3348 9933. https://graftonflowersqatar.com/";
  assert.equal(bot.validTranslation(
    source,
    "Melia بـ QAR 350. الطلب #GFTN-1234. اتصل على +974 3348 9933. https://graftonflowersqatar.com/",
    "en-ar",
    CATALOG.concat([{ name: "Melia", priceQar: 350 }])
  ), true);
  assert.equal(bot.validTranslation(
    "Pastel is QAR 460. https://graftonflowersqatar.com/",
    "Pastel is available.",
    "en-ar"
  ), false);
  assert.equal(bot.validTranslation(
    "Melia is QAR 350.",
    "ميليا بـ 350.",
    "en-ar"
  ), false);
  assert.equal(bot.validTranslation(
    "Melia is QAR 350.",
    "Melia بـ ٣٥٠.",
    "en-ar"
  ), false);
  assert.equal(bot.validTranslation(
    "Melia is QAR 350.",
    "Melia بـ QAR ٣٥٠.",
    "en-ar"
  ), false);
  assert.equal(bot.validTranslation(
    "Order #GFTN-1234 is ready.",
    "الطلب جاهز.",
    "en-ar"
  ), false);
  assert.equal(bot.validTranslation(
    "Call +974 3348 9933.",
    "اتصل علينا.",
    "en-ar"
  ), false);
  assert.equal(bot.validTranslation(
    "Would you like to have a gift card message sent across?",
    "تبون نرسل رسالة بطاقة هدية across؟",
    "en-ar"
  ), false);
  assert.equal(bot.validTranslation(
    "Hello, good afternoon.",
    "مرحبا، مساء الخير today",
    "en-ar"
  ), false);
  assert.equal(bot.validTranslation(
    "How can I help you?",
    "حاضر. How can I help you?",
    "en-ar"
  ), false);
  assert.deepEqual(bot.leftoverEnglishWords(
    "Melia is QAR 350. https://graftonflowersqatar.com/",
    "Melia بـ QAR 350. https://graftonflowersqatar.com/ today",
    CATALOG.concat([{ name: "Melia", priceQar: 350 }])
  ), ["today"]);
  assert.equal(bot.validTranslation(
    "Melia is QAR 350. https://graftonflowersqatar.com/",
    "Melia بـ QAR 350. تقدر تشوف الباقي على https://graftonflowersqatar.com/",
    "en-ar",
    CATALOG.concat([{ name: "Melia", priceQar: 350 }])
  ), true);
  assert.match(JSON.stringify(bot.buildTranslateRequest({
    direction: "en-ar",
    bot: true,
    text: "You're welcome!"
  })), /Do not leave leftover English/);
});

test("protected times, product names, and leftover fragments stay atomic", () => {
  const catalog = CATALOG.concat([{ name: "100 Red Rose Vase", priceQar: 350 }]);
  const summary = [
    "Order summary",
    "Delivery: 10:00 AM",
    "100 Red Rose Vase × 1",
    "Call 97400000000",
    "Order #GFTN-1001"
  ].join("\n");
  const packed = bot.protectTranslationTokens(summary, catalog);
  assert.match(packed.text, /⟦T\d+⟧/);
  assert.doesNotMatch(packed.text, /10:00 AM/);
  assert.doesNotMatch(packed.text, /100 Red Rose Vase/);
  assert.doesNotMatch(packed.text, /97400000000/);
  assert.equal(packed.text.split("\n").length, 5);
  assert.ok(packed.tokens.some((item) => item.value === "10:00 AM" && item.kind === "time"));
  assert.ok(packed.tokens.some((item) => item.value === "100 Red Rose Vase" && item.kind === "product"));
  assert.equal(packed.tokens.some((item) => item.value === "8:45pm"), false);
  const compact = bot.protectTranslationTokens("Please deliver at 8:45pm or 10 AM on 31/12/2026.", catalog);
  assert.ok(compact.tokens.some((item) => item.value === "8:45pm"));
  assert.ok(compact.tokens.some((item) => item.value === "10 AM"));
  assert.ok(compact.tokens.some((item) => item.value === "31/12/2026"));
  const restored = bot.restoreTranslationTokens(
    packed.tokens.reduce((text, token) => text + token.placeholder + " ", "ملخص "),
    packed
  );
  assert.equal(restored.ok, true);
  assert.match(restored.text, /10:00 AM/);
  assert.match(restored.text, /100 Red Rose Vase/);
  const missing = bot.restoreTranslationTokens("ملخص الطلب جاهز.", packed);
  assert.equal(missing.ok, false);
  assert.equal(missing.text, "");

  const badSummary = [
    "ملخص الطلب",
    "التوصيل: 10:00 AM",
    "مزهرية ورد أحمر × 1",
    "اتصل 97400000000",
    "الطلب #GFTN-1001",
    "100 Red Rose Vase 00 AM"
  ].join("\n");
  assert.equal(bot.validTranslation(summary, badSummary, "en-ar", catalog), false);
  assert.equal(bot.hasTrailingDuplicateFragments(summary, badSummary, catalog), true);
  const goodSummary = [
    "ملخص الطلب",
    "التوصيل: 10:00 AM",
    "100 Red Rose Vase × 1",
    "اتصل 97400000000",
    "الطلب #GFTN-1001"
  ].join("\n");
  assert.equal(bot.validTranslation(summary, goodSummary, "en-ar", catalog), true);
  assert.equal((goodSummary.match(/100 Red Rose Vase/g) || []).length, 1);

  const times = "Please deliver at 9:52 PM or 8:45 PM. Call 97400000000.";
  const badTimes = "يرجى التوصيل الساعة 9:52 PM أو 8:45 PM 52 PM 45 PM";
  assert.equal(bot.validTranslation(times, badTimes, "en-ar", catalog), false);
  assert.equal(bot.hasTrailingDuplicateFragments(times, badTimes, catalog), true);
  const goodTimes = "يرجى التوصيل الساعة 9:52 PM أو 8:45 PM. اتصل 97400000000.";
  assert.equal(bot.validTranslation(times, goodTimes, "en-ar", catalog), true);
  const packedTimes = bot.protectTranslationTokens(times, catalog);
  assert.doesNotMatch(packedTimes.text, /9:52 PM/);
  assert.doesNotMatch(packedTimes.text, /8:45 PM/);
  assert.equal(packedTimes.tokens.filter((item) => item.kind === "time").map((item) => item.value).join("|"), "9:52 PM|8:45 PM");
});

test("Gulf dialect translation prompts include glossary, shop context, and recent chat", () => {
  const fixture = require("./fixtures/gulf-card-line.json");
  const toEnglish = bot.buildTranslateRequest({
    model: "gpt-6.1-terra",
    direction: "ar-en",
    text: fixture.arabic,
    context: fixture.context
  });
  const englishBlob = JSON.stringify(toEnglish);
  assert.equal(Object.prototype.hasOwnProperty.call(toEnglish, "temperature"), false);
  assert.equal(toEnglish.model, "gpt-6.1-terra");
  assert.match(englishBlob, /Gulf\/Qatari colloquial WhatsApp Arabic/);
  assert.match(englishBlob, /Prefer the Gulf\/Qatari dialect meaning over Modern Standard Arabic/);
  assert.match(englishBlob, /Translate the meaning, not word-by-word/);
  assert.match(englishBlob, /unvowelled, misspelled, mixed with English, or written in Arabizi/);
  assert.match(englishBlob, /سيده\/سيدا = straight/);
  assert.match(englishBlob, /مب\/مو = not/);
  assert.match(englishBlob, /ابي\/أبغى = I want/);
  assert.match(englishBlob, /شلون = how/);
  assert.match(englishBlob, /شنو\/شو = what/);
  assert.match(englishBlob, /وين = where/);
  assert.match(englishBlob, /وايد = a lot/);
  assert.match(englishBlob, /زين = good/);
  assert.match(englishBlob, /الحين = now/);
  assert.match(englishBlob, /باچر\/باكر = tomorrow/);
  assert.match(englishBlob, /عقب = after/);
  assert.match(englishBlob, /كم\/بكم\/على كم = how much/);
  assert.match(englishBlob, /يبغى\/يبي = wants/);
  assert.match(englishBlob, /خلاص = done\/ok/);
  assert.match(englishBlob, /خطين = two lines/);
  assert.match(englishBlob, /سطر = line \(card text\)/);
  assert.match(englishBlob, /بطاقة\/كرت = card/);
  assert.match(englishBlob, /المستلم = recipient/);
  assert.match(englishBlob, /توصيل = delivery/);
  assert.match(englishBlob, /فلوس = money/);
  assert.match(englishBlob, /بوكيه = bouquet/);
  assert.match(englishBlob, /ورد = flowers/);
  assert.match(englishBlob, /gift card message wording/);
  assert.match(englishBlob, /arrangements, gift card message wording, delivery, recipient number, and payment/);
  assert.match(toEnglish.messages[1].content, /Would you like to have a gift card message sent across/);
  assert.match(toEnglish.messages[1].content, /How should the gift card message be written/);
  assert.equal(bot.translateTargetText(toEnglish.messages[1].content), fixture.arabic);
  assert.match(englishBlob, /short alternative in brackets/);
  assert.equal(fixture.arabic, "اكتبها سيده مب خطين");
  assert.equal(fixture.english, "Write it straight (in one line), not two lines.");
  assert.equal(fixture.wrongEnglish, "Write it for a lady, not two lines.");

  const longContext = [];
  for (let i = 0; i < 8; i++) longContext.push({ from: i % 2 ? "agent" : "customer", text: "line " + i });
  const clipped = bot.buildTranslateRequest({
    direction: "ar-en",
    text: fixture.arabic,
    context: longContext
  });
  assert.doesNotMatch(clipped.messages[1].content, /line 0/);
  assert.doesNotMatch(clipped.messages[1].content, /line 1/);
  assert.match(clipped.messages[1].content, /line 2/);
  assert.match(clipped.messages[1].content, /line 7/);

  const back = bot.buildTranslateRequest({
    direction: "ar-en",
    text: "الورد جاهز.",
    backTranslate: true
  });
  assert.equal(Object.prototype.hasOwnProperty.call(back, "temperature"), false);
  assert.match(back.messages[0].content, /back into English/);
  assert.equal(typeof back.messages[1].content, "string");
  assert.equal(back.messages[1].content, "الورد جاهز.");
  assert.equal(bot.meaningDiffers("Pastel is QAR 460.", "Pastel is QAR 460."), false);
  assert.equal(bot.meaningDiffers("Pastel is QAR 460.", "Pastel is QAR 350."), true);
  assert.equal(bot.meaningDiffers("This arrangement is sold out.", "This arrangement is available."), true);
  assert.equal(bot.meaningDiffers("Delivery is at 6 pm.", "Delivery is at 8 pm."), true);
});

test("translation requests omit temperature and skip non-text chat context", () => {
  const wording = bot.buildWordingRequest({
    model: "",
    transcript: [{ from: "customer", text: "Hello" }],
    template: "How can I help you?",
    catalog: CATALOG,
    now: new Date("2026-12-16T09:00:00.000Z")
  });
  const translated = bot.buildTranslateRequest({
    model: "",
    direction: "en-ar",
    text: 12,
    context: [
      { from: "customer", type: "image", text: "Image: red roses" },
      { from: "customer", type: "contacts", text: "Contact: Lina" },
      { from: "customer", type: "location", text: "Location pin" },
      { from: "customer", type: "audio", text: "Voice message" },
      { from: "customer", type: "text", text: "أبي أطلب ورد اليوم" },
      { from: "agent", type: "text", text: null },
      { from: "customer", text: { body: "not a string" } },
      { from: "agent", type: "text", text: "Would you like to order some flowers today?" }
    ]
  });
  assert.equal(Object.prototype.hasOwnProperty.call(wording, "temperature"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(translated, "temperature"), false);
  assert.equal(translated.response_format.type, "json_object");
  assert.equal(translated.model, wording.model);
  assert.equal(typeof translated.messages[0].content, "string");
  assert.equal(typeof translated.messages[1].content, "string");
  assert.match(translated.messages[1].content, /أبي أطلب ورد اليوم/);
  assert.match(translated.messages[1].content, /Would you like to order some flowers today/);
  assert.doesNotMatch(translated.messages[1].content, /red roses|Contact: Lina|Location pin|Voice message|not a string/);
  assert.equal(bot.translateTargetText(translated.messages[1].content), "12");
});

test("thanks, ok, already-sent notes, yes-no checks, and complaints get short staff-like replies", () => {
  const thanks = turn({ text: "Thank yo", firstReply: false });
  assert.equal(thanks.action, "send");
  assert.equal(thanks.text, "You're welcome ❀");
  assert.doesNotMatch(thanks.text, /help you|what would you like to order/i);

  const welcome = turn({ text: "Thank you", firstReply: false });
  assert.equal(welcome.text, "You're welcome ❀");

  const ok = turn({ text: "Ok", firstReply: false });
  assert.equal(ok.text, "Okay");
  assert.doesNotMatch(ok.text, /what would you like to order/i);

  const sent = turn({ text: "I already send it", firstReply: false });
  assert.equal(sent.text, "Thanks");

  const done = turn({ text: "0088 done", firstReply: false });
  assert.equal(done.text, "Ok");

  const confirm = turn({
    text: "Crunchy flower right",
    firstReply: false,
    model: { action: "reply", available: false, suggestions: ["Cruz", "Pastel", "Pearl"] }
  });
  assert.equal(confirm.needsModel, false);
  assert.equal(confirm.text, "I'll check that for you.");
  assert.doesNotMatch(confirm.text, /What would you like to order|Cruz|graftonflowersqatar/i);

  const card = turn({ text: "Asking card", firstReply: false });
  assert.equal(card.text, "Do you mean a gift card message?");

  const missing = turn({
    text: "I did not receive my order",
    firstReply: false,
    model: { action: "reply", available: true, productName: "Pearl" }
  });
  assert.equal(missing.action, "handover");
  assert.equal(missing.mode, "human");
  assert.match(missing.text, /sorry|check|team/i);
  assert.doesNotMatch(missing.text, /Pearl|gift card/i);

  const delivery = turn({
    text: "The receiver gave a Thumama location and nobody was there, please add 20 riyal extra delivery charge",
    firstReply: false,
    model: { action: "reply", available: true, productName: "Pearl" }
  });
  assert.equal(delivery.action, "handover");
  assert.match(delivery.text, /sorry|check|team/i);
  assert.doesNotMatch(delivery.text, /Pearl is available|gift card/i);

  const priced = turn({
    text: "How much is this one",
    type: "image",
    hasImage: true,
    firstReply: false,
    model: { action: "reply", available: true, productName: "Pearl" }
  });
  assert.equal(priced.order.stage, "quoted");
  assert.match(priced.text, /Pearl is QAR 550/);
  assert.match(priced.text, /Would you like to order it\?/);
  assert.doesNotMatch(priced.text, /gift card/i);

  const yes = turn({ text: "Yes", firstReply: false });
  assert.match(yes.text, /What would you like to order\?/);
});

test("a shared location is acknowledged and does not open or restart an order", () => {
  const opening = turn({
    text: "Location: West Bay · 12.345678, 98.765432",
    type: "location",
    firstReply: true
  });
  assert.equal(opening.action, "ignore");
  assert.equal(opening.text, "");
  assert.doesNotMatch(opening.text, /deliver to this location|What would you like to order|gift card/i);
  assert.equal(opening.order.stage, "");

  const midOrder = turn({
    text: "Location: West Bay",
    type: "location",
    firstReply: false,
    order: { productName: "Pastel", priceQar: 460, giftCard: null, stage: "gift-ask" }
  });
  assert.match(midOrder.text, /delivery team/i);
  assert.equal(midOrder.order.productName, "Pastel");
  assert.doesNotMatch(midOrder.text, /deliver to this location|What would you like to order/i);

  const live = turn({
    text: "Location: 12.345678, 98.765432",
    type: "live_location",
    firstReply: false,
    order: { productName: "Pearl", priceQar: 550, giftCard: "", stage: "details" }
  });
  assert.match(live.text, /delivery team/i);
  assert.equal(live.order.productName, "Pearl");
});

test("a contact card supplies the recipient number, and a card without a number asks the customer to type it", () => {
  const waiting = {
    productName: "Pastel",
    priceQar: 460,
    giftCard: "",
    stage: "details",
    recipient: "",
    deliveryTime: ""
  };
  const withNumber = turn({
    text: "Contact card: Lina · +974 0000 0000",
    type: "contacts",
    firstReply: false,
    order: waiting
  });
  assert.equal(withNumber.order.recipient, "97400000000");
  assert.match(withNumber.text, /time you would like it delivered|mobile number/i);
  assert.doesNotMatch(withNumber.text, /unsupported/i);

  const missing = turn({
    text: "Contact card: Lina",
    type: "contacts",
    firstReply: false,
    order: waiting
  });
  assert.equal(missing.order.recipient, "");
  assert.match(missing.text, /type the recipient's mobile number/i);
});

test("an English gift card step still accepts an Arabic note after translation", () => {
  const asked = turn({
    text: "I would like the Pastel",
    firstReply: false,
    order: { productName: "Pastel", priceQar: 460, giftCard: null, stage: "quoted" }
  });
  assert.match(asked.text, /gift card/i);
  const card = turn({
    text: "Happy birthday Mum",
    firstReply: false,
    order: asked.order
  });
  assert.equal(card.order.giftCard, "Happy birthday Mum");
  assert.doesNotMatch(card.text, /Arabic customer service is currently unavailable/);
  assert.match(card.text, /recipient's mobile number|gift card|time/i);
});
