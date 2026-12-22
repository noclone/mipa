<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { findHighlights } from '../ui/find-highlights';
import { findCounter, findRanges, firstFromTop, stepIndex } from '../ui/text-find';
import FindBar from './FindBar.vue';

const props = defineProps<{
  owner: string;
  placeholder: string;
  root: HTMLElement | null;
  scroller: HTMLElement | null;
}>();
const emit = defineEmits<{ close: []; reveal: [] }>();

const REFRESH_DELAY_MS = 150;

const bar = useTemplateRef<InstanceType<typeof FindBar>>('bar');
const query = ref('');
const matches = shallowRef<Range[]>([]);
const active = ref(-1);
const highlights = findHighlights();
const counter = computed(() => findCounter(query.value, matches.value.length, active.value));
let observer: MutationObserver | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

const show = (): void => {
  highlights.show(props.owner, matches.value, matches.value[active.value] ?? null);
};

const reveal = (): void => {
  const range = matches.value[active.value];
  const scroller = props.scroller;
  if (range === undefined || scroller === null) {
    return;
  }
  const box = range.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  if (box.top < view.top || box.bottom > view.bottom) {
    emit('reveal');
    scroller.scrollTop += box.top - view.top - scroller.clientHeight / 2;
  }
};

const search = (): void => {
  matches.value = props.root === null ? [] : findRanges(props.root, query.value);
  const viewTop = props.scroller?.getBoundingClientRect().top ?? 0;
  active.value = firstFromTop(
    matches.value.map((range) => range.getBoundingClientRect().bottom),
    viewTop,
  );
  show();
  reveal();
};

const refresh = (): void => {
  if (query.value === '' || props.root === null) {
    return;
  }
  const previous = active.value;
  matches.value = findRanges(props.root, query.value);
  active.value = matches.value.length === 0 ? -1 : Math.min(Math.max(previous, 0), matches.value.length - 1);
  show();
};

const scheduleRefresh = (): void => {
  if (refreshTimer === null) {
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refresh();
    }, REFRESH_DELAY_MS);
  }
};

const step = (direction: 1 | -1): void => {
  if (matches.value.length === 0) {
    return;
  }
  active.value = stepIndex(matches.value.length, active.value, direction);
  show();
  reveal();
};

watch(query, search);

const focus = (): void => {
  bar.value?.focus();
};

onMounted(() => {
  if (props.root !== null) {
    observer = new MutationObserver(scheduleRefresh);
    observer.observe(props.root, { childList: true, subtree: true, characterData: true });
  }
  focus();
});

onBeforeUnmount(() => {
  observer?.disconnect();
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
  }
  highlights.clear(props.owner);
});

defineExpose({ focus });
</script>

<template>
  <FindBar
    ref="bar"
    v-model:query="query"
    :placeholder="placeholder"
    :counter="counter"
    :can-step="matches.length > 0"
    @next="step(1)"
    @previous="step(-1)"
    @close="emit('close')"
  />
</template>
