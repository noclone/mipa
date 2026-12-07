<script setup lang="ts">
import { computed } from 'vue';
import { usePaneDrag } from '../ui/pane-drag';

const drag = usePaneDrag();
const target = computed(() => drag.state.value?.target ?? null);
</script>

<template>
  <div
    v-if="target !== null"
    class="indicator"
    :class="target.kind"
    :style="{
      left: `${target.zone.left}px`,
      top: `${target.zone.top}px`,
      width: `${target.zone.width}px`,
      height: `${target.zone.height}px`,
    }"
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
