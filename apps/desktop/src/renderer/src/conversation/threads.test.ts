import type { ConversationItem } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { threadItems } from './threads';

const tool = (id: string, parentToolUseId: string | null = null): ConversationItem => ({
  kind: 'tool',
  id,
  parentToolUseId,
  name: 'Agent',
  input: {},
  status: 'running',
  output: null,
  images: [],
  background: null,
});
const text = (id: string, parentToolUseId: string | null = null): ConversationItem => ({
  kind: 'assistant',
  id,
  parentToolUseId,
  text: id,
});

describe('threadItems', () => {
  it('nests the items of a subagent under the tool call that started it, at any depth', () => {
    const items = [
      { kind: 'user' as const, id: 'u1', text: 'go', at: null, attachments: [] },
      tool('agent'),
      text('inside', 'agent'),
      tool('nested', 'agent'),
      text('deeper', 'nested'),
      text('after'),
    ];
    const threads = threadItems(items);
    expect(threads.roots.map((item) => item.id)).toEqual(['u1', 'agent', 'after']);
    expect(threads.childrenOf('agent').map((item) => item.id)).toEqual(['inside', 'nested']);
    expect(threads.childrenOf('nested').map((item) => item.id)).toEqual(['deeper']);
    expect(threads.childrenOf('after')).toEqual([]);
  });

  it('keeps an item whose tool call is unknown at the top level', () => {
    expect(threadItems([text('orphan', 'missing')]).roots.map((item) => item.id)).toEqual(['orphan']);
  });
});
