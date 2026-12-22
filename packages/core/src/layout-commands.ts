import { activePaneId, layoutPanes, PaneId, type PaneNode, SplitId, type Tab } from '@mipa/protocol';
import type { Handlers } from './command-types';
import { CommandError } from './errors';
import {
  containsSplit,
  findNeighbor,
  insertLayout,
  insertPane,
  LayoutError,
  removePane,
  resizePane,
  setSplitWeights,
  splitPane,
  swapPanes,
} from './layout';
import {
  activationEvents,
  closePaneEvents,
  focusFirst,
  focusPaneEvents,
  launcherPane,
  locatePane,
  locateSplit,
  locateTab,
  newTab,
  requireProject,
  tabUpdated,
} from './tabs';

export const DEFAULT_RESIZE_AMOUNT = 0.05;

type LayoutMethod =
  | 'tab.create'
  | 'tab.close'
  | 'tab.rename'
  | 'tab.move'
  | 'tab.join'
  | 'tab.activate'
  | 'pane.split'
  | 'pane.close'
  | 'pane.focus'
  | 'pane.focusNeighbor'
  | 'pane.swap'
  | 'pane.resize'
  | 'pane.toggleZoom'
  | 'pane.sendToTab'
  | 'pane.move'
  | 'split.setWeights';

const laidOutPane = (tab: Tab, paneId: PaneId): PaneNode => {
  const pane = layoutPanes(tab.root).find((candidate) => candidate.id === paneId);
  if (pane === undefined) {
    throw new CommandError('internal', `pane ${paneId} is listed but not laid out`);
  }
  return pane;
};

