import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const root = resolve("workdir");
mkdirSync(root, { recursive: true });

class Inbox {
  #queue = [];
  #wake = null;
  #closed = false;
  push(text, uuid) {
    this.#queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid });
    this.#wake?.();
  }
  close() { this.#closed = true; this.#wake?.(); }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.#queue.length > 0) yield this.#queue.shift();
      if (this.#closed) return;
      await new Promise((r) => (this.#wake = r));
      this.#wake = null;
    }
  }
}

const inbox = new Inbox();
const q = query({
  prompt: inbox,
  options: {
    cwd: root,
    model: "haiku",
    includePartialMessages: true,
    settingSources: [],
    pathToClaudeCodeExecutable: join(homedir(), ".local/bin/claude"),
  },
});
const summary = (m) => {
  const { type, subtype, session_id, uuid } = m;
  const extra = m.type === "user" || m.type === "assistant" ? JSON.stringify(m.message?.content).slice(0, 300) : m.type === "result" ? JSON.stringify({ result: m.result, num_turns: m.num_turns, usage: m.usage }).slice(0, 300) : m.type === "system" ? JSON.stringify(Object.keys(m)) : m.type === "stream_event" ? m.event?.type : "";
  return `${type}/${subtype ?? ""} session=${session_id} uuid=${uuid ?? ""} ${extra}`;
};
const steps = [["Reply with exactly: one", crypto.randomUUID()], ["/clear", crypto.randomUUID()], ["Reply with exactly: two", crypto.randomUUID()]];
let i = 0;
inbox.push(...steps[0]);
console.log("SENT", steps[0]);
for await (const m of q) {
  if (m.type === "stream_event") continue;
  console.log(summary(m));
  if (m.type === "result") {
    i += 1;
    if (i >= steps.length) { inbox.close(); continue; }
    inbox.push(...steps[i]);
    console.log("SENT", steps[i]);
  }
}
