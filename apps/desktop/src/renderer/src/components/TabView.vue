<script setup lang="ts">
import { activePaneId, layoutPanes, type Tab } from '@mipa/protocol';
import { computed } from 'vue';
import LayoutNodeView from './LayoutNodeView.vue';
import PaneView from './PaneView.vue';

const props = defineProps<{ tab: Tab }>();

const active = computed(() => activePaneId(props.tab));
const zoomed = computed(() =>
  props.tab.zoomedPaneId === null
    ? null
    : (layoutPanes(props.tab.root).find((pane) => pane.id === props.tab.zoomedPaneId) ?? null),
);
</script>

<template>
  <div class="tab-view">
    <PaneView v-if="zoomed !== null" :pane="zoomed" :active="zoomed.id === active" />
    <LayoutNodeView v-else :node="tab.root" :active-pane-id="active" />
  </div>
</template>

<style scoped>
.tab-view {
  box-sizing: border-box;
  flex: 1;
  min-height: 0;
}
</style>
