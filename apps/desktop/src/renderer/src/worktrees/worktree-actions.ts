import type { CreateWorktreeRequest, Project, WorktreeDeleteOutcome, WorktreeNotice } from '@mipa/protocol';
import { type InjectionKey, inject } from 'vue';
import type { CoreConnection } from '../core/connection';
import type { Toasts } from '../ui/toasts';
import type { UiState } from '../ui/ui-state';
import { deleteToast, noticeToast } from './worktree-texts';

export interface WorktreeActions {
  openCreate(parent: Project, branch?: string): void;
  create(request: CreateWorktreeRequest): Promise<void>;
  remove(project: Project): void;
  deleteNow(project: Project, force: boolean): Promise<WorktreeDeleteOutcome>;
  report(outcome: WorktreeDeleteOutcome, project: Project): void;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const createWorktreeActions = ({
  core,
  ui,
  toasts,
}: {
  core: CoreConnection;
  ui: UiState;
  toasts: Toasts;
}): WorktreeActions => {
  const keepUpToDate = async (branch: string): Promise<void> => {
    const settings = core.workspace.value?.settings;
    if (settings === undefined) {
      return;
    }
    await core.requestQuietly('settings.update', {
      settings: { ...settings, workspaces: { ...settings.workspaces, keepMainUpToDate: true } },
    });
    toasts.show({
      kind: 'success',
      title: 'Auto-sync is on',
      description: `mipa updates ${branch} when you create a workspace.`,
      action: { label: 'Settings', run: () => ui.open({ kind: 'settings' }) },
    });
  };

  const showNotice = (notice: WorktreeNotice): void => {
    const toast = noticeToast(notice);
    toasts.show({
      kind: toast.kind,
      title: toast.title,
      description: toast.description,
      action:
        toast.offerKeepUpToDate && notice.kind === 'mainBehind'
          ? { label: 'Keep up to date', run: () => void keepUpToDate(notice.branch).catch(() => undefined) }
          : null,
    });
  };

  const deleteNow = (project: Project, force: boolean): Promise<WorktreeDeleteOutcome> =>
    core.requestQuietly('worktree.delete', { projectId: project.id, force }).then(({ outcome }) => outcome);

  const report = (outcome: WorktreeDeleteOutcome, project: Project): void => {
    const toast = deleteToast(outcome);
    if (toast === null) {
      return;
    }
    const parentId = project.worktree?.parentId;
    const forceBranch = toast.forceBranch;
    toasts.show({
      kind: toast.kind,
      title: toast.title,
      description: toast.description,
      durationMs: 10_000,
      action:
        forceBranch !== null && parentId !== undefined
          ? {
              label: 'Force Delete Branch',
              run: () =>
                void core.requestQuietly('worktree.deleteBranch', { parentId, branch: forceBranch }).catch((error) =>
                  toasts.show({
                    kind: 'error',
                    title: `Couldn't delete branch ${forceBranch}`,
                    description: messageOf(error),
                  }),
                ),
            }
          : outcome.kind === 'failed'
            ? {
                label: 'Force Delete',
                run: () =>
                  void deleteNow(project, true).then(
                    (forced) => report(forced, project),
                    () => undefined,
                  ),
              }
            : null,
    });
  };

  return {
    openCreate: (parent, branch) => ui.open({ kind: 'worktreeCreate', parentId: parent.id, branch: branch ?? null }),
    create: async (request) => {
      try {
        const { notices } = await core.requestQuietly('worktree.create', request);
        for (const notice of notices) {
          showNotice(notice);
        }
      } catch (error) {
        toasts.show({ kind: 'error', title: 'Failed to create worktree.', description: messageOf(error) });
      }
    },
    remove: (project) => {
      if (core.workspace.value?.settings.workspaces.askBeforeDeleting ?? true) {
        ui.open({ kind: 'worktreeDelete', projectId: project.id });
        return;
      }
      void deleteNow(project, false).then(
        (outcome) => report(outcome, project),
        (error: unknown) =>
          toasts.show({
            kind: 'error',
            title: `Failed to delete workspace ${project.name}`,
            description: messageOf(error),
          }),
      );
    },
    deleteNow,
    report,
  };
};

export const WorktreeActionsKey: InjectionKey<WorktreeActions> = Symbol('WorktreeActions');

export const useWorktreeActions = (): WorktreeActions => {
  const actions = inject(WorktreeActionsKey);
  if (actions === undefined) {
    throw new Error('the worktree actions are not provided');
  }
  return actions;
};
