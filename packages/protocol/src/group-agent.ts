import {
  DEFAULT_GROUP_AGENT,
  type Group,
  type GroupAgent,
  type PermissionMode,
  type ProjectId,
  type WorkspaceState,
} from './model';

export const groupOfProject = (state: WorkspaceState, projectId: ProjectId): Group | null => {
  const project = state.projects.find((candidate) => candidate.id === projectId);
  const placedId = project?.worktree?.parentId ?? projectId;
  return state.groups.find((group) => group.projectIds.includes(placedId)) ?? null;
};

export const parentGroup = (state: WorkspaceState, group: Group): Group | null =>
  group.parentId === null ? null : (state.groups.find((candidate) => candidate.id === group.parentId) ?? null);

const union = (first: readonly string[], second: readonly string[]): string[] => [...new Set([...first, ...second])];

export const mergeGroupAgents = (parent: GroupAgent, own: GroupAgent): GroupAgent => ({
  systemPrompt: [parent.systemPrompt, own.systemPrompt].filter((text) => text.trim() !== '').join('\n\n'),
  env: { ...parent.env, ...own.env },
  permissionMode: own.permissionMode ?? parent.permissionMode,
  model: own.model ?? parent.model,
  allowedTools: union(parent.allowedTools, own.allowedTools),
  deniedTools: union(parent.deniedTools, own.deniedTools),
});

export const agentOfGroup = (state: WorkspaceState, group: Group): GroupAgent => {
  const parent = parentGroup(state, group);
  return parent === null ? group.agent : mergeGroupAgents(parent.agent, group.agent);
};

export const agentOfProject = (state: WorkspaceState, projectId: ProjectId): GroupAgent => {
  const group = groupOfProject(state, projectId);
  return group === null ? DEFAULT_GROUP_AGENT : agentOfGroup(state, group);
};

export const permissionModeOfProject = (state: WorkspaceState, projectId: ProjectId): PermissionMode =>
  agentOfProject(state, projectId).permissionMode ?? state.settings.defaultPermissionMode;
