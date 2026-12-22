<script setup lang="ts">
import type { PaneId, RelativePath } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { paneLocation } from '../../core/selectors';
import { createTreeVisibility, localTreeVisibilityStorage } from '../../explorer/explorer-tab-tree';
import { localWidthStorage, readTreeWidth, writeTreeWidth } from '../../explorer/explorer-tab-width';
import { entryKind } from '../../explorer/explorer-tree';
import { useFileExplorer } from '../../explorer/file-explorer';
import { usePointerDrags } from '../../ui/pointer-drag';
import AppIcon from '../AppIcon.vue';
import ExplorerTree from './ExplorerTree.vue';
import FilePreview from './FilePreview.vue';

const props = defineProps<{ paneId: PaneId; active: boolean }>();

const PREVIEW_DELAY_MS = 80;

const core = useCore();
const explorer = useFileExplorer();
const drags = usePointerDrags();
const root = useTemplateRef<HTMLElement>('root');
const tree = useTemplateRef<InstanceType<typeof ExplorerTree>>('tree');
const preview = useTemplateRef<InstanceType<typeof FilePreview>>('preview');

const project = computed(() => {
  const state = core.workspace.value;
  return state === null ? null : (paneLocation(state, props.paneId)?.project ?? null);
});

let release: (() => void) | null = null;
watch(
  () => project.value?.id ?? null,
  (projectId) => {
    const previous = release;
    release = projectId === null ? null : explorer.attach(projectId);
    previous?.();
  },
  { immediate: true },
);
onBeforeUnmount(() => release?.());

const view = computed(() =>
  project.value === null ? null : explorer.view(project.value.id, { kind: 'pane', paneId: props.paneId }),
);

const kindOf = (path: RelativePath): 'file' | 'directory' | null => {
  const shown = view.value;
  return shown === null
    ? null
    : entryKind(shown.files.listings.value, shown.search.value?.matches ?? null, path);
};

const shownFile = ref<RelativePath | null>(null);
let previewTimer: ReturnType<typeof setTimeout> | null = null;

const showSelection = (path: RelativePath | null): void => {
  if (path !== null && kindOf(path) === 'file') {
    shownFile.value = path;
  }
};

watch(
  () => view.value?.selected.value ?? null,
  (path) => {
    if (previewTimer !== null) {
      clearTimeout(previewTimer);
    }
    previewTimer = setTimeout(() => {
      previewTimer = null;
      showSelection(path);
    }, PREVIEW_DELAY_MS);
  },
);
showSelection(view.value?.selected.value ?? null);

const visibility = createTreeVisibility(localTreeVisibilityStorage, shownFile.value !== null);
const treeShown = visibility.shown;
const toggleTitle = computed(() => (treeShown.value ? 'Hide the file tree' : 'Show the file tree'));

const toggleTree = async (): Promise<void> => {
  visibility.toggle();
  await nextTick();
  if (treeShown.value) {
    tree.value?.focusTree();
  } else {
    preview.value?.focus();
  }
};

onBeforeUnmount(() => {
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
  }
});

const openFile = async (path: RelativePath): Promise<void> => {
  shownFile.value = path;
  visibility.fileOpened();
  await nextTick();
  preview.value?.focus();
};

watch(
  () => view.value?.pendingOpen.value ?? null,
  (path) => {
    if (path !== null) {
      view.value?.openHandled();
      void openFile(path);
    }
  },
  { immediate: true },
);

const treeWidth = ref(readTreeWidth(localWidthStorage));
const draggedWidth = ref<number | null>(null);
const width = computed(() => draggedWidth.value ?? treeWidth.value);

const startResize = (event: PointerEvent): void => {
  const origin = event.clientX;
  const initial = treeWidth.value;
  drags.start(event, {
    move: (moved) => {
      draggedWidth.value = initial + moved.clientX - origin;
    },
    drop: (dropped) => {
      draggedWidth.value = null;
      treeWidth.value = writeTreeWidth(localWidthStorage, initial + dropped.clientX - origin);
    },
    cancel: () => {
      draggedWidth.value = null;
    },
  });
};

const focusPane = (): void => {
  if (props.active && root.value !== null && !root.value.contains(document.activeElement)) {
    if (treeShown.value) {
      tree.value?.focusTree();
    } else {
      preview.value?.focus();
    }
  }
};

onMounted(() => void nextTick(focusPane));
watch(
  () => props.active,
  () => void nextTick(focusPane),
);
</script>

<template>
  <div ref="root" class="explorer-pane">
    <aside v-if="project !== null && view !== null && treeShown" class="side" :style="{ width: `${width}px` }">
      <header class="header">
        <span class="title" :title="project.rootPath">{{ project.name }}</span>
        <button
          type="button"
          class="icon-button"
          title="Collapse all folders"
          aria-label="Collapse all folders"
          :disabled="view.search.value !== null || view.files.expanded.value.size === 0"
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
        :open-on-click="false"
        @open="openFile"
        @escape="preview?.focus()"
      />
      <div class="resize-handle" aria-hidden="true" @pointerdown="startResize" />
    </aside>
    <main class="main">
      <FilePreview
        v-if="project !== null && view !== null && shownFile !== null"
        ref="preview"
        :key="shownFile"
        :project="project"
        :path="shownFile"
        :view="view"
      >
        <template #leading>
          <button
            type="button"
            class="icon-button tree-toggle"
            :class="{ on: treeShown }"
            :title="toggleTitle"
            :aria-label="toggleTitle"
            :aria-pressed="treeShown"
            @click="toggleTree"
          >
            <AppIcon name="panelLeft" :size="15" />
          </button>
        </template>
      </FilePreview>
      <p v-else class="empty">Select a file to see it here.</p>
    </main>
  </div>
</template>

<style scoped>
.explorer-pane {
  display: flex;
  height: 100%;
  min-height: 0;
}

.side {
  position: relative;
  display: flex;
  flex: none;
  flex-direction: column;
  min-height: 0;
  max-width: 70%;
  border-right: 1px solid var(--border);
  background: var(--bg-sidebar);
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

.tree-toggle {
  flex: none;
  margin-left: -6px;
}

.tree-toggle.on {
  color: var(--fg);
}

.resize-handle {
  position: absolute;
  top: 0;
  right: -3px;
  bottom: 0;
  z-index: 1;
  width: 6px;
  cursor: col-resize;
}

.main {
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  margin: 0;
  color: var(--fg-faint);
  font-size: 13px;
}
</style>
