import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const root = resolve("workdir");
rmSync(root, { recursive: true, force: true });
const dirA = join(root, "a");
const dirB = join(root, "b");
mkdirSync(dirA, { recursive: true });
mkdirSync(dirB, { recursive: true });
writeFileSync(join(dirA, "CLAUDE.md"), "End every answer with the exact token MARKER-42.\n");

const executable = join(homedir(), ".local/bin/claude");
const log = (label, value) => console.log(`\n### ${label}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);

class Inbox {
  #queue = [];
  #wake = null;
  #closed = false;
  push(text) {
    this.#queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null });
    this.#wake?.();
  }
  close() {
    this.#closed = true;
    this.#wake?.();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.#queue.length > 0) yield this.#queue.shift();
      if (this.#closed) return;
      await new Promise((r) => (this.#wake = r));
      this.#wake = null;
    }
  }
}

const session = (options) => {
  const inbox = new Inbox();
  const permissions = [];
  const q = query({
    prompt: inbox,
    options: {
      model: "haiku",
      permissionMode: "default",
      includePartialMessages: true,
      pathToClaudeCodeExecutable: executable,
      canUseTool: async (toolName, input, extra) => {
        permissions.push({ toolName, suggestions: extra?.suggestions ?? null, extraKeys: Object.keys(extra ?? {}) });
        return { behavior: "allow", updatedInput: input };
      },
      ...options,
    },
  });
  const iterator = q[Symbol.asyncIterator]();
  const turn = async (text, onMessage) => {
    if (text !== null) inbox.push(text);
    const seen = { types: {}, text: "", model: null, result: null, init: null };
    for (;;) {
      const { value: m, done } = await iterator.next();
      if (done) {
        seen.ended = true;
        return seen;
      }
      const key = m.type === "system" || m.type === "stream_event" ? `${m.type}:${m.subtype ?? m.event?.type}` : m.type;
      seen.types[key] = (seen.types[key] ?? 0) + 1;
      if (m.type === "system" && m.subtype === "init") {
        seen.init = {
          sessionId: m.session_id,
          model: m.model,
          cwd: m.cwd,
          permissionMode: m.permissionMode,
          tools: m.tools?.length,
          mcpServers: m.mcp_servers,
          slashCommands: m.slash_commands?.length,
          skills: m.skills?.length,
          plugins: m.plugins?.length,
          keys: Object.keys(m),
        };
      }
      if (m.type === "assistant") {
        seen.model = m.message.model;
        for (const block of m.message.content) if (block.type === "text") seen.text += block.text;
      }
      await onMessage?.(m, q);
      if (m.type === "result") {
        seen.result = { subtype: m.subtype, isError: m.is_error, text: m.result, cost: m.total_cost_usd };
        return seen;
      }
    }
  };
  return { q, inbox, turn, permissions };
};

const projectDirs = () => {
  const base = join(homedir(), ".claude", "projects");
  return existsSync(base) ? readdirSync(base).filter((d) => d.includes("agent-sdk-control")) : [];
};

const a = session({ cwd: dirA, settingSources: ["user", "project", "local"] });
const t1 = await a.turn("Reply with the single word ready.");
log("A1 settingSources user+project+local, CLAUDE.md marker", { init: t1.init, text: t1.text, result: t1.result });
const sessionId = t1.init?.sessionId;

const t2 = await a.turn("Use the Write tool to create notes.txt containing hi. Then answer in one short sentence.");
log("A2 second turn on the same open query, permission suggestions", { types: t2.types, result: t2.result, permissions: a.permissions });

let interruptedAt = null;
let interruptReply;
const t3 = await a.turn("Count from 1 to 300, one number per line, nothing else.", async (m, q) => {
  if (interruptedAt === null && m.type === "stream_event" && m.event.type === "content_block_delta") {
    interruptedAt = Date.now();
    interruptReply = await q.interrupt();
  }
});
log("A3 interrupt during streaming", { types: t3.types, result: t3.result, textLength: t3.text.length, interruptReply, msToResult: Date.now() - interruptedAt });

const t4 = await a.turn("Say the word after-interrupt.");
log("A4 turn after the interrupt", { result: t4.result, text: t4.text });

await a.q.setModel("sonnet");
const t5 = await a.turn("Say the word switched.");
log("A5 after setModel(sonnet)", { model: t5.model, result: t5.result });

const before = a.permissions.length;
await a.q.setPermissionMode("acceptEdits");
const t6 = await a.turn("Use the Write tool to create second.txt containing ok. Answer in one short sentence.");
log("A6 after setPermissionMode(acceptEdits)", { newPermissionRequests: a.permissions.slice(before), result: t6.result, fileExists: existsSync(join(dirA, "second.txt")) });

a.inbox.close();
const tail = await a.turn(null);
log("A7 closing the input ends the query", { ended: tail.ended ?? false, types: tail.types });

log("session files", projectDirs());

const b = session({ cwd: dirB, settingSources: [], resume: sessionId });
let bResult;
try {
  bResult = await b.turn("Which file did you create first in this conversation? Answer with the filename only.");
} catch (error) {
  bResult = { error: String(error) };
}
log("B resume the session from another cwd", { init: bResult.init, result: bResult.result, error: bResult.error });
b.inbox.close();
await b.turn(null).catch(() => undefined);
log("session files after B", projectDirs());
