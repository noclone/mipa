<script setup lang="ts">
import { type Project, type TodoImage, type TodoItem, todoOwner } from '@mipa/protocol';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { useExplorerPanel } from '../../explorer/explorer-panel';
import {
  imageUploads,
  type PastedImage,
  pastedImageFiles,
  pastedImageSource,
  readPastedImages,
} from '../../todos/todo-images';
import { agentLabel, STATUS_LABELS, todoSections } from '../../todos/todo-view';
import { useToasts } from '../../ui/toasts';
import { useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';
import StoredTodoImage from './StoredTodoImage.vue';
import TodoImageThumb from './TodoImageThumb.vue';

const props = defineProps<{ project: Project }>();
const core = useCore();
const toasts = useToasts();
const panel = useExplorerPanel();
const ui = useUi();
const input = useTemplateRef<HTMLTextAreaElement>('input');

const draft = ref('');
const draftImages = ref<readonly PastedImage[]>([]);
const editing = ref<string | null>(null);
const editText = ref('');
const showDone = ref(false);
const starting = ref(false);

const owner = computed(() => {
  const state = core.workspace.value;
  return state === null ? null : todoOwner(state, props.project.id);
});
const sections = computed(() => todoSections(owner.value?.todos ?? []));
const conversations = computed(() => core.workspace.value?.conversations ?? []);

watch(
  () => panel.pendingFocus.value,
  async (focus) => {
    if (focus === 'todo') {
      panel.focusHandled();
      await nextTick();
      input.value?.focus();
    }
  },
  { immediate: true },
);

const report = (title: string) => (error: unknown) =>
  toasts.show({ kind: 'error', title, description: error instanceof Error ? error.message : String(error) });

const add = async (): Promise<void> => {
  const text = draft.value.trim();
  if (text === '' || owner.value === null) {
    return;
  }
  const projectId = owner.value.id;
  const images = draftImages.value;
  draft.value = '';
  draftImages.value = [];
  let todoId: TodoItem['id'];
  try {
    ({ todoId } = await core.requestQuietly('todo.add', { projectId, text }));
  } catch (error) {
    report("Couldn't add the item")(error);
    return;
  }
  if (images.length > 0) {
    await core
      .requestQuietly('todoImage.attach', { projectId, todoId, images: imageUploads(images) })
      .catch(report("Couldn't attach the images"));
  }
};

const pasted = async (event: ClipboardEvent): Promise<readonly PastedImage[] | null> => {
  const files = pastedImageFiles(event.clipboardData);
  if (files.length === 0) {
    return null;
  }
  event.preventDefault();
  const { images, problems } = await readPastedImages(files, () => crypto.randomUUID());
  if (problems.length > 0) {
    toasts.show({ kind: 'error', title: "Couldn't paste the image", description: problems.join(' ') });
  }
  return images;
};

const onDraftPaste = async (event: ClipboardEvent): Promise<void> => {
  const images = await pasted(event);
  if (images !== null) {
    draftImages.value = [...draftImages.value, ...images];
  }
};

const removeDraftImage = (id: string): void => {
  draftImages.value = draftImages.value.filter((image) => image.id !== id);
  input.value?.focus();
};

const onEditPaste = async (event: ClipboardEvent, item: TodoItem): Promise<void> => {
  const images = await pasted(event);
  if (images !== null && images.length > 0 && owner.value !== null) {
    await core
      .requestQuietly('todoImage.attach', { projectId: owner.value.id, todoId: item.id, images: imageUploads(images) })
      .catch(report("Couldn't attach the images"));
  }
};

const removeImage = (item: TodoItem, image: TodoImage): void => {
  if (owner.value !== null) {
    core
      .requestQuietly('todoImage.remove', { projectId: owner.value.id, todoId: item.id, imageId: image.id })
      .catch(report("Couldn't remove the image"));
  }
};

const imageLabel = (index: number): string => `Image ${index + 1}`;

const onDraftKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void add();
  }
};

const update = (item: TodoItem, changes: { status?: TodoItem['status']; text?: string }): void => {
  if (owner.value === null) {
    return;
  }
  core
    .requestQuietly('todo.update', { projectId: owner.value.id, todoId: item.id, ...changes })
    .catch(report("Couldn't update the item"));
};

const toggleDone = (item: TodoItem): void => update(item, { status: item.status === 'done' ? 'open' : 'done' });

