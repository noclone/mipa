import type { ConversationItem } from '@mipa/protocol';
import { toolSummary } from './tool-summary';

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;
type ThinkingItem = Extract<ConversationItem, { kind: 'thinking' }>;

export type ToolCategory =
  | 'command'
  | 'read'
  | 'search'
  | 'fileChange'
  | 'webSearch'
  | 'browser'
  | 'agent'
  | 'plan'
  | 'integration'
  | 'other';

export type ActivitySegment =
  | { readonly kind: 'tools'; readonly id: string; readonly items: readonly (ToolItem | ThinkingItem)[] }
  | { readonly kind: 'item'; readonly id: string; readonly item: ConversationItem };

export interface ActivitySummary {
  readonly label: string;
  readonly detail: string | null;
  readonly category: ToolCategory | 'mixed';
}

const CATEGORIES: Readonly<Record<string, ToolCategory>> = {
  Bash: 'command',
  BashOutput: 'command',
  KillShell: 'command',
  Read: 'read',
  NotebookRead: 'read',
  Grep: 'search',
  Glob: 'search',
  Edit: 'fileChange',
  MultiEdit: 'fileChange',
  Write: 'fileChange',
  NotebookEdit: 'fileChange',
  WebSearch: 'webSearch',
  WebFetch: 'webSearch',
  Task: 'agent',
  Agent: 'agent',
  TodoWrite: 'plan',
};

const BROWSER_SERVERS = new Set(['claude-in-chrome', 'playwright', 'chrome-devtools']);

const MCP_TOOL = /^mcp__(.+?)__/;

export const toolCategory = (toolName: string): ToolCategory => {
  const server = MCP_TOOL.exec(toolName)?.[1];
  if (server !== undefined) {
    return BROWSER_SERVERS.has(server) ? 'browser' : 'integration';
  }
  return CATEGORIES[toolName] ?? 'other';
};

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

const settledClause = (category: ToolCategory, count: number): string => {
  switch (category) {
    case 'command':
      return `Ran ${count} ${plural(count, 'command', 'commands')}`;
    case 'read':
      return `Read ${count} ${plural(count, 'file', 'files')}`;
    case 'search':
      return `Searched ${count} ${plural(count, 'time', 'times')}`;
    case 'fileChange':
      return `Edited ${count} ${plural(count, 'file', 'files')}`;
    case 'webSearch':
      return `Searched the web ${count} ${plural(count, 'time', 'times')}`;
    case 'browser':
      return count === 1 ? 'Used the browser' : `Used the browser ${count} times`;
    case 'agent':
      return `Ran ${count} ${plural(count, 'agent', 'agents')}`;
    case 'plan':
      return count === 1 ? 'Updated the plan' : `Updated the plan ${count} times`;
    case 'integration':
      return `Used ${count} ${plural(count, 'integration', 'integrations')}`;
    case 'other':
      return `Used ${count} ${plural(count, 'tool', 'tools')}`;
  }
};

const liveClause = (category: ToolCategory, count: number): string => {
  switch (category) {
    case 'command':
      return `Running ${count} ${plural(count, 'command', 'commands')}`;
    case 'read':
      return `Reading ${count} ${plural(count, 'file', 'files')}`;
    case 'search':
      return `Searching ${count} ${plural(count, 'time', 'times')}`;
    case 'fileChange':
      return `Editing ${count} ${plural(count, 'file', 'files')}`;
    case 'webSearch':
      return `Searching the web ${count} ${plural(count, 'time', 'times')}`;
    case 'browser':
      return count === 1 ? 'Using the browser' : `Using the browser ${count} times`;
    case 'agent':
      return `Running ${count} ${plural(count, 'agent', 'agents')}`;
    case 'plan':
      return count === 1 ? 'Updating the plan' : `Updating the plan ${count} times`;
    case 'integration':
      return `Using ${count} ${plural(count, 'integration', 'integrations')}`;
    case 'other':
      return `Using ${count} ${plural(count, 'tool', 'tools')}`;
  }
};

const lowerFirst = (clause: string): string => `${clause.charAt(0).toLowerCase()}${clause.slice(1)}`;

const joinClauses = (clauses: readonly string[]): string => {
  const [first, ...rest] = clauses;
  if (first === undefined) {
    return '';
  }
  const tail = rest.map(lowerFirst);
  const last = tail.pop();
  return last === undefined ? first : `${[first, ...tail].join(', ')} and ${last}`;
};

const counted = (tools: readonly ToolItem[]): [ToolCategory, number][] => {
  const counts = new Map<ToolCategory, number>();
  for (const tool of tools) {
    const category = toolCategory(tool.name);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts];
};

export const activitySummary = (
  tools: readonly ToolItem[],
  live: boolean,
  cwd: string | null = null,
): ActivitySummary => {
  const counts = counted(tools);
  const [firstCount] = counts;
  const category = counts.length === 1 && firstCount !== undefined ? firstCount[0] : 'mixed';
  const [only] = tools;
  if (!live && tools.length === 1 && only !== undefined && category === 'command') {
    const command = toolSummary(only.name, only.input, cwd);
    if (command !== null) {
      return { label: command, detail: null, category };
    }
  }
  const running = tools.findLast((tool) => tool.status === 'running');
  const clauses = counts.map(([name, count]) => (live ? liveClause(name, count) : settledClause(name, count)));
  return {
    label: joinClauses(clauses),
    detail: live && running !== undefined ? toolSummary(running.name, running.input, cwd) : null,
    category,
  };
};

const isGroupable = (item: ConversationItem): item is ToolItem | ThinkingItem =>
  (item.kind === 'tool' && item.background === null) || item.kind === 'thinking';

export const activitySegments = (items: readonly ConversationItem[]): ActivitySegment[] => {
  const segments: ActivitySegment[] = [];
  let run: (ToolItem | ThinkingItem)[] = [];
  const flush = (): void => {
    const [first] = run;
    if (first !== undefined && run.some((item) => item.kind === 'tool')) {
      segments.push({ kind: 'tools', id: `tools:${first.id}`, items: run });
    } else {
      segments.push(...run.map((item): ActivitySegment => ({ kind: 'item', id: item.id, item })));
    }
    run = [];
  };
  for (const item of items) {
    if (isGroupable(item)) {
      run.push(item);
    } else {
      flush();
      segments.push({ kind: 'item', id: item.id, item });
    }
  }
  flush();
  return segments;
};

export const segmentTools = (segment: Extract<ActivitySegment, { kind: 'tools' }>): ToolItem[] =>
  segment.items.filter((item): item is ToolItem => item.kind === 'tool');
