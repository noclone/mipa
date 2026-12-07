import {
  PaneId,
  type PaneNode,
  type Project,
  type ProjectId,
  type SplitId,
  type Tab,
  TabId,
  type WorkspaceEvent,
  type WorkspaceState,
} from '@mipa/protocol';
import type { CommandContext } from './command-types';
import { CommandError } from './errors';
import { removePane } from './layout';

export interface TabLocation {
  readonly project: Project;
  readonly tab: Tab;
}

export const requireProject = (state: WorkspaceState, projectId: ProjectId): Project => {
  const project = state.projects.find((candidate) => candidate.id === projectId);
  if (project === undefined) {
    throw new CommandError('not_found', `project ${projectId} does not exist`);
  }
  return project;
};

const findTab = (state: WorkspaceState, matches: (tab: Tab) => boolean): TabLocation | null => {
  for (const project of state.projects) {
    const tab = project.tabs.find(matches);
    if (tab !== undefined) {
      return { project, tab };
    }
  }
  return null;
};

export const locateTab = (state: WorkspaceState, tabId: TabId): TabLocation => {
  const location = findTab(state, (tab) => tab.id === tabId);
  if (location === null) {
    throw new CommandError('not_found', `tab ${tabId} does not exist`);
  }
  return location;
};

export const locatePane = (state: WorkspaceState, paneId: PaneId): TabLocation => {
  const location = findTab(state, (tab) => tab.panesByRecency.includes(paneId));
  if (location === null) {
    throw new CommandError('not_found', `pane ${paneId} does not exist`);
  }
  return location;
};

export const locateSplit = (
  state: WorkspaceState,
  splitId: SplitId,
  containsSplit: (tab: Tab) => boolean,
): TabLocation => {
  const location = findTab(state, containsSplit);
  if (location === null) {
    throw new CommandError('not_found', `split ${splitId} does not exist`);
  }
  return location;
};

export const launcherPane = (id: PaneId): PaneNode => ({ kind: 'pane', id, content: { kind: 'launcher' } });

export const newTab = (context: Pick<CommandContext, 'newId'>, name: string | null, root?: PaneNode): Tab => {
  const pane = root ?? launcherPane(PaneId.parse(context.newId()));
  return {
    id: TabId.parse(context.newId()),
    name,
    root: pane,
    panesByRecency: [pane.id],
    zoomedPaneId: null,
    preview: false,
  };
};

export const missingTabEvents = (state: WorkspaceState, context: Pick<CommandContext, 'newId'>): WorkspaceEvent[] =>
  state.projects
    .filter((project) => project.tabs.length === 0)
    .flatMap((project): WorkspaceEvent[] => {
      const tab = newTab(context, null);
      return [
        { type: 'tab.created', projectId: project.id, tab, index: 0 },
        { type: 'tab.activated', projectId: project.id, tabId: tab.id },
      ];
    });

export const focusFirst = (panesByRecency: readonly PaneId[], paneId: PaneId): PaneId[] => [
  paneId,
  ...panesByRecency.filter((id) => id !== paneId),
];

const keepsPreview = (changes: Partial<Omit<Tab, 'id'>>): boolean =>
  changes.root === undefined && changes.name === undefined;

export const tabUpdated = (location: TabLocation, changes: Partial<Omit<Tab, 'id'>>): WorkspaceEvent => ({
  type: 'tab.updated',
  projectId: location.project.id,
  tab: { ...location.tab, ...(keepsPreview(changes) ? {} : { preview: false }), ...changes },
});

export const activationEvents = (state: WorkspaceState, location: TabLocation): WorkspaceEvent[] => {
  const events: WorkspaceEvent[] = [];
  if (location.project.activeTabId !== location.tab.id) {
    events.push({ type: 'tab.activated', projectId: location.project.id, tabId: location.tab.id });
  }
  if (state.activeProjectId !== location.project.id) {
    events.push({ type: 'project.activated', projectId: location.project.id });
  }
  return events;
};

export const focusPaneEvents = (state: WorkspaceState, location: TabLocation, paneId: PaneId): WorkspaceEvent[] => [
  tabUpdated(location, {
    panesByRecency: focusFirst(location.tab.panesByRecency, paneId),
    zoomedPaneId: location.tab.zoomedPaneId === paneId ? paneId : null,
  }),
  ...activationEvents(state, location),
];

export const closePaneEvents = (location: TabLocation, paneId: PaneId): WorkspaceEvent[] => {
  const root = removePane(location.tab.root, paneId);
  if (root === null) {
    return [{ type: 'tab.closed', projectId: location.project.id, tabId: location.tab.id }];
  }
  return [
    tabUpdated(location, {
      root,
      panesByRecency: location.tab.panesByRecency.filter((id) => id !== paneId),
      zoomedPaneId: null,
    }),
  ];
};
