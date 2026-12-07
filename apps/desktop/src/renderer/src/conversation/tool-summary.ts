const SUMMARY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Bash: ['command'],
  Read: ['file_path'],
  Edit: ['file_path'],
  MultiEdit: ['file_path'],
  Write: ['file_path'],
  NotebookEdit: ['notebook_path'],
  Grep: ['pattern', 'path'],
  Glob: ['pattern', 'path'],
  WebFetch: ['url'],
  WebSearch: ['query'],
  Task: ['description'],
  Agent: ['description'],
  Skill: ['skill'],
};

const PATH_FIELDS = new Set(['file_path', 'notebook_path', 'path']);

const MAX_LENGTH = 120;

const relativeTo = (value: string, cwd: string): string => {
  const base = cwd.endsWith('/') ? cwd.slice(0, -1) : cwd;
  return value.startsWith(`${base}/`) ? value.slice(base.length + 1) : value;
};

const firstLine = (text: string): string => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > MAX_LENGTH ? `${line.slice(0, MAX_LENGTH - 1)}…` : line;
};

const questionsSummary = (questions: unknown): string | null => {
  if (!Array.isArray(questions)) {
    return null;
  }
  const texts = questions.flatMap((question) =>
    typeof question === 'object' && question !== null && typeof question.question === 'string'
      ? [firstLine(question.question)]
      : [],
  );
  return texts.length === 0 ? null : texts.join(' · ');
};

export const toolSummary = (toolName: string, input: unknown, cwd: string | null = null): string | null => {
  if (typeof input !== 'object' || input === null) {
    return null;
  }
  const fields = input as Record<string, unknown>;
  if (toolName === 'AskUserQuestion') {
    return questionsSummary(fields.questions);
  }
  const parts = (SUMMARY_FIELDS[toolName] ?? []).flatMap((field) => {
    const value = fields[field];
    if (typeof value !== 'string' || value.trim() === '') {
      return [];
    }
    return [firstLine(cwd !== null && PATH_FIELDS.has(field) ? relativeTo(value, cwd) : value)];
  });
  return parts.length === 0 ? null : parts.join(' in ');
};

export const toolInputText = (input: unknown): string => JSON.stringify(input, null, 2) ?? '';

const MCP_TOOL = /^mcp__(.+?)__(.+)$/;

export const toolDisplayName = (toolName: string): string => {
  const match = MCP_TOOL.exec(toolName);
  return match === null ? toolName : `${match[1]}: ${match[2]}`;
};
