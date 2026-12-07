import { describe, expect, it } from 'vitest';
import { Transcript } from './transcript';

describe('Transcript', () => {
  it('appends new items, replaces known ones and appends text deltas', () => {
    const transcript = new Transcript([]);
    transcript.reset([{ kind: 'user', id: 'u1', text: 'hi', at: null, attachments: [] }]);
    transcript.apply({ type: 'item', item: { kind: 'assistant', id: 'a1', parentToolUseId: null, text: '' } });
    transcript.apply({ type: 'textDelta', itemId: 'a1', text: 'Hel' });
    transcript.apply({ type: 'textDelta', itemId: 'a1', text: 'lo' });
    transcript.apply({
      type: 'item',
      item: {
        kind: 'tool',
        id: 't1',
        parentToolUseId: null,
        name: 'Bash',
        input: {},
        status: 'running',
        output: null,
        images: [],
        background: null,
      },
    });
    transcript.apply({
      type: 'item',
      item: {
        kind: 'tool',
        id: 't1',
        parentToolUseId: null,
        name: 'Bash',
        input: {},
        status: 'completed',
        output: 'ok',
        images: [],
        background: null,
      },
    });
    transcript.apply({ type: 'textDelta', itemId: 'unknown', text: 'x' });
    transcript.apply({ type: 'textDelta', itemId: 't1', text: 'x' });
    expect(transcript.items).toEqual([
      { kind: 'user', id: 'u1', text: 'hi', at: null, attachments: [] },
      { kind: 'assistant', id: 'a1', parentToolUseId: null, text: 'Hello' },
      {
        kind: 'tool',
        id: 't1',
        parentToolUseId: null,
        name: 'Bash',
        input: {},
        status: 'completed',
        output: 'ok',
        images: [],
        background: null,
      },
    ]);
  });

  it('forgets earlier items on reset', () => {
    const items = [{ kind: 'user' as const, id: 'u1', text: 'old', at: null, attachments: [] }];
    const transcript = new Transcript(items);
    transcript.reset([]);
    transcript.apply({ type: 'item', item: { kind: 'user', id: 'u2', text: 'new', at: null, attachments: [] } });
    expect(items).toEqual([{ kind: 'user', id: 'u2', text: 'new', at: null, attachments: [] }]);
  });

  it('replaces everything when the core resets the conversation after a rewind', () => {
    const transcript = new Transcript([]);
    transcript.reset([
      { kind: 'user', id: 'u1', text: 'one', at: 1, attachments: [] },
      { kind: 'user', id: 'u2', text: 'two', at: 2, attachments: [] },
    ]);
    transcript.apply({ type: 'reset', items: [{ kind: 'user', id: 'u1', text: 'one', at: 1, attachments: [] }] });
    transcript.apply({ type: 'item', item: { kind: 'user', id: 'u2', text: 'again', at: 3, attachments: [] } });
    expect(transcript.items.map((item) => (item.kind === 'user' ? item.text : item.kind))).toEqual(['one', 'again']);
  });
});
