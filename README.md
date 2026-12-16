# grafton

Inbox for WhatsApp messages sent to +974 3348 9933.

```
node server.js
```

The inbox page, `GET /api/messages`, `POST /api/reply`, and `POST /api/chat` require a session from the sign-in page. `GET /webhook` and `POST /webhook` stay public, as do `/privacy`, `/data-deletion`, `/icon.png`, and `/login`.

## Sign-in

Open `/login`. The form asks for a username and a password. A matching staff username and password is checked first. Any other username with `INBOX_PASSWORD` still opens the inbox as Owner, so the current login is not locked out.

- **Owner.** Any username that is not a staff username, and `INBOX_PASSWORD`.
- **Staff.** Four customer-service sign-ins. The username and display name default to Ironman, Aquaman, Wolverine, and Hulk, in that order. A staff account can sign in only when its password is set.

Sign out is a button in the inbox. It deletes that session on the server and returns to the sign-in page, so the next person can sign in on the same computer. The browser's HTTP Basic prompt is not used.

Each reply sent on a real WhatsApp chat stores the signed-in person and shows that name on the message. Assignment, labels, and the Bot/Human switch are stored on the server.

## Environment

Set these in the host environment. Do not commit the password, staff passwords, access token, or verify token.

- `INBOX_PASSWORD` — owner password. If this and every staff password are unset, the inbox stays closed.
- `STAFF_1_PASSWORD`, `STAFF_2_PASSWORD`, `STAFF_3_PASSWORD`, `STAFF_4_PASSWORD` — passwords for Ironman, Aquaman, Wolverine, and Hulk. Leave one unset to disable that sign-in. The person can still be assigned a chat.
- `STAFF_1_USER`, `STAFF_2_USER`, `STAFF_3_USER`, `STAFF_4_USER` — optional usernames. Defaults are `Ironman`, `Aquaman`, `Wolverine`, and `Hulk`. Do not use a colon.
- `STAFF_1_NAME`, `STAFF_2_NAME`, `STAFF_3_NAME`, `STAFF_4_NAME` — optional display names. Defaults are Ironman, Aquaman, Wolverine, and Hulk.
- `WHATSAPP_ACCESS_TOKEN` — WhatsApp Cloud API token used to send replies from phone number id `1441636122374099`. If unset, incoming messages still arrive and the inbox says sending is not configured.
- `WEBHOOK_VERIFY_TOKEN` — Meta webhook verify token. If unset, the server reads `.webhook-verify-token`.
- `DATA_DIR` — directory for chats, replies, assignments, labels, Bot/Human mode, and staff attribution. See below.
- `OPENAI_API_KEY` — used only when a WhatsApp chat is in Bot mode. If empty, automatic replies stay quiet and the inbox and manual replies still work.
- `OPENAI_MODEL` — optional. If empty, automatic replies use `gpt-6.1-terra`.

## Durable storage

The server writes these files under `DATA_DIR`:

- `events.jsonl` — incoming WhatsApp deliveries
- `replies.jsonl` — outbound replies, including which person sent each one
- `inbox-state.json` — assignment, labels, Bot/Human mode, and takeover notes
- `sessions.json` — signed-in sessions, so Sign out can end one session without removing chats

If `DATA_DIR` is unset, the directory is `webhook-data` next to `server.js`. That folder is on the app disk. Render replaces that disk on deploy and restart, so the files do not survive there.

Mount a Render persistent disk at:

```
/var/data
```

Set `DATA_DIR=/var/data`. The app creates the three files inside that directory. It does not create the disk. Until the disk is mounted and `DATA_DIR` points at it, a deploy or restart drops the stored inbox.

## Team inbox

- A signed-in person can assign a real WhatsApp chat to Ironman, Aquaman, Wolverine, or Hulk. The chat list shows that name. Clearing the choice stores Unassigned.
- Starter labels are Product question, Order help, Payment, and Complaint. A signed-in person can add or remove those, and can add a short custom label. The chat list can be filtered by label.
- Real WhatsApp chats have the same Bot/Human switch as the sample chats. A chat that has never been switched starts in Human mode, so a signed-in person can reply and send a manual payment link right away. Bot hides the composer until the chat is switched back to Human. Switching mode, including handing a chat back to Bot, does not send a WhatsApp message.
- Automatic replies run only after a person switches that chat to Bot, and only for a customer message from the last 24 hours. Human mode does not send an automatic reply. The server calls the OpenAI API directly. It does not use n8n, and it does not send from +974 6663 5344.
- The bot asks for a gift card message (the customer can decline), the recipient's mobile number, and the delivery time. It says the order will be delivered today. It does not ask for a delivery date. After those details, it says the payment link will be sent shortly and will be active for 15 minutes, and that preparation starts once payment is done. It then switches that chat to Human. It never sends the payment link. A signed-in person sends that link by hand.
- A complaint, refund, or custom request switches that chat to Human and the bot stops. If `OPENAI_API_KEY` is missing, no automatic reply is sent.

Replies and payment links still go out from +974 3348 9933 (phone number id `1441636122374099`) through `POST /api/reply` when `WHATSAPP_ACCESS_TOKEN` is set. The wording the bot follows is summarized in `docs/whatsapp-reply-style.md`.
