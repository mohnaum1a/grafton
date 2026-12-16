# grafton

Inbox for WhatsApp messages sent to +974 3348 9933.

```
node server.js
```

The inbox page, `GET /api/messages`, and `POST /api/reply` use HTTP Basic auth. The username can be anything. `GET /webhook` and `POST /webhook` stay public.

## Environment

- `INBOX_PASSWORD` — password for the inbox and for sending replies. If unset, the inbox stays closed.
- `WHATSAPP_ACCESS_TOKEN` — WhatsApp Cloud API token used to send replies from phone number id `1441636122374099`. If unset, incoming messages still arrive and the inbox says sending is not configured.
- `WEBHOOK_VERIFY_TOKEN` — Meta webhook verify token. If unset, the server reads `.webhook-verify-token`.

Do not commit the password, access token, or verify token.
