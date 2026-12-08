<script setup lang="ts">
import type { ConversationId, MessageQueue, QueuedMessage } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import {
  cardLine,
  droppedBefore,
  headSteerable,
  imageCount,
  movedBefore,
  QUEUED_ACTIONS,
  queuedAction,
  queueTitle,
  sendAllBlock,
} from '../../conversation/queue';
import { useCore } from '../../core/connection';
import { usePointerDrags } from '../../ui/pointer-drag';
import { useToasts } from '../../ui/toasts';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ conversationId: ConversationId; queue: MessageQueue; working: boolean }>();
const emit = defineEmits<{ done: [] }>();
const core = useCore();
const drags = usePointerDrags();
const toasts = useToasts();
const list = useTemplateRef<HTMLUListElement>('list');

const expanded = ref(true);
const pending = ref<string | null>(null);
const editingId = ref<string | null>(null);
const editText = ref('');
const unfolded = ref(new Set<string>());
const dragged = ref<string | null>(null);
const insertion = ref<{ readonly id: string; readonly after: boolean } | null>(null);

const ids = computed(() => props.queue.messages.map((message) => message.id));
const title = computed(() => queueTitle(props.queue, expanded.value));
const head = computed(() => headSteerable(props.queue, props.working));
const showsSendAll = computed(() => props.queue.messages.length >= 2);
const batchReason = computed(() => (pending.value === null ? sendAllBlock(props.queue, props.working) : null));
const shown = computed(() => props.queue.messages.length > 0);

watch(
  () => props.queue.messages.length,
  async (count, before) => {
    if (count === 0) {
      expanded.value = true;
      unfolded.value = new Set();
    } else if (count > (before ?? 0)) {
      await nextTick();
      if (list.value !== null) {
        list.value.scrollTop = list.value.scrollHeight;
      }
    }
  },
);

watch(ids, (current) => {
  if (editingId.value !== null && !current.includes(editingId.value)) {
    editingId.value = null;
  }
});

onBeforeUnmount(() => {
  if (editingId.value !== null) {
    void core
      .requestQuietly('conversation.queueEditing', { ...conversationId(), messageId: null })
      .catch(() => undefined);
  }
});

const editorField = (): HTMLTextAreaElement | null =>
  list.value?.querySelector<HTMLTextAreaElement>('.editor textarea') ?? null;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const run = async (key: string, action: () => Promise<unknown>, refocus = true): Promise<void> => {
  if (pending.value !== null) {
    return;
  }
  pending.value = key;
  try {
    await action();
  } catch (error) {
    toasts.show({ kind: 'error', title: messageOf(error) });
  } finally {
    pending.value = null;
  }
  if (refocus) {
    emit('done');
  }
};

const conversationId = (): { conversationId: ConversationId } => ({ conversationId: props.conversationId });

const act = (message: QueuedMessage): void => {
  void run(`send:${message.id}`, () =>
    core.request('conversation.queueSend', { ...conversationId(), messageId: message.id }),
  );
};

const remove = (message: QueuedMessage): void => {
  void run(`delete:${message.id}`, () =>
    core.request('conversation.queueDelete', { ...conversationId(), messageId: message.id }),
  );
};

const sendAll = (): void => {
  void run('sendAll', () => core.request('conversation.queueSendAll', conversationId()));
};

const clearAll = (): void => {
  void run('clear', () => core.request('conversation.queueClear', conversationId()));
};

const resume = (): void => {
  void run('resume', () => core.request('conversation.queueResume', conversationId()));
};

const startEdit = async (message: QueuedMessage): Promise<void> => {
  editingId.value = message.id;
  editText.value = message.text;
  expanded.value = true;
  await nextTick();
  editorField()?.focus();
  fitEditor();
  try {
    await core.request('conversation.queueEditing', { ...conversationId(), messageId: message.id });
  } catch (error) {
    editingId.value = null;
    toasts.show({ kind: 'error', title: messageOf(error) });
  }
};

const cancelEdit = (): void => {
  editingId.value = null;
  void core.requestQuietly('conversation.queueEditing', { ...conversationId(), messageId: null }).catch(() => undefined);
  emit('done');
};