export const layoutHandlers: Handlers<LayoutMethod> = {
  'tab.create': async (context, { projectId, name }) => {
    const project = requireProject(context.state, projectId);
    const tab = newTab(context, name ?? null);
    return {
      result: { tabId: tab.id, paneId: activePaneId(tab) },
      events: [
        { type: 'tab.created', projectId, tab, index: project.tabs.length },
        { type: 'tab.activated', projectId, tabId: tab.id },
        ...(context.state.activeProjectId === projectId ? [] : [{ type: 'project.activated', projectId } as const]),
      ],
    };
  },

  'tab.close': async ({ state }, { tabId }) => {
    const { project } = locateTab(state, tabId);
    return { result: {}, events: [{ type: 'tab.closed', projectId: project.id, tabId }] };
  },

  'tab.rename': async ({ state }, { tabId, name }) => ({
    result: {},
    events: [tabUpdated(locateTab(state, tabId), { name })],
  }),

  'tab.move': async ({ state }, { tabId, index }) => {
    const { project } = locateTab(state, tabId);
    if (index >= project.tabs.length) {
      throw new CommandError(
        'invalid_params',
        `index ${index} is out of range, the maximum is ${project.tabs.length - 1}`,
      );
    }
    return { result: {}, events: [{ type: 'tab.moved', projectId: project.id, tabId, index }] };
  },

  'tab.join': async (context, { tabId, targetPaneId, side }) => {
    const { state } = context;
    const source = locateTab(state, tabId);
    const target = locatePane(state, targetPaneId);
    if (target.tab.id === tabId) {
      throw new CommandError('invalid_params', `pane ${targetPaneId} is already in tab ${tabId}`);
    }
    if (target.project.id !== source.project.id) {
      throw new CommandError('invalid_params', 'a tab can only join a tab of its own project');
    }
    const splitId = SplitId.parse(context.newId());
    return {
      result: {},
      events: [
        { type: 'tab.closed', projectId: source.project.id, tabId },
        tabUpdated(target, {
          root: insertLayout(target.tab.root, targetPaneId, side, source.tab.root, splitId),
          panesByRecency: [...source.tab.panesByRecency, ...target.tab.panesByRecency],
          zoomedPaneId: null,
        }),
        ...activationEvents(state, target),
      ],
    };
  },

  'tab.activate': async ({ state }, { tabId }) => ({
    result: {},
    events: activationEvents(state, locateTab(state, tabId)),
  }),

  'pane.split': async (context, { paneId, direction }) => {
    const location = locatePane(context.state, paneId);
    const newPaneId = PaneId.parse(context.newId());
    const root = splitPane(
      location.tab.root,
      paneId,
      direction,
      launcherPane(newPaneId),
      SplitId.parse(context.newId()),
    );
    return {
      result: { paneId: newPaneId },
      events: [
        tabUpdated(location, {
          root,
          panesByRecency: focusFirst(location.tab.panesByRecency, newPaneId),
          zoomedPaneId: null,
        }),
      ],
    };
  },

  'pane.close': async ({ state }, { paneId }) => ({
    result: {},
    events: closePaneEvents(locatePane(state, paneId), paneId),
  }),

  'pane.focus': async ({ state }, { paneId }) => ({
    result: {},
    events: focusPaneEvents(state, locatePane(state, paneId), paneId),
  }),

  'pane.focusNeighbor': async ({ state }, { paneId, direction }) => {
    const location = locatePane(state, paneId);
    const { tab } = location;
    const neighbor = findNeighbor(tab.root, paneId, direction, tab.panesByRecency);
    if (neighbor === null) {
      return { result: { paneId: null }, events: [] };
    }
    return {
      result: { paneId: neighbor },
      events: [tabUpdated(location, { panesByRecency: focusFirst(tab.panesByRecency, neighbor), zoomedPaneId: null })],
    };
  },

  'pane.swap': async ({ state }, { paneId, direction }) => {
    const location = locatePane(state, paneId);
    const { tab } = location;
    const neighbor = findNeighbor(tab.root, paneId, direction, tab.panesByRecency);
    if (neighbor === null) {
      return { result: {}, events: [] };
    }
    return {
      result: {},
      events: [tabUpdated(location, { root: swapPanes(tab.root, paneId, neighbor), zoomedPaneId: null })],
    };
  },

  'pane.resize': async ({ state }, { paneId, direction, amount }) => {
    const location = locatePane(state, paneId);
    const root = resizePane(location.tab.root, paneId, direction, amount ?? DEFAULT_RESIZE_AMOUNT);
    if (root === location.tab.root) {
      return { result: {}, events: [] };
    }
    return { result: {}, events: [tabUpdated(location, { root, zoomedPaneId: null })] };
  },

  'pane.toggleZoom': async ({ state }, { paneId }) => {
    const location = locatePane(state, paneId);
    const { tab } = location;
    return {
      result: {},
      events: [
        tabUpdated(location, {
          panesByRecency: focusFirst(tab.panesByRecency, paneId),
          zoomedPaneId: tab.zoomedPaneId === paneId ? null : paneId,
        }),
      ],
    };
  },

  'pane.sendToTab': async (context, { paneId, tabId }) => {
    const { state } = context;
    const source = locatePane(state, paneId);
    const pane = laidOutPane(source.tab, paneId);
    const sourceEvents = closePaneEvents(source, paneId);
    const sourceClosed = sourceEvents.some((event) => event.type === 'tab.closed');
    const projectId = source.project.id;

    if (tabId === null) {
      const remainingTabs = source.project.tabs.length - (sourceClosed ? 1 : 0);
      const tab = newTab(context, null, pane);
      return {
        result: { tabId: tab.id },
        events: [
          ...sourceEvents,
          { type: 'tab.created', projectId, tab, index: remainingTabs },
          { type: 'tab.activated', projectId, tabId: tab.id },
        ],
      };
    }

    if (tabId === source.tab.id) {
      throw new CommandError('invalid_params', `pane ${paneId} is already in tab ${tabId}`);
    }
    const target = locateTab(state, tabId);
    if (target.project.id !== projectId) {
      throw new CommandError('invalid_params', 'a pane can only move to a tab of its own project');
    }
    const root = splitPane(target.tab.root, activePaneId(target.tab), 'row', pane, SplitId.parse(context.newId()));
    return {
      result: { tabId },
      events: [
        ...sourceEvents,
        tabUpdated(target, {
          root,
          panesByRecency: focusFirst(target.tab.panesByRecency, paneId),
          zoomedPaneId: null,
        }),
        { type: 'tab.activated', projectId, tabId },
      ],
    };
  },

  'pane.move': async (context, { paneId, targetPaneId, side }) => {
    const { state } = context;
    if (paneId === targetPaneId) {
      return { result: {}, events: [] };
    }
    const source = locatePane(state, paneId);
    const target = locatePane(state, targetPaneId);
    if (target.project.id !== source.project.id) {
      throw new CommandError('invalid_params', 'a pane can only move within its own project');
    }
    const pane = laidOutPane(source.tab, paneId);
    const activation = activationEvents(state, target);
    const sameTab = source.tab.id === target.tab.id;

    if (side === 'center') {
      if (!sameTab) {
        throw new CommandError('invalid_params', 'only panes of the same tab can swap places');
      }
      return {
        result: {},
        events: [
          tabUpdated(source, {
            root: swapPanes(source.tab.root, paneId, targetPaneId),
            panesByRecency: focusFirst(source.tab.panesByRecency, paneId),
            zoomedPaneId: null,
          }),
          ...activation,
        ],
      };
    }

    const splitId = SplitId.parse(context.newId());
    if (sameTab) {
      const remaining = removePane(source.tab.root, paneId);
      if (remaining === null) {
        throw new CommandError('internal', `pane ${targetPaneId} vanished from tab ${source.tab.id}`);
      }
      return {
        result: {},
        events: [
          tabUpdated(source, {
            root: insertPane(remaining, targetPaneId, side, pane, splitId),
            panesByRecency: focusFirst(source.tab.panesByRecency, paneId),
            zoomedPaneId: null,
          }),
          ...activation,
        ],
      };
    }
    return {
      result: {},
      events: [
        ...closePaneEvents(source, paneId),
        tabUpdated(target, {
          root: insertPane(target.tab.root, targetPaneId, side, pane, splitId),
          panesByRecency: focusFirst(target.tab.panesByRecency, paneId),
          zoomedPaneId: null,
        }),
        ...activation,
      ],
    };
  },

  'split.setWeights': async ({ state }, { splitId, weights }) => {
    const location = locateSplit(state, splitId, (tab) => containsSplit(tab.root, splitId));
    try {
      return {
        result: {},
        events: [tabUpdated(location, { root: setSplitWeights(location.tab.root, splitId, weights) })],
      };
    } catch (error) {
      if (error instanceof LayoutError) {
        throw new CommandError('invalid_params', error.message);
      }
      throw error;
    }
  },
};
