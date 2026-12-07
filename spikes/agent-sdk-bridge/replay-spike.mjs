import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { getSessionMessages, query } from "@anthropic-ai/claude-agent-sdk";
import {
  attachBridgeSession,
  createCodeSession,
  fetchRemoteCredentials,
  isCredentialsFailure,
  isCredentialsRejection,
} from "@anthropic-ai/claude-agent-sdk/bridge";

const sourceSession = process.argv[2];
if (!sourceSession) throw new Error("usage: node replay-spike.mjs <sdk session id to resume and replay>");
const baseUrl = "https://api.anthropic.com";
const lifetimeMs = Number(process.env.BRIDGE_LIFETIME_MS ?? 30 * 60_000);
const executable = join(homedir(), ".local/bin/claude");
const cwd = resolve("workdir");

const started = Date.now();
const log = (label, value) =>
  console.log(`\n### +${((Date.now() - started) / 1000).toFixed(1)}s ${label}${value === undefined ? "" : `\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`}`);

const token = () => JSON.parse(readFileSync(join(homedir(), ".claude/.credentials.json"), "utf8")).claudeAiOauth.accessToken;
const claudeCodeVersion = execFileSync(executable, ["--version"], { encoding: "utf8" }).split(" ")[0].trim();

const sessionId = await createCodeSession(baseUrl, token(), "mipa bridge replay spike", 15_000, [], undefined, cwd, "sonnet");
if (typeof sessionId !== "string") throw new Error(`createCodeSession: ${JSON.stringify(sessionId)}`);
log("createCodeSession", { sessionId });

const credentials = async () => {
  const remote = await fetchRemoteCredentials(sessionId, baseUrl, token(), 15_000);
  if (remote === null || isCredentialsFailure(remote) || isCredentialsRejection(remote)) throw new Error(`fetchRemoteCredentials: ${JSON.stringify(remote)}`);
  return remote;
};

