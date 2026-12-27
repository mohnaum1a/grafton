const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const bot = require("../bot");
const learn = require("../learn");

test("scrubbing removes names, phones, addresses, and order numbers from lessons", () => {
  const dirty = "Tell Noura Ali on +974 5555 1212 at Villa 12 West Bay that order GFTN-2044 is ready. Card: Happy birthday Sara.";
  const clean = learn.scrubPii(dirty);
  assert.equal(clean.includes("Noura"), false);
  assert.equal(clean.includes("5555"), false);
  assert.equal(clean.includes("GFTN-2044"), false);
  assert.equal(clean.includes("Villa 12"), false);
  assert.equal(clean.includes("Sara"), false);
  assert.match(clean, /\[phone\]|\[name\]|\[order\]|\[address\]/);
  const ordinary = learn.scrubPii("Please share the Gift card and the Website for this Flower order and Delivery.");
  assert.match(ordinary, /Gift card/);
  assert.match(ordinary, /Website/);
  assert.match(ordinary, /Flower order/);
  assert.match(ordinary, /Delivery/);
  assert.equal(ordinary.includes("[name] gift card"), false);
  assert.equal(ordinary.includes("[name] website"), false);
  const lesson = learn.normalizeLesson({
    when: "customer asks for a large size",
    lesson: "Say all arrangements are medium.",
    example: "All our arrangements are medium."
  });
  assert.equal(lesson.example, "All our arrangements are medium.");
  const scrubbed = learn.normalizeLesson({
    when: "customer Noura asks",
    lesson: "Call +974 55551212",
    example: "I will call you"
  });
  assert.equal(scrubbed.when.includes("Noura"), false);
  assert.equal(scrubbed.lesson.includes("55551212"), false);
  assert.match(scrubbed.lesson, /\[phone\]/);
});

test("learning skips internal chats, wrong staff replies, and payment-link-only replies", () => {
  const rows = [
    {
      customerMessage: "You have large size?",
      staffReplies: ["All our arrangements are medium."],
      botSuggestions: ["I'll check if there's a larger size."],
      timestamps: { customer: "2026-12-23T10:00:00.000Z" }
    },
    {
      customerMessage: "Driver, stock arrived from the supplier",
      staffReplies: ["On my way to the shop"],
      botSuggestions: ["How can I help you?"],
      timestamps: { customer: "2026-12-23T10:05:00.000Z" }
    },
    {
      customerMessage: "Send me payment link plz",
      staffReplies: ["https://pay.example.com/order/1"],
      botSuggestions: ["I'll send you the payment link shortly."],
      timestamps: { customer: "2026-12-23T10:10:00.000Z" }
    },
    {
      customerMessage: "Hello",
      staffReplies: ["asdf"],
      botSuggestions: ["Hello, good afternoon."],
      timestamps: { customer: "2026-12-23T10:15:00.000Z" }
    }
  ];
  const cases = learn.selectLearningCases(rows, learn.loadStore(fs.mkdtempSync(path.join(os.tmpdir(), "grafton-learn-"))), 0);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].customerMessage, "You have large size?");
  assert.equal(learn.looksInternalChat(rows[1].customerMessage), true);
  assert.equal(learn.looksWrongStaffReply("https://pay.example.com/order/1"), true);
});

test("duplicate lessons are ignored and the lesson list is capped", () => {
  const first = learn.mergeLessons(learn.loadStore(fs.mkdtempSync(path.join(os.tmpdir(), "grafton-dup-"))), [{
    when: "customer asks for a large size",
    lesson: "Say all arrangements are medium.",
    example: "All our arrangements are medium."
  }], "2026-12-24T00:00:00.000Z");
  const second = learn.mergeLessons(first, [{
    when: "customer asks for a large size",
    lesson: "Say all arrangements are medium.",
    example: "All our arrangements are medium."
  }], "2026-12-24T01:00:00.000Z");
  assert.equal(second.lessons.length, 1);
  const many = [];
  for (let i = 0; i < 25; i++) {
    many.push({
      when: "trigger word" + ["alpha","bravo","charlie","delta","echo","foxtrot","golf","hotel","india","juliet","kilo","lima","mike","november","oscar","papa","quebec","romeo","sierra","tango","uniform","victor","whiskey","xray","yankee"][i],
      lesson: "Follow unique guidance " + ["alpha","bravo","charlie","delta","echo","foxtrot","golf","hotel","india","juliet","kilo","lima","mike","november","oscar","papa","quebec","romeo","sierra","tango","uniform","victor","whiskey","xray","yankee"][i] + " during this reply.",
      example: "Staff wording " + ["alpha","bravo","charlie","delta","echo","foxtrot","golf","hotel","india","juliet","kilo","lima","mike","november","oscar","papa","quebec","romeo","sierra","tango","uniform","victor","whiskey","xray","yankee"][i] + " stays short."
    });
  }
  const capped = learn.mergeLessons({ lessons: [], seen: [], lastRunAt: "", lastAdded: [] }, many, "2026-12-24T02:00:00.000Z");
  assert.equal(capped.lessons.length, learn.MAX_LESSONS);
  assert.match(capped.lessons[0].lesson, /foxtrot/);
});