const saveEdit = (message: QueuedMessage): void => {
  if (editText.value.trim() === '' && message.attachments.length === 0) {
    return;
  }
  const text = editText.value;
  void run(`save:${message.id}`, async () => {
    await core.request('conversation.queueEdit', { ...conversationId(), messageId: message.id, text });
    editingId.value = null;
  });
};

const fitEditor = (): void => {
  const field = editorField();
  if (field !== null) {
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  }
};

const onEditorKey = (event: KeyboardEvent, message: QueuedMessage): void => {
  if (event.key === 'Escape') {
    event.preventDefault();
    cancelEdit();
  } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    saveEdit(message);
  }
};

const toggleUnfolded = (id: string): void => {
  const next = new Set(unfolded.value);
  if (!next.delete(id)) {
    next.add(id);
  }
  unfolded.value = next;
};

const long = (message: QueuedMessage): boolean => message.text.includes('\n') || message.text.length > 90;

const move = (messageId: string, beforeId: string | null): void => {
  void run(
    `move:${messageId}`,
    () => core.request('conversation.queueMove', { ...conversationId(), messageId, beforeId }),
    false,
  );
};

const onGripKey = (event: KeyboardEvent, message: QueuedMessage): void => {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
    return;
  }
  event.preventDefault();
  const before = movedBefore(ids.value, message.id, event.key === 'ArrowUp' ? -1 : 1);
  if (before !== undefined) {
    move(message.id, before);
  }
};

const rowAt = (y: number): { id: string; after: boolean } | null => {
  const rows = [...(list.value?.querySelectorAll<HTMLElement>('[data-queued-id]') ?? [])];
  for (const row of rows) {
    const box = row.getBoundingClientRect();
    if (y < box.bottom || row === rows.at(-1)) {
      return { id: row.dataset.queuedId ?? '', after: y > box.top + box.height / 2 };
    }
  }
  return null;
};

const endDrag = (): void => {
  dragged.value = null;
  insertion.value = null;
};

const startDrag = (event: PointerEvent, message: QueuedMessage): void => {
  drags.start(event, {
    move: (moved) => {
      dragged.value = message.id;
      const over = rowAt(moved.clientY);
      insertion.value =
        over === null || droppedBefore(ids.value, message.id, over.id, over.after) === undefined ? null : over;
    },
    drop: () => {
      const over = insertion.value;
      endDrag();
      const before = over === null ? undefined : droppedBefore(ids.value, message.id, over.id, over.after);
      if (before !== undefined) {
        move(message.id, before);
      }
    },
    cancel: endDrag,
  });
};
</script>

