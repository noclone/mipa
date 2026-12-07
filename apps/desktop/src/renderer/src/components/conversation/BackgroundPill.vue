<script setup lang="ts">
import type { BackgroundRunStatus } from '@mipa/protocol';

defineProps<{ status: BackgroundRunStatus; label: string }>();
</script>

<template>
  <span class="pill" :class="status">
    <span v-if="status === 'running'" class="spinner" aria-hidden="true" />
    {{ label }}
  </span>
</template>

<style scoped>
.pill {
  display: flex;
  flex: none;
  gap: 5px;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid color-mix(in srgb, var(--background-work) 45%, transparent);
  border-radius: 999px;
  color: var(--background-work);
  font-size: 11px;
  line-height: 1.45;
  white-space: nowrap;
}

.pill.completed {
  border-color: rgb(255 255 255 / 10%);
  color: var(--success);
}

.pill.failed {
  border-color: var(--danger-border);
  color: var(--danger-fg);
}

.pill.stopped {
  border-color: rgb(255 255 255 / 10%);
  color: var(--fg-faint);
}

.spinner {
  box-sizing: border-box;
  width: 9px;
  height: 9px;
  border: 1.5px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
