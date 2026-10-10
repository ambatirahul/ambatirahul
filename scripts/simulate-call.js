// Talk to the agent by typing instead of calling, to tune the prompt without a phone.
//   npm run simulate                 # prints the email it would send
//   npm run simulate -- --send-email # actually sends it (needs SMTP settings)
//   Type "/interrupt" to simulate talking over the agent, "/hangup" to end the call.
import readline from "node:readline";
import { stdin, stdout } from "node:process";
import { CallSession } from "../src/agent.js";
import { buildCallEmail, sendCallEmail } from "../src/email.js";
import { greeting } from "../src/prompt.js";

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("Set ANTHROPIC_API_KEY (in .env or your shell) first.");
  process.exit(1);
}

const sendEmail = process.argv.includes("--send-email");
const rl = readline.createInterface({ input: stdin, output: stdout });
let spokenSoFar = "";
let done = false;

const session = new CallSession({
  callSid: `SIM-${Date.now()}`,
  from: process.env.SIM_CALLER_ID ?? "+15555550123",
  to: "+15555550100",
  onText: (token, last) => {
    if (token) {
      if (!spokenSoFar) stdout.write("\nAgent: ");
      spokenSoFar += token;
      stdout.write(token);
    }
    if (last) {
      stdout.write("\n");
      spokenSoFar = "";
    }
  },
  onEnd: () => {
    done = true;
  },
});

console.log(`\nAgent: ${greeting()}\n`);

rl.setPrompt("You: ");
rl.prompt();
// Ctrl+D (end of input) ends the loop like a hang-up.
for await (const raw of rl) {
  const line = raw.trim();
  if (line === "/hangup") break;
  if (line === "/interrupt") {
    session.handleInterrupt(spokenSoFar.slice(0, Math.ceil(spokenSoFar.length / 2)));
    spokenSoFar = "";
    console.log("[interrupted]");
  } else if (line) {
    await session.handleCallerTurn(line);
  }
  if (done) break;
  rl.prompt();
}
rl.close();
session.close(done ? undefined : "caller hung up");

console.log("\n==== Collected info ====");
console.log(session.info);
const email = buildCallEmail(session);
if (sendEmail) {
  console.log(`\nSending email: ${email.subject}`);
  console.log(`Sent (${await sendCallEmail(session)})`);
} else {
  console.log(`\n==== Email preview ====\nSubject: ${email.subject}\n\n${email.text}`);
}
