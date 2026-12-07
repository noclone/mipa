<script setup lang="ts">
import type { DiffLine } from '../../conversation/diff';

defineProps<{ lines: readonly DiffLine[] }>();

const MARKS = { context: ' ', added: '+', removed: '-' } as const;
</script>

<template>
  <div class="diff">
    <template v-for="(line, index) in lines" :key="index">
      <div v-if="line.kind === 'skipped'" class="line skipped">{{ line.count > 0 ? `⋯ ${line.count} unchanged` : '⋯' }}</div>
      <div v-else class="line" :class="line.kind"><span class="mark">{{ MARKS[line.kind] }}</span>{{ line.text }}</div>
    </template>
  </div>
</template>

<style scoped>
.diff {
  padding: 6px 0;
  overflow-x: auto;
  color: var(--fg-soft);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.45;
}

.line {
  padding: 0 12px;
  white-space: pre;
}

.mark {
  display: inline-block;
  width: 1.4em;
  color: var(--fg-faint);
  user-select: none;
}

.added {
  background: var(--diff-added);
}

.removed {
  background: var(--diff-removed);
}

.added .mark {
  color: var(--success);
}

.removed .mark {
  color: var(--danger-fg);
}

.skipped {
  color: var(--fg-faint);
  font-style: italic;
}
</style>
