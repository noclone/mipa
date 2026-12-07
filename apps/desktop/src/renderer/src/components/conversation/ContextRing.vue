<script setup lang="ts">
import type { ContextUsage } from '@mipa/protocol';
import { computed } from 'vue';
import { contextFraction, contextLabel } from '../../conversation/context-usage';

const props = defineProps<{ context: ContextUsage }>();

const RADIUS = 7;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const label = computed(() => contextLabel(props.context));
const filled = computed(() => contextFraction(props.context) * CIRCUMFERENCE);
</script>

<template>
  <span class="ring" role="img" :title="label" :aria-label="label">
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle class="track" cx="9" cy="9" :r="RADIUS" />
      <circle
        class="fill"
        cx="9"
        cy="9"
        :r="RADIUS"
        :stroke-dasharray="`${filled} ${CIRCUMFERENCE}`"
        transform="rotate(-90 9 9)"
      />
    </svg>
  </span>
</template>

<style scoped>
.ring {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 28px;
}

circle {
  fill: none;
  stroke-width: 2.4;
}

.track {
  stroke: rgb(255 255 255 / 14%);
}

.fill {
  stroke: var(--fg-muted);
  stroke-linecap: round;
}
</style>
