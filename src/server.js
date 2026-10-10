import crypto from "node:crypto";
import http from "node:http";
import express from "express";
import twilio from "twilio";
import { WebSocketServer } from "ws";
import { CallSession } from "./agent.js";
import { assertServerConfig, config } from "./config.js";
import { sendCallEmail } from "./email.js";
import { greeting } from "./prompt.js";

assertServerConfig();

const app = express();
app.set("trust proxy", true);
app.use(express.urlencoded({ extended: false }));

// One-time tokens tie each WebSocket connection to a /voice webhook we accepted,
// so random clients can't open relay sessions (and burn API credit).
const RELAY_TOKEN_TTL_MS = 2 * 60 * 1000;
const relayTokens = new Map();

function baseUrl(req) {
  return config.publicUrl ?? `${req.protocol}://${req.get("host")}`;
}

function isValidTwilioRequest(req) {
  if (!config.twilio.authToken) return true;
  const signature = req.get("X-Twilio-Signature") ?? "";
  return twilio.validateRequest(config.twilio.authToken, signature, baseUrl(req) + req.originalUrl, req.body ?? {});
}

app.get("/health", (_req, res) => res.json({ ok: true }));

// Twilio calls this when someone dials your number ("A call comes in" webhook).
app.post("/voice", (req, res) => {
  if (!isValidTwilioRequest(req)) {
    console.warn("[voice] rejected request with invalid Twilio signature");
    return res.status(403).send("Invalid signature");
  }

  const token = crypto.randomBytes(24).toString("hex");
  relayTokens.set(token, Date.now() + RELAY_TOKEN_TTL_MS);

  const wsUrl = `${baseUrl(req).replace(/^http/, "ws")}/relay?token=${token}`;
  const response = new twilio.twiml.VoiceResponse();
  const connect = response.connect();
  connect.conversationRelay({
    url: wsUrl,
    welcomeGreeting: greeting(),
    language: config.twilio.language,
    interruptible: "speech",
    ...(config.twilio.voice && { voice: config.twilio.voice }),
    ...(config.twilio.ttsProvider && { ttsProvider: config.twilio.ttsProvider }),
  });
  response.hangup(); // runs once the relay session ends

  console.log(`[voice] incoming call ${req.body?.CallSid} from ${req.body?.From}`);
  res.type("text/xml").send(response.toString());
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  const token = url.searchParams.get("token");
  const expiresAt = token && relayTokens.get(token);
  if (url.pathname !== "/relay" || !expiresAt || expiresAt < Date.now()) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  relayTokens.delete(token);
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
});

setInterval(() => {
  const now = Date.now();
  for (const [token, expiresAt] of relayTokens) if (expiresAt < now) relayTokens.delete(token);
}, 60_000).unref();

// Twilio ConversationRelay: Twilio does speech-to-text and text-to-speech and
// exchanges plain text with us over this socket.
wss.on("connection", (ws) => {
  let session = null;
  let hangupTimer = null;
  let emailed = false;

  const send = (msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    switch (msg.type) {
      case "setup":
        session = new CallSession({
          callSid: msg.callSid,
          from: msg.from,
          to: msg.to,
          onText: (token, last) => send({ type: "text", token, last }),
          onEnd: ({ spokenText }) => {
            // Give text-to-speech time to finish the goodbye before hanging up.
            const delay = Math.min(20_000, 1500 + spokenText.length * 65);
            hangupTimer = setTimeout(() => send({ type: "end" }), delay);
          },
        });
        console.log(`[relay] session started for call ${msg.callSid}`);
        break;

      case "prompt":
        if (session && msg.voicePrompt?.trim()) {
          console.log(`[relay] caller: ${msg.voicePrompt}`);
          session.handleCallerTurn(msg.voicePrompt);
        }
        break;

      case "interrupt":
        session?.handleInterrupt(msg.utteranceUntilInterrupt ?? "");
        break;

      case "dtmf":
        if (session && msg.digit) session.handleCallerTurn(`[Caller pressed key ${msg.digit}]`);
        break;

      case "error":
        console.error(`[relay] Twilio error: ${msg.description}`);
        break;
    }
  });

  ws.on("close", async () => {
    clearTimeout(hangupTimer);
    if (!session || emailed) return;
    emailed = true;
    // Let a reply that's still generating finish (it may save final details),
    // but don't hold the email for more than a few seconds.
    await Promise.race([session.current.catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);
    session.close();
    console.log(`[relay] call ${session.callSid} ended (${session.endReason})`);
    if (!session.hasCallerSpoken) {
      console.log(`[relay] caller never spoke - no email sent`);
      return;
    }
    try {
      const id = await sendCallEmail(session);
      console.log(`[email] sent summary for ${session.callSid} (${id})`);
    } catch (err) {
      console.error(`[email] failed for ${session.callSid}:`, err);
      console.error(`[email] collected info was:`, JSON.stringify(session.info));
    }
  });
});

server.listen(config.port, () => {
  console.log(`Voice agent listening on port ${config.port}`);
  console.log(`Set your Twilio number's voice webhook to: ${config.publicUrl ?? "https://<your-public-host>"}/voice (HTTP POST)`);
});
