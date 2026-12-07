import type { Command } from '../keyboard/commands';
import type { UiState } from '../ui/ui-state';
import type { WorktreeActions } from './worktree-actions';
import { parentOf } from './worktree-texts';

export const worktreeCommands = ({ ui, worktrees }: { ui: UiState; worktrees: WorktreeActions }): Command[] => [
  {
    commandId: 'worktree.create',
    title: 'Create worktree…',
    scope: 'global',
    defaults: [],
    toggles: 'worktreeCreate',
    available: (target) => target.project !== null,
    run: ({ state, project }) => {
      if (state === null || project === null) {
        return;
      }
      const parent = project.worktree === null ? project : parentOf(state, project);
      if (parent !== null) {
        worktrees.openCreate(parent);
      }
    },
  },
  {
    commandId: 'worktree.delete',
    title: 'Delete the worktree',
    scope: 'global',
    defaults: [],
    destructive: true,
    available: (target) => target.project?.worktree != null,
    run: ({ project }) => {
      if (project !== null && project.worktree !== null) {
        worktrees.remove(project);
      }
    },
  },
  {
    commandId: 'worktree.editDetails',
    title: 'Edit worktree details…',
    scope: 'global',
    defaults: [],
    toggles: 'worktreeDetails',
    available: (target) => target.project?.worktree != null,
    run: ({ project }) => {
      if (project !== null) {
        ui.open({ kind: 'worktreeDetails', projectId: project.id });
      }
    },
  },
  {
    commandId: 'project.settings',
    title: 'Project settings…',
    scope: 'global',
    defaults: [],
    toggles: 'projectSettings',
    available: (target) => target.project !== null && target.project.worktree === null,
    run: ({ project }) => {
      if (project !== null) {
        ui.open({ kind: 'projectSettings', projectId: project.id });
      }
    },
  },
];
