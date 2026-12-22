import type { BackgroundTask, ConversationItem, ConversationStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { cardPath, isAwaitingBackground, waitingLabel, waitingTasks } from './background';

const task = (id: string, kind: BackgroundTask['kind']): BackgroundTask => ({ id, kind, label: id, toolUseId: null });

const status = (activity: ConversationStatus['activity'], background: BackgroundTask[]): ConversationStatus => ({
  activity,
  attention: false,
  headline: null,
  context: null,
  agent: null,
  clipboard: null,
  reminder: null,
  suggestion: null,
  tokens: null,
  background,
  remoteControl: null,
  compactingSince: null,
});

describe('isAwaitingBackground', () => {
  it('is true only for an idle conversation with live background tasks', () => {
    expect(isAwaitingBackground(status('idle', [task('a', 'agent')]))).toBe(true);
    expect(isAwaitingBackground(status('running', [task('a', 'agent')]))).toBe(false);
    expect(isAwaitingBackground(status('idle', []))).toBe(false);
    expect(isAwaitingBackground(undefined)).toBe(false);
  });
});

describe('waitingLabel', () => {
  it('names the kind when every task is of one kind', () => {
    expect(waitingLabel([task('a', 'agent')])).toBe('Waiting on 1 background agent');
    expect(waitingLabel([task('a', 'command'), task('b', 'command')])).toBe('Waiting on 2 background commands');
    expect(waitingLabel([task('a', 'other')])).toBe('Waiting on 1 background task');
  });

  it('counts each kind when they are mixed', () => {
    expect(waitingLabel([task('c', 'command'), task('a', 'agent'), task('b', 'agent')])).toBe(
      'Waiting on 3 background tasks (2 agents, 1 command)',
    );
  });
});

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;

const tool = (id: string, parentToolUseId: string | null, background: ToolItem['background']): ToolItem => ({
  kind: 'tool',
  id,
  parentToolUseId,
  name: 'Agent',
  input: {},
  status: 'completed',
  output: null,
  images: [],
  background,
});

describe('waitingTasks', () => {
  it('lists each task with its name, its label and the state of its card', () => {
    const items = [tool('t1', null, { status: 'running', summary: null }), tool('t2', null, null)];
    expect(
      waitingTasks(
        [
          { id: 'a', kind: 'agent', label: 'Build the site', toolUseId: 't1' },
          { id: 'b', kind: 'command', label: 'npm test', toolUseId: 't2' },
          { id: 'c', kind: 'other', label: 'Watch', toolUseId: 'missing' },
          { id: 'd', kind: 'other', label: '', toolUseId: null },
        ],
        items,
      ),
    ).toEqual([
      { id: 'a', name: 'Agent', label: 'Build the site', status: 'running', toolUseId: 't1' },
      { id: 'b', name: 'Command', label: 'npm test', status: 'running', toolUseId: 't2' },
      { id: 'c', name: 'Task', label: 'Watch', status: 'running', toolUseId: null },
      { id: 'd', name: 'Task', label: '', status: 'running', toolUseId: null },
    ]);
  });

  it('shows a card that already ended as such', () => {
    expect(
      waitingTasks(
        [{ id: 'a', kind: 'agent', label: 'x', toolUseId: 't1' }],
        [tool('t1', null, { status: 'failed', summary: 'boom' })],
      ),
    ).toEqual([{ id: 'a', name: 'Agent', label: 'x', status: 'failed', toolUseId: 't1' }]);
  });
});

describe('cardPath', () => {
  it('goes from the outermost card down to the task card', () => {
    const items = [tool('root', null, null), tool('mid', 'root', null), tool('leaf', 'mid', null)];
    expect(cardPath(items, 'leaf')).toEqual(['root', 'mid', 'leaf']);
    expect(cardPath(items, 'root')).toEqual(['root']);
  });

  it('is empty for an unknown card and stops at a parent that is not a card', () => {
    const items = [tool('leaf', 'gone', null)];
    expect(cardPath(items, 'other')).toEqual([]);
    expect(cardPath(items, 'leaf')).toEqual(['leaf']);
  });
});