const remove = (item: TodoItem): void => {
  if (owner.value !== null) {
    core
      .requestQuietly('todo.remove', { projectId: owner.value.id, todoId: item.id })
      .catch(report("Couldn't remove the item"));
  }
};

const startEdit = (item: TodoItem): void => {
  editing.value = item.id;
  editText.value = item.text;
};

const focusEdit = (element: unknown): void => {
  if (element instanceof HTMLTextAreaElement && document.activeElement !== element) {
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }
};

const saveEdit = (item: TodoItem): void => {
  const text = editText.value.trim();
  editing.value = null;
  if (text !== '' && text !== item.text) {
    update(item, { text });
  }
};

const onEditKeydown = (event: KeyboardEvent, item: TodoItem): void => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    saveEdit(item);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    editing.value = null;
  }
};

const onPanelKeydown = (event: KeyboardEvent): void => {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey
  ) {
    event.preventDefault();
    ui.requestPaneFocus();
  }
};

const showAgent = (item: TodoItem): void => {
  if (item.conversationId !== null) {
    void core.request('conversation.show', { conversationId: item.conversationId }).catch(() => undefined);
  }
};

const work = async (): Promise<void> => {
  starting.value = true;
  try {
    await core.requestQuietly('agents.workOnTodos', { projectId: props.project.id });
  } catch (error) {
    report("Couldn't start the agents")(error);
  } finally {
    starting.value = false;
  }
};
</script>

<template>
  <section class="todo-panel" aria-label="TODO" @keydown="onPanelKeydown">
    <header class="header">
      <span class="title">TODO</span>
      <span v-if="sections.pending.length > 0" class="count">{{ sections.pending.length }}</span>
      <button
        type="button"
        class="work"
        :disabled="sections.pending.length === 0 || starting"
        title="Start an agent that clarifies, then works on the open items, alone or with other agents"
        @click="work"
      >
        <AppIcon :name="starting ? 'loader' : 'play'" :size="12" :class="{ spinner: starting }" />
        Work on TODO
      </button>
    </header>
    <textarea
      ref="input"
      v-model="draft"
      class="draft"
      rows="1"
      placeholder="Add a task… (Enter to add, Shift+Enter for a new line, Ctrl+V to paste an image)"
      aria-label="New TODO item"
      @keydown="onDraftKeydown"
      @paste="onDraftPaste"
    />
    <ul v-if="draftImages.length > 0" class="images draft-images" aria-label="Images of the new item">
      <TodoImageThumb
        v-for="(image, index) in draftImages"
        :key="image.id"
        :source="pastedImageSource(image)"
        :label="imageLabel(index)"
        @remove="removeDraftImage(image.id)"
      />
    </ul>
    <p v-if="sections.pending.length === 0 && sections.done.length === 0" class="empty">
      Nothing to do yet. Add tasks here, or let an agent add them.
    </p>
    <ul class="items">
      <li v-for="item in sections.pending" :key="item.id" class="item" :class="item.status">
        <button
          type="button"
          class="check"
          :aria-label="`Mark ${item.text} as done`"
          title="Mark as done"
          @click="toggleDone(item)"
        />
        <div class="body">
          <textarea
            v-if="editing === item.id"
            :ref="focusEdit"
            v-model="editText"
            class="edit"
            rows="2"
            aria-label="Edit the item"
            @keydown="onEditKeydown($event, item)"
            @paste="onEditPaste($event, item)"
            @blur="saveEdit(item)"
          />
          <button v-else type="button" class="text" title="Edit" @click="startEdit(item)">{{ item.text }}</button>
          <ul v-if="owner !== null && item.images.length > 0" class="images" aria-label="Images">
            <StoredTodoImage
              v-for="(image, index) in item.images"
              :key="image.id"
              :project-id="owner.id"
              :todo-id="item.id"
              :image="image"
              :label="imageLabel(index)"
              @remove="removeImage(item, image)"
            />
          </ul>
          <div v-if="item.status !== 'open' || item.note !== null" class="meta">
            <span v-if="item.status !== 'open'" class="status" :class="item.status">{{ STATUS_LABELS[item.status] }}</span>
            <button
              v-if="agentLabel(item, conversations) !== null"
              type="button"
              class="agent"
              @click="showAgent(item)"
            >
              <AppIcon name="claude" :size="11" />
              {{ agentLabel(item, conversations) }}
            </button>
          </div>
          <p v-if="item.note !== null" class="note">{{ item.note }}</p>
        </div>
        <button type="button" class="remove" :aria-label="`Remove ${item.text}`" title="Remove" @click="remove(item)">
          <AppIcon name="cross" :size="12" />
        </button>
      </li>
    </ul>
    <button v-if="sections.done.length > 0" type="button" class="done-toggle" @click="showDone = !showDone">
      <AppIcon :name="showDone ? 'chevronDown' : 'chevronRight'" :size="12" />
      Done ({{ sections.done.length }})
    </button>
    <ul v-if="showDone" class="items">
      <li v-for="item in sections.done" :key="item.id" class="item done">
        <button
          type="button"
          class="check checked"
          :aria-label="`Reopen ${item.text}`"
          title="Reopen"
          @click="toggleDone(item)"
        >
          <AppIcon name="check" :size="11" />
        </button>
        <div class="body">
          <span class="text static">{{ item.text }}</span>
          <ul v-if="owner !== null && item.images.length > 0" class="images" aria-label="Images">
            <StoredTodoImage
              v-for="(image, index) in item.images"
              :key="image.id"
              :project-id="owner.id"
              :todo-id="item.id"
              :image="image"
              :label="imageLabel(index)"
              @remove="removeImage(item, image)"
            />
          </ul>
          <p v-if="item.note !== null" class="note">{{ item.note }}</p>
        </div>
        <button type="button" class="remove" :aria-label="`Remove ${item.text}`" title="Remove" @click="remove(item)">
          <AppIcon name="cross" :size="12" />
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.todo-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  padding: 8px 10px;
  overflow-y: auto;
}

