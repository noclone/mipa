import type { ConversationItem } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { failedHeadline, finishedHeadline, HEADLINE_LENGTH, waitingHeadline } from './headline';

const assistant = (id: string, text: string, parentToolUseId: string | null = null): ConversationItem => ({
  kind: 'assistant',
  id,
  parentToolUseId,
  text,
});

const user = (id: string): ConversationItem => ({ kind: 'user', id, text: 'do it', at: null, attachments: [] });

describe('finishedHeadline', () => {
  it('gives the last paragraph of the last answer of the turn, as plain text', () => {
    const items = [
      user('u1'),
      assistant('a1', 'Looking at it.'),
      assistant('a2', '## Done\n\nI fixed **the bug** in `main.ts`.\n\nI wait for [the mockups](http://x) now.'),
    ];
    expect(finishedHeadline(items)).toBe('I wait for the mockups now.');
  });

  it('skips the answers of subagents and empty answers', () => {
    const items = [
      user('u1'),
      assistant('a1', 'Top answer'),
      assistant('a2', 'Inner', 'tool-1'),
      assistant('a3', '  '),
    ];
    expect(finishedHeadline(items)).toBe('Top answer');
  });

  it('keeps the code of a fenced block without its fences', () => {
    expect(finishedHeadline([user('u1'), assistant('a1', '```sh\necho hi && ls\n```')])).toBe('echo hi && ls');
  });

  it('never reaches back into an earlier turn', () => {
    expect(finishedHeadline([assistant('a1', 'Old answer'), user('u1')])).toBeNull();
  });

  it('shortens a long paragraph', () => {
    const headline = finishedHeadline([user('u1'), assistant('a1', 'x'.repeat(500))]);
    expect(headline).toHaveLength(HEADLINE_LENGTH);
    expect(headline?.endsWith('…')).toBe(true);
  });
});

describe('waitingHeadline', () => {
  it('gives the permission asked for or the first question', () => {
    expect(
      waitingHeadline({
        kind: 'permission',
        id: 'p1',
        toolUseId: 't1',
        toolName: 'Bash',
        title: 'Claude wants to run `ls`',
        description: null,
        canAlwaysAllow: true,
        defaultToNo: false,
        decision: null,
      }),
    ).toBe('Claude wants to run ls');
    expect(
      waitingHeadline({
        kind: 'question',
        id: 'q1',
        toolUseId: 't1',
        questions: [
          {
            question: 'Which option?',
            header: 'H',
            options: [{ label: 'A', description: '', preview: null }],
            multiSelect: false,
          },
        ],
        answers: null,
        decision: null,
      }),
    ).toBe('Which option?');
  });
});

describe('failedHeadline', () => {
  it('gives the error on one line', () => {
    expect(failedHeadline('API error\n  overloaded')).toBe('API error overloaded');
  });
});
