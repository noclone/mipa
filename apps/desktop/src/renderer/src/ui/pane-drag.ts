import type { FocusDirection, PaneDropSide, PaneId, TabId, WorkspaceState } from '@mipa/protocol';
import { type InjectionKey, inject, type ShallowRef, shallowRef } from 'vue';
import type { CoreConnection } from '../core/connection';
import { type Box, dropSide, dropZone, edgeSide } from '../layout/drop-zone';
import type { PointerDrags } from './pointer-drag';

export type DropTarget =
  | { readonly kind: 'pane'; readonly paneId: PaneId; readonly side: PaneDropSide; readonly zone: Box }
  | { readonly kind: 'tab'; readonly tabId: TabId; readonly zone: Box }
  | { readonly kind: 'newTab'; readonly zone: Box };

export interface PaneDragState {
  readonly paneId: PaneId;
  readonly target: DropTarget | null;
}

export interface PaneDrag {
  readonly state: Readonly<ShallowRef<PaneDragState | null>>;
  start(event: PointerEvent, paneId: PaneId): void;
}

export const PANE_ID_ATTRIBUTE = 'data-pane-id';
export const TAB_ID_ATTRIBUTE = 'data-tab-id';
export const NEW_TAB_ATTRIBUTE = 'data-new-tab';

export const boxOf = (element: Element): Box => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
};

export interface EdgeTarget {
  readonly paneId: PaneId;
  readonly side: FocusDirection;
  readonly zone: Box;
}

export const edgeTargetAt = (x: number, y: number): EdgeTarget | null => {
  const pane = document.elementFromPoint(x, y)?.closest(`[${PANE_ID_ATTRIBUTE}]`);
  if (!pane) {
    return null;
  }
  const box = boxOf(pane);
  const side = edgeSide(box, x, y);
  return { paneId: pane.getAttribute(PANE_ID_ATTRIBUTE) as PaneId, side, zone: dropZone(box, side) };
};

const tabOfPane = (state: WorkspaceState | null, paneId: PaneId): TabId | null => {
  for (const project of state?.projects ?? []) {
    const tab = project.tabs.find((candidate) => candidate.panesByRecency.includes(paneId));
    if (tab !== undefined) {
      return tab.id;
    }
  }
  return null;
};

const targetAt = (x: number, y: number, paneId: PaneId, tabId: TabId): DropTarget | null => {
  const element = document.elementFromPoint(x, y);
  const newTab = element?.closest(`[${NEW_TAB_ATTRIBUTE}]`);
  if (newTab) {
    return { kind: 'newTab', zone: boxOf(newTab) };
  }
  const tab = element?.closest(`[${TAB_ID_ATTRIBUTE}]`);
  if (tab) {
    const id = tab.getAttribute(TAB_ID_ATTRIBUTE) as TabId;
    return id === tabId ? null : { kind: 'tab', tabId: id, zone: boxOf(tab) };
  }
  const pane = element?.closest(`[${PANE_ID_ATTRIBUTE}]`);
  if (!pane) {
    return null;
  }
  const id = pane.getAttribute(PANE_ID_ATTRIBUTE) as PaneId;
  if (id === paneId) {
    return null;
  }
  const box = boxOf(pane);
  const side = dropSide(box, x, y);
  return { kind: 'pane', paneId: id, side, zone: dropZone(box, side) };
};

const dropRequest = (core: CoreConnection, paneId: PaneId, target: DropTarget): Promise<unknown> => {
  switch (target.kind) {
    case 'pane':
      return core.request('pane.move', { paneId, targetPaneId: target.paneId, side: target.side });
    case 'tab':
      return core.request('pane.sendToTab', { paneId, tabId: target.tabId });
    case 'newTab':
      return core.request('pane.sendToTab', { paneId, tabId: null });
  }
};

export const createPaneDrag = (core: CoreConnection, drags: PointerDrags): PaneDrag => {
  const state = shallowRef<PaneDragState | null>(null);

  const start = (event: PointerEvent, paneId: PaneId): void => {
    const tabId = tabOfPane(core.workspace.value, paneId);
    if (tabId === null) {
      return;
    }
    drags.start(event, {
      move: (moved) => {
        state.value = { paneId, target: targetAt(moved.clientX, moved.clientY, paneId, tabId) };
      },
      drop: () => {
        const target = state.value?.target ?? null;
        state.value = null;
        if (target !== null) {
          void dropRequest(core, paneId, target).catch(() => undefined);
        }
      },
      cancel: () => {
        state.value = null;
      },
    });
  };

  return { state, start };
};

export const PaneDragKey: InjectionKey<PaneDrag> = Symbol('PaneDrag');

export const usePaneDrag = (): PaneDrag => {
  const drag = inject(PaneDragKey);
  if (drag === undefined) {
    throw new Error('the pane drag is not provided');
  }
  return drag;
};
