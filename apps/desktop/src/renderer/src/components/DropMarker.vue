<script setup lang="ts">
import type { Box } from '../layout/drop-zone';

defineProps<{ box: Box }>();
</script>

<template>
  <div
    class="marker"
    :style="{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }"
  />
</template>

<style scoped>
.marker {
  position: fixed;
  z-index: 15;
  border-radius: 1px;
  background: var(--accent);
  pointer-events: none;
}
</style>
