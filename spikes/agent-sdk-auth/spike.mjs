import { mkdirSync, rmSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";

const variant = process.argv[2] ?? "installed";
const workdir = resolve("workdir");
rmSync(workdir, { recursive: true, force: true });
mkdirSync(workdir);

const baseOptions = {
  cwd: workdir,
  model: "haiku",
  settingSources: [],
  permissionMode: "default",
  includePartialMessages: true,
  ...(variant === "installed"
    ? { pathToClaudeCodeExecutable: join(homedir(), ".local/bin/claude") }
    : {}),
};

async function* singlePrompt(text) {
  yield {
    type: "user",
    message: { role: "user", content: text },
    parent_tool_use_id: null,
  };
}

async function runTurn(label, text, extraOptions) {
  const summary = {
    label,
    init: null,
    textDeltas: 0,
    toolUses: [],
    permissionRequests: [],
    result: null,
  };
  const stream = query({
    prompt: singlePrompt(text),
    options: {
      ...baseOptions,
      ...extraOptions,
      canUseTool: async (toolName, input) => {
        summary.permissionRequests.push({ toolName, input });
        return { behavior: "allow", updatedInput: input };
      },
    },
  });
  for await (const message of stream) {
    if (message.type === "system" && message.subtype === "init") {
      summary.init = {
        apiKeySource: message.apiKeySource,
        claudeCodeVersion: message.claude_code_version,
        model: message.model,
        permissionMode: message.permissionMode,
        sessionId: message.session_id,
      };
    } else if (
      message.type === "stream_event" &&
      message.event.type === "content_block_delta" &&
      message.event.delta.type === "text_delta"
    ) {
      summary.textDeltas += 1;
    } else if (message.type === "assistant") {
      for (const block of message.message.content) {
        if (block.type === "tool_use") summary.toolUses.push(block.name);
      }
    } else if (message.type === "result") {
      summary.result = {
        subtype: message.subtype,
        isError: message.is_error,
        text: message.result,
        totalCostUsd: message.total_cost_usd,
        numTurns: message.num_turns,
      };
      break;
    }
  }
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

console.log(`variant: ${variant}`);
console.log(`ANTHROPIC_API_KEY set: ${Boolean(process.env.ANTHROPIC_API_KEY)}`);

const first = await runTurn(
  "turn-1",
  "Use the Write tool to create a file named hello.txt containing the text hi in the current directory. Then answer with one short sentence.",
  {},
);

const filePath = join(workdir, "hello.txt");
console.log(
  `hello.txt: ${existsSync(filePath) ? JSON.stringify(readFileSync(filePath, "utf8")) : "missing"}`,
);

await runTurn(
  "turn-2-resumed",
  "Which file did you create in your previous turn? Answer with the filename only.",
  { resume: first.init.sessionId },
);
