import {
  type Conversation,
  type ConversationActivity,
  ConversationId,
  type ConversationStatus,
  DEFAULT_GROUP_AGENT,
  emptyWorkspace,
  GroupId,
  ProjectId,
  type WorkspaceState,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { sectionsOfNewlyWaiting } from './expand-on-waiting';

const conversation = (conversationId: string, projectId: string): Conversation => ({
  id: ConversationId.parse(conversationId),
  projectId: ProjectId.parse(projectId),
  name: null,
  summary: null,
  cwd: '/work',
  providerSessionId: null,
  forkAt: null,
  model: null,
  permissionMode: 'default',
  effort: null,
  lastActiveAt: 0,
  coordinatorId: null,
  remoteControlSessionId: null,
});

const state: WorkspaceState = {
  ...emptyWorkspace(),
  groups: [
    { id: GroupId.parse('pro'), name: 'pro', parentId: null, projectIds: [], agent: DEFAULT_GROUP_AGENT },
    {
      id: GroupId.parse('acme'),
      name: 'acme',
      parentId: GroupId.parse('pro'),
      projectIds: [ProjectId.parse('a')],
      agent: DEFAULT_GROUP_AGENT,
    },
  ],
  ungroupedProjectIds: [ProjectId.parse('b')],
  conversations: [conversation('ca', 'a'), conversation('cb', 'b')],
};

const statuses = (entries: Record<string, [ConversationActivity, boolean]>) =>
  new Map(
    Object.entries(entries).map(([key, [activity, attention]]): [ConversationId, ConversationStatus] => [
      ConversationId.parse(key),
      {
        activity,
        attention,
        headline: null,
        context: null,
        agent: null,
        clipboard: null,
        reminder: null,
        suggestion: null,
        tokens: null,
        background: [],
        remoteControl: null,
      },
    ]),
  );

describe('sectionsOfNewlyWaiting', () => {
  it('gives the sections and projects of the conversations that start waiting', () => {
    const before = statuses({ ca: ['running', false], cb: ['running', false] });
    const after = statuses({ ca: ['waiting', true], cb: ['waiting', true] });
    expect([...sectionsOfNewlyWaiting(state, before, after)]).toEqual([
      'pro',
      'acme',
      'project:a',
      'ungrouped',
      'project:b',
    ]);
  });

  it('ignores agents already waiting, finished ones and unknown conversations', () => {
    const before = statuses({ ca: ['waiting', true], cb: ['running', false] });
    const after = statuses({ ca: ['waiting', true], cb: ['idle', true], cx: ['waiting', true] });
    expect(sectionsOfNewlyWaiting(state, before, after).size).toBe(0);
  });
});
