import Anthropic from "@anthropic-ai/sdk";
import { config, INTAKE_FIELDS } from "./config.js";
import { greeting, systemPrompt } from "./prompt.js";

const client = new Anthropic();

const MAX_TOOL_ROUNDS = 4;
const MAX_FIELD_LENGTH = 1000;
const FALLBACK_GOODBYE = "Thanks for calling. Someone from our team will be in touch soon. Goodbye!";
const ERROR_LINE =
  "Sorry, I'm having a little trouble on my end. I've noted your call and someone from our team will follow up with you.";

const INFO_KEYS = [...INTAKE_FIELDS.map((f) => f.key), "summary", "notes"];

const TOOLS = [
  {
    name: "save_caller_info",
    description:
      "Save or correct details about the caller. Call this as soon as you learn any detail. Only include fields you have new or corrected values for; omitted fields keep their previous value.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...Object.fromEntries(INTAKE_FIELDS.map((f) => [f.key, { type: "string", description: f.description }])),
        summary: { type: "string", description: "One or two sentence summary of the call so far" },
        notes: { type: "string", description: "Anything else the team should know" },
      },
    },
  },
  {
    name: "end_call",
    description:
      "Hang up the call. Only call this after you have said goodbye in the same reply, or when the caller asks to end the call.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        reason: { type: "string", description: "Why the call is ending, e.g. 'intake complete' or 'caller hung up'" },
      },
    },
  },
];

/**
 * One phone call: holds the Claude conversation, the details collected so far,
 * and a plain-text transcript for the email.
 *
 * The transport (Twilio ConversationRelay, or the terminal simulator) feeds in
 * caller speech with handleCallerTurn() and interruptions with
 * handleInterrupt(), and receives speech tokens through onText().
 */
export class CallSession {
  /**
   * @param {object} opts
   * @param {string} opts.callSid
   * @param {string} [opts.from] caller ID
   * @param {string} [opts.to] the number they dialled
   * @param {(token: string, last: boolean) => void} opts.onText stream speech to the caller
   * @param {(info: {spokenText: string}) => void} opts.onEnd agent decided to hang up
   */
  constructor({ callSid, from, to, onText, onEnd }) {
    this.callSid = callSid;
    this.from = from;
    this.to = to;
    this.onText = onText;
    this.onEnd = onEnd;

    this.startedAt = new Date();
    this.endedAt = null;
    this.endReason = null;
    this.info = {};
    this.transcript = [{ role: "agent", text: greeting() }];

    /** @type {Anthropic.Beta.BetaMessageParam[]} append-only Claude history */
    this.messages = [];
    this.turnId = 0;
    this.stream = null;
    this.current = Promise.resolve();
    this.pendingNote = null;
    this.ended = false;
  }

  /** Caller finished speaking. Cancels any reply still in progress. */
  handleCallerTurn(text) {
    const id = this.#cancelReply();
    const previous = this.current;
    this.current = (async () => {
      await previous.catch(() => {});
      if (id !== this.turnId || this.ended) return;
      try {
        await this.#runTurn(text, id);
      } catch (err) {
        console.error(`[${this.callSid}] turn failed:`, err);
        if (id === this.turnId) {
          this.onText(ERROR_LINE, true);
          this.transcript.push({ role: "agent", text: ERROR_LINE });
        }
      }
    })();
    return this.current;
  }

  /** Caller talked over the agent; `heard` is what was spoken before they cut in. */
  handleInterrupt(heard = "") {
    this.#cancelReply();
    const last = this.transcript.at(-1);
    if (last?.role === "agent") last.text = `${heard.trim()} [interrupted]`.trim();
    this.pendingNote = heard.trim()
      ? `[The caller interrupted you. They only heard: "${heard.trim()}"]`
      : "[The caller interrupted you before hearing your reply.]";
  }

  /** Call is over (hung up or ended by the agent). */
  close(reason = "caller hung up") {
    this.#cancelReply();
    this.ended = true;
    this.endedAt ??= new Date();
    this.endReason ??= reason;
  }

  get hasCallerSpoken() {
    return this.transcript.some((t) => t.role === "caller");
  }

