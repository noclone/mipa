<script setup lang="ts">
import type { Project, RelativePath } from '@mipa/protocol';
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { useFileActions } from '../../explorer/file-actions';
import { createFileDocument, type EditorPort, type SaveState } from '../../explorer/file-document';
import { type ExplorerView, useFileExplorer } from '../../explorer/file-explorer';
import { entryIconUrl } from '../../explorer/file-icon-urls';
import { entryIcon } from '../../explorer/file-icons';
import { createMarkdownPreview, isMarkdownPath, localMarkdownPreviewStorage } from '../../explorer/markdown-preview';
import { useToasts } from '../../ui/toasts';
import MarkdownFile from './MarkdownFile.vue';
import type MonacoFileComponent from './MonacoFile.vue';

const MonacoFile = defineAsyncComponent(() => import('./MonacoFile.vue'));

const props = defineProps<{ project: Project; path: RelativePath; view: ExplorerView }>();

const core = useCore();
const explorer = useFileExplorer();
const actions = useFileActions();
const toasts = useToasts();
const editor = useTemplateRef<InstanceType<typeof MonacoFileComponent>>('editor');
const rendered = useTemplateRef<InstanceType<typeof MarkdownFile>>('rendered');

const projectId = props.project.id;
const path = props.path;
const name = path.slice(path.lastIndexOf('/') + 1);
const icon = entryIconUrl(entryIcon(name, 'file', false));

const document = createFileDocument({
  read: async () => (await core.requestQuietly('files.read', { projectId, path })).content,
  write: async (text, version) => (await core.requestQuietly('files.write', { projectId, path, text, version })).outcome,
});
void document.open();

const stopWatching = explorer.watchFile(projectId, path);
const stopContent = core.onFileContentChanged((changedProject, changedPath) => {
  if (changedProject === projectId && changedPath === path) {
    void document.diskChanged();
  }
});
const stopGeneration = watch(core.generation, () => void document.diskChanged());

const load = computed(() => document.load.value);
const save = computed(() => document.save.value);
const isText = computed(() => load.value.kind === 'ready' && load.value.content.kind === 'text');

const statusOf = (state: SaveState): string | null => {
  switch (state.kind) {
    case 'saved':
      return null;
    case 'modified':
      return 'Unsaved';
    case 'saving':
      return 'Saving…';
    case 'changedOnDisk':
      return 'Changed on disk';
    case 'failed':
      return `Could not save: ${state.message}`;
  }
};

const status = computed(() => statusOf(save.value));

const sizeLabel = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

const isMarkdown = isMarkdownPath(path);
const preview = createMarkdownPreview(localMarkdownPreviewStorage, path);
const previewShown = preview.shown;
const editedText = ref<string | null>(null);
let editorPort: EditorPort | null = null;

const refreshPreview = (): void => {
  if (previewShown.value && editorPort !== null) {
    editedText.value = editorPort.text();
  }
};

const onChange = (): void => {
  document.edited();
  refreshPreview();
};

let focusWhenReady = false;

const focus = (): void => {
  const target = previewShown.value ? rendered.value : editor.value;
  if (target === null) {
    focusWhenReady = true;
  } else {
    target.focus();
  }
};

const togglePreview = async (): Promise<void> => {
  preview.toggle();
  refreshPreview();
  await nextTick();
  focus();
};

const onReady = (port: EditorPort): void => {
  editorPort = port;
  document.attach(port);
  if (focusWhenReady) {
    focusWhenReady = false;
    void nextTick(focus);
  }
};

const openInNvim = (): void => {
  void document.flush().then(() => actions.editInNvim(props.project, path));
};

onBeforeUnmount(() => {
  stopContent();
  stopGeneration();
  void document.close().then((outcome) => {
    stopWatching();
    if (outcome === 'lost') {
      toasts.show({
        kind: 'warning',
        title: `Your changes to ${name} were not saved`,
        description: 'The file changed on disk while you were editing it.',
      });
    }
  });
});

defineExpose({ focus });
</script>

<template>
  <section class="file-preview" :aria-label="`Preview of ${path}`">
    <header class="header">
      <slot name="leading" />
      <img class="kind" :src="icon" alt="" width="16" height="16" />
      <span class="path" :title="path">{{ path }}</span>
      <span v-if="status !== null" class="status" :class="save.kind">{{ status }}</span>
      <button v-if="isText && isMarkdown" type="button" class="button small preview-toggle" @click="togglePreview">
        {{ previewShown ? 'Edit' : 'Preview' }}
      </button>
      <button v-if="isText" type="button" class="button small" @click="openInNvim">Open in nvim</button>
      <button
        v-else-if="load.kind === 'ready'"
        type="button"
        class="button small"
        @click="actions.open(project.rootPath, path)"
      >
        Open with the system app
      </button>
    </header>
    <div v-if="save.kind === 'changedOnDisk'" class="conflict" role="alert">
      <span>{{ name }} changed on disk while you were editing it.</span>
      <button type="button" class="button small" @click="document.reloadFromDisk()">Reload from disk</button>
      <button type="button" class="button small" @click="document.overwriteDisk()">Keep my version</button>
    </div>
    <div class="body">
      <p v-if="load.kind === 'loading'" class="message">Loading…</p>
      <p v-else-if="load.kind === 'failed'" class="message">{{ load.message }}</p>
      <template v-else-if="load.content.kind === 'text'">
        <MonacoFile
          ref="editor"
          :class="{ covered: previewShown }"
          :path="path"
          :text="load.content.text"
          :view-state="view.editorState(path)"
          @ready="onReady"
          @change="onChange"
          @save="document.flush()"
          @blur="document.flush()"
          @leave="view.keepEditorState(path, $event)"
        />
        <MarkdownFile
          v-if="previewShown"
          ref="rendered"
          class="rendered"
          :text="editedText ?? load.content.text"
          :scroll-top="view.previewScroll(path)"
          @leave="view.keepPreviewScroll(path, $event)"
        />
      </template>
      <div v-else-if="load.content.kind === 'image'" class="image">
        <img :src="`data:${load.content.mediaType};base64,${load.content.data}`" :alt="name" />
      </div>
      <p v-else-if="load.content.kind === 'binary'" class="message">This file is not text.</p>
      <p v-else class="message">This file is too large to show here ({{ sizeLabel(load.content.size) }}).</p>
    </div>
  </section>
</template>

<style scoped>
.file-preview {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
}

.header {
  display: flex;
  gap: 8px;
  align-items: center;
  height: 36px;
  padding: 0 calc(var(--pane-overlay-right, 40px) + 2px) 0 12px;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
}

.kind {
  flex: none;
}

.path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--fg-soft);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status {
  flex: none;
  color: var(--fg-faint);
}

.status.failed,
.status.changedOnDisk {
  color: var(--danger-fg);
}

.small {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  font-size: 12px;
}

.conflict {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px 12px;
  border-bottom: 1px solid var(--danger-border);
  background: var(--danger-bg);
  color: var(--danger-fg);
  font-size: 12px;
}

.conflict span {
  flex: 1;
  min-width: 0;
}

.body {
  position: relative;
  flex: 1;
  min-height: 0;
}

.covered {
  visibility: hidden;
}

.rendered {
  position: absolute;
  inset: 0;
}

.message {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  margin: 0;
  color: var(--fg-faint);
  font-size: 13px;
}

.image {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 16px;
  overflow: auto;
  box-sizing: border-box;
}

.image img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
</style>
