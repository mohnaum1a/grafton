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
  assert.equal(bot.greetingFor(new Date("2026-12-16T06:00:00.000Z")), "Hello and good morning!");
  assert.equal(bot.greetingFor(new Date("2026-12-16T12:00:00.000Z")), "Hi, good day!");
  assert.equal(bot.greetingFor(new Date("2026-12-16T18:00:00.000Z")), "Hello and good evening!");
  assert.equal(bot.greetingFor(new Date("2026-12-16T22:30:00.000Z")), "Hello and good evening!");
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

test("complaints, refunds, and custom requests hand over with no reply text", () => {
  const refund = turn({ text: "I want a refund please" });
  assert.equal(refund.action, "handover");
  assert.equal(refund.reason, "refund");
  assert.equal(refund.mode, "human");
  assert.equal(refund.text, "");
  assert.equal(refund.label, "Complaint");

  const complaint = turn({ text: "I have a complaint about the flowers" });
  assert.equal(complaint.reason, "complaint");
  assert.equal(complaint.mode, "human");

  const custom = turn({ text: "Can you make a custom bouquet for me" });
  assert.equal(custom.reason, "custom");
  assert.equal(custom.mode, "human");
  assert.equal(custom.text, "");
});

test("an available arrangement asks for gift card, mobile, and a time today", () => {
  const asked = turn({ text: "I would like the Pastel" });
  assert.equal(asked.action, "send");
  assert.equal(asked.mode, "bot");
  assert.match(asked.text, /Hello and good evening!/);
  assert.match(asked.text, /Pastel is available for delivery today \(QAR 460\)/);
  assert.match(asked.text, /The order will be delivered today/);
  assert.match(asked.text, /gift card message/);
  assert.match(asked.text, /recipient's mobile number/);
  assert.match(asked.text, /time you would like it delivered/);
  assert.match(asked.text, /90 minutes/);
  assert.doesNotMatch(asked.text, /\bdate\b|tomorrow|which day|delivery date/i);
  assert.equal(bot.containsPaymentLink(asked.text), false);
  assert.equal(asked.order.productName, "Pastel");
  assert.equal(asked.order.giftCard, null);
});

test("declining the card and giving a mobile and time waits for a person to send the link", () => {
  const order = bot.normalizeOrder({ productName: "Pastel", productUrl: "https://graftonflowersqatar.com/en/product/pastel-legacy-20", priceQar: 460 });
  const declined = turn({ text: "No need gift card", order, firstReply: false });
  assert.equal(declined.action, "send");
  assert.match(declined.text, /Okay, noted/);
  assert.match(declined.text, /mobile number/);
  assert.match(declined.text, /What time would you like it delivered\?|time you would like it delivered/);
  assert.equal(declined.order.giftCard, "");
  assert.doesNotMatch(declined.text, /https?:\/\//);
  assert.doesNotMatch(declined.text, /\bdate\b/i);

  const ready = turn({
    text: "55551212 at 5 pm",
    order: declined.order,
    firstReply: false
  });
  assert.equal(ready.action, "send");
  assert.equal(ready.mode, "human");
  assert.equal(ready.label, "Payment");
  assert.match(ready.text, /The payment link will be sent shortly/);
  assert.match(ready.text, /active for 15 minutes/);
  assert.match(ready.text, /preparation of the arrangement can start/);
  assert.match(ready.text, /delivered today at 5 pm/);
  assert.match(ready.text, /No gift card/);
  assert.doesNotMatch(ready.text, /https?:\/\/|\bdate\b/i);
  assert.equal(bot.containsPaymentLink(ready.text), false);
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
  assert.match(matched.text, /delivered today/);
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
  assert.match(unavailable.text, /unavailable at the moment/);
  assert.match(unavailable.text, /Pearl \(QAR 550\)/);
  assert.doesNotMatch(unavailable.text, /Not A Real Flower|sold-out|sold out/i);
  assert.match(unavailable.text, /https:\/\/graftonflowersqatar\.com\//);
});

test("arabic greeting stays in English and a bare model url is not copied through", () => {
  const arabic = turn({ text: "السلام عليكم" });
  assert.match(arabic.text, /Unfortunately, Arabic customer service is currently unavailable at the moment/);
  assert.match(arabic.text, /Would you like to order any flowers for delivery today\?/);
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
