<script setup lang="ts">
import type { Box } from '../layout/drop-zone';

defineProps<{ box: Box }>();
</script>

<template>
  <div
    class="indicator"
    :style="{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }"
  />
</template>

<style scoped>
.indicator {
  position: fixed;
  z-index: 15;
  box-sizing: border-box;
  border: 2px solid var(--accent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  pointer-events: none;
}
</style>
