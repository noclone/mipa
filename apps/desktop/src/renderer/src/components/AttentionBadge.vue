<script setup lang="ts">
import type { BadgeReason } from '../conversation/attention';
import ConversationStatusIcon from './ConversationStatusIcon.vue';

withDefaults(defineProps<{ reason: BadgeReason | null; size?: number }>(), { size: 7 });

const LABELS = {
  waiting: 'An agent waits for you',
  finished: 'An agent finished',
  background: 'An agent waits on background tasks',
} as const;
</script>

<template>
  <span
    v-if="reason === 'background'"
    class="icon"
    :title="LABELS[reason]"
    role="status"
    :style="{ width: `${size + 5}px`, height: `${size + 5}px` }"
  >
    <ConversationStatusIcon state="background" :label="LABELS[reason]" />
  </span>
  <span
    v-else-if="reason !== null"
    class="badge"
    :class="reason"
    :style="{ width: `${size}px`, height: `${size}px` }"
    :title="LABELS[reason]"
    role="status"
    :aria-label="LABELS[reason]"
  />
</template>

<style scoped>
.badge {
  flex: none;
  border-radius: 50%;
  align-self: center;
}

.waiting {
  background: var(--waiting);
}

.finished {
  background: var(--finished);
}

.icon {
  display: flex;
  flex: none;
  align-self: center;
  align-items: center;
  justify-content: center;
}

.icon :deep(svg) {
  width: 100%;
  height: 100%;
}
</style>
