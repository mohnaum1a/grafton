// SAMPLE DATA ONLY. Placeholder customers; no real people or numbers.
// from: "customer" | "bot" | "agent" | "system"
(function () {
  const now = Date.now(), m = (min) => now - min * 60000;
  window.SAMPLE_CHATS = [
    { id: 1, name: "Sample customer 1", phone: "+974 0000 0001", mode: "bot", stage: "browsing", unread: 1, messages: [
      { from: "customer", text: "Hi, do you have red roses for tomorrow?", t: m(42) },
      { from: "bot", text: "Hello! Yes, we have fresh red roses. A bouquet of 12 is available for delivery tomorrow. Would you like me to share the options?", t: m(41) },
      { from: "customer", text: "Yes please, and what time can you deliver?", t: m(6) } ] },
    { id: 2, name: "Sample customer 2", phone: "+974 0000 0002", mode: "bot", stage: "payment", needsHuman: true, unread: 2, messages: [
      { from: "customer", text: "I'd like the white lily bouquet with the small card.", t: m(95) },
      { from: "bot", text: "Lovely choice! Delivery to the address you gave is possible between 4 and 6 pm. Shall I confirm the order?", t: m(94) },
      { from: "customer", text: "Yes confirm. How do I pay?", t: m(12) },
      { from: "system", text: "Payment stage: agent to send link. The bot has stopped replying in this chat.", t: m(12) } ] },
    { id: 3, name: "Sample customer 3", phone: "+974 0000 0003", mode: "human", stage: "payment", unread: 0, messages: [
      { from: "customer", text: "Hello, I'd like a mixed spring bouquet delivered on Friday.", t: m(180) },
      { from: "bot", text: "Hello! Our mixed spring bouquet is available for Friday delivery. Would you like a gift card message with it?", t: m(179) },
      { from: "customer", text: "Yes: \"Happy birthday!\" Ok, how do I pay?", t: m(33) },
      { from: "system", text: "Payment stage: agent to send link. The bot has stopped replying in this chat.", t: m(33) },
      { from: "system", text: "Agent took over this chat. Bot paused.", t: m(30) },
      { from: "agent", text: "Hi! Thanks for your order. I'll send your payment link in a moment.", t: m(29) } ] },
    { id: 4, name: "Sample customer 4", phone: "+974 0000 0004", mode: "human", stage: "complaint", unread: 0, messages: [
      { from: "customer", text: "The flowers I received yesterday were wilted.", t: m(300) },
      { from: "bot", text: "I'm sorry to hear that. I'm passing you to a team member who can help.", t: m(299) },
      { from: "system", text: "Bot handed over: complaint detected.", t: m(299) },
      { from: "agent", text: "I'm sorry about that. Could you send a photo so we can arrange a replacement?", t: m(280) } ] },
    { id: 5, name: "Sample customer 5", phone: "+974 0000 0005", mode: "bot", stage: "browsing", unread: 0, messages: [
      { from: "customer", text: "What are your opening hours?", t: m(1500) },
      { from: "bot", text: "We're open every day from 9 am to 10 pm. Is there anything I can help you choose?", t: m(1499) },
      { from: "customer", text: "Thanks, that's all.", t: m(1490) } ] }
  ];
})();