class Inbox {
  #queue = [];
  #wake = null;
  #closed = false;
  push(message) {
    this.#queue.push(message);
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

const describeContent = (content) =>
  typeof content === "string"
    ? [{ type: "text", text: content }]
    : (content ?? []).map((block) =>
        block.type === "text"
          ? { type: "text", text: block.text }
          : block.type === "image"
            ? { type: "image", source: { ...block.source, data: block.source?.data ? `<${block.source.data.length} chars>` : undefined } }
            : { type: block.type, keys: Object.keys(block) },
      );

const inbox = new Inbox();
const pendingPermissions = new Map();
let q;
let handle;
let finish;
const finished = new Promise((r) => (finish = r));
let reattaching = false;

const callbacks = {
  onInboundMessage: (msg) => {
    const blocks = describeContent(msg.message?.content);
    const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
    log("inbound from claude.ai", { type: msg.type, uuid: msg.uuid, blocks, keys: Object.keys(msg) });
    if (msg.type !== "user") return;
    if (text.trim() === "stop spike") return finish("stopped from claude.ai");
    if (text.trim() === "restart spike") return void reattach();
    handle.reportState("running");
    inbox.push({ ...msg, parent_tool_use_id: msg.parent_tool_use_id ?? null });
  },
  onPermissionResponse: (res) => {
    const id = res.response.request_id;
    const pending = pendingPermissions.get(id);
    log("permission response from claude.ai", { requestId: id, known: Boolean(pending), response: res.response });
    if (!pending) return false;
    pendingPermissions.delete(id);
    pending(res.response);
  },
  onInterrupt: () => {
    log("interrupt from claude.ai");
    q?.interrupt().then(
      () => log("interrupt done"),
      (e) => log("interrupt failed", String(e)),
    );
  },
  onSetModel: async (model) => {
    log("set model from claude.ai", { model });
    await q?.setModel(model);
    return { ok: true };
  },
  onClose: (code) => {
    log("bridge closed", { code, reattaching });
    if (!reattaching) finish(`bridge closed ${code}`);
  },
};

const attach = async (initialSequenceNum) => {
  const remote = await credentials();
  const next = await attachBridgeSession({
    sessionId,
    ingressToken: remote.worker_jwt,
    apiBaseUrl: remote.api_base_url,
    epoch: remote.worker_epoch,
    claudeCodeVersion,
    ...(initialSequenceNum === undefined ? {} : { initialSequenceNum }),
    ...callbacks,
  });
  log("attached", { epoch: remote.worker_epoch, initialSequenceNum });
  return next;
};

const reattach = async () => {
  reattaching = true;
  const sequenceNum = handle.getSequenceNum();
  log("reattach: closing the handle", { sequenceNum });
  await handle.flush();
  handle.close();
  handle = await attach(sequenceNum);
  reattaching = false;
  handle.reportState("idle");
  handle.write({
    type: "assistant",
    uuid: randomUUID(),
    session_id: "",
    parent_tool_use_id: null,
    message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: "spike", content: [{ type: "text", text: "Reattached after a simulated core restart." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } },
  });
  handle.sendResult();
};

handle = await attach();

const history = await getSessionMessages(sourceSession, { dir: cwd });
log("replaying history", { messages: history.length, types: history.map((m) => m.type).join(",") });
for (const message of history) {
  const { parent_agent_id, timestamp, origin, ...rest } = message;
  handle.write(rest);
}
handle.sendResult();
await handle.flush();
log("history replayed and flushed");

const canUseTool = (toolName, input, options) =>
  new Promise((resolvePermission) => {
    const requestId = options.requestId ?? randomUUID();
    log("permission asked, forwarding to claude.ai", { toolName, requestId, input });
    handle.reportState("requires_action");
    pendingPermissions.set(requestId, (response) => {
      handle.reportState("running");
      if (response.subtype === "error") return resolvePermission({ behavior: "deny", message: response.error });
      const verdict = response.response ?? {};
      resolvePermission(
        verdict.behavior === "allow"
          ? { behavior: "allow", updatedInput: verdict.updatedInput ?? input }
          : { behavior: "deny", message: verdict.message ?? "Denied from claude.ai" },
      );
    });
    handle.sendControlRequest({
      type: "control_request",
      request_id: requestId,
      request: {
        subtype: "can_use_tool",
        tool_name: toolName,
        input,
        tool_use_id: options.toolUseID,
        permission_suggestions: options.suggestions,
        title: options.title,
        display_name: options.displayName,
        description: options.description,
      },
    });
  });

q = query({
  prompt: inbox,
  options: { cwd, resume: sourceSession, model: "sonnet", permissionMode: "default", settingSources: [], pathToClaudeCodeExecutable: executable, canUseTool },
});

const pump = (async () => {
  for await (const m of q) {
    handle.write(m);
    if (m.type === "system" && m.subtype === "init") log("sdk init", { sessionId: m.session_id, model: m.model });
    if (m.type === "assistant") {
      const text = m.message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (text) log("assistant", text.length > 400 ? `${text.slice(0, 400)}… (${text.length} chars)` : text);
    }
    if (m.type === "result") {
      handle.sendResult();
      handle.reportState("idle");
      log("turn result", { subtype: m.subtype, cost: m.total_cost_usd });
    }
  }
})();

log("waiting", `Session "mipa bridge replay spike" (${sessionId}). Auto-stop after ${lifetimeMs / 60_000} min.`);
const timer = setTimeout(() => finish("lifetime reached"), lifetimeMs);
const heartbeat = setInterval(() => log("status", { connected: handle.isConnected(), sequenceNum: handle.getSequenceNum(), epoch: handle.getEpoch() }), 120_000);
const reason = await finished;
clearTimeout(timer);
clearInterval(heartbeat);
log("stopping", reason);
inbox.close();
await pump.catch((e) => log("pump error", String(e)));
await handle.flush().catch((e) => log("flush error", String(e)));
handle.close();
process.exit(0);
