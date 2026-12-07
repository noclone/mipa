<script setup lang="ts">
import { TASK_STATUS_LABELS, type WaitingTask } from '../../conversation/background';
import ConversationStatusIcon from '../ConversationStatusIcon.vue';
import BackgroundPill from './BackgroundPill.vue';

defineProps<{ label: string; tasks: readonly WaitingTask[] }>();
const emit = defineEmits<{ reveal: [toolUseId: string] }>();

const show = (task: WaitingTask): void => {
  if (task.toolUseId !== null) {
    emit('reveal', task.toolUseId);
  }
};
</script>

<template>
  <div class="awaiting" role="status">
    <div class="head">
      <ConversationStatusIcon state="background" :label="label" />
      <span>{{ label }}</span>
    </div>
    <ul class="entries">
      <li v-for="task in tasks" :key="task.id">
        <button
          type="button"
          class="entry"
          :disabled="task.toolUseId === null"
          :title="task.toolUseId === null ? task.label : `Show ${task.label || task.name}`"
          @click="show(task)"
        >
          <span class="name">{{ task.name }}</span>
          <span v-if="task.label !== ''" class="label">{{ task.label }}</span>
          <BackgroundPill class="state" :status="task.status" :label="TASK_STATUS_LABELS[task.status]" />
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.awaiting {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--fg-faint);
}

.head {
  display: flex;
  gap: 8px;
  align-items: center;
}

.entries {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0 0 0 14px;
  list-style: none;
}

.entry {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.entry:disabled {
  cursor: default;
}

.entry:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.entry:hover:not(:disabled) {
  background: var(--bg-hover);
}

.name {
  flex: none;
  color: #e6e6e6;
  font-weight: 500;
}

.label {
  min-width: 0;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.state {
  margin-left: auto;
}
</style>
