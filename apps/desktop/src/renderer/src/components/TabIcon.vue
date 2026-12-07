<script setup lang="ts">
import type { TabIcon } from '../ui/tab-label';
import AppIcon from './AppIcon.vue';

defineProps<{ icon: TabIcon }>();
</script>

<template>
  <AppIcon :name="icon === 'diff' ? 'gitCompare' : icon" :size="13" :class="icon" />
</template>

<style scoped>
.claude {
  color: var(--claude);
}
</style>
