<script setup lang="ts">
import type { ConversationId, ConversationItem, PermissionAnswer } from '@mipa/protocol';
import { computed } from 'vue';
import { toolDisplayName } from '../../conversation/tool-summary';
import { useCore } from '../../core/connection';

const props = defineProps<{
  conversationId: ConversationId;
  item: Extract<ConversationItem, { kind: 'permission' }>;
}>();
const core = useCore();

const DECISIONS = {
  allow: 'Allowed',
  allowAlways: 'Always allowed',
  deny: 'Denied',
  cancelled: 'No longer needed',
} as const;

const decision = computed(() => (props.item.decision === null ? null : DECISIONS[props.item.decision]));

const answer = (value: PermissionAnswer): void => {
  void core
    .request('conversation.answerPermission', {
      conversationId: props.conversationId,
      requestId: props.item.id,
      answer: value,
    })
    .catch(() => undefined);
};
</script>

<template>
  <div class="permission" :class="{ pending: item.decision === null }">
    <div class="title">{{ toolDisplayName(item.title) }}</div>
    <div v-if="item.description !== null" class="description">{{ item.description }}</div>
    <div v-if="decision === null" class="actions">
      <button type="button" class="button" :class="{ primary: !item.defaultToNo }" @click="answer('allow')">Allow</button>
      <button v-if="item.canAlwaysAllow" type="button" class="button" @click="answer('allowAlways')">Always allow</button>
      <button type="button" class="button" :class="{ primary: item.defaultToNo }" @click="answer('deny')">Deny</button>
    </div>
    <div v-else class="decision" :class="item.decision">{{ decision }}</div>
  </div>
</template>

<style scoped>
.permission {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid rgb(255 255 255 / 8%);
  border-radius: var(--radius-lg);
  background: var(--bg-card);
}

.permission.pending {
  border-color: var(--waiting-border);
}

.title {
  font-weight: 600;
}

.description {
  color: var(--fg-muted);
  white-space: pre-wrap;
  word-break: break-word;
}

.actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.decision {
  color: var(--fg-faint);
  font-size: 12px;
}

.decision.deny {
  color: var(--danger-fg);
}
</style>
