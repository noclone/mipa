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
  type WorktreeCreation,
  WorktreeCreationId,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { projectsOfNewCreations, sectionsOfNewlyActive, sectionsOfNewlyWaiting } from './expand-on-waiting';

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
  clearedSessionIds: [],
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
        compactingSince: null,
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

const creation = (creationId: string, parentId: string): WorktreeCreation => ({
  id: WorktreeCreationId.parse(creationId),
  parentId: ProjectId.parse(parentId),
  name: creationId,
  step: 'preparing',
  error: null,
});

describe('projectsOfNewCreations', () => {
  it('gives the projects that start creating a worktree, once', () => {
    const before = [creation('x', 'a')];
    const after = [creation('x', 'a'), creation('y', 'b')];
    expect([...projectsOfNewCreations(before, after)]).toEqual(['project:b']);
    expect(projectsOfNewCreations(after, after).size).toBe(0);
    expect(projectsOfNewCreations(after, []).size).toBe(0);
  });
});

describe('sectionsOfNewlyActive', () => {
  const active = (projectId: string | null): WorkspaceState => ({
    ...state,
    activeProjectId: projectId === null ? null : ProjectId.parse(projectId),
  });

  it('gives the sections and the project that become active', () => {
    expect(sectionsOfNewlyActive(active('a'), ProjectId.parse('b'))).toEqual(['pro', 'acme', 'project:a']);
    expect(sectionsOfNewlyActive(active('b'), null)).toEqual(['ungrouped', 'project:b']);
  });

  it('gives nothing when the active project stays or none is active', () => {
    expect(sectionsOfNewlyActive(active('a'), ProjectId.parse('a'))).toEqual([]);
    expect(sectionsOfNewlyActive(active(null), ProjectId.parse('a'))).toEqual([]);
  });
});
