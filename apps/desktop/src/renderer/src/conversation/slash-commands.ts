import type { AgentCommand } from '@mipa/protocol';

export interface SlashCommand {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string;
  readonly local: boolean;
}

export const MAX_COMMANDS = 50;
export const MAX_SKILLS = 500;
const MAX_DESCRIPTION = 240;
const MAX_HINT = 80;

export const SIDE_CHAT_DESCRIPTION = 'Ask a side question in a fork beside this chat';
export const SIDE_CHAT_NOT_READY = 'Side chats are not ready yet. Try again in a moment.';
export const SIDE_CHAT_AFTER_REPLY = 'Available when this reply finishes.';
export const SIDE_CHAT_AFTER_FIRST_REPLY = 'Available after the first reply.';

const local = (name: string, description: string, argumentHint = ''): SlashCommand => ({
  name,
  description,
  argumentHint,
  local: true,
});

const leadingCommands = (sideReason: string | null): SlashCommand[] => [
  local('side', sideReason ?? SIDE_CHAT_DESCRIPTION, '<question>'),
  local('btw', sideReason ?? SIDE_CHAT_DESCRIPTION, '<question>'),
  local('fork', 'Fork this chat from its latest response'),
  local('plan', 'Switch to Plan mode'),
  local('mcp', 'Manage MCP servers'),
  local('model', 'Choose the model'),
  local('effort', 'Choose reasoning effort'),
];

const RESUME = local('resume', 'Open Agent Session History', '[search]');

export const sideChatReason = (replied: boolean, busy: boolean, forking: boolean): string | null => {
  if (forking) {
    return SIDE_CHAT_NOT_READY;
  }
  if (!replied) {
    return busy ? SIDE_CHAT_AFTER_REPLY : SIDE_CHAT_AFTER_FIRST_REPLY;
  }
  return null;
};

export interface SlashCatalog {
  readonly commands: readonly SlashCommand[];
  readonly skills: readonly SlashCommand[];
}

const fromAgent = (command: AgentCommand): SlashCommand => ({
  name: command.name,
  description: command.description.slice(0, MAX_DESCRIPTION),
  argumentHint: command.argumentHint.slice(0, MAX_HINT),
  local: false,
});

export const slashCatalog = (agent: readonly AgentCommand[], sideReason: string | null = null): SlashCatalog => {
  const leading = leadingCommands(sideReason);
  const taken = new Set([...leading, RESUME].map((command) => command.name));
  const unique = agent.filter((command) => {
    if (taken.has(command.name)) {
      return false;
    }
    taken.add(command.name);
    return true;
  });
  return {
    commands: [
      ...[...leading, ...unique.filter((command) => command.builtin).map(fromAgent)].slice(0, MAX_COMMANDS - 1),
      RESUME,
    ],
    skills: unique
      .filter((command) => !command.builtin)
      .map(fromAgent)
      .sort((left, right) => left.name.localeCompare(right.name))
      .slice(0, MAX_SKILLS),
  };
};

const SLASH_QUERY = /^\/(\S*)$/;

export const slashQuery = (beforeCursor: string): string | null => SLASH_QUERY.exec(beforeCursor)?.[1] ?? null;

const inOrder = (query: string, text: string): boolean => {
  let position = 0;
  for (const letter of query) {
    position = text.indexOf(letter, position);
    if (position === -1) {
      return false;
    }
    position += 1;
  }
  return true;
};

const rankOf = (query: string, command: SlashCommand): number | null => {
  const name = command.name.toLowerCase();
  if (name === query) {
    return 0;
  }
  if (name.startsWith(query)) {
    return 1;
  }
  if (name.includes(query)) {
    return 2;
  }
  if (inOrder(query, name)) {
    return 3;
  }
  return command.description.toLowerCase().includes(query) ? 4 : null;
};

interface Ranked {
  readonly command: SlashCommand;
  readonly rank: number;
}

const rankAll = (commands: readonly SlashCommand[], query: string): Ranked[] =>
  commands
    .map((command, index) => ({ command, index, rank: query === '' ? 0 : rankOf(query, command) }))
    .filter((entry): entry is Ranked & { index: number } => entry.rank !== null)
    .sort((left, right) => left.rank - right.rank || left.index - right.index);

export interface SlashMatches extends SlashCatalog {
  readonly best: number;
}

export const matchCatalog = (catalog: SlashCatalog, query: string): SlashMatches => {
  const wanted = query.toLowerCase();
  const commands = rankAll(catalog.commands, wanted);
  const skills = rankAll(catalog.skills, wanted);
  const combined = [...commands, ...skills];
  const lowest = Math.min(...combined.map((entry) => entry.rank));
  return {
    commands: commands.map((entry) => entry.command),
    skills: skills.map((entry) => entry.command),
    best: Math.max(
      0,
      combined.findIndex((entry) => entry.rank === lowest),
    ),
  };
};

export const insertedCommand = (name: string): string => `/${name} `;

export const consumedAfterCursor = (afterCursor: string): number => {
  const word = /^\w*/.exec(afterCursor)?.[0].length ?? 0;
  return afterCursor[word] === ' ' ? word + 1 : word;
};

export type LocalCommand =
  | { readonly kind: 'model' | 'effort'; readonly value: string | null }
  | { readonly kind: 'plan'; readonly rest: string }
  | { readonly kind: 'resume'; readonly query: string }
  | { readonly kind: 'fork'; readonly rest: string }
  | { readonly kind: 'mcp' }
  | { readonly kind: 'side'; readonly question: string };

export const localCommand = (text: string): LocalCommand | null => {
  const trimmed = text.trim();
  const picker = /^\/(model|effort)(?:\s+([\s\S]+))?$/i.exec(trimmed);
  if (picker !== null) {
    return { kind: picker[1]?.toLowerCase() === 'effort' ? 'effort' : 'model', value: picker[2]?.trim() || null };
  }
  const plan = /^\/plan(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (plan !== null) {
    return { kind: 'plan', rest: plan[1]?.trim() ?? '' };
  }
  const first = text.trimStart().split(/\s/, 1)[0] ?? '';
  if (first.toLowerCase() === '/resume') {
    return { kind: 'resume', query: text.trimStart().slice(first.length).replace(/\s+/g, ' ').trim() };
  }
  const fork = /^\/fork(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (fork !== null) {
    return { kind: 'fork', rest: fork[1]?.trim() ?? '' };
  }
  if (/^\/mcp\s*$/i.test(trimmed)) {
    return { kind: 'mcp' };
  }
  const side = /^\/(?:side|btw)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  return side === null ? null : { kind: 'side', question: side[1]?.trim() ?? '' };
};