<template>
  <div v-if="shown" class="queue" aria-live="polite">
    <div class="header">
      <button type="button" class="fold" :aria-expanded="expanded" @click="expanded = !expanded">
        <span class="title">
          <span v-if="title.state !== null">{{ title.state }} · </span>
          <span class="strong">{{ title.label }}</span>
        </span>
        <AppIcon :name="expanded ? 'chevronUp' : 'chevronDown'" :size="12" />
      </button>
      <button
        v-if="showsSendAll"
        type="button"
        class="tool"
        :disabled="batchReason !== null || pending !== null"
        @click="sendAll"
      >
        <AppIcon :name="pending === 'sendAll' ? 'loader' : 'send'" :size="12" />
        Send all
      </button>
      <template v-if="queue.pause !== null">
        <button type="button" class="tool" :disabled="pending !== null" @click="clearAll">
          <AppIcon :name="pending === 'clear' ? 'loader' : 'trash'" :size="12" />
          Clear all
        </button>
        <button type="button" class="primary" :disabled="pending !== null" @click="resume">
          <AppIcon :name="pending === 'resume' ? 'loader' : 'play'" :size="12" />
          Resume
        </button>
      </template>
      <div v-if="showsSendAll && batchReason !== null" class="reason">{{ batchReason }}</div>
    </div>
    <ul v-show="expanded" ref="list" class="rows" :class="{ editing: editingId !== null }" aria-label="Queued messages">
      <template v-for="message in queue.messages" :key="message.id">
        <li v-if="editingId === message.id" class="editor" data-local-keys :data-queued-id="message.id">
          <div class="editor-title">
            <AppIcon name="pencil" :size="14" />
            <span>Editing message</span>
            <span v-if="imageCount(message) > 0" class="images">
              <AppIcon name="image" :size="13" />{{ imageCount(message) }}
            </span>
          </div>
          <textarea
            v-model="editText"
            class="field"
            rows="1"
            aria-label="Queued message"
            @input="fitEditor"
            @keydown="onEditorKey($event, message)"
          />
          <div class="editor-actions">
            <button type="button" class="tool" @click="cancelEdit">Cancel</button>
            <button
              type="button"
              class="primary"
              :disabled="(editText.trim() === '' && message.attachments.length === 0) || pending !== null"
              @click="saveEdit(message)"
            >
              Save
            </button>
          </div>
        </li>
        <li
          v-else
          class="row"
          :class="{
            dragged: dragged === message.id,
            'insert-before': insertion?.id === message.id && !insertion.after,
            'insert-after': insertion?.id === message.id && insertion.after,
            busy: pending?.endsWith(`:${message.id}`),
          }"
          :data-queued-id="message.id"
          tabindex="-1"
        >
          <span class="lead">
            <AppIcon name="listEnd" :size="14" class="lead-icon" />
            <button
              type="button"
              class="grip"
              aria-label="Reorder message"
              title="Drag to reorder, or use the Up and Down arrow keys."
              aria-keyshortcuts="ArrowUp ArrowDown"
              @pointerdown="startDrag($event, message)"
              @keydown="onGripKey($event, message)"
            >
              <AppIcon name="gripVertical" :size="14" />
            </button>
          </span>
          <div class="text" :class="{ unfolded: unfolded.has(message.id) }">
            <p v-if="unfolded.has(message.id)" class="full">{{ message.text }}</p>
            <p v-else class="line" :title="cardLine(message)">{{ cardLine(message) }}</p>
          </div>
          <div class="tools">
            <div class="hover-tools">
              <button
                type="button"
                class="icon-button"
                aria-label="Edit message"
                title="Edit message"
                :disabled="pending !== null || editingId !== null"
                @click="startEdit(message)"
              >
                <AppIcon name="pencil" :size="14" />
              </button>
              <button
                type="button"
                class="icon-button"
                aria-label="Delete"
                title="Delete"
                :disabled="pending !== null"
                @click="remove(message)"
              >
                <AppIcon :name="pending === `delete:${message.id}` ? 'loader' : 'trash'" :size="14" />
              </button>
            </div>
            <span v-if="imageCount(message) > 0" class="images" :title="`${imageCount(message)} image(s)`">
              <AppIcon name="image" :size="13" />{{ imageCount(message) }}
            </span>
            <button
              v-if="long(message)"
              type="button"
              class="icon-button"
              :aria-label="unfolded.has(message.id) ? 'Show less' : 'Show full message'"
              :title="unfolded.has(message.id) ? 'Show less' : 'Show full message'"
              :aria-expanded="unfolded.has(message.id)"
              @click="toggleUnfolded(message.id)"
            >
              <AppIcon name="chevronDown" :size="16" :class="{ flipped: unfolded.has(message.id) }" />
            </button>
            <button
              v-if="queuedAction(message, working) !== null"
              type="button"
              class="action"
              :class="{ head: head?.id === message.id }"
              :title="`${QUEUED_ACTIONS[queuedAction(message, working) ?? 'send'].hint}${head?.id === message.id ? ' (Ctrl+Shift+Enter)' : ''}`"
              :disabled="pending !== null"
              @click="act(message)"
            >
              <AppIcon
                :name="
                  pending === `send:${message.id}`
                    ? 'loader'
                    : queuedAction(message, working) === 'steer'
                      ? 'cornerDownRight'
                      : 'send'
                "
                :size="12"
              />
              {{ QUEUED_ACTIONS[queuedAction(message, working) ?? 'send'].label }}
            </button>
          </div>
        </li>
      </template>
    </ul>
  </div>
</template>

