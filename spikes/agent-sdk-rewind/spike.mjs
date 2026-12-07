import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { getSessionMessages, query } from "@anthropic-ai/claude-agent-sdk";

const root = resolve("workdir");
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const executable = join(homedir(), ".local/bin/claude");
const log = (label, value) => console.log(`\n### ${label}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);

class Inbox {
  #queue = [];
  #wake = null;
  #closed = false;
  push(text, uuid) {
    this.#queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid });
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

const open = (extra) => {
  const inbox = new Inbox();
  const q = query({
    prompt: inbox,
    options: { cwd: root, model: "haiku", permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true, pathToClaudeCodeExecutable: executable, enableFileCheckpointing: true, settingSources: [], ...extra },
  });
  const results = [];
  let sessionId = null;
  let waiter = null;
  void (async () => {
    for await (const m of q) {
      if (m.type === "system" && m.subtype === "init") sessionId = m.session_id;
      if (m.type === "result") {
        results.push(m);
        waiter?.();
      }
    }
  })();
  const turn = async (text) => {
    const uuid = randomUUID();
    const done = new Promise((r) => (waiter = r));
    inbox.push(text, uuid);
    await done;
    return { uuid, result: results.at(-1) };
  };
  return { q, inbox, turn, sessionId: () => sessionId };
};

const jsonl = (sessionId) => {
  const dir = join(homedir(), ".claude/projects", root.replace(/[^A-Za-z0-9]/g, "-"));
  const file = join(dir, `${sessionId}.jsonl`);
  return { file, exists: existsSync(file), entries: existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [] };
};

const file = join(root, "a.txt");
const s1 = open({});
const t1 = await s1.turn("Use the Write tool to create a.txt containing exactly: one");
const t2 = await s1.turn("Use the Write tool to overwrite a.txt with exactly: two");
const sessionId = s1.sessionId();
log("result fields", { t1: { uuid: t1.uuid, user_message_uuid: t1.result.user_message_uuid, duration_ms: t1.result.duration_ms, usage: t1.result.usage }, t2: { uuid: t2.uuid, user_message_uuid: t2.result.user_message_uuid } });
log("a.txt after two turns", readFileSync(file, "utf8"));

const messages = await getSessionMessages(sessionId);
log("getSessionMessages user uuids", messages.filter((m) => m.type === "user").map((m) => m.uuid));
log("sent uuids found in getSessionMessages", { t1: messages.some((m) => m.uuid === t1.uuid), t2: messages.some((m) => m.uuid === t2.uuid) });

const raw = jsonl(sessionId);
log("jsonl path guess", { file: raw.file, exists: raw.exists });
const e2 = raw.entries.find((e) => e.uuid === t2.uuid);
log("jsonl entry for t2", e2 === undefined ? null : { uuid: e2.uuid, parentUuid: e2.parentUuid, timestamp: e2.timestamp, type: e2.type });
log("jsonl entry types with timestamps", raw.entries.map((e) => `${e.type}:${e.timestamp ? "t" : "-"}:${e.uuid ? "u" : "-"}`).join(" "));

log("rewindFiles dry run to t2 (live)", await s1.q.rewindFiles(t2.uuid, { dryRun: true }));
s1.inbox.close();
s1.q.close();

const s2 = open({ resume: sessionId });
await new Promise((r) => setTimeout(r, 4000));
let crossProcess;
try {
  crossProcess = await s2.q.rewindFiles(t2.uuid);
} catch (error) {
  crossProcess = { thrown: String(error) };
}
log("rewindFiles to t2 on a resumed process, before any prompt", crossProcess);
log("a.txt after rewind", readFileSync(file, "utf8"));
s2.inbox.close();
s2.q.close();

const s3 = open({ resume: sessionId, forkSession: true, resumeSessionAt: e2?.parentUuid, resumeDropsTurn: t2.uuid });
const t3 = await s3.turn("Without using any tool, list every instruction I gave you in this conversation so far, one per line.");
log("fork turn", { forkedSessionId: s3.sessionId(), sameAsOriginal: s3.sessionId() === sessionId, subtype: t3.result.subtype, result: t3.result.result });
const forked = await getSessionMessages(s3.sessionId());
log("forked user uuids", forked.filter((m) => m.type === "user").map((m) => m.uuid));
log("original still has t2", (await getSessionMessages(sessionId)).some((m) => m.uuid === t2.uuid));
s3.inbox.close();
s3.q.close();
process.exit(0);
