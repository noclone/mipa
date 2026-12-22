<script setup lang="ts">
import type { Project, ProjectId, Tab, TabId } from '@mipa/protocol';
import { computed, shallowRef, useTemplateRef, watch } from 'vue';
import { tabBadge } from '../conversation/attention';
import { useCore } from '../core/connection';
import { changeLetter } from '../git/change-rows';
import { commandTarget, useCommands } from '../keyboard/commands';
import type { Box } from '../layout/drop-zone';
import { lastOtherTab, withRecentTab } from '../layout/recent-tabs';
import { insertion, isSamePlace, type Slot } from '../layout/reorder';
import { useContextMenus } from '../ui/context-menus';
import { boxOf, type EdgeTarget, edgeTargetAt, NEW_TAB_ATTRIBUTE, TAB_ID_ATTRIBUTE } from '../ui/pane-drag';
import { usePointerDrags } from '../ui/pointer-drag';
import { useTabLabels } from '../ui/tab-labels';
import AppIcon from './AppIcon.vue';
import AttentionBadge from './AttentionBadge.vue';
import DropMarker from './DropMarker.vue';
import DropZone from './DropZone.vue';
import TabIcon from './TabIcon.vue';

const props = defineProps<{ project: Project }>();
const core = useCore();
const menus = useContextMenus();
const drags = usePointerDrags();
const commands = useCommands();
const labels = useTabLabels();
const tabLabels = computed(() => props.project.tabs.map((tab) => labels.of(tab, props.project)));
const attention = computed(() =>
  props.project.tabs.map((tab) => tabBadge(tab, core.conversationStatuses.value)),
);
const bar = useTemplateRef<HTMLDivElement>('bar');
const dragged = shallowRef<TabId | null>(null);
const marker = shallowRef<{ readonly index: number; readonly box: Box } | null>(null);
const joinTarget = shallowRef<EdgeTarget | null>(null);
const recentTabs = new Map<ProjectId, TabId[]>();

watch(
  () => [props.project.id, props.project.activeTabId] as const,
  ([projectId, tabId]) => {
    if (tabId !== null) {
      recentTabs.set(projectId, withRecentTab(recentTabs.get(projectId) ?? [], tabId));
    }
  },
  { immediate: true },
);

const MARKER_PX = 2;

const activate = (tabId: TabId): void => {
  if (tabId !== props.project.activeTabId) {
    void core.request('tab.activate', { tabId }).catch(() => undefined);
  }
};

const tabSlots = (): Slot<TabId>[] =>
  [...(bar.value?.querySelectorAll(`[${TAB_ID_ATTRIBUTE}]`) ?? [])].map((element) => {
    const box = boxOf(element);
    return { id: element.getAttribute(TAB_ID_ATTRIBUTE) as TabId, start: box.left, end: box.left + box.width };
  });

const showTab = (tabId: TabId): void => {
  if (props.project.tabs.some((tab) => tab.id === tabId)) {
    void core.request('tab.activate', { tabId }).catch(() => undefined);
  }
};

const startDrag = (event: PointerEvent, tabId: TabId): void => {
  let uncovered: TabId | null = null;

  const paneTarget = (x: number, y: number): EdgeTarget | null => {
    const target = edgeTargetAt(x, y);
    const source = props.project.tabs.find((tab) => tab.id === tabId);
    if (target === null || source === undefined) {
      return null;
    }
    if (!source.panesByRecency.includes(target.paneId)) {
      return target;
    }
    const other = lastOtherTab(
      props.project.tabs.map((tab) => tab.id),
      recentTabs.get(props.project.id) ?? [],
      tabId,
    );
    if (uncovered === null && other !== null) {
      uncovered = other;
      showTab(other);
    }
    return null;
  };

  const finish = (): void => {
    dragged.value = null;
    marker.value = null;
    joinTarget.value = null;
  };

  const restore = (): void => {
    if (uncovered !== null) {
      showTab(tabId);
    }
  };

  drags.start(event, {
    move: (moved) => {
      dragged.value = tabId;
      const element = bar.value;
      const hovered = document.elementFromPoint(moved.clientX, moved.clientY);
      if (element === null || hovered === null || !element.contains(hovered)) {
        marker.value = null;
        joinTarget.value = paneTarget(moved.clientX, moved.clientY);
        return;
      }
      joinTarget.value = null;
      const slots = tabSlots();
      const { index, at } = insertion(slots, tabId, moved.clientX, boxOf(element).left);
      const tab = boxOf(element.querySelector(`[${TAB_ID_ATTRIBUTE}]`) ?? element);
      marker.value = isSamePlace(slots, tabId, index)
        ? null
        : { index, box: { left: at - MARKER_PX / 2, top: tab.top, width: MARKER_PX, height: tab.height } };
    },
    drop: (released) => {
      const place = marker.value;
      const target = place === null ? paneTarget(released.clientX, released.clientY) : null;
      finish();
      if (target !== null) {
        void core
          .request('tab.join', { tabId, targetPaneId: target.paneId, side: target.side })
          .catch(restore);
        return;
      }
      restore();
      if (place !== null) {
        void core.request('tab.move', { tabId, index: place.index }).catch(() => undefined);
      }
    },
    cancel: () => {
      finish();
      restore();
    },
  });
};

