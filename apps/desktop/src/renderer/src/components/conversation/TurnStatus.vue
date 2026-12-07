<script setup lang="ts">
import AppIcon from '../AppIcon.vue';

defineProps<{ label: string; expandable: boolean; expanded: boolean }>();
const emit = defineEmits<{ toggle: [] }>();
</script>

<template>
  <button
    v-if="expandable"
    type="button"
    class="turn-status expandable"
    :aria-expanded="expanded"
    :aria-label="`${label}, toggle the turn details`"
    @click="emit('toggle')"
  >
    <span>{{ label }}</span>
    <AppIcon name="chevronRight" :size="13" class="chevron" :class="{ expanded }" />
  </button>
  <div v-else class="turn-status">
    <span>{{ label }}</span>
  </div>
</template>

<style scoped>
.turn-status {
  display: flex;
  gap: 4px;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-height: 32px;
  padding: 0;
  border: 0;
  border-bottom: 1px solid var(--border);
  background: transparent;
  color: var(--fg-faint);
  font-variant-numeric: tabular-nums;
  text-align: left;
}

.expandable {
  cursor: pointer;
}

.expandable:hover {
  color: var(--fg-strong);
}

.expandable:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.chevron {
  transition: transform 120ms ease;
}

.chevron.expanded {
  transform: rotate(90deg);
}
</style>
