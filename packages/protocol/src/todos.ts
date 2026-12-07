import type { Project, ProjectId, TodoItem, WorkspaceState } from './model';

export const todoOwner = (state: WorkspaceState, projectId: ProjectId): Project | null => {
  const project = state.projects.find((candidate) => candidate.id === projectId);
  if (project === undefined) {
    return null;
  }
  const parentId = project.worktree?.parentId;
  return parentId === undefined ? project : (state.projects.find((candidate) => candidate.id === parentId) ?? null);
};

export const pendingTodos = (items: readonly TodoItem[]): TodoItem[] => items.filter((item) => item.status !== 'done');