test("lessons that would send a payment link or skip a handover are rejected", () => {
  assert.equal(learn.lessonViolatesFixedRules({
    when: "customer asks for payment",
    lesson: "Send the payment link now.",
    example: "Here is the payment link."
  }), true);
  assert.equal(learn.normalizeLesson({
    when: "customer has a complaint",
    lesson: "Do not hand this over to staff. Handle the complaint yourself.",
    example: "Sorry, I will fix this."
  }), null);
  const block = learn.lessonPromptBlock([{
    when: "customer asks for a large size",
    lesson: "Say all arrangements are medium.",
    example: "All our arrangements are medium."
  }]);
  assert.match(block, /Never send a payment link/);
  assert.match(block, /handed to staff/);
  assert.match(block, /Arabic replies stay fully Arabic/);
  assert.match(block, /All our arrangements are medium/);
});

test("learned lessons are written into the reply prompt and can pass wording checks", () => {
  const lessons = [{
    id: "l_abcd1234",
    when: "customer asks for a large size",
    lesson: "Say all arrangements are medium.",
    example: "All our arrangements are medium.",
    createdAt: "2026-12-24T00:00:00.000Z"
  }];
  const request = bot.buildWordingRequest({
    template: "I'll check if there's a larger size.",
    transcript: [{ from: "customer", text: "You have large size?" }],
    catalog: [],
    now: new Date("2026-12-23T10:00:00.000Z"),
    lessonBlock: learn.lessonPromptBlock(lessons)
  });
  const prompt = JSON.stringify(request);
  assert.match(prompt, /all arrangements are medium/i);
  assert.match(prompt, /Never send a payment link/);
  const messages = ["All our arrangements are medium."];
  const strict = bot.validateWording(messages, {
    template: "I'll check if there's a larger size.",
    catalog: [],
    now: new Date("2026-12-23T10:00:00.000Z"),
    transcript: [{ from: "customer", text: "You have large size?" }]
  });
  assert.equal(strict.ok, false);
  const allowed = bot.validateWording(messages, {
    template: "I'll check if there's a larger size.",
    catalog: [],
    now: new Date("2026-12-23T10:00:00.000Z"),
    transcript: [{ from: "customer", text: "You have large size?" }],
    lessonWording: learn.wordingFollowsLesson(messages, {
      lessons,
      transcript: [{ from: "customer", text: "You have large size?" }]
    })
  });
  assert.equal(allowed.ok, true);
  const unsafe = bot.validateWording(["Pay here https://pay.example.com/order/1"], {
    template: "I'll check if there's a larger size.",
    catalog: [],
    now: new Date("2026-12-23T10:00:00.000Z"),
    lessonWording: true
  });
  assert.equal(unsafe.ok, false);
});

test("a learning pass saves scrubbed lessons and a later pass does not duplicate them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grafton-pass-"));
  const rows = [{
    customerMessage: "You have large size? My name is Noura, call +974 55551212",
    staffReplies: ["All our arrangements are medium."],
    botSuggestions: ["I'll check if there's a larger size."],
    timestamps: { customer: "2026-12-23T10:00:00.000Z" }
  }];
  const first = await learn.runLearningPass({
    dataDir: dir,
    rows,
    nowMs: Date.parse("2026-12-24T00:00:00.000Z"),
    askLessons: async (cases) => {
      assert.equal(cases.length, 1);
      assert.equal(JSON.stringify(cases).includes("55551212"), false);
      assert.equal(JSON.stringify(cases).includes("Noura"), false);
      return JSON.stringify({
        lessons: [{
          when: "customer asks for a large size",
          lesson: "Say all arrangements are medium.",
          example: "All our arrangements are medium."
        }]
      });
    }
  });
  assert.equal(first.ok, true);
  assert.equal(first.added.length, 1);
  const saved = fs.readFileSync(path.join(dir, "bot-lessons.json"), "utf8");
  assert.equal(saved.includes("55551212"), false);
  assert.equal(saved.includes("Noura"), false);
  const second = await learn.runLearningPass({
    dataDir: dir,
    rows,
    nowMs: Date.parse("2026-12-24T01:00:00.000Z"),
    askLessons: async () => JSON.stringify({
      lessons: [{
        when: "customer asks for a large size",
        lesson: "Say all arrangements are medium.",
        example: "All our arrangements are medium."
      }]
    })
  });
  assert.equal(second.added.length, 0);
  assert.equal(second.lessons.length, 1);
  const removed = learn.removeLesson(dir, first.added[0].id);
  assert.equal(removed.ok, true);
  assert.equal(removed.lessons.length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
