# AI Phone Receptionist

A voice agent that answers your business phone number, talks with callers naturally, collects their details (name, callback number, email, reason for calling, urgency, best callback time), and emails you a summary with the full transcript after every call.

```
Caller ──phone──▶ Twilio number ──▶ ConversationRelay (speech ⇄ text)
                                          │  WebSocket
                                          ▼
                                    this server ──▶ Claude (conversation + tool calls)
                                          │
                                          └──▶ email to you when the call ends
```

- **Twilio** provides the phone number, speech-to-text and text-to-speech (ConversationRelay).
- **Claude** runs the conversation. It saves details with a `save_caller_info` tool as it hears them and hangs up with `end_call`.
- **Email** goes out through any SMTP provider (Gmail, Outlook, SendGrid, Postmark, etc.).

Callers can interrupt the agent mid-sentence. The agent is told what they actually heard, so it doesn't assume they got the whole reply.

## Setup

### 1. Install

Requires Node.js 20+.

```bash
npm install
cp .env.example .env   # then edit .env
```

### 2. Get your keys

| What | Where |
|---|---|
| `ANTHROPIC_API_KEY` | [console.anthropic.com](https://console.anthropic.com) → API Keys |
| Twilio phone number + `TWILIO_AUTH_TOKEN` | [console.twilio.com](https://console.twilio.com): buy a voice-capable number. The auth token is on the account dashboard |
| SMTP login | For Gmail: turn on 2-step verification, then create an [App Password](https://myaccount.google.com/apppasswords) and use it as `SMTP_PASS` |

In the Twilio console, make sure **ConversationRelay** is enabled for your account (Voice → Settings). You may need to accept the AI/ML features addendum.

### 3. Try it without a phone

Chat with the agent in your terminal to tune the prompt:

```bash
npm run simulate                  # prints the email it would send
npm run simulate -- --send-email  # actually sends it
npm run test-email                # just checks your SMTP settings
```

In the simulator, type `/hangup` to end the call or `/interrupt` to act as if you cut the agent off.

### 4. Connect your phone number

Twilio needs a public HTTPS URL. To run it locally, use [ngrok](https://ngrok.com):

```bash
ngrok http 3000                      # copy the https URL into PUBLIC_URL in .env
npm start
```

In the Twilio console, open **Phone Numbers → Manage → Active numbers → (your number)**. Under **Voice Configuration → A call comes in**, choose **Webhook**, enter `https://<your PUBLIC_URL>/voice` and set the method to **HTTP POST**. Save.

Call your number. When you hang up, the summary email arrives within a few seconds.

### 5. Deploy

Run it anywhere that supports long-lived WebSocket connections, such as Render, Railway, Fly.io, a VPS, or AWS/GCP containers. Avoid serverless functions with short timeouts. Then:

1. Set all the `.env` variables in your host's settings, with `PUBLIC_URL` set to the deployed URL.
2. Set `TWILIO_AUTH_TOKEN` so only genuine Twilio requests are accepted.
3. Point the Twilio webhook at `https://<deployed-url>/voice`.

## Customizing

| Change | Where |
|---|---|
| Which details to collect, and which are required | `INTAKE_FIELDS` in `src/config.js`. The prompt, tool schema and email all update automatically |
| Business name, agent name, hours, services, FAQs | `BUSINESS_NAME`, `AGENT_NAME`, `BUSINESS_INFO` in `.env` |
| Greeting, personality, rules | `src/prompt.js` |
| Email layout | `src/email.js` |
| Voice / language | `TWILIO_TTS_PROVIDER`, `TWILIO_VOICE`, `TWILIO_LANGUAGE` in `.env` |
| Model / response speed | `AGENT_MODEL` (default `claude-opus-5-5`) and `AGENT_EFFORT` (default `low`, which keeps replies fast on a call; raise it for more careful but slower replies) |

## How it works

| File | Role |
|---|---|
| `src/server.js` | `POST /voice` returns TwiML that connects the call to ConversationRelay. `/relay` is the WebSocket that receives caller speech as text and streams the agent's reply back token by token. Sends the email when the call ends. |
| `src/agent.js` | `CallSession`: one per call. Holds the Claude conversation, runs tool calls, handles interruptions, and keeps the transcript. |
| `src/prompt.js` | System prompt and greeting. |
| `src/email.js` | Builds and sends the summary email (plain text + HTML). If the caller gave a valid email, it's set as Reply-To. |

Security notes:
- With `TWILIO_AUTH_TOKEN` set, `/voice` rejects requests without a valid Twilio signature.
- Each WebSocket connection needs a one-time token issued by `/voice`, so nobody can open agent sessions directly.
- If an email fails to send, the collected details are written to the server log so nothing is lost.

## Costs (rough)

- Twilio: phone number (about $1–2/month) plus per-minute voice and ConversationRelay charges. See Twilio pricing.
- Claude: billed per token. A typical 2–3 minute intake call is a few cents at `low` effort.
- Email: free with Gmail at low volume.
