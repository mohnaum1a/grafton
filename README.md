# grafton

Inbox for WhatsApp messages sent to +974 3348 9933.

```
node server.js
```

The inbox page, `GET /api/messages`, `POST /api/reply`, `POST /api/reply-image`, `POST /api/reply-document`, `POST /api/reply-video`, and `POST /api/chat` require a session from the sign-in page. `GET /webhook` and `POST /webhook` stay public, as do `/privacy`, `/data-deletion`, `/icon.png`, and `/login`.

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
- `DATA_DIR` — directory for chats, replies, translations, photos, voice notes, PDFs, videos, assignments, labels, Bot/Human mode, unread chats, reply language, and staff attribution. See below.
- `OPENAI_API_KEY` — used for automatic replies when a WhatsApp chat is in Bot mode, and for Arabic–English translation in the inbox. If empty, automatic replies stay quiet, incoming Arabic is shown as received, and manual replies still send as typed.
- `OPENAI_MODEL` — optional. If empty, automatic replies and translation use `gpt-6.1-terra`.

## Durable storage

The server writes these files under `DATA_DIR`:

- `events.jsonl` — incoming WhatsApp deliveries, including the original customer text
- `replies.jsonl` — outbound replies, including which person sent each one, and the agent's original English when a reply was translated to Qatari Arabic
- `translations.jsonl` — English translations of incoming Arabic customer messages. The original Arabic stays in `events.jsonl`
- `media/` — photos received from customers, photos sent from the inbox, voice notes received from customers, PDF files received or sent from the inbox, and videos received or sent from the inbox. The files stay here after Meta's temporary media links expire
- `inbox-state.json` — assignment, labels, Bot/Human mode, takeover notes, customer language, reply language, and which WhatsApp chats are still unread
- `sessions.json` — signed-in sessions, so Sign out can end one session without removing chats
- `bot-lessons.json` — scrubbed lessons learned from shadow-mode staff replies. The bot reads this file whenever it drafts a reply. It is not committed to the repository

If `DATA_DIR` is unset, the directory is `webhook-data` next to `server.js`. That folder is on the app disk. Render replaces that disk on deploy and restart, so the files do not survive there.

Mount a Render persistent disk at:

```
/var/data
```

Set `DATA_DIR=/var/data`. The app creates the three files inside that directory. It does not create the disk. Until the disk is mounted and `DATA_DIR` points at it, a deploy or restart drops the stored inbox.

## Team inbox

