<script setup lang="ts">
import { type Project, pendingTodos, todoOwner } from '@mipa/protocol';
import { computed, ref } from 'vue';
import { useCore } from '../core/connection';
import { type PanelView, useExplorerPanel } from '../explorer/explorer-panel';
import { chordLabel } from '../keyboard/chords';
import { useKeybindings } from '../keyboard/keybindings';
import { usePointerDrags } from '../ui/pointer-drag';
import AppIcon, { type IconName } from './AppIcon.vue';
import FileExplorer from './explorer/FileExplorer.vue';
import SourceControl from './git/SourceControl.vue';
import TodoPanel from './todos/TodoPanel.vue';

const props = defineProps<{ project: Project }>();

const core = useCore();
const pendingCount = computed(() => {
  const state = core.workspace.value;
  const owner = state === null ? null : todoOwner(state, props.project.id);
  return owner === null ? 0 : pendingTodos(owner.todos).length;
});

const panel = useExplorerPanel();
const drags = usePointerDrags();
const keybindings = useKeybindings();
const previewWidth = ref<number | null>(null);
const width = computed(() => previewWidth.value ?? panel.width.value);

const VIEWS: readonly { readonly view: PanelView; readonly title: string; readonly commandId: string }[] = [
  { view: 'explorer', title: 'Explorer', commandId: 'explorer.toggle' },
  { view: 'sourceControl', title: 'Source Control', commandId: 'sourceControl.toggle' },
  { view: 'todo', title: 'TODO', commandId: 'todo.toggle' },
];

const ICONS: Readonly<Record<PanelView, IconName>> = { explorer: 'files', sourceControl: 'gitBranch', todo: 'listChecks' };

const titleOf = (title: string, commandId: string): string => {
  const chord = keybindings.keymap.value.chordsOf(commandId)[0];
  return chord === undefined ? title : `${title} (${chordLabel(chord)})`;
};

const startResize = (event: PointerEvent): void => {
  const origin = event.clientX;
  const initial = panel.width.value;
  drags.start(event, {
    move: (moved) => {
      previewWidth.value = initial + origin - moved.clientX;
    },
    drop: (dropped) => {
      previewWidth.value = null;
      panel.setWidth(initial + origin - dropped.clientX);
    },
    cancel: () => {
      previewWidth.value = null;
    },
  });
};
</script>

<template>
  <aside class="right-panel" :style="{ width: `${width}px` }" aria-label="Side panel">
    <div class="resize-handle" aria-hidden="true" @pointerdown="startResize" />
    <div class="top-bar">
      <slot name="top" />
    </div>
    <div class="views" role="tablist" aria-label="Side panel views">
      <button
        v-for="entry in VIEWS"
        :key="entry.view"
        type="button"
        role="tab"
        class="view"
        :class="{ active: panel.view.value === entry.view }"
        :aria-selected="panel.view.value === entry.view"
        :title="titleOf(entry.title, entry.commandId)"
        :aria-label="entry.title"
        @click="panel.setView(entry.view)"
      >
        <AppIcon :name="ICONS[entry.view]" :size="16" />
        <span v-if="entry.view === 'todo' && pendingCount > 0" class="badge">{{ pendingCount }}</span>
      </button>
    </div>
    <FileExplorer v-if="panel.view.value === 'explorer'" :project="project" />
    <TodoPanel v-else-if="panel.view.value === 'todo'" :project="project" />
    <SourceControl v-else :project="project" />
  </aside>
</template>

<style scoped>
.right-panel {
  position: relative;
  display: flex;
  flex: none;
  flex-direction: column;
  box-sizing: border-box;
  min-width: 0;
  border-left: 1px solid var(--border);
  background: var(--bg-sidebar);
}

.resize-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -3px;
  z-index: 1;
  width: 6px;
  cursor: col-resize;
}

.top-bar {
  display: flex;
  flex: none;
  justify-content: flex-end;
  height: 32px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--border);
  background: var(--bg-card);
  -webkit-app-region: drag;
}

.views {
  display: flex;
  flex: none;
  gap: 4px;
  align-items: stretch;
  height: 40px;
  box-sizing: border-box;
  padding: 0 8px;
  border-bottom: 1px solid var(--border);
}

.view {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-faint);
  cursor: pointer;
}

.view:hover {
  color: var(--fg);
}

.view:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.view.active {
  color: var(--fg);
}

.view.active::after {
  content: '';
  position: absolute;
  right: 8px;
  bottom: 0;
  left: 8px;
  height: 2px;
  border-radius: 1px;
  background: var(--fg);
}
.view {
  position: relative;
}

.badge {
  position: absolute;
  top: 2px;
  right: 0;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  box-sizing: border-box;
  border-radius: 999px;
  background: #ff6a3d;
  color: #1a1a1c;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
}
</style>
