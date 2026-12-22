<script setup lang="ts">
import { computed } from 'vue';
import { usePaneDrag } from '../ui/pane-drag';
import DropZone from './DropZone.vue';

const drag = usePaneDrag();
const target = computed(() => drag.state.value?.target ?? null);
</script>

<template>
  <DropZone v-if="target !== null" :box="target.zone" />
</template>
