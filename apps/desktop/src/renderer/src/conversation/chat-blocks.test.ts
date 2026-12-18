import type { ConversationItem } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { chatBlocks } from './chat-blocks';

const user = (id: string): ConversationItem => ({ kind: 'user', id, text: id, at: null, attachments: [] });
const said = (id: string): ConversationItem => ({ kind: 'assistant', id, parentToolUseId: null, text: id });
const tool = (id: string): ConversationItem => ({
  kind: 'tool',
  id,
  parentToolUseId: null,
  name: 'Bash',
  input: {},
  status: 'completed',
  output: null,
  images: [],
  background: null,
});
const ran = (id: string, command: string): ConversationItem =>
  ({ ...tool(id), input: { command } }) as ConversationItem;
const thought = (id: string): ConversationItem => ({ kind: 'thinking', id, parentToolUseId: null, text: id });
const inBackground = (id: string, status: 'running' | 'completed'): ConversationItem => ({
  kind: 'tool',
  id,
  parentToolUseId: null,
  name: 'Agent',
  input: { run_in_background: true },
  status: 'completed',
  output: null,
  images: [],
  background: { status, summary: null },
});
const task = (id: string, at: number): ConversationItem => ({
  kind: 'task',
  id,
  toolUseId: 'b1',
  status: 'completed',
  summary: 'Agent "Mockups" finished',
  at,
});
const notice = (id: string): ConversationItem => ({ kind: 'notice', id, level: 'error', text: id });
const turn = (id: string): ConversationItem => ({
  kind: 'turn',
  id,
  outcome: 'completed',
  startedAt: 0,
  endedAt: 1000,
  tokens: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 },
});

const blocksOf = (items: ConversationItem[], newFrom: number | null = null, working = false) => {
  const positions = new Map(items.map((item, position) => [item.id, position]));
  return chatBlocks(items, (id) => positions.get(id) ?? -1, newFrom, working);
};

const shape = (items: ConversationItem[], newFrom: number | null = null, working = false) =>
  blocksOf(items, newFrom, working).map((block) => {
    switch (block.kind) {
      case 'turn':
        return `turn(${block.details.map((item) => item.id).join(',')}|${block.answer.length === 0 ? '-' : block.answer.map((item) => item.id).join(',')}|${block.notices.map((item) => item.id).join(',')}${block.background.length === 0 ? '' : `|bg:${block.background.map((item) => item.id).join(',')}`})`;
      case 'running':
        return `running(${block.items.map((item) => item.id).join(',')})`;
      case 'new':
        return 'new';
      default:
        return block.id;
    }
  });

