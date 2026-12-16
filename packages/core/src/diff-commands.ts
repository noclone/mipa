import {
  type DiffTarget,
  layoutPanes,
  PaneId,
  type PaneNode,
  type Project,
  type Tab,
  type WorkspaceEvent,
} from '@mipa/protocol';
import type { Handlers } from './command-types';
import { CommandError } from './errors';
import { activationEvents, locateTab, newTab, requireProject, type TabLocation, tabUpdated } from './tabs';

const sameTarget = (left: DiffTarget, right: DiffTarget): boolean => {
  switch (left.kind) {
    case 'file':
      return right.kind === 'file' && right.section === left.section && right.path === left.path;
    case 'section':
      return right.kind === 'section' && right.section === left.section;
    case 'commitFile':
      return right.kind === 'commitFile' && right.commit === left.commit && right.path === left.path;
    case 'commit':
      return right.kind === 'commit' && right.commit === left.commit;
    case 'branchFile':
      return (
        right.kind === 'branchFile' &&
        right.baseRef === left.baseRef &&
        right.mergeBase === left.mergeBase &&
        right.head === left.head &&
        right.path === left.path
      );
    case 'branch':
      return (
        right.kind === 'branch' &&
        right.baseRef === left.baseRef &&
        right.mergeBase === left.mergeBase &&
        right.head === left.head
      );
    case 'submoduleFile':
      return right.kind === 'submoduleFile' && right.submodule === left.submodule && right.path === left.path;
    case 'submodule':
      return right.kind === 'submodule' && right.submodule === left.submodule;
  }
};

const singleDiffPane = (tab: Tab): PaneNode | null =>
  tab.root.kind === 'pane' && tab.root.content.kind === 'diff' ? tab.root : null;

const tabShowing = (project: Project, target: DiffTarget): Tab | undefined =>
  project.tabs.find((tab) =>
    layoutPanes(tab.root).some((pane) => pane.content.kind === 'diff' && sameTarget(pane.content.target, target)),
  );

const tabWithGraph = (project: Project): Tab | undefined =>
  project.tabs.find((tab) => layoutPanes(tab.root).some((pane) => pane.content.kind === 'graph'));

const tabWithExplorer = (project: Project): Tab | undefined =>
  project.tabs.find((tab) => layoutPanes(tab.root).some((pane) => pane.content.kind === 'explorer'));

const tabMerging = (project: Project, path: string): Tab | undefined =>
  project.tabs.find((tab) =>
    layoutPanes(tab.root).some((pane) => pane.content.kind === 'merge' && pane.content.path === path),
  );

export const diffHandlers: Handlers<'diff.open' | 'tab.keep' | 'graph.open' | 'merge.open' | 'explorer.open'> = {
  'explorer.open': async (context, { projectId }) => {
    const { state } = context;
    const project = requireProject(state, projectId);
    const shown = tabWithExplorer(project);
    if (shown !== undefined) {
      return { result: { tabId: shown.id }, events: activationEvents(state, { project, tab: shown }) };
    }
    const pane: PaneNode = { kind: 'pane', id: PaneId.parse(context.newId()), content: { kind: 'explorer' } };
    const tab = newTab(context, null, pane);
    return {
      result: { tabId: tab.id },
      events: [
        { type: 'tab.created', projectId, tab, index: project.tabs.length },
        { type: 'tab.activated', projectId, tabId: tab.id },
        ...(state.activeProjectId === projectId ? [] : [{ type: 'project.activated', projectId } as const]),
      ],
    };
  },

  'merge.open': async (context, { projectId, path }) => {
    const { state } = context;
    const project = requireProject(state, projectId);
    const shown = tabMerging(project, path);
    if (shown !== undefined) {
      return { result: { tabId: shown.id }, events: activationEvents(state, { project, tab: shown }) };
    }
    const pane: PaneNode = { kind: 'pane', id: PaneId.parse(context.newId()), content: { kind: 'merge', path } };
    const tab = newTab(context, null, pane);
    return {
      result: { tabId: tab.id },
      events: [
        { type: 'tab.created', projectId, tab, index: project.tabs.length },
        { type: 'tab.activated', projectId, tabId: tab.id },
        ...(state.activeProjectId === projectId ? [] : [{ type: 'project.activated', projectId } as const]),
      ],
    };
  },

  'graph.open': async (context, { projectId }) => {
    const { state } = context;
    const project = requireProject(state, projectId);
    const shown = tabWithGraph(project);
    if (shown !== undefined) {
      return { result: { tabId: shown.id }, events: activationEvents(state, { project, tab: shown }) };
    }
    const pane: PaneNode = { kind: 'pane', id: PaneId.parse(context.newId()), content: { kind: 'graph' } };
    const tab = newTab(context, null, pane);
    return {
      result: { tabId: tab.id },
      events: [
        { type: 'tab.created', projectId, tab, index: project.tabs.length },
        { type: 'tab.activated', projectId, tabId: tab.id },
        ...(state.activeProjectId === projectId ? [] : [{ type: 'project.activated', projectId } as const]),
      ],
    };
  },

  'diff.open': async (context, { projectId, target, keep }) => {
    const { state } = context;
    const project = requireProject(state, projectId);
    const pinned = keep === true;
    const shown = tabShowing(project, target);
    if (shown !== undefined) {
      const location: TabLocation = { project, tab: shown };
      const events: WorkspaceEvent[] = pinned && shown.preview ? [tabUpdated(location, { preview: false })] : [];
      return { result: { tabId: shown.id }, events: [...events, ...activationEvents(state, location)] };
    }
    const preview = pinned ? undefined : project.tabs.find((tab) => tab.preview && singleDiffPane(tab) !== null);
    const previewPane = preview === undefined ? null : singleDiffPane(preview);
    if (preview !== undefined && previewPane !== null) {
      const location: TabLocation = { project, tab: preview };
      return {
        result: { tabId: preview.id },
        events: [
          tabUpdated(location, { root: { ...previewPane, content: { kind: 'diff', target } }, preview: true }),
          ...activationEvents(state, location),
        ],
      };
    }
    const pane: PaneNode = { kind: 'pane', id: PaneId.parse(context.newId()), content: { kind: 'diff', target } };
    const tab: Tab = { ...newTab(context, null, pane), preview: !pinned };
    return {
      result: { tabId: tab.id },
      events: [
        { type: 'tab.created', projectId, tab, index: project.tabs.length },
        { type: 'tab.activated', projectId, tabId: tab.id },
        ...(state.activeProjectId === projectId ? [] : [{ type: 'project.activated', projectId } as const]),
      ],
    };
  },

  'tab.keep': async ({ state }, { tabId }) => {
    const location = locateTab(state, tabId);
    if (!location.tab.preview) {
      return { result: {}, events: [] };
    }
    if (singleDiffPane(location.tab) === null) {
      throw new CommandError('internal', `tab ${tabId} is a preview without a diff`);
    }
    return { result: {}, events: [tabUpdated(location, { preview: false })] };
  },
};
