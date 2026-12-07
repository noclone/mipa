<script setup lang="ts">
import type { LayoutNode, PaneId } from '@mipa/protocol';
import { computed, onBeforeUnmount, shallowRef, useTemplateRef } from 'vue';
import { useCore } from '../core/connection';
import { draggedWeights } from '../layout/separator-drag';
import PaneView from './PaneView.vue';

const props = defineProps<{ node: LayoutNode; activePaneId: PaneId }>();
const core = useCore();
const split = useTemplateRef<HTMLDivElement>('split');

const SEPARATOR_PX = 1;

interface Drag {
  readonly separator: number;
  readonly origin: number;
  readonly available: number;
  readonly startWeights: readonly number[];
}

const preview = shallowRef<number[] | null>(null);
let drag: Drag | null = null;

const weights = computed(() => (props.node.kind === 'split' ? (preview.value ?? props.node.weights) : []));
const horizontal = computed(() => props.node.kind === 'split' && props.node.direction === 'row');
const draggingClass = computed(() => (horizontal.value ? 'dragging-columns' : 'dragging-rows'));

const separatorPercent = (index: number): number =>
  Math.round(weights.value.slice(0, index).reduce((sum, weight) => sum + weight, 0) * 100);

const position = (event: PointerEvent): number => (horizontal.value ? event.clientX : event.clientY);

const start = (event: PointerEvent, separator: number): void => {
  const node = props.node;
  const element = split.value;
  if (event.button !== 0 || node.kind !== 'split' || element === null) {
    return;
  }
  event.preventDefault();
  const rect = element.getBoundingClientRect();
  const extent = horizontal.value ? rect.width : rect.height;
  drag = {
    separator,
    origin: position(event),
    available: Math.max(extent - SEPARATOR_PX * (node.children.length - 1), 1),
    startWeights: node.weights,
  };
  (event.currentTarget as Element).setPointerCapture(event.pointerId);
  document.documentElement.classList.add(draggingClass.value);
};

const move = (event: PointerEvent): void => {
  if (drag !== null) {
    preview.value = draggedWeights(drag.startWeights, drag.separator, (position(event) - drag.origin) / drag.available);
  }
};

const finish = (): void => {
  const node = props.node;
  const next = preview.value;
  const started = drag;
  drag = null;
  document.documentElement.classList.remove('dragging-columns', 'dragging-rows');
  if (started === null || node.kind !== 'split' || next === null) {
    return;
  }
  if (next.every((weight, index) => weight === started.startWeights[index])) {
    preview.value = null;
    return;
  }
  void core
    .request('split.setWeights', { splitId: node.id, weights: next })
    .catch(() => undefined)
    .finally(() => {
      preview.value = null;
    });
};

onBeforeUnmount(() => {
  if (drag !== null) {
    drag = null;
    document.documentElement.classList.remove('dragging-columns', 'dragging-rows');
  }
});
</script>

<template>
  <PaneView v-if="node.kind === 'pane'" :pane="node" :active="node.id === activePaneId" />
  <div v-else ref="split" class="split" :class="node.direction">
    <template v-for="(child, index) in node.children" :key="child.id">
      <hr
        v-if="index > 0"
        class="separator"
        :aria-orientation="node.direction === 'row' ? 'vertical' : 'horizontal'"
        :aria-valuenow="separatorPercent(index)"
        aria-valuemin="0"
        aria-valuemax="100"
        tabindex="-1"
        @pointerdown="start($event, index)"
        @pointermove="move"
        @pointerup="finish"
        @lostpointercapture="finish"
      />
      <div class="cell" :style="{ flexGrow: weights[index] }">
        <LayoutNodeView :node="child" :active-pane-id="activePaneId" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.split {
  display: flex;
  height: 100%;
  width: 100%;
}

.split.row {
  flex-direction: row;
}

.split.column {
  flex-direction: column;
}

.cell {
  flex-basis: 0;
  flex-shrink: 1;
  min-width: 0;
  min-height: 0;
}

.separator {
  position: relative;
  z-index: 1;
  flex: 0 0 1px;
  margin: 0;
  border: 0;
  background: var(--border-strong);
  touch-action: none;
  transition: background 0.1s;
}

.separator::before {
  content: '';
  position: absolute;
}

.row > .separator {
  cursor: col-resize;
}

.row > .separator::before {
  top: 0;
  bottom: 0;
  left: -3px;
  right: -3px;
}

.column > .separator {
  cursor: row-resize;
}

.column > .separator::before {
  top: -3px;
  bottom: -3px;
  left: 0;
  right: 0;
}

.separator:hover,
.separator:active {
  background: rgb(255 255 255 / 30%);
}

.separator:focus {
  outline: none;
}
</style>
