import { homedir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
for (const key of Object.keys(env)) if (key.startsWith("CLAUDE_CODE_") || key === "CLAUDECODE") delete env[key];
const start = Date.now();
const q = query({
  prompt: "Run `ls /` with Bash, then `echo hi` with Bash, then answer in one short sentence.",
  options: {
    model: "haiku",
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    pathToClaudeCodeExecutable: join(homedir(), ".local/bin/claude"),
    env,
  },
});
for await (const m of q) {
  const t = Date.now() - start;
  if (m.type === "stream_event" && (m.event.type === "message_start" || m.event.type === "message_delta")) {
    console.log(t, "stream", m.event.type, m.event.type === "message_start" ? m.event.message.id : "", JSON.stringify(m.event.type === "message_start" ? m.event.message.usage : m.event.usage));
  } else if (m.type === "assistant") {
    console.log(t, "assistant", m.message.id, m.message.content.map((c) => c.type).join(","), JSON.stringify(m.message.usage), m.message.stop_reason);
  } else if (m.type === "result") {
    console.log(t, "result", JSON.stringify(m.usage));
  } else if (m.type !== "stream_event") {
    console.log(t, m.type, m.subtype ?? "");
  }
}
