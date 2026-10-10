// Checks your SMTP settings by sending a one-line test email to EMAIL_TO.
import { config } from "../src/config.js";
import { sendTestEmail } from "../src/email.js";

const info = await sendTestEmail();
console.log(`Test email sent to ${config.email.to} (${info.messageId})`);
