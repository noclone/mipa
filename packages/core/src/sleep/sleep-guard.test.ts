import {
  type ConversationId,
  type ConversationStatus,
  DEFAULT_SETTINGS,
  emptyWorkspace,
  type WorkspaceState,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import type { ConversationStatusListener } from '../conversations/manager';
import { agentWorks, SleepGuard, shouldPreventSleep } from './sleep-guard';

const status = (change: Partial<ConversationStatus>): ConversationStatus => ({
  activity: 'idle',
  attention: false,
  headline: null,
  context: null,
  agent: null,
  clipboard: null,
  reminder: null,
  suggestion: null,
  tokens: null,
  background: [],
  remoteControl: null,
  compactingSince: null,
  ...change,
});

const backgroundTask = { id: 'task-1', kind: 'command' as const, label: 'npm test', toolUseId: null };

describe('agentWorks', () => {
  it('counts a starting or running turn as work', () => {
    expect(agentWorks(status({ activity: 'starting' }))).toBe(true);
    expect(agentWorks(status({ activity: 'running' }))).toBe(true);
  });

  it('does not count an idle agent or one waiting for an answer', () => {
    expect(agentWorks(status({ activity: 'idle' }))).toBe(false);
    expect(agentWorks(status({ activity: 'waiting' }))).toBe(false);
  });

  it('counts live background tasks as work, whatever the turn does', () => {
    expect(agentWorks(status({ activity: 'idle', background: [backgroundTask] }))).toBe(true);
    expect(agentWorks(status({ activity: 'waiting', background: [backgroundTask] }))).toBe(true);
  });
});

describe('shouldPreventSleep', () => {
  it('prevents sleep while one agent works', () => {
    expect(shouldPreventSleep(true, [status({}), status({ activity: 'running' })])).toBe(true);
  });

  it('lets the computer sleep when no agent works', () => {
    expect(shouldPreventSleep(true, [status({}), status({ activity: 'waiting' })])).toBe(false);
    expect(shouldPreventSleep(true, [])).toBe(false);
  });

  it('lets the computer sleep when the setting is off', () => {
    expect(shouldPreventSleep(false, [status({ activity: 'running' })])).toBe(false);
  });
});

const setup = (preventSleep = true) => {
  let state: WorkspaceState = { ...emptyWorkspace(), settings: { ...DEFAULT_SETTINGS, preventSleep } };
  const workspaceListeners = new Set<() => void>();
  const statusListeners = new Set<ConversationStatusListener>();
  const statuses = new Map<ConversationId, ConversationStatus>();
  const events: string[] = [];
  const guard = new SleepGuard({
    workspace: {
      get state() {
        return state;
      },
      subscribe: (listener) => {
        workspaceListeners.add(listener);
        return () => workspaceListeners.delete(listener);
      },
    },
    statuses: () => statuses,
    subscribeStatus: (listener) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    inhibitor: {
      hold: () => {
        events.push('hold');
        return { release: () => events.push('release') };
      },
    },
  });
  const setStatus = (id: string, change: Partial<ConversationStatus> | null): void => {
    const conversationId = id as ConversationId;
    const next = change === null ? null : status(change);
    if (next === null) {
      statuses.delete(conversationId);
    } else {
      statuses.set(conversationId, next);
    }
    for (const listener of statusListeners) {
      listener(conversationId, next);
    }
  };
  const setPreventSleep = (value: boolean): void => {
    state = { ...state, settings: { ...state.settings, preventSleep: value } };
    for (const listener of workspaceListeners) {
      listener();
    }
  };
  return { guard, events, setStatus, setPreventSleep, statusListeners, workspaceListeners };
};

describe('SleepGuard', () => {
  it('holds the inhibitor from the first working agent until the last one stops', () => {
    const { guard, events, setStatus } = setup();
    guard.start();
    expect(events).toEqual([]);
    setStatus('a', { activity: 'running' });
    setStatus('b', { activity: 'starting' });
    expect(events).toEqual(['hold']);
    setStatus('a', { activity: 'idle' });
    expect(events).toEqual(['hold']);
    setStatus('b', { activity: 'idle', background: [backgroundTask] });
    expect(events).toEqual(['hold']);
    setStatus('b', { activity: 'idle' });
    expect(events).toEqual(['hold', 'release']);
  });

  it('holds it at start when an agent already works', () => {
    const { guard, events, setStatus } = setup();
    setStatus('a', { activity: 'running' });
    guard.start();
    expect(events).toEqual(['hold']);
  });

  it('releases it when a working conversation goes away', () => {
    const { guard, events, setStatus } = setup();
    guard.start();
    setStatus('a', { activity: 'running' });
    setStatus('a', null);
    expect(events).toEqual(['hold', 'release']);
  });

  it('follows the setting while agents work', () => {
    const { guard, events, setStatus, setPreventSleep } = setup(false);
    guard.start();
    setStatus('a', { activity: 'running' });
    expect(events).toEqual([]);
    setPreventSleep(true);
    expect(events).toEqual(['hold']);
    setPreventSleep(false);
    expect(events).toEqual(['hold', 'release']);
  });

  it('releases it and stops listening when disposed', () => {
    const { guard, events, setStatus, statusListeners, workspaceListeners } = setup();
    guard.start();
    setStatus('a', { activity: 'running' });
    guard.dispose();
    expect(events).toEqual(['hold', 'release']);
    expect(statusListeners.size).toBe(0);
    expect(workspaceListeners.size).toBe(0);
  });
});