const close = (tab: Tab): void => {
  const command = commands.find((candidate) => candidate.commandId === 'tab.close');
  const target = commandTarget(core.workspace.value, { project: props.project, tab });
  if (command?.available(target)) {
    void Promise.resolve(command.run(target)).catch(() => undefined);
  }
};

const keep = (tab: Tab): void => {
  if (tab.preview) {
    void core.request('tab.keep', { tabId: tab.id }).catch(() => undefined);
  }
};

const create = (): void => {
  void core.request('tab.create', { projectId: props.project.id }).catch(() => undefined);
};
</script>

<template>
  <div ref="bar" class="tab-bar" :class="{ single: project.tabs.length === 1 }" role="tablist">
    <div
      v-for="(tab, index) in project.tabs"
      :key="tab.id"
      class="tab"
      :class="{ active: tab.id === project.activeTabId, dragged: tab.id === dragged, preview: tab.preview }"
      :title="tabLabels[index]?.detail ?? undefined"
      v-bind="{ [TAB_ID_ATTRIBUTE]: tab.id }"
    >
      <button
        type="button"
        role="tab"
        class="select"
        :aria-selected="tab.id === project.activeTabId"
        @click="activate(tab.id)"
        @dblclick="keep(tab)"
        @mousedown.middle.prevent
        @auxclick.middle.prevent="close(tab)"
        @pointerdown="startDrag($event, tab.id)"
        @contextmenu="menus.openForTab($event, project, tab)"
      >
        <span class="index">{{ index + 1 }}</span>
        <TabIcon v-if="tabLabels[index]?.icon" :icon="tabLabels[index].icon" />
        <span class="name" :class="tabLabels[index]?.change ? `git-${tabLabels[index].change}` : undefined">{{
          tabLabels[index]?.text
        }}</span>
        <span v-if="tabLabels[index]?.change" class="change" :class="`git-${tabLabels[index].change}`">{{
          changeLetter(tabLabels[index].change)
        }}</span>
        <AttentionBadge :reason="attention[index] ?? null" :size="6" />
      </button>
      <button
        type="button"
        class="close"
        title="Close the tab"
        aria-label="Close the tab"
        @click="close(tab)"
      >
        <AppIcon name="cross" :size="12" />
      </button>
    </div>
    <button
      type="button"
      class="icon-button new"
      title="New tab"
      aria-label="New tab"
      v-bind="{ [NEW_TAB_ATTRIBUTE]: '' }"
      @click="create"
    >
      <AppIcon name="plus" :size="14" />
    </button>
    <DropMarker v-if="marker !== null" :box="marker.box" />
    <DropZone v-if="joinTarget !== null" :box="joinTarget.zone" />
  </div>
</template>

<style scoped>
.tab-bar {
  display: flex;
  flex: 0 1 auto;
  align-items: stretch;
  min-width: 0;
}

.tab {
  position: relative;
  display: flex;
  align-items: stretch;
  max-width: 260px;
  border-right: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 12px;
  -webkit-app-region: no-drag;
}

.select {
  display: flex;
  flex: 1;
  gap: 7px;
  align-items: center;
  min-width: 0;
  padding: 0 4px 0 12px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: inherit;
  cursor: pointer;
}

.select:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.close {
  display: flex;
  align-self: center;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-right: 6px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg-faint);
  visibility: hidden;
  cursor: pointer;
}

.close:hover {
  background: rgb(255 255 255 / 10%);
  color: var(--fg);
}

.tab .close:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
  visibility: visible;
}

.tab.active .close,
.tab:hover .close {
  visibility: visible;
}

.tab:hover {
  color: var(--fg);
}

.tab.dragged {
  opacity: 0.5;
}

.tab.active {
  background: color-mix(in srgb, var(--fg) 11%, var(--bg-card));
  color: var(--fg);
}

.tab.active::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  background: var(--fg);
}

.single .tab.active::after {
  display: none;
}

.index {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--fg-dim);
}

.tab.active .index {
  color: var(--fg-faint);
}

.name {
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab.preview .name {
  font-style: italic;
}

.change {
  font-size: 11px;
  font-weight: 700;
}

.new {
  align-self: center;
  -webkit-app-region: no-drag;
  margin-left: 4px;
  color: var(--fg-faint);
}
</style>