  #cancelReply() {
    this.turnId += 1;
    this.stream?.abort();
    this.stream = null;
    return this.turnId;
  }

  async #runTurn(text, id) {
    const content = [];
    if (this.messages.length === 0) {
      content.push({
        type: "text",
        text: `[Call connected. Caller ID: ${this.from || "unknown"}. You already greeted them with: "${greeting()}"]`,
      });
    }
    if (this.pendingNote) {
      content.push({ type: "text", text: this.pendingNote });
      this.pendingNote = null;
    }
    content.push({ type: "text", text });
    this.messages.push({ role: "user", content });
    this.transcript.push({ role: "caller", text });

    let spokenText = "";
    let endRequested = false;
    let jsonRetries = 0;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const stream = client.beta.messages.stream({
        model: config.claude.model,
        max_tokens: 4096,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: config.claude.effort },
        cache_control: { type: "ephemeral" },
        system: systemPrompt(),
        tools: TOOLS,
        messages: this.messages,
      });
      this.stream = stream;

      let roundText = "";
      stream.on("text", (delta) => {
        if (id !== this.turnId) return;
        roundText += delta;
        this.onText(delta, false);
      });

      let message;
      try {
        message = await stream.finalMessage();
      } catch (err) {
        if (id !== this.turnId) return; // interrupted - the abort is expected
        // Only an unparseable streamed tool input is retried; API errors propagate.
        if (err instanceof Anthropic.APIError || jsonRetries++ >= 1) throw err;
        console.warn(`[${this.callSid}] tool input was not valid JSON, retrying`);
        round--;
        continue;
      }
      if (id !== this.turnId) return;

      spokenText += roundText;
      if (roundText.trim()) this.transcript.push({ role: "agent", text: roundText.trim() });

      if (message.stop_reason === "refusal") {
        // Partial output from a declined reply is discarded from the history.
        this.onText(` ${ERROR_LINE}`, false);
        this.transcript.push({ role: "agent", text: ERROR_LINE });
        this.pendingNote = "[Your previous reply was cut off. Continue the intake.]";
        break;
      }

      const assistantContent = echoableContent(message.content);
      if (assistantContent.length > 0) this.messages.push({ role: "assistant", content: assistantContent });

      const toolUses = message.content.filter((b) => b.type === "tool_use");
      if (toolUses.length === 0) break;

      const results = toolUses.map((tool) => {
        if (message.stop_reason === "max_tokens") {
          return toolError(tool.id, "Tool input was truncated; please try again.");
        }
        if (tool.name === "save_caller_info") return this.#saveInfo(tool);
        if (tool.name === "end_call") {
          endRequested = true;
          this.endReason = typeof tool.input?.reason === "string" ? tool.input.reason : "ended by agent";
          return { type: "tool_result", tool_use_id: tool.id, content: "Call ending." };
        }
        return toolError(tool.id, `Unknown tool: ${tool.name}`);
      });
      this.messages.push({ role: "user", content: results });

      if (endRequested) break;
    }

    if (endRequested && !spokenText.trim()) {
      this.onText(FALLBACK_GOODBYE, false);
      spokenText = FALLBACK_GOODBYE;
      this.transcript.push({ role: "agent", text: FALLBACK_GOODBYE });
    }
    this.onText("", true);
    this.stream = null;

    if (endRequested) {
      this.endedAt = new Date();
      this.onEnd({ spokenText });
    }
  }

  #saveInfo(tool) {
    const input = tool.input;
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return toolError(tool.id, "Input must be an object of string fields.");
    }
    const saved = [];
    for (const key of INFO_KEYS) {
      const value = input[key];
      if (typeof value === "string" && value.trim()) {
        this.info[key] = value.trim().slice(0, MAX_FIELD_LENGTH);
        saved.push(key);
      }
    }
    const missing = INTAKE_FIELDS.filter((f) => f.required && !this.info[f.key]).map((f) => f.label);
    return {
      type: "tool_result",
      tool_use_id: tool.id,
      content: `Saved: ${saved.join(", ") || "nothing"}. ${
        missing.length ? `Still missing required: ${missing.join(", ")}.` : "All required details collected."
      }`,
    };
  }
}

function toolError(toolUseId, message) {
  return { type: "tool_result", tool_use_id: toolUseId, is_error: true, content: message };
}

/**
 * After a mid-stream server-side fallback, model-internal blocks from before
 * the last `fallback` marker must not be echoed back; text blocks are kept.
 * Without a fallback the content is returned unchanged.
 */
function echoableContent(content) {
  const boundary = content.findLastIndex((b) => b.type === "fallback");
  if (boundary === -1) return content;
  return content.filter((b, i) => i > boundary || b.type === "text");
}
