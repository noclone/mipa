import type { BackgroundTask, ConversationStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { isAwaitingBackground, waitingLabel } from './background';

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