describe('chatBlocks', () => {
  it('keeps what an agent copied in view, after the answer', () => {
    const copied: ConversationItem = {
      kind: 'clipboard',
      id: 'c1',
      entryId: '1-1',
      at: 1,
      preview: 'npm test',
      length: 8,
    };
    expect(shape([user('u1'), tool('t1'), copied, said('a1'), turn('turn1')])).toEqual(['u1', 'turn(t1|a1|c1)']);
  });

  it('folds the work of a finished turn and keeps its last answer and its notices in view', () => {
    expect(shape([user('u1'), tool('t1'), said('a1'), tool('t2'), notice('n1'), said('a2'), turn('turn1')])).toEqual([
      'u1',
      'turn(t1,a1,t2|a2|n1)',
    ]);
  });

  it('keeps in view the answer written before the agent copied something to the clipboard', () => {
    const copy = ran('t2', 'printf \'%s\' "$cmd" | xclip -selection clipboard');
    expect(shape([user('u1'), tool('t1'), said('a1'), copy, said('a2'), turn('turn1')])).toEqual([
      'u1',
      'turn(t1,t2|a1,a2|)',
    ]);
    expect(shape([user('u1'), tool('t1'), said('a1'), copy, thought('h1'), said('a2'), turn('turn1')])).toEqual([
      'u1',
      'turn(t1,t2,h1|a1,a2|)',
    ]);
    expect(shape([user('u1'), tool('t1'), said('a1'), copy, turn('turn1')])).toEqual(['u1', 'turn(t1,t2|a1|)']);
    expect(shape([user('u1'), said('a1'), thought('h1'), said('a2'), turn('turn1')])).toEqual([
      'u1',
      'turn(a1,h1|a2|)',
    ]);
  });

  it('keeps in view the answer written before calls that include a clipboard copy, even a failed one', () => {
    const failed = {
      ...ran('t2', 'cat <<CMD | xclip -selection clipboard\nls\nCMD'),
      status: 'failed',
    } as ConversationItem;
    expect(
      shape([user('u1'), tool('t1'), said('a1'), failed, thought('h1'), tool('t3'), said('a2'), turn('turn1')]),
    ).toEqual(['u1', 'turn(t1,t2,h1,t3|a1,a2|)']);
    expect(shape([user('u1'), said('a1'), tool('t1'), failed, tool('t3'), turn('turn1')])).toEqual([
      'u1',
      'turn(t1,t2,t3|a1|)',
    ]);
    expect(shape([user('u1'), said('a1'), failed, said('a2'), tool('t3'), said('a3'), turn('turn1')])).toEqual([
      'u1',
      'turn(a1,t2,a2,t3|a3|)',
    ]);
  });

  it('tells a clipboard copy from other commands', () => {
    const answerAfter = (command: string) =>
      shape([user('u1'), said('a1'), ran('t1', command), said('a2'), turn('turn1')])[1];
    expect(answerAfter('echo hi | wl-copy')).toBe('turn(t1|a1,a2|)');
    expect(answerAfter('pbcopy < notes.txt')).toBe('turn(t1|a1,a2|)');
    expect(answerAfter('cat <<EOF | xclip -sel c\nhi\nEOF')).toBe('turn(t1|a1,a2|)');
    expect(answerAfter('xclip -selection clipboard -o')).toBe('turn(a1,t1|a2|)');
    expect(answerAfter('echo hi | xclip')).toBe('turn(a1,t1|a2|)');
    expect(answerAfter('npm test')).toBe('turn(a1,t1|a2|)');
    expect(answerAfter('grep -rn xclip src')).toBe('turn(a1,t1|a2|)');
  });

  it('folds everything when a turn did not end on an answer', () => {
    expect(shape([user('u1'), said('a1'), tool('t1'), turn('turn1')])).toEqual(['u1', 'turn(a1,t1|-|)']);
  });

  it('shows a running turn as it goes', () => {
    expect(shape([user('u1'), said('a1'), turn('turn1'), user('u2'), tool('t2')])).toEqual([
      'u1',
      'turn(|a1|)',
      'u2',
      't2',
    ]);
  });

  it('keeps the tools that run in the background in view, out of the folded work', () => {
    expect(shape([user('u1'), tool('t1'), inBackground('b1', 'running'), said('a1'), turn('turn1')])).toEqual([
      'u1',
      'turn(t1|a1||bg:b1)',
    ]);
  });

  it('opens a turn on a background task notification', () => {
    const items = [
      user('u1'),
      inBackground('b1', 'completed'),
      said('a1'),
      turn('turn1'),
      task('k1', 5000),
      said('a2'),
    ];
    expect(shape(items, null, true)).toEqual(['u1', 'turn(|a1||bg:b1)', 'k1', 'running(a2)']);
    const running = blocksOf(items, null, true).at(-1);
    expect(running?.kind === 'running' && running.startedAt).toBe(5000);
    expect(shape([...items, turn('turn2')])).toEqual(['u1', 'turn(|a1||bg:b1)', 'k1', 'turn(|a2|)']);
  });

  it('puts the new divider before the first block that holds something unseen', () => {
    const items = [user('u1'), said('a1'), turn('turn1'), user('u2'), tool('t2'), said('a2'), turn('turn2')];
    expect(shape(items, 3)).toEqual(['u1', 'turn(|a1|)', 'new', 'u2', 'turn(t2|a2|)']);
    expect(shape(items, 5)).toEqual(['u1', 'turn(|a1|)', 'u2', 'new', 'turn(t2|a2|)']);
    expect(shape(items, 7)).toEqual(['u1', 'turn(|a1|)', 'u2', 'turn(t2|a2|)']);
  });

  it('keeps a compaction in view, outside the folded turn', () => {
    const compaction: ConversationItem = { kind: 'compaction', id: 'c1' };
    expect(shape([user('u1'), tool('t1'), compaction, said('a1'), turn('turn1')])).toEqual([
      'u1',
      'c1',
      'turn(t1|a1|)',
    ]);
  });

  it('hides the tool call of a question until it is settled', () => {
    const asked: ConversationItem = {
      kind: 'question',
      id: 'q1',
      toolUseId: 't2',
      questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }],
      answers: null,
      decision: null,
    };
    expect(shape([user('u1'), tool('t1'), tool('t2'), asked], null, true)).toEqual(['u1', 'running(t1,q1)']);
    expect(shape([user('u1'), tool('t2'), { ...asked, decision: 'answered' }], null, true)).toEqual([
      'u1',
      'running(t2,q1)',
    ]);
  });

  it('puts the working row under the last message of an unfinished turn, timed from its first message', () => {
    const items = [
      user('u1'),
      said('a1'),
      turn('turn1'),
      { ...user('u2'), at: 50 },
      tool('t2'),
      user('u3'),
      said('a3'),
    ];
    expect(shape(items, null, true)).toEqual(['u1', 'turn(|a1|)', 'u2', 't2', 'u3', 'running(a3)']);
    expect(blocksOf(items, null, true).at(-1)).toMatchObject({ kind: 'running', startedAt: 50 });
    expect(shape([user('u1')], null, true)).toEqual(['u1', 'running()']);
    expect(shape(items, 6, true)).toEqual(['u1', 'turn(|a1|)', 'u2', 't2', 'u3', 'new', 'running(a3)']);
    expect(shape(items.slice(0, 3), null, true)).toEqual(['u1', 'turn(|a1|)']);
  });
});