<style scoped>
.queue {
  box-sizing: border-box;
  max-width: 736px;
  margin: 0 auto 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: rgb(38 38 38 / 50%);
  color: var(--fg-muted);
  font-size: 12px;
  box-shadow: 0 1px 2px rgb(0 0 0 / 5%);
}

.header {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  min-height: 32px;
  padding: 0 6px;
}

.fold {
  display: flex;
  flex: 1;
  gap: 8px;
  align-items: center;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.fold:hover {
  background: #404040;
  color: var(--fg);
}

.title {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.strong {
  color: var(--fg);
  font-weight: 500;
}

.tool,
.primary,
.action {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
  height: 24px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--fg-faint);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.action {
  min-width: 24px;
  color: var(--fg);
}

.tool:hover:not(:disabled),
.action:hover:not(:disabled) {
  background: #404040;
  color: var(--fg);
}

.primary {
  background: var(--accent);
  color: var(--accent-fg);
}

.primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent) 90%, transparent);
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}

button:focus-visible {
  outline: 1.5px solid rgb(255 255 255 / 45%);
}

.reason {
  flex-basis: 100%;
  padding: 0 6px 6px;
  color: var(--fg-muted);
}

.rows {
  overflow-y: auto;
  max-height: 160px;
  margin: 0;
  padding: 0 6px 6px;
  list-style: none;
}

.rows.editing {
  max-height: 288px;
}

.row {
  position: relative;
  display: flex;
  gap: 4px;
  align-items: center;
  padding: 6px 10px;
  outline: none;
}

.row.dragged {
  opacity: 0.5;
}

.row.insert-before::before,
.row.insert-after::after {
  position: absolute;
  right: 0;
  left: 0;
  height: 2px;
  background: var(--accent);
  content: '';
}

.row.insert-before::before {
  top: 0;
}

.row.insert-after::after {
  bottom: 0;
}

.lead {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
}

.grip {
  position: absolute;
  inset: -7px -3px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--fg-muted);
  cursor: grab;
  opacity: 0;
  touch-action: none;
}

.grip:active {
  cursor: grabbing;
}

.row:hover .grip,
.row:has(:focus-visible) .grip {
  opacity: 1;
}

.row:hover .lead-icon,
.row:has(:focus-visible) .lead-icon {
  opacity: 0;
}

.text {
  flex: 1;
  min-width: 0;
}

.row:hover .text:not(.unfolded),
.row:has(:focus-visible) .text:not(.unfolded),
.row.busy .text:not(.unfolded) {
  mask-image: linear-gradient(to left, transparent 50px, #000 66px);
}

.text.unfolded {
  padding-right: 50px;
}

.line,
.full {
  margin: 0;
  color: var(--fg);
  font-size: 13px;
}

.line {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.full {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.tools {
  position: relative;
  display: flex;
  flex: none;
  gap: 1px;
  align-items: center;
}

.hover-tools {
  position: absolute;
  top: 0;
  right: calc(100% + 1px);
  bottom: 0;
  display: flex;
  gap: 1px;
  align-items: center;
  opacity: 0;
  pointer-events: none;
}

.row:hover .hover-tools,
.row:has(:focus-visible) .hover-tools,
.row.busy .hover-tools {
  opacity: 1;
  pointer-events: auto;
}

.icon-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--fg-muted);
  cursor: pointer;
}

.icon-button:hover:not(:disabled) {
  background: #404040;
  color: var(--fg);
}

.flipped {
  transform: rotate(180deg);
}

.images {
  display: inline-flex;
  gap: 3px;
  align-items: center;
  height: 24px;
  padding: 0 5px;
  color: var(--fg-muted);
}

.editor {
  padding: 6px 10px;
}

.editor-title {
  display: flex;
  gap: 6px;
  align-items: center;
  min-height: 28px;
  color: var(--fg-muted);
}

.field {
  box-sizing: border-box;
  width: 100%;
  max-height: 200px;
  padding: 8px 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--bg-input);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  line-height: 1.5;
  resize: none;
}

.field:focus {
  border-color: var(--border-focus);
  outline: none;
}

.editor-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
  margin-top: 6px;
}
</style>
