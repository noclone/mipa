import type { Conversation, ConversationId, TodoId, TodoItem } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { agentLabel, todoSections } from './todo-view';

const item = (
  id: string,
  status: TodoItem['status'],
  updatedAt = 0,
  conversationId: string | null = null,
): TodoItem => ({
  id: id as TodoId,
  text: id,
  status,
  note: null,
  conversationId: conversationId as ConversationId | null,
  images: [],
  createdAt: 0,
  updatedAt,
});

describe('TODO view', () => {
  it('shows what needs the user first, then work in progress, then the rest, and the latest done first', () => {
    const sections = todoSections([
      item('a', 'open'),
      item('b', 'inProgress'),
      item('c', 'done', 1),
      item('d', 'unclear'),
      item('e', 'open'),
      item('f', 'done', 5),
    ]);
    expect(sections.pending.map((entry) => entry.id)).toEqual(['d', 'b', 'a', 'e']);
    expect(sections.done.map((entry) => entry.id)).toEqual(['f', 'c']);
  });

  it('names the agent working on an item', () => {
    const conversations = [{ id: 'c1', name: 'TODO: Fix the login', summary: null }] as unknown as Conversation[];
    expect(agentLabel(item('a', 'inProgress', 0, 'c1'), conversations)).toBe('TODO: Fix the login');
    expect(agentLabel(item('a', 'open'), conversations)).toBeNull();
    expect(agentLabel(item('a', 'inProgress', 0, 'gone'), conversations)).toBeNull();
  });
});