.header {
  display: flex;
  gap: 6px;
  align-items: center;
}

.title {
  color: var(--fg);
  font-weight: 600;
}

.count {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--bg-chip);
  color: var(--fg-muted);
  font-size: 11px;
}

.work {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  height: 24px;
  margin-left: auto;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: linear-gradient(135deg, #ffb35c, #ff6a3d);
  color: #1a1a1c;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.work:disabled {
  opacity: 0.45;
  cursor: default;
}

.draft,
.edit {
  box-sizing: border-box;
  width: 100%;
  min-height: 32px;
  padding: 6px 9px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--bg-field);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  resize: vertical;
  field-sizing: content;
}

.draft:focus-visible,
.edit:focus-visible {
  border-color: var(--ring);
  outline: none;
}

.images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 6px 0 0;
  padding: 4px 0 0;
  list-style: none;
}

.draft-images {
  margin-top: -2px;
}

.empty {
  margin: 4px 2px;
  color: var(--fg-faint);
  font-size: 12px;
}

.items {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.item {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 6px 4px;
  border-radius: 8px;
}

.item:hover {
  background: var(--bg-hover);
}

.item.unclear {
  background: var(--waiting-bg);
}

.check {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  margin-top: 2px;
  padding: 0;
  border: 1.5px solid var(--fg-dim);
  border-radius: 4px;
  background: transparent;
  color: var(--bg);
  cursor: pointer;
}

.check:hover {
  border-color: var(--fg-muted);
}

.check.checked {
  border-color: var(--success);
  background: var(--success);
}

.body {
  flex: 1;
  min-width: 0;
}

.text {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-soft);
  font: inherit;
  font-size: 13px;
  line-height: 1.45;
  text-align: left;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  cursor: text;
}

.done .text {
  color: var(--fg-faint);
  text-decoration: line-through;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-top: 4px;
}

.status {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
}

.status.inProgress {
  background: rgb(250 200 0 / 14%);
  color: var(--running);
}

.status.unclear {
  background: rgb(254 110 0 / 18%);
  color: var(--waiting-fg);
}

.agent {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  padding: 0;
  overflow: hidden;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.agent:hover {
  color: var(--fg);
  text-decoration: underline;
}

.note {
  margin: 4px 0 0;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 1.4;
  white-space: pre-wrap;
}

.remove {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  opacity: 0;
  cursor: pointer;
}

.item:hover .remove,
.remove:focus-visible {
  opacity: 1;
}

.remove:hover {
  background: rgb(255 255 255 / 8%);
  color: var(--fg);
}

.done-toggle {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  align-self: flex-start;
  padding: 2px 4px;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.spinner {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
