import type { Conversation, TodoItem, TodoStatus } from '@mipa/protocol';

export interface TodoSections {
  readonly pending: readonly TodoItem[];
  readonly done: readonly TodoItem[];
}

const ORDER: Record<Exclude<TodoStatus, 'done'>, number> = { unclear: 0, inProgress: 1, open: 2 };

export const todoSections = (items: readonly TodoItem[]): TodoSections => ({
  pending: items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.status !== 'done')
    .sort(
      (left, right) =>
        ORDER[left.item.status as Exclude<TodoStatus, 'done'>] -
          ORDER[right.item.status as Exclude<TodoStatus, 'done'>] || left.index - right.index,
    )
    .map(({ item }) => item),
  done: items.filter((item) => item.status === 'done').sort((left, right) => right.updatedAt - left.updatedAt),
});

export const STATUS_LABELS: Record<TodoStatus, string> = {
  open: 'To do',
  inProgress: 'In progress',
  unclear: 'Needs you',
  done: 'Done',
};

export const agentLabel = (item: TodoItem, conversations: readonly Conversation[]): string | null => {
  if (item.conversationId === null) {
    return null;
  }
  const conversation = conversations.find((candidate) => candidate.id === item.conversationId);
  return conversation === undefined ? null : (conversation.name ?? conversation.summary ?? 'Agent');
};
