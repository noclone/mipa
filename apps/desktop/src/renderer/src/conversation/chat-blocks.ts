import type { ConversationItem } from '@mipa/protocol';

type UserItem = Extract<ConversationItem, { kind: 'user' }>;
type TaskItem = Extract<ConversationItem, { kind: 'task' }>;
type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;
type TurnItem = Extract<ConversationItem, { kind: 'turn' }>;
type AssistantItem = Extract<ConversationItem, { kind: 'assistant' }>;
type NoticeItem = Extract<ConversationItem, { kind: 'notice' | 'clipboard' }>;

const staysInView = (item: ConversationItem): item is NoticeItem => item.kind === 'notice' || item.kind === 'clipboard';

const runsInBackground = (item: ConversationItem): item is ToolItem => item.kind === 'tool' && item.background !== null;

export type ChatBlock =
  | { readonly kind: 'item'; readonly id: string; readonly item: ConversationItem }
  | { readonly kind: 'user'; readonly id: string; readonly item: UserItem }
  | {
      readonly kind: 'turn';
      readonly id: string;
      readonly turn: TurnItem;
      readonly details: readonly ConversationItem[];
      readonly background: readonly ToolItem[];
      readonly answer: readonly AssistantItem[];
      readonly notices: readonly NoticeItem[];
    }
  | {
      readonly kind: 'running';
      readonly id: 'running';
      readonly startedAt: number | null;
      readonly items: readonly ConversationItem[];
    }
  | { readonly kind: 'new'; readonly id: 'new' };

const CLIPBOARD_COMMAND = /(?:^|[|;&(`]|\$\()\s*(xclip|wl-copy|pbcopy)\b([^|;&)`]*)/g;

const copiesToClipboard = (item: ConversationItem): boolean => {
  if (item.kind !== 'tool' || item.name !== 'Bash' || item.background !== null) {
    return false;
  }
  const command = (item.input as { command?: unknown } | null)?.command;
  if (typeof command !== 'string') {
    return false;
  }
  return [...command.matchAll(CLIPBOARD_COMMAND)].some(
    ([, name, args = '']) => name !== 'xclip' || (/(?:^|\s)-sel\w*\s+c/.test(args) && !/(?:^|\s)-o/.test(args)),
  );
};

const answerOf = (items: readonly ConversationItem[]): AssistantItem[] => {
  const answer: AssistantItem[] = [];
  let atEnd = true;
  let copying = false;
  for (const item of items.toReversed()) {
    if (item.kind === 'assistant') {
      if (!atEnd && !copying) {
        break;
      }
      answer.unshift(item);
      atEnd = false;
      copying = false;
    } else if (item.kind === 'tool') {
      atEnd = false;
      copying ||= copiesToClipboard(item);
    } else if (item.kind !== 'thinking' || atEnd) {
      break;
    }
  }
  return answer;
};

const finishedTurn = (turn: TurnItem, items: readonly ConversationItem[]): ChatBlock => {
  const notices = items.filter(staysInView);
  const rest = items.filter((item) => !staysInView(item));
  const answer = answerOf(rest);
  const shown = new Set(answer.map((item) => item.id));
  const details = rest.filter((item) => !shown.has(item.id));
  return {
    kind: 'turn',
    id: turn.id,
    turn,
    details: details.filter((item) => !runsInBackground(item)),
    background: details.filter(runsInBackground),
    answer,
    notices,
  };
};

const lastPosition = (block: ChatBlock, positionOf: (id: string) => number): number => {
  switch (block.kind) {
    case 'turn':
      return positionOf(block.turn.id);
    case 'running':
      return Math.max(-1, ...block.items.map((item) => positionOf(item.id)));
    case 'new':
      return -1;
    default:
      return positionOf(block.item.id);
  }
};

export const chatBlocks = (
  roots: readonly ConversationItem[],
  positionOf: (id: string) => number,
  newFrom: number | null,
  working = false,
): ChatBlock[] => {
  const asking = new Set(
    roots.flatMap((item) => (item.kind === 'question' && item.decision === null ? [item.toolUseId] : [])),
  );
  const blocks: ChatBlock[] = [];
  let pending: ConversationItem[] = [];
  let opening: UserItem | TaskItem | null = null;
  const flush = (): void => {
    blocks.push(...pending.map((item): ChatBlock => ({ kind: 'item', id: item.id, item })));
    pending = [];
  };
  for (const item of roots) {
    if (item.kind === 'tool' && asking.has(item.id)) {
      continue;
    }
    if (item.kind === 'user') {
      flush();
      blocks.push({ kind: 'user', id: item.id, item });
      opening ??= item;
    } else if (item.kind === 'task') {
      flush();
      blocks.push({ kind: 'item', id: item.id, item });
      opening ??= item;
    } else if (item.kind === 'compaction') {
      blocks.push({ kind: 'item', id: item.id, item });
    } else if (item.kind === 'turn') {
      blocks.push(finishedTurn(item, pending));
      pending = [];
      opening = null;
    } else {
      pending.push(item);
    }
  }
  if (working && opening !== null) {
    blocks.push({ kind: 'running', id: 'running', startedAt: opening.at, items: pending });
    pending = [];
  }
  flush();
  if (newFrom === null) {
    return blocks;
  }
  const first = blocks.findIndex((block) => lastPosition(block, positionOf) >= newFrom);
  if (first !== -1) {
    blocks.splice(first, 0, { kind: 'new', id: 'new' });
  }
  return blocks;
};
