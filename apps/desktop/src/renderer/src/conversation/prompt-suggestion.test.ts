import type { ConversationStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import type { DraftAttachment } from './attachments';
import { type Draft, draftFromText, EMPTY_DRAFT } from './draft';
import { offeredSuggestion, takesSuggestion } from './prompt-suggestion';

const status = (suggestion: string | null, activity: ConversationStatus['activity'] = 'idle'): ConversationStatus => ({
  activity,
  attention: false,
  headline: null,
  context: null,
  agent: null,
  clipboard: null,
  reminder: null,
  suggestion,
  tokens: null,
  background: [],
  remoteControl: null,
  compactingSince: null,
});

const file: DraftAttachment = { kind: 'file', id: 'a1', name: 'notes.md', path: '/work/notes.md' };

const offered = (
  current: ConversationStatus,
  draft: Draft = EMPTY_DRAFT,
  attachments: readonly DraftAttachment[] = [],
  sideMode = false,
): string | null => offeredSuggestion({ status: current, draft, attachments, sideMode });

const key = (
  name: string,
  modifiers: Partial<Record<'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey', boolean>> = {},
) => ({
  key: name,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...modifiers,
});

describe('offeredSuggestion', () => {
  it('offers the suggestion in an empty message box once the agent is idle', () => {
    expect(offered(status('run the tests'))).toBe('run the tests');
    expect(offered(status('run the tests'), [{ kind: 'text', text: '' }])).toBe('run the tests');
  });

  it('offers nothing without a suggestion or while the agent works', () => {
    expect(offered(status(null))).toBeNull();
    expect(offered(status('run the tests', 'running'))).toBeNull();
    expect(offered(status('run the tests', 'waiting'))).toBeNull();
  });

  it('hides it as soon as something is in the box, or in a side chat', () => {
    expect(offered(status('run the tests'), draftFromText('r'))).toBeNull();
    expect(offered(status('run the tests'), draftFromText(' '))).toBeNull();
    expect(offered(status('run the tests'), EMPTY_DRAFT, [file])).toBeNull();
    expect(offered(status('run the tests'), EMPTY_DRAFT, [], true)).toBeNull();
  });
});

describe('takesSuggestion', () => {
  it('takes it with Tab or the right arrow alone', () => {
    expect(takesSuggestion(key('Tab'))).toBe(true);
    expect(takesSuggestion(key('ArrowRight'))).toBe(true);
    expect(takesSuggestion(key('Tab', { shiftKey: true }))).toBe(false);
    expect(takesSuggestion(key('ArrowRight', { ctrlKey: true }))).toBe(false);
    expect(takesSuggestion(key('ArrowRight', { altKey: true }))).toBe(false);
    expect(takesSuggestion(key('Enter'))).toBe(false);
  });
});
