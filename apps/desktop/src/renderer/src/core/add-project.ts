import type { CoreConnection } from './connection';

const parentDirectory = (rootPath: string): string => {
  const index = rootPath.lastIndexOf('/');
  return index <= 0 ? '/' : rootPath.slice(0, index);
};

export const commonProjectsParent = (
  projects: readonly { readonly rootPath: string; readonly worktree: object | null }[],
): string | null => {
  const counts = new Map<string, number>();
  let best: string | null = null;
  for (const project of projects) {
    if (project.worktree !== null) {
      continue;
    }
    const parent = parentDirectory(project.rootPath);
    const count = (counts.get(parent) ?? 0) + 1;
    counts.set(parent, count);
    if (best === null || count >= (counts.get(best) ?? 0)) {
      best = parent;
    }
  }
  return best;
};

export const addProjectFromPicker = async (core: CoreConnection): Promise<void> => {
  const rootPath = await window.mipa.pickDirectory(commonProjectsParent(core.workspace.value?.projects ?? []));
  if (rootPath !== null) {
    await core.request('project.add', { rootPath }).catch(() => undefined);
  }
};
