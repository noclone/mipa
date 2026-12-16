<script setup lang="ts">
import type { Project, RelativePath } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { EXPLORER_ELEMENT_CLASS, useExplorerPanel } from '../../explorer/explorer-panel';
import { useFileActions } from '../../explorer/file-actions';
import { useFileExplorer } from '../../explorer/file-explorer';
import { useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';
import ExplorerTree from './ExplorerTree.vue';

const props = defineProps<{ project: Project }>();

const explorer = useFileExplorer();
const panel = useExplorerPanel();
const actions = useFileActions();
const ui = useUi();
const core = useCore();
const tree = useTemplateRef<InstanceType<typeof ExplorerTree>>('tree');

let release: (() => void) | null = null;
watch(
  () => props.project.id,
  (projectId) => {
    const previous = release;
    release = explorer.attach(projectId);
    previous?.();
  },
  { immediate: true },
);
onBeforeUnmount(() => release?.());

const view = computed(() => explorer.view(props.project.id, { kind: 'panel' }));
const canCollapse = computed(() => view.value.search.value === null && view.value.files.expanded.value.size > 0);

const open = (path: RelativePath): void => {
  void actions.edit(props.project, path);
};

const openTab = (): void => {
  void core.request('explorer.open', { projectId: props.project.id }).catch(() => undefined);
};

watch(
  panel.pendingFocus,
  async (pending) => {
    if (pending !== 'tree' && pending !== 'filter') {
      return;
    }
    panel.focusHandled();
    await nextTick();
    if (pending === 'filter') {
      tree.value?.focusFilter();
    } else {
      tree.value?.focusTree();
    }
  },
  { immediate: true },
);
</script>

<template>
  <section :class="EXPLORER_ELEMENT_CLASS" aria-label="File explorer">
    <header class="header">
      <span class="title" :title="project.rootPath">{{ project.name }}</span>
      <button
        type="button"
        class="icon-button"
        title="Open in a tab"
        aria-label="Open the file explorer in a tab"
        @click="openTab"
      >
        <AppIcon name="openInTab" :size="14" />
      </button>
      <button
        type="button"
        class="icon-button"
        title="Collapse all folders"
        aria-label="Collapse all folders"
        :disabled="!canCollapse"
        @click="view.files.collapseAll()"
      >
        <AppIcon name="collapseAll" :size="14" />
      </button>
      <button type="button" class="icon-button" title="Refresh" aria-label="Refresh" @click="view.files.refresh()">
        <AppIcon name="refresh" :size="14" />
      </button>
    </header>
    <ExplorerTree
      ref="tree"
      :project="project"
      :view="view"
      :open-on-click="true"
      @open="open"
      @escape="ui.requestPaneFocus()"
    />
    <div v-if="actions.notice.value !== null" class="notice" role="alert">
      <span>{{ actions.notice.value }}</span>
      <button
        type="button"
        class="icon-button"
        title="Dismiss"
        aria-label="Dismiss"
        @click="actions.dismissNotice()"
      >
        <AppIcon name="cross" :size="12" />
      </button>
    </div>
  </section>
</template>

<style scoped>
.file-explorer {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.header {
  display: flex;
  gap: 2px;
  align-items: center;
  height: 36px;
  padding: 0 6px 0 12px;
}

.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--fg);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.icon-button:disabled {
  color: var(--fg-dim);
  background: transparent;
  cursor: default;
}

.notice {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0 8px 8px;
  padding: 6px 4px 6px 10px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
  background: var(--danger-bg);
  color: var(--danger-fg);
  font-size: 12px;
}

.notice span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
