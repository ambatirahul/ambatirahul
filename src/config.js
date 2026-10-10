import "dotenv/config";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

/**
 * The details the agent asks every caller for. Edit this list to change what
 * gets collected - the agent's prompt, its tool schema, and the email all
 * follow from it. `required: true` fields are ones the agent keeps asking
 * for (politely) before wrapping up.
 */
export const INTAKE_FIELDS = [
  { key: "full_name", label: "Full name", description: "Caller's first and last name", required: true },
  { key: "phone", label: "Callback number", description: "Best phone number to reach them (confirm the caller ID number or take a different one)", required: true },
  { key: "email", label: "Email", description: "Email address, spelled back to confirm", required: false },
  { key: "reason", label: "Reason for calling", description: "What they need help with, in their own words", required: true },
  { key: "urgency", label: "Urgency", description: "How urgent it is: low, normal, or urgent", required: false },
  { key: "callback_time", label: "Best time to call back", description: "When they'd like a callback", required: false },
];

export const config = {
  port: Number(process.env.PORT ?? 3000),
  // Public https base URL Twilio can reach, e.g. https://abc123.ngrok.app
  publicUrl: process.env.PUBLIC_URL?.replace(/\/+$/, ""),

  business: {
    name: process.env.BUSINESS_NAME ?? "our office",
    agentName: process.env.AGENT_NAME ?? "Ava",
    // Free-form facts the agent may share: hours, address, services, pricing...
    info: process.env.BUSINESS_INFO ?? "",
  },

  claude: {
    model: process.env.AGENT_MODEL ?? "claude-opus-5-5",
    // Low effort keeps replies fast enough for a natural phone conversation.
    effort: process.env.AGENT_EFFORT ?? "low",
  },

  twilio: {
    // When set, incoming /voice webhooks must carry a valid Twilio signature.
    authToken: process.env.TWILIO_AUTH_TOKEN,
    language: process.env.TWILIO_LANGUAGE ?? "en-US",
    voice: process.env.TWILIO_VOICE, // optional, provider-specific voice id
    ttsProvider: process.env.TWILIO_TTS_PROVIDER, // optional: ElevenLabs | Google | Amazon
  },

  email: {
    to: process.env.EMAIL_TO,
    from: process.env.EMAIL_FROM ?? process.env.SMTP_USER,
    smtp: {
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === "true", // true for port 465
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  },
};

export function assertServerConfig() {
  required("ANTHROPIC_API_KEY");
  required("EMAIL_TO");
  required("SMTP_HOST");
  required("SMTP_USER");
  required("SMTP_PASS");
  if (!config.twilio.authToken) {
    console.warn("[config] TWILIO_AUTH_TOKEN not set - webhook signature validation is OFF");
  }
}
