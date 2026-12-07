import type { ConversationId, RestartAgent, RestartReport } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  attentionOf,
  headlineTitle,
  headlineWindow,
  hostStatus,
  toastPhase,
  toastTitle,
  untilReset,
  updatedText,
  usageTone,
} from './status-bar';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const agent = (name: string, state: RestartAgent['state']): RestartAgent => ({
  conversationId: name as ConversationId,
  name,
  cause: 'quit',
  stoppedAt: NOW,
  state,
  activity: [],
  failure: null,
});

const report = (...agents: RestartAgent[]): RestartReport => ({ automatic: false, agents });

describe('usage', () => {
  it('formats the time until a reset like Orca', () => {
    expect(untilReset(NOW + 37 * MINUTE, NOW)).toBe('37m');
    expect(untilReset(NOW + 2 * HOUR + 13 * MINUTE, NOW)).toBe('2h 13m');
    expect(untilReset(NOW + 2 * HOUR, NOW)).toBe('2h');
    expect(untilReset(NOW + 4 * 24 * HOUR + 3 * HOUR, NOW)).toBe('4d 3h');
    expect(untilReset(NOW - 1, NOW)).toBe('now');
  });

  it('headlines the most used window, with Orca’s tones', () => {
    const usage = {
      windows: [
        { kind: 'session' as const, usedPercent: 42.4, resetsAt: NOW + 2 * HOUR, updatedAt: NOW },
        { kind: 'weekly' as const, usedPercent: 10, resetsAt: null, updatedAt: NOW },
      ],
    };
    const headline = headlineWindow(usage);
    expect(headline?.kind).toBe('session');
    expect(headline === null ? '' : headlineTitle(headline, NOW)).toBe('Claude 2h 42% used');
    expect(headlineWindow({ windows: [] })).toBeNull();
    expect([usageTone(79), usageTone(80), usageTone(90)]).toEqual(['healthy', 'warning', 'urgent']);
    expect(updatedText(NOW - 3 * MINUTE, NOW)).toBe('Updated 3m ago');
  });
});

describe('attention chip', () => {
  it('counts the agents to resume first, with a dot when others failed', () => {
    expect(attentionOf(report(agent('a', 'stopped'), agent('b', 'needsYou'), agent('c', 'failed')))).toEqual({
      kind: 'resume',
      count: '2',
      label: '2 agents to resume, more waiting',
      dot: true,
    });
    expect(attentionOf(report(agent('a', 'resuming'), agent('b', 'resumed')))).toMatchObject({
      kind: 'resuming',
      count: '1/2',
      label: 'Resuming agents 1/2',
    });
    expect(attentionOf(report(agent('a', 'failed')))).toMatchObject({ label: '1 agent failed to resume' });
    expect(attentionOf(report(agent('a', 'resumed'), agent('b', 'resumed')))).toMatchObject({
      kind: 'resumed',
      label: '2 agents resumed',
    });
    expect(attentionOf(report())).toBeNull();
    expect(hostStatus(report(agent('a', 'resuming'), agent('b', 'resumed')))).toBe('Resuming 1/2');
  });
});

describe('restart toast', () => {
  it('titles the offer, the run and its outcome', () => {
    expect(toastPhase(report(agent('a', 'stopped')))).toBe('offer');
    expect(toastTitle(report(agent('a', 'stopped'), agent('b', 'needsYou')))).toBe(
      '2 agents stopped when mipa closed.',
    );
    expect(toastTitle(report(agent('Fix login', 'resuming')))).toBe('Resuming Fix login…');
    expect(toastTitle(report(agent('a', 'resumed'), agent('b', 'resumed')))).toBe('Resumed 2 agents');
    expect(toastTitle(report(agent('a', 'resumed'), agent('b', 'failed')))).toBe('Couldn’t resume 1 of 2');
    expect(toastTitle(report(agent('Fix login', 'failed')))).toBe('Couldn’t resume Fix login');
  });
});
