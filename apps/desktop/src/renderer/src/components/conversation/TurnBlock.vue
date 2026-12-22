<script setup lang="ts">
import type { ConversationId, ConversationItem } from '@mipa/protocol';
import { computed, ref, watch } from 'vue';
import { useCardReveal } from '../../conversation/card-reveal';
import type { ChatBlock } from '../../conversation/chat-blocks';
import type { Threads } from '../../conversation/threads';
import { turnFiles } from '../../conversation/turn-files';
import {
  formatFullTime,
  formatTime,
  formatTokens,
  tokensDetail,
  totalTokens,
  turnLabel,
} from '../../conversation/turn-format';
import ActivityList from './ActivityList.vue';
import ConversationItemView from './ConversationItemView.vue';
import CopyButton from './CopyButton.vue';
import TurnFilesView from './TurnFiles.vue';
import TurnStatus from './TurnStatus.vue';

const props = defineProps<{
  conversationId: ConversationId;
  block: Extract<ChatBlock, { kind: 'turn' }>;
  cwd: string | null;
  threads: Threads;
}>();

const open = ref(false);
const label = computed(() => turnLabel(props.block.turn));
const endedAt = computed(() => props.block.turn.endedAt);
const time = computed(() => (endedAt.value === null ? null : formatTime(endedAt.value, Date.now())));
const fullTime = computed(() => (endedAt.value === null ? undefined : formatFullTime(endedAt.value)));
const isoTime = computed(() => (endedAt.value === null ? undefined : new Date(endedAt.value).toISOString()));
const tokens = computed(() => formatTokens(totalTokens(props.block.turn.tokens)));
const answerText = computed(() =>
  props.block.answer.length === 0 ? null : props.block.answer.map((item) => item.text).join('\n\n'),
);
const tokensTitle = computed(() => tokensDetail(props.block.turn.tokens));

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;
const toolsIn = (items: readonly ConversationItem[]): ToolItem[] =>
  items.flatMap((item) => (item.kind === 'tool' ? [item, ...toolsIn(props.threads.childrenOf(item.id))] : []));
const changes = computed(() => turnFiles(toolsIn([...props.block.details, ...props.block.background])));
const reveal = useCardReveal();

watch(
  () => reveal?.path.value,
  () => {
    if (reveal?.includes(props.block.details.map((item) => item.id)) === true) {
      open.value = true;
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="turn">
    <TurnStatus :label="label" :expandable="block.details.length > 0" :expanded="open" @toggle="open = !open" />
    <div v-if="open" class="details">
      <ActivityList
        :conversation-id="conversationId"
        :items="block.details"
        :cwd="cwd"
        :threads="threads"
        :live="false"
      />
    </div>
    <ConversationItemView
      v-for="item in block.background"
      :key="item.id"
      :conversation-id="conversationId"
      :item="item"
      :cwd="cwd"
      :threads="threads"
    />
    <ConversationItemView
      v-for="item in block.answer"
      :key="item.id"
      :conversation-id="conversationId"
      :item="item"
      :cwd="cwd"
      :threads="threads"
    />
    <ConversationItemView
      v-for="item in block.notices"
      :key="item.id"
      :conversation-id="conversationId"
      :item="item"
      :cwd="cwd"
      :threads="threads"
    />
    <div class="footer" :class="{ 'with-copy': answerText !== null }">
      <CopyButton v-if="answerText !== null" :text="answerText" label="Copy the answer" />
      <time v-if="time !== null" :datetime="isoTime" :title="fullTime">{{ time }}</time>
      <span v-if="time !== null" class="separator" aria-hidden="true">·</span>
      <span :title="tokensTitle">{{ tokens }}</span>
    </div>
    <TurnFilesView
      v-if="changes.files.length > 0"
      :conversation-id="conversationId"
      :changes="changes"
      :cwd="cwd"
    />
  </div>
</template>

<style scoped>
.turn {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.details {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-left: 12px;
  border-left: 2px solid var(--border-strong);
}

.footer {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: -8px 0 0;
  color: var(--fg-faint);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.footer.with-copy {
  margin-left: -4px;
}

.separator {
  color: var(--fg-dim);
}
</style>