- A new customer WhatsApp message, including a photo, a voice note, a PDF, a video, or a shared location, marks that chat unread for the whole team. The chat list shows the unread count and bold text until someone clicks that chat. Opening it marks the chat read for everyone. Another customer message marks it unread again. Staff replies and system messages do not. Loading or refreshing the inbox does not select a chat and does not mark one read. The choice is stored in `inbox-state.json`.
- A customer photo is downloaded with `WHATSAPP_ACCESS_TOKEN` and stored under `DATA_DIR/media`. The thread shows it inline, with the caption underneath. Click the photo to open it full size. The chat list shows `📷 Photo`, or `📷` plus the caption. If the download fails, the message still stays in the chat. `GET /api/media/<file>` requires a signed-in session.
- A customer audio message or voice note is downloaded with `WHATSAPP_ACCESS_TOKEN` and stored under `DATA_DIR/media`. The thread shows an audio player so a signed-in person can listen. The chat list shows `Voice message`. If the download fails, the message still stays in the chat and the thread says the voice note couldn't be loaded. On start, the inbox also tries to download a stored voice note whose file is missing, using the media id kept in `events.jsonl`. WhatsApp media ids expire, and a voice note whose media id was never saved cannot be recovered.
- A customer PDF document is downloaded with `WHATSAPP_ACCESS_TOKEN` and stored under `DATA_DIR/media`. The thread shows the filename with Open and Download. The chat list shows `PDF` and the filename when WhatsApp provided one. If the download fails, the message still stays in the chat and the thread says the PDF couldn't be loaded. On start, the inbox also tries to download a stored PDF whose file is missing, using the media id kept in `events.jsonl`. Other document types stay as a text label and are not downloaded. `GET /api/media/<file>` requires a signed-in session.
- A customer video is downloaded with `WHATSAPP_ACCESS_TOKEN` and stored under `DATA_DIR/media`. The thread shows a video player, with the caption underneath. The chat list shows `Video`, or `Video` plus the caption. If the download fails, the message still stays in the chat and the thread says the video couldn't be loaded. On start, the inbox also tries to download a stored video whose file is missing, using the media id kept in `events.jsonl`. WhatsApp media ids expire, and a video whose media id was never saved cannot be recovered.
- A customer location pin is read from the webhook and kept with the original event in `events.jsonl`. The thread shows the place name and address when WhatsApp included them, the coordinates, a small OpenStreetMap preview centred on the pin, and an Open in Google Maps link. The map preview needs no API key. If the preview cannot load, the coordinates and the Google Maps link still show. The chat list shows `📍` and the place name when there is one. Coordinates, map links, and place names stay as written and are not translated. Earlier location messages that are still in `events.jsonl` are shown the same way. A location whose original webhook was never saved cannot be recovered. WhatsApp Cloud API delivers a shared pin as a location message. Live location is not a continuous stream on this API; if a later payload still arrives as a location message, that snapshot is shown the same way.
- In a Human chat, staff can attach a photo, PDF, or video from the attachment button beside Send, and can send a payment link from the Payment link button beside Send. Attach photo accepts a JPEG, PNG, or WebP image up to 5 MB. Attach PDF accepts a PDF up to 100 MB. Attach video accepts an MP4 or 3GP video up to 16 MB. The composer shows a preview and Remove. Send uploads the file to WhatsApp, sends it with the optional caption, stores a copy under `DATA_DIR/media`, and shows it in the thread with the signed-in person's name. A PDF is sent as a WhatsApp document message with its filename. A video is sent as a WhatsApp video message. Text replies and sample chats stay as they are. The bot never sends a payment link. Assignment and labels sit in the open chat's top bar.
- After the inbox is open, a new customer message plays a short chime in the browser. Messages already on screen at load, staff replies, and system messages stay quiet. The mute button in the inbox header mutes the chime on that computer. Sound starts on. The browser may block sound until the first click or key press in the inbox. The chime is generated on the page and is not downloaded.
- A signed-in person can assign a real WhatsApp chat to Ironman, Aquaman, Wolverine, or Hulk. The chat list shows that name. Clearing the choice stores Unassigned.
- Starter labels are Product question, Order help, Payment, and Complaint. A signed-in person can add or remove those, and can add a short custom label. The chat list can be searched by customer name, phone number, or message, and filtered by status or label.
- Real WhatsApp chats have the same Bot/Human switch as the sample chats. A newly created chat starts in Bot mode, so the bot greets first. Customer service can switch to Human at any time to reply and send a payment link, then hand the chat back to Bot. The bot also switches a chat to Human for a complaint, a refund, a custom request, or after the order details are collected. On the next start, chats left Human only by the earlier default move to Bot. A deliberate Human pause stays Human. That mode change does not send a WhatsApp message. Bot hides the composer until the chat is Human.
- Automatic replies run for a new customer message from the last 24 hours while the chat is in Bot mode. Human mode does not send an automatic reply. The server calls the OpenAI API directly. It does not use n8n, and it does not send from +974 6663 5344.
- Incoming Arabic customer messages stay stored as received. The inbox shows a clear English translation for agents, with the original Arabic underneath so gift card notes and other exact wording are not lost. If translation is unavailable, the original Arabic is shown and webhook delivery still succeeds. A shared location is not translated: coordinates, the map link, and any place name or address stay as WhatsApp sent them.
- Each chat tracks whether the customer is conversing in English or Arabic. An Arabic greeting or Arabic conversation turns on Qatari Arabic reply mode. An Arabic gift card note pasted during an English conversation does not switch the chat to Arabic. The reply box has an English / Qatari Arabic toggle so staff can override that at any time. When Qatari Arabic is selected, Send translates an English reply into natural Qatari Arabic and the inbox shows both the Arabic text that was sent and the agent's original English. Product names, QAR prices with Western digits, URLs, order numbers, and phone numbers stay in English exactly as typed. Other English words are translated, so an Arabic reply does not end with a leftover English word. Payment links stay manual and are not translated. If the agent already typed Arabic, or switched the toggle to English, the reply is sent as typed.
- The code decides the step. The model writes the wording in the staff voice, as one to three short WhatsApp messages. Arabic conversations get those replies in natural Qatari Arabic. If the wording is unsafe, the model fails, or `OPENAI_API_KEY` is missing, the fixed step text is sent instead. The bot marks the message read and shows typing, waits about 4 seconds so several quick messages get one reply, then pauses briefly between the short messages. A reply typed by staff is sent at once.
- The bot greets by the time of day in Asia/Qatar and asks if the customer wants to order. If they say yes, it asks what they would like. Thanks get "You're welcome ❀" with nothing added. A short ok, and a note that something was already sent, get a brief acknowledgement instead of a new sales question. An existing order, payment screenshot, delivery location, or status question is acknowledged without restarting the sale. A yes-or-no check is not answered with a catalog list. If they ask what is available, it names a few arrangements and links to https://graftonflowersqatar.com/. Those catalog photos are webp, which WhatsApp image messages do not accept here, so the bot names them in text instead of sending photos. A sold-out arrangement is named as sold out, with the website for today's available flowers.
- A price question names the price and asks if they would like to order it. A clear pick, or yes after that price, starts the order and asks about a gift card. It does not skip the gift card. Then it asks for the recipient's mobile number and a delivery time today. It does not ask for a delivery date. "As soon as possible" gets the 90 minute note first, then the payment message last: a link is coming, it is active for 15 minutes, and preparation starts once payment is done. It then switches that chat to Human. It never sends the payment link.
- From 9:00 PM until 8:00 AM Asia/Qatar time the bot says the shop is closed once, that an order can still be placed, and that delivery starts at 10 AM on the coming morning. During opening hours it never sends a closed message. Later replies answer the question without repeating that. A direct timing question, the delivery-time ask, and the final confirmation can still mention tomorrow. At 8:00 AM the shop is open again. It does not send a follow-up at 7:30 AM.
- Shadow mode is an owner switch saved in `DATA_DIR/shadow-mode.json`. The owner opens it from Owner settings in the inbox header. While it is on, the bot does not run a live conversation. From 8:00 AM until 9:00 PM Qatar time it sends nothing. From 9:00 PM until 8:00 AM it sends one fixed closed message per chat, then stays silent. In both cases it stores the reply it would have sent, in the customer's conversation language. Staff do not see those suggestions. The owner does, labelled "Bot suggestion (not sent)". Manual staff replies still send. `GET /api/shadow-export?since=<ISO>` returns the comparison rows for the owner.
- After shadow mode has staff replies, the owner can run a learning pass. `POST /api/lessons/learn` compares recent customer messages, hidden bot suggestions, and staff replies, keeps cases where staff handled it better, scrubs personal details, and saves short lessons plus staff wording in `DATA_DIR/bot-lessons.json`. The same pass can be run with `DATA_DIR=/var/data node learn.js`. A nightly routine can call either hook. `GET /api/lessons` lists the current lessons. `POST /api/lessons/remove` with `{"id":"..."}` deletes one. These routes are owner only. The bot rereads the file on every draft, so a new lesson is used without a redeploy. Learned lessons cannot override the fixed rules: no payment link from the bot, product names and QAR prices stay in English, complaints and delivery problems go to staff, and Arabic replies stay Arabic except those preserved facts.
- If a Bot chat goes quiet for 60 minutes after the bot's last message, and it is not waiting for a payment link, the bot sends one nudge. A new customer message starts a new quiet stretch.
- A complaint, cancellation, refund, custom request, missing order, or delivery problem gets a short apology or status check and switches that chat to Human. The bot then stops and does not restart a sale. If `OPENAI_API_KEY` is missing, the bot still sends the fixed step text. A fallback is logged by reason only, with no customer message in the log.

Replies and payment links still go out from +974 3348 9933 (phone number id `1441636122374099`) through `POST /api/reply` when `WHATSAPP_ACCESS_TOKEN` is set. The wording the bot follows is summarized in `docs/whatsapp-reply-style.md`.
