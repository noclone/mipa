<script setup lang="ts">
import type { ConversationId } from '@mipa/protocol';
import { reactive } from 'vue';
import { addedText, type FileEditKind, splitPath, type TurnFiles } from '../../conversation/turn-files';
import { useCore } from '../../core/connection';
import { conversationById } from '../../core/selectors';
import { useFileActions } from '../../explorer/file-actions';
import { useToasts } from '../../ui/toasts';
import AppIcon from '../AppIcon.vue';
import CopyButton from './CopyButton.vue';
import ToolDiff from './ToolDiff.vue';

const props = defineProps<{ conversationId: ConversationId; changes: TurnFiles; cwd: string | null }>();

const core = useCore();
const actions = useFileActions();
const toasts = useToasts();

const EDIT_LABELS: Readonly<Record<FileEditKind, string>> = {
  added: 'Added',
  edited: 'Edited',
  rewritten: 'Rewrote',
};

const openFiles = reactive(new Set<string>());
const closedEdits = reactive(new Set<string>());

const toggle = (set: Set<string>, key: string): void => {
  if (set.has(key)) {
    set.delete(key);
  } else {
    set.add(key);
  }
};

const openInEditor = async (path: string): Promise<void> => {
  const state = core.workspace.value;
  const conversation = state === null ? null : conversationById(state, props.conversationId);
  const project = state?.projects.find((candidate) => candidate.id === conversation?.projectId);
  if (project === undefined) {
    return;
  }
  const failure = await actions.editAbsolute(project, path);
  if (failure !== null) {
    toasts.show({ kind: 'error', title: `Could not open ${splitPath(path, props.cwd).name}`, description: failure });
  }
};

const onFileClick = (event: MouseEvent, path: string): void => {
  if (event.ctrlKey) {
    void openInEditor(path);
  } else {
    toggle(openFiles, path);
  }
};
</script>

<template>
  <section class="files" aria-label="Changed files">
    <div class="head">
      <span>{{ changes.files.length === 1 ? '1 changed file' : `${changes.files.length} changed files` }}</span>
      <span v-if="changes.added > 0" class="added">+{{ changes.added }}</span>
      <span v-if="changes.removed > 0" class="removed">-{{ changes.removed }}</span>
    </div>
    <div v-for="file in changes.files" :key="file.path" class="file">
      <button
        type="button"
        class="file-row"
        :aria-expanded="openFiles.has(file.path)"
        :title="file.path"
        @click="onFileClick($event, file.path)"
      >
        <span class="name">{{ splitPath(file.path, cwd).name }}</span>
        <span v-if="splitPath(file.path, cwd).directory !== ''" class="directory">
          {{ splitPath(file.path, cwd).directory }}
        </span>
        <span v-if="file.added > 0" class="added">+{{ file.added }}</span>
        <span v-if="file.removed > 0" class="removed">-{{ file.removed }}</span>
        <AppIcon name="chevronRight" :size="12" class="chevron" :class="{ open: openFiles.has(file.path) }" />
      </button>
      <div v-if="openFiles.has(file.path)" class="edits">
        <div v-for="edit in file.edits" :key="edit.toolId" class="edit">
          <div class="edit-head">
            <button
              type="button"
              class="edit-toggle"
              :aria-expanded="!closedEdits.has(edit.toolId)"
              @click="toggle(closedEdits, edit.toolId)"
            >
              <span>{{ EDIT_LABELS[edit.kind] }}</span>
              <span class="name">{{ splitPath(file.path, cwd).name }}</span>
              <span v-if="edit.added > 0" class="added">+{{ edit.added }}</span>
              <span v-if="edit.removed > 0" class="removed">-{{ edit.removed }}</span>
              <AppIcon
                name="chevronDown"
                :size="12"
                class="collapse"
                :class="{ closed: closedEdits.has(edit.toolId) }"
              />
            </button>
            <CopyButton :text="addedText(edit.lines)" label="Copy the added lines" />
          </div>
          <ToolDiff v-if="!closedEdits.has(edit.toolId)" class="diff" :lines="edit.lines" />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.files {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  color: var(--fg-faint);
  font-size: 12px;
}

.head {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 0 4px 4px;
}

.added {
  color: var(--success);
  font-variant-numeric: tabular-nums;
}

.removed {
  color: var(--danger-fg);
  font-variant-numeric: tabular-nums;
}

.file-row,
.edit-toggle {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  padding: 3px 4px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--fg-faint);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.file-row {
  width: 100%;
}

.edit-toggle {
  flex: 1;
}

.file-row:hover,
.edit-toggle:hover {
  background: var(--bg-hover);
}

.file-row:focus-visible,
.edit-toggle:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.name {
  flex: none;
  color: var(--fg-soft);
}

.directory {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chevron {
  flex: none;
  margin-left: auto;
  transition: transform 0.1s;
}

.chevron.open {
  transform: rotate(90deg);
}

.edits {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 4px 0 6px;
}

.edit {
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 8%);
  border-radius: var(--radius);
  background: var(--bg-card);
}

.edit-head {
  display: flex;
  gap: 4px;
  align-items: center;
  padding: 2px 4px;
}

.collapse {
  flex: none;
  transition: transform 0.1s;
}

.collapse.closed {
  transform: rotate(-90deg);
}

.diff {
  max-height: 360px;
  overflow: auto;
  border-top: 1px solid rgb(255 255 255 / 6%);
}
</style>
