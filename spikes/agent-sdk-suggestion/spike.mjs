import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
for (const key of Object.keys(env)) if (key.startsWith("CLAUDE_CODE_") || key === "CLAUDECODE") delete env[key];
const prompts = [
  "Write a file todo.md listing three short tasks for a tiny command-line calculator in Python.",
  "Add a fourth task about writing tests to todo.md.",
];
let release = () => {};
const inbox = (async function* () {
  for (const text of prompts) {
    yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "" };
    await new Promise((resolve) => {
      release = resolve;
    });
  }
})();
const start = Date.now();
const q = query({
  prompt: inbox,
  options: {
    cwd: mkdtempSync(join(tmpdir(), "suggestion-spike-")),
    model: "haiku",
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    promptSuggestions: true,
    settingSources: ["user", "project", "local"],
    pathToClaudeCodeExecutable: join(homedir(), ".local/bin/claude"),
    env,
  },
});
let results = 0;
const timer = setTimeout(() => q.close(), 120_000);
for await (const m of q) {
  const t = Date.now() - start;
  if (m.type === "prompt_suggestion") {
    console.log(t, "prompt_suggestion", JSON.stringify(m.suggestion));
  } else if (m.type === "result") {
    results += 1;
    console.log(t, "result", m.subtype);
    setTimeout(() => (results < prompts.length ? release() : q.close()), 30_000);
  } else if (m.type !== "stream_event" && m.type !== "assistant" && m.type !== "user") {
    console.log(t, m.type, m.subtype ?? "");
  }
}
clearTimeout(timer);
