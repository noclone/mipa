import {
  type Conversation,
  type ConversationId,
  type ConversationStatus,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  type ProjectId,
  type WorkspaceState,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { externalSessionItems, lastMessageTime, nextWaitingConversation, resumeItems, sessionItems } from './sessions';

const conversation = (id: string, lastActiveAt: number, changes: Partial<Conversation> = {}): Conversation => ({
  id: id as ConversationId,
  projectId: 'p' as ProjectId,
  name: null,
  summary: `about ${id}`,
  cwd: '/work',
  providerSessionId: null,
  forkAt: null,
  model: null,
  permissionMode: 'default',
  effort: null,
  lastActiveAt,
  coordinatorId: null,
  remoteControlSessionId: null,
  clearedSessionIds: [],
  ...changes,
});

const state: WorkspaceState = {
  ...emptyWorkspace(),
  projects: [
    {
      id: 'p' as ProjectId,
      name: 'app',
      rootPath: '/work',
      tabs: [],
      activeTabId: null,
      baseRef: null,
      worktree: null,
      worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
      todos: [],
      todoSettings: { whenAgentsFinish: '' },
    },
  ],
  ungroupedProjectIds: ['p' as ProjectId],
  conversations: [
    conversation('old', 1),
    conversation('recent', 5, { name: 'named' }),
    conversation('done', 2),
    conversation('asking', 3),
    conversation('busy', 4),
  ],
};

const statuses = new Map<ConversationId, ConversationStatus>([
  [
    'done' as ConversationId,
    {
      activity: 'idle',
      attention: true,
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
  ],
  [
    'asking' as ConversationId,
    {
      activity: 'waiting',
      attention: true,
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
  ],
  [
    'busy' as ConversationId,
    {
      activity: 'running',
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
    },
  ],
]);

describe('sessionItems', () => {
  it('lists conversations needing an answer first, then finished ones, then by recent activity', () => {
    expect(sessionItems(state, statuses, 'busy' as ConversationId)).toEqual([
      { id: 'asking', label: 'about asking', detail: 'app · Waiting for you', current: false },
      { id: 'done', label: 'about done', detail: 'app · Finished', current: false },
      { id: 'recent', label: 'named', detail: 'app', current: false },
      { id: 'busy', label: 'about busy', detail: 'app · Working', current: true },
      { id: 'old', label: 'about old', detail: 'app', current: false },
    ]);
  });
});

describe('sessionItems with background work', () => {
  it('says a conversation waits on background tasks, without moving it ahead of the others', () => {
    const awaiting: ConversationStatus = {
      activity: 'idle',
      attention: false,
      headline: null,
      context: null,
      agent: null,
      clipboard: null,
      reminder: null,
      suggestion: null,
      tokens: null,
      background: [{ id: 'b1', kind: 'command', label: 'npm test', toolUseId: null }],
      remoteControl: null,
      compactingSince: null,
    };
    const items = sessionItems(state, new Map([...statuses, ['old' as ConversationId, awaiting]]), null);
    expect(items.at(-1)).toEqual({
      id: 'old',
      label: 'about old',
      detail: 'app · Waiting on background tasks',
      current: false,
    });
  });
});

describe('externalSessionItems', () => {
  it('names Claude sessions after their title and project, and skips known or orphaned ones', () => {
    const withKnown: WorkspaceState = {
      ...state,
      conversations: [conversation('linked', 1, { providerSessionId: 'known' })],
    };
    const p = 'p' as ProjectId;
    expect(
      externalSessionItems(withKnown, [
        { projectId: p, sessionId: 's1', title: 'Fix the build', lastActiveAt: 3, worktree: null },
        { projectId: p, sessionId: 's2', title: ' ', lastActiveAt: 2, worktree: 'capelin' },
        { projectId: p, sessionId: 'known', title: 'Linked', lastActiveAt: 1, worktree: null },
        { projectId: 'gone' as ProjectId, sessionId: 's3', title: 'Orphan', lastActiveAt: 1, worktree: null },
      ]),
    ).toEqual([
      { id: 'external:p:s1', label: 'Fix the build', detail: 'app · Claude Code session' },
      { id: 'external:p:s2', label: 's2', detail: 'app · capelin · Claude Code session' },
    ]);
  });
});

describe('nextWaitingConversation', () => {
  it('cycles through the conversations that wait or finished', () => {
    expect(nextWaitingConversation(state, statuses, null)).toBe('asking');
    expect(nextWaitingConversation(state, statuses, 'asking' as ConversationId)).toBe('done');
    expect(nextWaitingConversation(state, statuses, 'done' as ConversationId)).toBe('asking');
    expect(nextWaitingConversation(state, statuses, 'busy' as ConversationId)).toBe('asking');
  });

  it('finds nothing when no agent needs attention', () => {
    expect(nextWaitingConversation(state, new Map(), null)).toBeNull();
  });
});

describe('resumeItems', () => {
  it('lists the project conversations and Claude sessions, most recent first, without the current one', () => {
    const now = new Date(2026, 11, 6, 18, 0).getTime();
    const at = (day: number, hour: number): number => new Date(2026, 11, day, hour, 30).getTime();
    const scoped: WorkspaceState = {
      ...state,
      conversations: [
        conversation('older', at(3, 9)),
        conversation('current', at(6, 17)),
        conversation('today', at(6, 15)),
        conversation('elsewhere', at(6, 16), { projectId: 'q' as ProjectId }),
      ],
    };
    const sessions = [
      {
        projectId: 'p' as ProjectId,
        sessionId: 's1',
        title: 'From the terminal',
        lastActiveAt: at(5, 20),
        worktree: null,
      },
      { projectId: 'q' as ProjectId, sessionId: 's2', title: 'Other project', lastActiveAt: at(6, 17), worktree: null },
    ];
    expect(
      resumeItems(scoped, sessions, 'p' as ProjectId, 'current' as ConversationId, now).map((item) => [
        item.label,
        item.detail,
      ]),
    ).toEqual([
      ['about today', '15:30'],
      ['From the terminal', 'Yesterday 20:30 · Claude Code session'],
      ['about older', '3 Dec 09:30'],
    ]);
  });

  it('adds the conversations and Claude sessions of the worktrees, present or deleted, with their name', () => {
    const now = new Date(2026, 11, 6, 18, 0).getTime();
    const at = (hour: number): number => new Date(2026, 11, 6, hour, 30).getTime();
    const [main] = state.projects;
    if (main === undefined) {
      throw new Error('missing project');
    }
    const worktree = (id: string, name: string, parentId: string) => ({
      ...main,
      id: id as ProjectId,
      name,
      rootPath: `/trees/${name}`,
      worktree: { parentId: parentId as ProjectId, note: '', preserveBranch: false, createdAt: 1 },
    });
    const scoped: WorkspaceState = {
      ...state,
      projects: [...state.projects, worktree('w', 'krill', 'p'), worktree('x', 'prawn', 'q')],
      conversations: [
        conversation('main', at(9)),
        conversation('inWorktree', at(10), { projectId: 'w' as ProjectId }),
        conversation('otherWorktree', at(11), { projectId: 'x' as ProjectId }),
      ],
    };
    const sessions = [
      { projectId: 'w' as ProjectId, sessionId: 's1', title: 'Live', lastActiveAt: at(12), worktree: null },
      { projectId: 'p' as ProjectId, sessionId: 's2', title: 'Deleted', lastActiveAt: at(13), worktree: 'capelin' },
    ];
    expect(resumeItems(scoped, sessions, 'p' as ProjectId, null, now).map((item) => [item.label, item.detail])).toEqual(
      [
        ['Deleted', '13:30 · capelin · Claude Code session'],
        ['Live', '12:30 · krill · Claude Code session'],
        ['about inWorktree', '10:30 · krill'],
        ['about main', '09:30'],
      ],
    );
    expect(resumeItems(scoped, sessions, 'w' as ProjectId, null, now).map((item) => [item.label, item.detail])).toEqual(
      [
        ['Live', '12:30 · Claude Code session'],
        ['about inWorktree', '10:30'],
      ],
    );
  });

  it('dates older years in full', () => {
    const now = new Date(2026, 11, 6, 18, 0).getTime();
    expect(lastMessageTime(new Date(2025, 4, 2, 10, 0).getTime(), now)).toBe('2 May 2025');
  });
});
