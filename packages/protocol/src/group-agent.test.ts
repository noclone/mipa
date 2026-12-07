import { describe, expect, it } from 'vitest';
import { agentOfProject, mergeGroupAgents, permissionModeOfProject } from './group-agent';
import {
  DEFAULT_GROUP_AGENT,
  DEFAULT_SETTINGS,
  DEFAULT_TODO_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  type Group,
  type GroupAgent,
  GroupId,
  type Project,
  ProjectId,
  type WorkspaceState,
} from './model';

const pid = (value: string): ProjectId => ProjectId.parse(value);
const gid = (value: string): GroupId => GroupId.parse(value);

const agent = (fields: Partial<GroupAgent>): GroupAgent => ({ ...DEFAULT_GROUP_AGENT, ...fields });

const project = (id: string, parentId: string | null = null): Project => ({
  id: pid(id),
  name: id,
  rootPath: `/work/${id}`,
  tabs: [],
  activeTabId: null,
  baseRef: null,
  worktree: parentId === null ? null : { parentId: pid(parentId), note: '', preserveBranch: false, createdAt: 1 },
  worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
  todos: [],
  todoSettings: DEFAULT_TODO_SETTINGS,
});

const group = (id: string, parentId: string | null, projectIds: string[], fields: Partial<GroupAgent>): Group => ({
  id: gid(id),
  name: id,
  parentId: parentId === null ? null : gid(parentId),
  projectIds: projectIds.map(pid),
  agent: agent(fields),
});

const parent = agent({
  systemPrompt: 'Pro rules.',
  env: { MODE: 'pro', SHARED: 'parent' },
  permissionMode: 'acceptEdits',
  model: 'opus',
  allowedTools: ['Bash(npm test:*)', 'WebFetch'],
  deniedTools: ['Bash(git push:*)'],
});

describe('mergeGroupAgents', () => {
  it('adds the subgroup settings to the parent ones, the subgroup winning on conflicts', () => {
    const merged = mergeGroupAgents(
      parent,
      agent({
        systemPrompt: 'Acme rules.',
        env: { SHARED: 'acme', CLIENT: 'acme' },
        permissionMode: 'plan',
        model: 'sonnet',
        allowedTools: ['WebFetch', 'Bash(make:*)'],
        deniedTools: ['Bash(rm:*)'],
      }),
    );
    expect(merged).toEqual({
      systemPrompt: 'Pro rules.\n\nAcme rules.',
      env: { MODE: 'pro', SHARED: 'acme', CLIENT: 'acme' },
      permissionMode: 'plan',
      model: 'sonnet',
      allowedTools: ['Bash(npm test:*)', 'WebFetch', 'Bash(make:*)'],
      deniedTools: ['Bash(git push:*)', 'Bash(rm:*)'],
    });
  });

  it('keeps the parent settings the subgroup leaves unset', () => {
    expect(mergeGroupAgents(parent, DEFAULT_GROUP_AGENT)).toEqual(parent);
  });

  it('uses the subgroup settings alone under a parent without any', () => {
    const own = agent({ systemPrompt: 'Acme rules.', env: { CLIENT: 'acme' }, model: 'haiku' });
    expect(mergeGroupAgents(DEFAULT_GROUP_AGENT, own)).toEqual(own);
  });
});

describe('agentOfProject', () => {
  const state: WorkspaceState = {
    revision: 0,
    projects: [project('a'), project('b'), project('c'), project('b-wt', 'b')],
    groups: [
      group('pro', null, ['a'], parent),
      group('acme', 'pro', ['b'], { systemPrompt: 'Acme rules.', env: { CLIENT: 'acme' } }),
    ],
    ungroupedProjectIds: [pid('c')],
    activeProjectId: null,
    conversations: [],
    settings: { ...DEFAULT_SETTINGS, defaultPermissionMode: 'default' },
  };

  it('gives a project of a group the group settings', () => {
    expect(agentOfProject(state, pid('a'))).toEqual(parent);
  });

  it('gives a project of a subgroup, and its worktrees, the merged settings', () => {
    const expected = mergeGroupAgents(parent, agent({ systemPrompt: 'Acme rules.', env: { CLIENT: 'acme' } }));
    expect(agentOfProject(state, pid('b'))).toEqual(expected);
    expect(agentOfProject(state, pid('b-wt'))).toEqual(expected);
    expect(permissionModeOfProject(state, pid('b'))).toBe('acceptEdits');
  });

  it('gives an ungrouped project the defaults', () => {
    expect(agentOfProject(state, pid('c'))).toEqual(DEFAULT_GROUP_AGENT);
    expect(permissionModeOfProject(state, pid('c'))).toBe('default');
  });
});
