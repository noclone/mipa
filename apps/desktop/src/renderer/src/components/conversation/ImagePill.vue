<script setup lang="ts">
import AppIcon from '../AppIcon.vue';

defineProps<{ label: string; missing: boolean }>();
</script>

<template>
  <span class="pill" :class="{ missing }">
    <span class="pill-icon"><AppIcon name="image" :size="13" /></span>
    <span>{{ label }}</span>
  </span>
</template>

<style scoped>
.pill {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  margin: 0 1px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-chip);
  color: var(--fg-soft);
  font-size: 12px;
  line-height: 20px;
  vertical-align: middle;
  white-space: nowrap;
  user-select: none;
}

.pill-icon {
  display: inline-flex;
}

.missing {
  color: var(--fg-dim);
  text-decoration: line-through;
}
</style>
