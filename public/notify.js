// Decides when the inbox should chime. The page keeps the previous
// customer-message snapshot and asks this on each refresh. No network.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.graftonNotify = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function customerCounts(chats) {
    const counts = new Map();
    if (!Array.isArray(chats)) return counts;
    for (const chat of chats) {
      if (!chat || chat.source !== "whatsapp" || typeof chat.id !== "string" || !Array.isArray(chat.messages)) continue;
      for (const message of chat.messages) {
        if (!message || message.from !== "customer" || message.type === "system") continue;
        const key = chat.id + "\n" + String(message.t) + "\n" + String(message.text || "");
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return counts;
  }

  // prev is null until the first successful load. That load is the baseline
  // and must not chime, even when the inbox already has customer messages.
  function hasNewCustomerMessage(prev, next) {
    if (!prev || !next) return false;
    for (const [key, count] of next) {
      if ((prev.get(key) || 0) < count) return true;
    }
    return false;
  }

  return { customerCounts, hasNewCustomerMessage };
});
