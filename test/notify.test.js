const { test } = require("node:test");
const assert = require("node:assert/strict");
const notify = require("../public/notify.js");

function chat(id, messages) {
  return { id, source: "whatsapp", messages };
}

test("the chime baseline ignores the first snapshot and later non-customer rows", () => {
  const first = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "agent", text: "We can help", t: 11, staffName: "Hana" },
      { from: "system", text: "Bot paused.", t: 12 },
      { from: "customer", type: "system", text: "Number changed", t: 13 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(null, first), false);
  assert.equal(notify.hasNewCustomerMessage(first, first), false);

  const withStaff = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "agent", text: "We can help", t: 11, staffName: "Hana" },
      { from: "agent", text: "Sending the link", t: 14, staffId: "staff1" },
      { from: "system", text: "Chat handed back to the bot.", t: 15 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(first, withStaff), false);

  const anotherSystem = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "system", text: "Number changed", t: 13 },
      { from: "customer", type: "system", text: "Another notice", t: 16 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(first, anotherSystem), false);
});

test("a later customer message is new, and a trimmed history is not", () => {
  const open = notify.customerCounts([
    chat("wa:97455551212", [{ from: "customer", text: "Hello", t: 10 }])
  ]);
  const next = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", text: "Are you open?", t: 20 }
    ]),
    chat("wa:97455551313", [{ from: "customer", text: "Need roses", t: 21 }])
  ]);
  assert.equal(notify.hasNewCustomerMessage(open, next), true);
  assert.equal(notify.hasNewCustomerMessage(next, next), false);

  const sameTextLater = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", text: "Hello", t: 30 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(open, sameTextLater), true);

  const trimmed = notify.customerCounts([
    chat("wa:97455551212", [{ from: "customer", text: "Are you open?", t: 20 }])
  ]);
  assert.equal(notify.hasNewCustomerMessage(next, trimmed), false);
  assert.equal(notify.hasNewCustomerMessage(undefined, next), false);
  assert.equal(notify.customerCounts(null).size, 0);
  assert.equal(notify.customerCounts([{ id: 1, source: "sample", messages: [{ from: "customer", text: "Hi", t: 1 }] }]).size, 0);
});

test("a customer photo chimes once, including when the preview url arrives later", () => {
  const open = notify.customerCounts([
    chat("wa:97455551212", [{ from: "customer", text: "Hello", t: 10 }])
  ]);
  const photo = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "image", text: "Image: roses", t: 20 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(open, photo), true);
  assert.equal(notify.hasNewCustomerMessage(photo, photo), false);

  const withUrl = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "image", text: "Image: roses", t: 20, image: { url: "/api/media/abc.jpg", caption: "roses" } }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(photo, withUrl), false);

  const bare = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "image", text: "Image: roses", t: 20, image: { url: "/api/media/abc.jpg", caption: "roses" } },
      { from: "customer", type: "image", text: "Image", t: 30 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(withUrl, bare), true);

  const staffPhoto = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "image", text: "Image: roses", t: 20 },
      { from: "customer", type: "image", text: "Image", t: 30 },
      { from: "agent", type: "image", text: "Image: on the way", t: 40, staffName: "Hana" }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(bare, staffPhoto), false);
});

test("a customer voice note chimes once, including when the player url arrives later", () => {
  const open = notify.customerCounts([
    chat("wa:97455551212", [{ from: "customer", text: "Hello", t: 10 }])
  ]);
  const voice = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "audio", text: "Voice message", t: 20 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(open, voice), true);
  assert.equal(notify.hasNewCustomerMessage(voice, voice), false);

  const withUrl = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "audio", text: "Voice message", t: 20, audio: { url: "/api/media/abc.ogg", mimeType: "audio/ogg" } }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(voice, withUrl), false);
});

test("a customer PDF chimes once, including when the file url arrives later", () => {
  const open = notify.customerCounts([
    chat("wa:97455551212", [{ from: "customer", text: "Hello", t: 10 }])
  ]);
  const pdf = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "document", text: "Document: invoice.pdf", t: 20 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(open, pdf), true);
  assert.equal(notify.hasNewCustomerMessage(pdf, pdf), false);

  const withUrl = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "document", text: "Document: invoice.pdf", t: 20, document: { url: "/api/media/abc.pdf", filename: "invoice.pdf" } }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(pdf, withUrl), false);
});

test("a customer video chimes once, including when the player url arrives later", () => {
  const open = notify.customerCounts([
    chat("wa:97455551212", [{ from: "customer", text: "Hello", t: 10 }])
  ]);
  const video = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "video", text: "Video", t: 20 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(open, video), true);
  assert.equal(notify.hasNewCustomerMessage(video, video), false);

  const withUrl = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "video", text: "Video", t: 20, video: { url: "/api/media/abc.mp4", mimeType: "video/mp4" } }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(video, withUrl), false);
});

test("a customer location chimes once", () => {
  const open = notify.customerCounts([
    chat("wa:97455551212", [{ from: "customer", text: "Hello", t: 10 }])
  ]);
  const pin = notify.customerCounts([
    chat("wa:97455551212", [
      { from: "customer", text: "Hello", t: 10 },
      { from: "customer", type: "location", text: "Location: West Bay · 12.345678, 98.765432", t: 20 }
    ])
  ]);
  assert.equal(notify.hasNewCustomerMessage(open, pin), true);
  assert.equal(notify.hasNewCustomerMessage(pin, pin), false);
});
