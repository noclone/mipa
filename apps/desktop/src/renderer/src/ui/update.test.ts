import type { ConversationId, ConversationStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { updateMessage, workingAgents } from './update';

const status = (activity: ConversationStatus['activity']): ConversationStatus =>
  ({
    activity,
    attention: false,
    headline: null,
    context: null,
    agent: null,
    clipboard: null,
    reminder: null,
    suggestion: null,
    tokens: null,
  }) as ConversationStatus;

describe('update confirmation', () => {
  it('counts the agents that are not idle', () => {
    const statuses = new Map<ConversationId, ConversationStatus>([
      ['a' as ConversationId, status('running')],
      ['b' as ConversationId, status('idle')],
      ['c' as ConversationId, status('waiting')],
    ]);
    expect(workingAgents(statuses)).toBe(2);
  });

  it('says what happens to working agents', () => {
    expect(updateMessage('20261206-1900-def5678', 0)).toBe('mipa restarts on version 20261206-1900-def5678.');
    expect(updateMessage('v', 2)).toBe(
      'mipa restarts on version v. 2 agents are working: they are stopped and resumed automatically after the restart.',
    );
  });
});
