import type { ConversationItem } from '@mipa/protocol';

export interface Threads {
  readonly roots: readonly ConversationItem[];
  childrenOf(toolUseId: string): readonly ConversationItem[];
}

const NO_CHILDREN: readonly ConversationItem[] = [];

const parentOf = (item: ConversationItem): string | null => ('parentToolUseId' in item ? item.parentToolUseId : null);

export const threadItems = (items: readonly ConversationItem[]): Threads => {
  const tools = new Set(items.flatMap((item) => (item.kind === 'tool' ? [item.id] : [])));
  const roots: ConversationItem[] = [];
  const children = new Map<string, ConversationItem[]>();
  for (const item of items) {
    const parent = parentOf(item);
    if (parent === null || !tools.has(parent)) {
      roots.push(item);
      continue;
    }
    const siblings = children.get(parent);
    if (siblings === undefined) {
      children.set(parent, [item]);
    } else {
      siblings.push(item);
    }
  }
  return { roots, childrenOf: (toolUseId) => children.get(toolUseId) ?? NO_CHILDREN };
};
