<script setup lang="ts">
import type { ConversationId, TokenUsage } from '@mipa/protocol';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { ChatBlock } from '../../conversation/chat-blocks';
import type { Threads } from '../../conversation/threads';
import { formatDuration, formatTokens, tokensDetail, totalTokens } from '../../conversation/turn-format';
import ActivityList from './ActivityList.vue';
import TurnStatus from './TurnStatus.vue';

const props = defineProps<{
  conversationId: ConversationId;
  block: Extract<ChatBlock, { kind: 'running' }>;
  cwd: string | null;
  threads: Threads;
  waiting: boolean;
  tokens: TokenUsage | null;
  compactingSince: number | null;
}>();

const TICK_MS = 1000;
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now();
  }, TICK_MS);
});

onBeforeUnmount(() => {
  if (timer !== null) {
    clearInterval(timer);
  }
});

const elapsed = computed(() =>
  props.block.startedAt === null ? null : formatDuration(now.value - props.block.startedAt),
);
const step = computed(() =>
  props.compactingSince === null
    ? { label: 'Working…', elapsed: elapsed.value }
    : { label: 'Compacting conversation…', elapsed: formatDuration(now.value - props.compactingSince) },
);
const label = computed(() => (elapsed.value === null ? 'Working…' : `Working for ${elapsed.value}`));
const tokens = computed(() =>
  props.tokens === null || totalTokens(props.tokens) === 0 ? null : formatTokens(totalTokens(props.tokens)),
);
const tokensTitle = computed(() => (props.tokens === null ? undefined : tokensDetail(props.tokens)));
</script>

<template>
  <div class="running">
    <TurnStatus :label="label" :expandable="false" :expanded="false" />
    <ActivityList :conversation-id="conversationId" :items="block.items" :cwd="cwd" :threads="threads" live />
    <div v-if="!waiting" class="working">
      <span class="spinner" aria-hidden="true" />
      <span>{{ step.label }}</span>
      <span v-if="step.elapsed !== null || tokens !== null" class="stats">
        <span v-if="step.elapsed !== null">{{ step.elapsed }}</span>
        <span v-if="step.elapsed !== null && tokens !== null" class="separator" aria-hidden="true">·</span>
        <span v-if="tokens !== null" :title="tokensTitle">{{ tokens }}</span>
      </span>
    </div>
  </div>
</template>

<style scoped>
.running {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.working {
  display: flex;
  gap: 8px;
  align-items: center;
  color: var(--fg-faint);
}

.stats {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-left: 4px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.separator {
  color: var(--fg-dim);
}

.spinner {
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  border: 1.8px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .spinner {
    animation-duration: 3s;
  }
}
</style>
