import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { forkSession, getSessionMessages, query } from "@anthropic-ai/claude-agent-sdk";

const root = resolve("fork-workdir");
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const executable = join(homedir(), ".local/bin/claude");
const log = (label, value) => console.log(`\n### ${label}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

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
  const messages = [];
  let sessionId = null;
  let waiter = null;
  void (async () => {
    for await (const m of q) {
      messages.push(m);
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
  const close = () => {
    inbox.close();
    q.close();
  };
  return { q, turn, close, messages, sessionId: () => sessionId };
};

const projectDir = join(homedir(), ".claude/projects", root.replace(/[^A-Za-z0-9]/g, "-"));
const entries = (sessionId) => {
  const file = join(projectDir, `${sessionId}.jsonl`);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : null;
};
const file = join(root, "a.txt");
const attempt = async (action) => {
  try {
    return await action();
  } catch (error) {
    return { thrown: String(error) };
  }
};

const s1 = open({});
const t1 = await s1.turn("Use the Write tool to create a.txt containing exactly: one");
const t2 = await s1.turn("Use the Write tool to overwrite a.txt with exactly: two");
const t3 = await s1.turn("Use the Write tool to overwrite a.txt with exactly: three");
const original = s1.sessionId();
s1.close();
const originalEntries = entries(original);
const parentOf = (uuid) => originalEntries.find((e) => e.uuid === uuid)?.parentUuid ?? null;
log("a.txt after three turns", readFileSync(file, "utf8"));
log("snapshot entries in the original", originalEntries.filter((e) => e.type === "file-history-snapshot").length);

const a = await forkSession(original, { upToMessageId: parentOf(t3.uuid) });
const aEntries = entries(a.sessionId);
log("A: forkSession function", {
  sessionId: a.sessionId,
  snapshotEntries: aEntries?.filter((e) => e.type === "file-history-snapshot").length ?? null,
  userTexts: (await getSessionMessages(a.sessionId)).filter((m) => m.type === "user").map((m) => ({ uuid: m.uuid, text: m.message.content })),
});
const aUsers = (await getSessionMessages(a.sessionId)).filter((m) => m.type === "user" && typeof m.message.content === "string");
const sa = open({ resume: a.sessionId });
await pause(4000);
log("A: rewindFiles dry run to the forked copy of t2", await attempt(() => sa.q.rewindFiles(aUsers.at(-1)?.uuid ?? "none", { dryRun: true })));
log("A: rewindFiles dry run to the original t2 uuid", await attempt(() => sa.q.rewindFiles(t2.uuid, { dryRun: true })));
sa.close();

const bId = randomUUID();
const sb = open({ resume: original, forkSession: true, sessionId: bId, resumeSessionAt: parentOf(t3.uuid), resumeDropsTurn: t3.uuid });
await pause(5000);
log("B: resume fork with a chosen id, before any prompt", {
  initSessionId: sb.sessionId(),
  sameAsChosen: sb.sessionId() === bId,
  fileExists: entries(bId) !== null,
  messageTypes: sb.messages.map((m) => `${m.type}:${m.subtype ?? ""}`),
});
log("B: rewindFiles dry run to t2 before any prompt", await attempt(() => sb.q.rewindFiles(t2.uuid, { dryRun: true })));
sb.close();
await pause(1000);
log("B: file after closing without a prompt", { fileExists: entries(bId) !== null });

const sc = open({ resume: original, forkSession: true, sessionId: bId, resumeSessionAt: parentOf(t3.uuid), resumeDropsTurn: t3.uuid });
const tc = await sc.turn("Without using any tool, reply with the word ok.");
log("C: same fork options, then one prompt", { initSessionId: sc.sessionId(), subtype: tc.result.subtype, fileExists: entries(bId) !== null });
const cEntries = entries(bId) ?? [];
log("C: fork transcript", {
  snapshotEntries: cEntries.filter((e) => e.type === "file-history-snapshot").length,
  keepsOriginalUuids: [t1.uuid, t2.uuid].map((u) => cEntries.some((e) => e.uuid === u)),
  hasT3: cEntries.some((e) => e.uuid === t3.uuid),
});
log("C: rewindFiles dry run to t1 in the fork", await attempt(() => sc.q.rewindFiles(t1.uuid, { dryRun: true })));
sc.close();

const sd = open({ resume: bId });
await pause(4000);
log("D: plain resume of the fork, rewindFiles dry run to t1", await attempt(() => sd.q.rewindFiles(t1.uuid, { dryRun: true })));
sd.close();
log("original still has t3", entries(original).some((e) => e.uuid === t3.uuid));
process.exit(0);
