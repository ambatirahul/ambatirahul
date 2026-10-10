import nodemailer from "nodemailer";
import { config, INTAKE_FIELDS } from "./config.js";

let transporter;
function getTransporter() {
  const { host, port, secure, user, pass } = config.email.smtp;
  transporter ??= nodemailer.createTransport({ host, port, secure, auth: { user, pass } });
  return transporter;
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Caller-supplied text ends up in the subject line; keep it to one short line.
const oneLine = (s, max = 80) => String(s).replace(/[\r\n\t]+/g, " ").trim().slice(0, max);

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

/** Build the subject, text and HTML bodies for a finished call. */
export function buildCallEmail(session) {
  const { info } = session;
  const endedAt = session.endedAt ?? new Date();
  const missing = INTAKE_FIELDS.filter((f) => f.required && !info[f.key]);

  const rows = [
    ...INTAKE_FIELDS.map((f) => [f.label, info[f.key] ?? "—"]),
    ["Notes", info.notes ?? "—"],
    ["Caller ID", session.from ?? "unknown"],
    ["Number dialled", session.to ?? "unknown"],
    ["Call started", session.startedAt.toLocaleString()],
    ["Duration", formatDuration(endedAt - session.startedAt)],
    ["How it ended", session.endReason ?? "unknown"],
    ["Call SID", session.callSid],
  ];

  const who = oneLine(info.full_name ?? session.from ?? "Unknown caller");
  const urgent = /urgent/i.test(info.urgency ?? "") ? "[URGENT] " : "";
  const subject = `${urgent}New call from ${who}${info.reason ? ` — ${oneLine(info.reason, 60)}` : ""}`;

  const transcriptText = session.transcript
    .map((t) => `${t.role === "agent" ? "Agent" : "Caller"}: ${t.text}`)
    .join("\n");

  const text = [
    info.summary ? `Summary: ${info.summary}\n` : "",
    missing.length ? `Not collected: ${missing.map((f) => f.label).join(", ")}\n` : "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    "Transcript",
    "----------",
    transcriptText,
  ].join("\n");

  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:640px;color:#1a1a1a">
  <h2 style="margin:0 0 8px">New call from ${escapeHtml(who)}</h2>
  ${info.summary ? `<p style="margin:0 0 16px;font-size:15px">${escapeHtml(info.summary)}</p>` : ""}
  ${
    missing.length
      ? `<p style="margin:0 0 16px;color:#a15c00">Not collected: ${escapeHtml(missing.map((f) => f.label).join(", "))}</p>`
      : ""
  }
  <table style="border-collapse:collapse;width:100%;font-size:14px">
    ${rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:6px 12px 6px 0;color:#666;white-space:nowrap;vertical-align:top">${escapeHtml(k)}</td><td style="padding:6px 0">${escapeHtml(v)}</td></tr>`,
      )
      .join("\n    ")}
  </table>
  <h3 style="margin:24px 0 8px">Transcript</h3>
  <div style="font-size:14px;line-height:1.5">
    ${session.transcript
      .map(
        (t) =>
          `<p style="margin:0 0 6px"><strong>${t.role === "agent" ? "Agent" : "Caller"}:</strong> ${escapeHtml(t.text)}</p>`,
      )
      .join("\n    ")}
  </div>
</div>`;

  return { subject, text, html };
}

export async function sendCallEmail(session) {
  const { subject, text, html } = buildCallEmail(session);
  const info = await getTransporter().sendMail({
    from: config.email.from,
    to: config.email.to,
    // Lets you reply straight to the caller when they left a valid email.
    replyTo: isEmail(session.info.email) ? session.info.email : undefined,
    subject,
    text,
    html,
  });
  return info.messageId;
}

export async function sendTestEmail() {
  return getTransporter().sendMail({
    from: config.email.from,
    to: config.email.to,
    subject: "Voice agent: test email",
    text: "If you can read this, SMTP is configured correctly.",
  });
}

function isEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
