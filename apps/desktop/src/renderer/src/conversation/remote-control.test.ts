import {
  type Conversation,
  ConversationId,
  type ConversationStatus,
  ProjectId,
  type RemoteControlStatus,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { remoteControlView } from './remote-control';

const conversation = (remoteControlSessionId: string | null): Conversation => ({
  id: ConversationId.parse('c1'),
  projectId: ProjectId.parse('p1'),
  name: null,
  summary: null,
  cwd: '/work/app',
  providerSessionId: null,
  forkAt: null,
  model: null,
  effort: null,
  permissionMode: 'default',
  lastActiveAt: 0,
  coordinatorId: null,
  remoteControlSessionId,
  clearedSessionIds: [],
});

const status = (remoteControl: RemoteControlStatus | null): ConversationStatus => ({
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
  remoteControl,
  compactingSince: null,
});

describe('remoteControlView', () => {
  it('is off for a conversation that is not exposed', () => {
    expect(remoteControlView(conversation(null), status(null))).toMatchObject({ enabled: false, tone: 'off' });
    expect(remoteControlView(null, status(null))).toMatchObject({ enabled: false, tone: 'off' });
  });

  it('shows the session being created before the conversation remembers it', () => {
    expect(remoteControlView(conversation(null), status({ state: 'connecting', error: null }))).toMatchObject({
      enabled: false,
      tone: 'pending',
    });
  });

  it('follows the connection of an exposed conversation', () => {
    const exposed = conversation('cse_1');
    expect(remoteControlView(exposed, status(null)).tone).toBe('pending');
    expect(remoteControlView(exposed, status({ state: 'connecting', error: 'offline' })).label).toContain('offline');
    expect(remoteControlView(exposed, status({ state: 'online', error: null }))).toMatchObject({
      enabled: true,
      tone: 'online',
    });
    for (const state of ['needsLogin', 'replaced', 'failed'] as const) {
      expect(remoteControlView(exposed, status({ state, error: 'why' }))).toMatchObject({
        enabled: true,
        tone: 'problem',
      });
      expect(remoteControlView(exposed, status({ state, error: 'why' })).label).toContain('why');
    }
  });
});
