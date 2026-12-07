<script setup lang="ts">
import type { OngoingState } from '../conversation/ongoing';

defineProps<{ state: OngoingState; label: string }>();
</script>

<template>
  <svg class="status" :class="state" width="14" height="14" viewBox="0 0 14 14" role="img" :aria-label="label">
    <title>{{ label }}</title>
    <path
      v-if="state === 'idle'"
      d="M3 7.2l2.6 2.6L11 4.4"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <template v-else-if="state === 'working'">
      <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-opacity="0.25" stroke-width="1.8" />
      <path class="arc" d="M7 2a5 5 0 0 1 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    </template>
    <circle v-else-if="state === 'finished'" cx="7" cy="7" r="3.5" fill="currentColor" />
    <template v-else-if="state === 'background'">
      <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="1.6" />
      <path
        d="M7 4.2V7l1.9 1.3"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>
    <template v-else>
      <circle cx="7" cy="7" r="6" fill="currentColor" />
      <path d="M7 3.8v3.6" stroke="var(--bg-sidebar)" stroke-width="1.6" stroke-linecap="round" />
      <circle cx="7" cy="9.9" r="0.95" fill="var(--bg-sidebar)" />
    </template>
  </svg>
</template>

<style scoped>
.status {
  flex: none;
}

.idle {
  color: var(--success);
  opacity: 0.8;
}

.working {
  color: var(--running);
}

.working .arc {
  transform-origin: 7px 7px;
  animation: spin 0.9s linear infinite;
}

.finished {
  color: var(--finished);
}

.background {
  color: var(--background-work);
}

.waiting {
  color: var(--waiting);
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .working .arc {
    animation-duration: 3s;
  }
}
</style>
