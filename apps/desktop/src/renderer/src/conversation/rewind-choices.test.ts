import type { ConversationItem } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { REWIND_SCOPES, rewindableMessages, rewindChoices } from './rewind-choices';

describe('rewindChoices', () => {
  it('offers the conversation, the code or both, with what the code rewind changes', () => {
    const choices = rewindChoices({ available: true, filesChanged: ['/a', '/b'], insertions: 3, deletions: 7 });
    expect(choices.map((choice) => [choice.id, choice.detail])).toEqual([
      ['both', '2 files · +3 −7'],
      ['conversation', 'Keep the files as they are now'],
      ['files', '2 files · +3 −7 · keep the conversation'],
    ]);
    expect(choices.every((choice) => REWIND_SCOPES[choice.id] !== undefined)).toBe(true);
    expect(rewindChoices({ available: true, filesChanged: [], insertions: 0, deletions: 0 })[0]?.detail).toBe(
      'No file changed since this message',
    );
  });

  it('offers only the conversation when the code has no checkpoint', () => {
    expect(rewindChoices({ available: false, reason: 'No file checkpoint found for this message.' })).toEqual([
      {
        id: 'conversation',
        label: 'Rewind the conversation only',
        detail: 'The code cannot be rewound: No file checkpoint found for this message.',
      },
    ]);
  });
});

describe('rewindableMessages', () => {
  const user = (id: string): ConversationItem => ({ kind: 'user', id, text: id, at: null, attachments: [] });

  it('keeps the prompts after the last compaction, which Claude can go back to', () => {
    expect(
      rewindableMessages([
        user('u1'),
        { kind: 'compaction', id: 'c1' },
        user('u2'),
        { kind: 'assistant', id: 'a2', parentToolUseId: null, text: 'ok' },
        { kind: 'compaction', id: 'c2' },
        user('u3'),
      ]),
    ).toEqual(new Set(['u3']));
    expect(rewindableMessages([user('u1'), user('u2')])).toEqual(new Set(['u1', 'u2']));
  });
});
