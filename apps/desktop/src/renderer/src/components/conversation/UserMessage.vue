<script setup lang="ts">
import type { ConversationId, ConversationItem } from '@mipa/protocol';
import { computed } from 'vue';
import { messageSegments } from '../../conversation/image-references';
import { formatFullTime, formatTime } from '../../conversation/turn-format';
import AppIcon from '../AppIcon.vue';
import CopyButton from './CopyButton.vue';
import ImagePill from './ImagePill.vue';
import ImageThumb from './ImageThumb.vue';

const props = defineProps<{
  conversationId: ConversationId;
  item: Extract<ConversationItem, { kind: 'user' }>;
  rewindable: boolean;
  canRewind: boolean;
}>();
const emit = defineEmits<{ rewind: [] }>();

const time = computed(() => (props.item.at === null ? null : formatTime(props.item.at, Date.now())));
const fullTime = computed(() => (props.item.at === null ? undefined : formatFullTime(props.item.at)));
const files = computed(() =>
  props.item.attachments.flatMap((attachment) => (attachment.kind === 'file' ? [attachment.path] : [])),
);
const images = computed(() =>
  props.item.attachments.flatMap((attachment, index) =>
    attachment.kind === 'image' ? [{ key: index, name: attachment.name ?? 'Attached image' }] : [],
  ),
);
const segments = computed(() => messageSegments(props.item.text, images.value.length));
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const isoTime = computed(() => (props.item.at === null ? undefined : new Date(props.item.at).toISOString()));
</script>

<template>
  <div class="message">
    <div v-if="item.attachments.length > 0" class="attachments">
      <ImageThumb
        v-for="(image, index) in images"
        :key="image.key"
        :conversation-id="conversationId"
        :item-id="item.id"
        :index="index"
        :label="image.name"
      />
      <span v-for="path in files" :key="path" class="file" :title="path">
        <AppIcon name="file" :size="13" />
        <span class="file-name">{{ baseName(path) }}</span>
      </span>
    </div>
    <div v-if="item.text !== ''" class="bubble">
      <template v-for="(segment, index) in segments" :key="index">
        <ImagePill v-if="segment.kind === 'image'" :label="`Image #${segment.number}`" :missing="false" />
        <template v-else>{{ segment.text }}</template>
      </template>
    </div>
    <div class="actions">
      <time v-if="time !== null" class="time" :datetime="isoTime" :title="fullTime">{{ time }}</time>
      <CopyButton :text="item.text" label="Copy the message" />
      <button
        v-if="rewindable"
        type="button"
        class="icon-button action"
        :disabled="!canRewind"
        :title="canRewind ? 'Rewind to before this message' : 'Stop the agent to rewind'"
        aria-label="Rewind to before this message"
        @click="emit('rewind')"
      >
        <AppIcon name="rewind" :size="13" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.message {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  align-self: flex-end;
  gap: 2px;
  max-width: 80%;
  margin-bottom: -10px;
}

.attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
  margin-bottom: 4px;
}

.file {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  max-width: 240px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-raised);
  color: var(--fg-soft);
  font-size: 12px;
}

.file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bubble {
  padding: 9px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-raised);
  white-space: pre-wrap;
  word-break: break-word;
}

.actions {
  display: flex;
  gap: 2px;
  align-items: center;
  opacity: 0;
  transition: opacity 120ms ease;
}

.message:hover .actions,
.message:focus-within .actions {
  opacity: 1;
}

.time {
  margin-right: 4px;
  color: var(--fg-faint);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.action {
  width: 24px;
  height: 24px;
  color: var(--fg-faint);
}

.action:disabled {
  opacity: 0.4;
  cursor: default;
}

.action:disabled:hover {
  background: transparent;
  color: var(--fg-faint);
}
</style>
