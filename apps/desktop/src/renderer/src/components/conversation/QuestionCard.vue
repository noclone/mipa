<script setup lang="ts">
import type { ConversationItem } from '@mipa/protocol';
import AppIcon from '../AppIcon.vue';

defineProps<{ item: Extract<ConversationItem, { kind: 'question' }> }>();

const DECISIONS = { declined: 'Skipped', cancelled: 'No longer needed' } as const;
</script>

<template>
  <div v-if="item.decision === null" class="awaiting">
    <AppIcon name="chat" :size="13" class="awaiting-icon" />
    <span class="awaiting-label">Awaiting user input:</span>
    <span class="awaiting-text">{{ item.questions.map((question) => question.question).join(' · ') }}</span>
  </div>
  <div v-else class="question-card">
    <template v-if="item.decision === 'answered' && item.answers !== null">
      <div v-for="question in item.questions" :key="question.question" class="answered">
        <span class="text">{{ question.question }}</span>
        <span class="answer">{{ item.answers[question.question] }}</span>
      </div>
    </template>
    <template v-else>
      <div v-for="question in item.questions" :key="question.question" class="answered">
        <span class="text">{{ question.question }}</span>
      </div>
      <div v-if="item.decision === 'declined' || item.decision === 'cancelled'" class="decision">
        {{ DECISIONS[item.decision] }}
      </div>
    </template>
  </div>
</template>

<style scoped>
.awaiting {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  color: var(--fg-faint);
}

.awaiting-icon {
  flex: none;
}

.awaiting-label {
  flex: none;
}

.awaiting-text {
  overflow: hidden;
  color: var(--fg-soft);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.question-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid rgb(255 255 255 / 8%);
  border-radius: var(--radius-lg);
  background: var(--bg-card);
}

.answered {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.text {
  font-weight: 600;
}

.answer {
  color: var(--fg-muted);
}

.decision {
  color: var(--fg-faint);
  font-size: 12px;
}
</style>
