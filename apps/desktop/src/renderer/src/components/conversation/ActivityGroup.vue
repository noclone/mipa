<script setup lang="ts">
import type { ConversationId } from '@mipa/protocol';
import { computed, ref, watch } from 'vue';
import { type ActivitySegment, activitySummary, segmentTools, type ToolCategory } from '../../conversation/activity';
import { useCardReveal } from '../../conversation/card-reveal';
import type { Threads } from '../../conversation/threads';
import { toolDisplayName } from '../../conversation/tool-summary';
import AppIcon, { type IconName } from '../AppIcon.vue';
import ConversationItemView from './ConversationItemView.vue';
import ImageThumb from './ImageThumb.vue';

const props = defineProps<{
  conversationId: ConversationId;
  segment: Extract<ActivitySegment, { kind: 'tools' }>;
  cwd: string | null;
  threads: Threads;
  live: boolean;
}>();

const ICONS: Readonly<Record<ToolCategory | 'mixed', IconName>> = {
  command: 'squareTerminal',
  read: 'file',
  search: 'search',
  fileChange: 'pencil',
  webSearch: 'globe',
  browser: 'globe',
  agent: 'bot',
  plan: 'list',
  integration: 'plug',
  other: 'wrench',
  mixed: 'wrench',
};

const open = ref(false);
const reveal = useCardReveal();
const tools = computed(() => segmentTools(props.segment));
const summary = computed(() => activitySummary(tools.value, props.live, props.cwd));
const failed = computed(() => tools.value.some((tool) => tool.status === 'failed'));
const done = computed(() => !props.live && tools.value.every((tool) => tool.status !== 'running'));

watch(
  () => reveal?.path.value,
  () => {
    if (reveal?.includes(props.segment.items.map((item) => item.id)) === true) {
      open.value = true;
    }
  },
  { immediate: true },
);

const images = computed(() =>
  tools.value.flatMap((tool) =>
    tool.images.map((_image, index) => ({
      key: `${tool.id}:${index}`,
      toolUseId: tool.id,
      index,
      label: `Image ${index + 1} from ${toolDisplayName(tool.name)}`,
    })),
  ),
);
</script>

<template>
  <div class="group">
    <button type="button" class="row" :aria-expanded="open" @click="open = !open">
      <AppIcon :name="ICONS[summary.category]" :size="14" class="kind" />
      <span class="label">{{ summary.label }}</span>
      <span v-if="summary.detail !== null" class="detail">{{ summary.detail }}</span>
      <AppIcon v-if="done && failed" name="cross" :size="12" class="mark failed" role="img" aria-label="Failed" />
      <AppIcon v-else-if="done" name="check" :size="12" class="mark" role="img" aria-label="Completed" />
      <AppIcon name="chevronRight" :size="12" class="chevron" :class="{ open }" />
    </button>
    <div v-if="images.length > 0" class="images">
      <ImageThumb
        v-for="image in images"
        :key="image.key"
        :conversation-id="conversationId"
        :item-id="image.toolUseId"
        :index="image.index"
        :label="image.label"
      />
    </div>
    <div v-if="open" class="items">
      <ConversationItemView
        v-for="item in segment.items"
        :key="item.id"
        :conversation-id="conversationId"
        :item="item"
        :cwd="cwd"
        :threads="threads"
      />
    </div>
  </div>
</template>

<style scoped>
.group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.row {
  display: flex;
  gap: 8px;
  align-items: center;
  width: fit-content;
  max-width: 100%;
  min-height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-faint);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.row:hover {
  color: var(--fg-muted);
}

.row:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.kind {
  flex: none;
}

.label {
  flex: none;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-dim);
  font-family: var(--font-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mark {
  flex: none;
  color: var(--fg-faint);
}

.mark.failed {
  color: var(--danger);
}

.chevron {
  flex: none;
  opacity: 0;
  transition: transform 0.1s;
}

.row:hover .chevron,
.row:focus-visible .chevron,
.chevron.open {
  opacity: 1;
}

.chevron.open {
  transform: rotate(90deg);
}

.images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-left: 22px;
}

.items {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: 22px;
}
</style>
