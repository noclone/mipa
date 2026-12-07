<script setup lang="ts">
import { computed } from 'vue';
import { drawGraphRow, type GraphColor, type GraphRow, ROW_HEIGHT } from '../../git/graph-lanes';

const props = defineProps<{ row: GraphRow; visibleWidth: number }>();

const MIDDLE = ROW_HEIGHT / 2;

const drawing = computed(() => drawGraphRow(props.row, props.visibleWidth));

const colorOf = (color: GraphColor): string => `var(--graph-${color})`;
</script>

<template>
  <svg
    class="graph-row"
    aria-hidden="true"
    :width="drawing.width"
    :height="ROW_HEIGHT"
    :viewBox="`0 0 ${drawing.width} ${ROW_HEIGHT}`"
  >
    <path
      v-for="path in drawing.paths"
      :key="path.d"
      :d="path.d"
      fill="none"
      :stroke="colorOf(path.color)"
      stroke-linecap="round"
      stroke-width="1"
    />
    <template v-if="drawing.circle !== null">
      <template v-if="drawing.circle.kind === 'head'">
        <circle
          :cx="drawing.circle.x"
          :cy="MIDDLE"
          r="6.5"
          :fill="colorOf(drawing.circle.color)"
          stroke="var(--bg)"
          stroke-width="1.5"
        />
        <circle :cx="drawing.circle.x" :cy="MIDDLE" r="1.5" fill="var(--bg)" />
      </template>
      <template v-else-if="drawing.circle.kind === 'merge'">
        <circle :cx="drawing.circle.x" :cy="MIDDLE" r="4.5" :fill="colorOf(drawing.circle.color)" />
        <circle :cx="drawing.circle.x" :cy="MIDDLE" r="2" fill="var(--bg)" />
      </template>
      <circle v-else :cx="drawing.circle.x" :cy="MIDDLE" r="3.5" :fill="colorOf(drawing.circle.color)" />
    </template>
  </svg>
</template>

<style scoped>
.graph-row {
  display: block;
  flex: none;
  overflow: visible;
}
</style>
