import type { Project, Tab } from '@mipa/protocol';
import { type InjectionKey, inject, ref } from 'vue';
import type { CoreConnection } from '../core/connection';
import type { GitStore } from '../git/git-store';
import { type TabLabel, tabLabel } from './tab-label';

export interface TabLabels {
  of(tab: Tab, project: Project): TabLabel;
}

const statusOf = (git: GitStore, project: Project) => {
  const followed = git.current.value;
  if (followed === null || followed.projectId !== project.id) {
    return null;
  }
  const load = followed.load.value;
  return load.kind === 'ready' ? load.status : null;
};

export const createTabLabels = (
  core: CoreConnection,
  git: GitStore,
  homeDirectory: () => Promise<string>,
): TabLabels => {
  const home = ref<string | null>(null);
  void homeDirectory().then(
    (directory) => {
      home.value = directory;
    },
    () => undefined,
  );
  return {
    of: (tab, project) =>
      tabLabel(tab, project, {
        statuses: core.terminalStatuses.value,
        conversations: core.workspace.value?.conversations ?? [],
        homeDirectory: home.value,
        gitStatus: statusOf(git, project),
      }),
  };
};

export const TabLabelsKey: InjectionKey<TabLabels> = Symbol('TabLabels');

export const useTabLabels = (): TabLabels => {
  const labels = inject(TabLabelsKey);
  if (labels === undefined) {
    throw new Error('the tab labels are not provided');
  }
  return labels;
};
