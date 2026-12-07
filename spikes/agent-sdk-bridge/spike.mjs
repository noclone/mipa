import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import {
  attachBridgeSession,
  createCodeSession,
  fetchRemoteCredentials,
  isCreateSessionFailure,
  isCredentialsFailure,
  isCredentialsRejection,
} from "@anthropic-ai/claude-agent-sdk/bridge";

const baseUrl = process.env.BRIDGE_BASE_URL ?? "https://api.anthropic.com";
const lifetimeMs = Number(process.env.BRIDGE_LIFETIME_MS ?? 15 * 60_000);
const executable = join(homedir(), ".local/bin/claude");
const cwd = resolve("workdir");
mkdirSync(cwd, { recursive: true });
writeFileSync(join(cwd, "hello.txt"), "hello from the mipa bridge spike\n");

const started = Date.now();
const log = (label, value) =>
  console.log(`\n### +${((Date.now() - started) / 1000).toFixed(1)}s ${label}${value === undefined ? "" : `\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`}`);

const credentials = JSON.parse(readFileSync(join(homedir(), ".claude/.credentials.json"), "utf8")).claudeAiOauth;
if (!credentials?.accessToken) throw new Error("no claude.ai OAuth access token in ~/.claude/.credentials.json");
if (credentials.expiresAt <= Date.now()) throw new Error("claude.ai OAuth access token expired; run claude once to refresh it");
const token = credentials.accessToken;
const claudeCodeVersion = execFileSync(executable, ["--version"], { encoding: "utf8" }).split(" ")[0].trim();
log("setup", { baseUrl, cwd, claudeCodeVersion, scopes: credentials.scopes });

const sessionId = await createCodeSession(baseUrl, token, "mipa bridge spike", 15_000, [], undefined, cwd, "haiku");
if (typeof sessionId !== "string") {
  log("createCodeSession failed", { result: sessionId, terminal: isCreateSessionFailure(sessionId), oauthRejected: isCredentialsRejection(sessionId) });
  process.exit(1);
}
log("createCodeSession", { sessionId });

const remote = await fetchRemoteCredentials(sessionId, baseUrl, token, 15_000);
if (remote === null || isCredentialsFailure(remote) || isCredentialsRejection(remote)) {
  log("fetchRemoteCredentials failed", { result: remote });
  process.exit(1);
}
log("fetchRemoteCredentials", { apiBaseUrl: remote.api_base_url, expiresIn: remote.expires_in, epoch: remote.worker_epoch });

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

const inbox = new Inbox();
const pendingPermissions = new Map();
let q;
let finish;
const finished = new Promise((r) => (finish = r));

const handle = await attachBridgeSession({
  sessionId,
  ingressToken: remote.worker_jwt,
  apiBaseUrl: remote.api_base_url,
  epoch: remote.worker_epoch,
  claudeCodeVersion,
  onInboundMessage: (msg) => {
    const content = msg.message?.content;
    const text = typeof content === "string" ? content : (content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
    log("inbound from claude.ai", { type: msg.type, uuid: msg.uuid, text, keys: Object.keys(msg) });
    if (msg.type !== "user") return;
    if (text.trim() === "stop spike") {
      finish("stopped from claude.ai");
      return;
    }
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
    q?.interrupt().catch((e) => log("interrupt failed", String(e)));
  },
  onSetModel: async (model) => {
    log("set model from claude.ai", { model });
    await q?.setModel(model);
    return { ok: true };
  },
  onSetPermissionMode: (mode) => {
    log("set permission mode from claude.ai", { mode });
    q?.setPermissionMode(mode);
    return { ok: true };
  },
  onRenameSession: (title) => {
    log("rename from claude.ai", { title });
    return { ok: true };
  },
  onClose: (code) => {
    log("bridge closed", { code });
    finish(`bridge closed ${code}`);
  },
});
log("attachBridgeSession", { connected: handle.isConnected() });
handle.reportMetadata({ branch: "spike", dir: cwd });

const canUseTool = (toolName, input, options) =>
  new Promise((resolvePermission) => {
    const requestId = options.requestId ?? randomUUID();
    log("permission asked, forwarding to claude.ai", { toolName, requestId, input });
    handle.reportState("requires_action");
    const onAbort = () => {
      pendingPermissions.delete(requestId);
      handle.sendControlCancelRequest(requestId);
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    pendingPermissions.set(requestId, (response) => {
      options.signal.removeEventListener("abort", onAbort);
      handle.reportState("running");
      if (response.subtype === "error") {
        resolvePermission({ behavior: "deny", message: response.error });
        return;
      }
      const verdict = response.response ?? {};
      resolvePermission(
        verdict.behavior === "allow"
          ? { behavior: "allow", updatedInput: verdict.updatedInput ?? input, updatedPermissions: verdict.updatedPermissions }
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
        decision_reason: options.decisionReason,
        blocked_path: options.blockedPath,
      },
    });
  });

q = query({
  prompt: inbox,
  options: {
    cwd,
    model: "haiku",
    permissionMode: "default",
    settingSources: [],
    pathToClaudeCodeExecutable: executable,
    canUseTool,
  },
});

const firstPrompt = {
  type: "user",
  uuid: randomUUID(),
  session_id: "",
  parent_tool_use_id: null,
  message: { role: "user", content: "Read hello.txt with the Read tool and tell me what it says, in one sentence." },
};
handle.write(firstPrompt);
handle.reportState("running");
inbox.push(firstPrompt);

const pump = (async () => {
  const counts = {};
  for await (const m of q) {
    const key = m.type === "system" ? `system:${m.subtype}` : m.type;
    counts[key] = (counts[key] ?? 0) + 1;
    handle.write(m);
    if (m.type === "assistant") {
      const text = m.message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (text) log("assistant", text);
    }
    if (m.type === "result") {
      handle.sendResult();
      handle.reportState("idle");
      log("turn result", { subtype: m.subtype, cost: m.total_cost_usd, counts });
    }
  }
  log("query ended", counts);
})();

log("waiting", `Open the Claude app (Code tab) or claude.ai/code and look for the session "mipa bridge spike" (${sessionId}). Send messages, ask for a file write to test permissions, then send "stop spike". Auto-stop after ${lifetimeMs / 60_000} min.`);
const timer = setTimeout(() => finish("lifetime reached"), lifetimeMs);
const heartbeat = setInterval(() => log("status", { connected: handle.isConnected(), sequenceNum: handle.getSequenceNum(), epoch: handle.getEpoch() }), 60_000);
const reason = await finished;
clearTimeout(timer);
clearInterval(heartbeat);
log("stopping", reason);
inbox.close();
await pump.catch((e) => log("pump error", String(e)));
await handle.flush().catch((e) => log("flush error", String(e)));
handle.close();
process.exit(0);
