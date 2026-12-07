import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const root = resolve("workdir");
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });

const started = Date.now();
const log = (value) => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${JSON.stringify(value)}`);

class Inbox {
  #queue = [];
  #wake = null;
  push(text) {
    this.#queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null });
    this.#wake?.();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.#queue.length > 0) yield this.#queue.shift();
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
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    pathToClaudeCodeExecutable: join(homedir(), ".local/bin/claude"),
    settingSources: [],
  },
});

inbox.push(
  "Do exactly this, then end your turn immediately without waiting: 1) call Bash with run_in_background true and command `sleep 15 && echo bash-done`; 2) call the Agent tool with run_in_background true, subagent_type general-purpose, description 'Sleep helper', prompt 'Run the Bash command `sleep 30 && echo agent-done` (not in background) and reply with its output.'. When notified of results, reply with one short line.",
);

const stopAt = Date.now() + 120_000;
const timer = setInterval(() => {
  if (Date.now() > stopAt) {
    log({ end: true });
    process.exit(0);
  }
}, 1000);

for await (const message of q) {
  const short = { type: message.type, subtype: message.subtype, parent: message.parent_tool_use_id ?? undefined };
  if (message.type === "system" && message.subtype?.startsWith("task")) Object.assign(short, message);
  if (message.type === "system" && message.subtype === "background_tasks_changed") short.tasks = message.tasks;
  if (message.type === "system" && message.subtype === "session_state_changed") short.state = message.state;
  if (message.type === "assistant")
    short.content = message.message.content.map((b) => (b.type === "tool_use" ? { tool: b.name, id: b.id, input: b.input } : { [b.type]: (b.text ?? "").slice(0, 120) }));
  if (message.type === "user") {
    short.content = JSON.stringify(message.message.content).slice(0, 300);
    short.origin = message.origin;
    short.isReplay = message.isReplay;
    short.uuid = message.uuid;
  }
  if (message.type === "result") short.result = message.result?.slice?.(0, 120);
  log(short);
}
clearInterval(timer);
