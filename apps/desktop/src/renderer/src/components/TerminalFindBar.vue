<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue';
import {
  isValidQuery,
  NO_RESULTS,
  type TerminalFindResults,
  type TerminalFindToggles,
  terminalFindCounter,
} from '../core/terminal-find';
import type { TerminalHost } from '../core/terminal-hosts';
import FindBar from './FindBar.vue';

const props = defineProps<{ host: TerminalHost }>();
const emit = defineEmits<{ close: [] }>();

const bar = useTemplateRef<InstanceType<typeof FindBar>>('bar');
const query = ref('');
const toggles = shallowRef<TerminalFindToggles>({ caseSensitive: false, regex: false });
const results = shallowRef<TerminalFindResults>(NO_RESULTS);
const valid = computed(() => isValidQuery(query.value, toggles.value));
const counter = computed(() => terminalFindCounter(query.value, valid.value, results.value));

const stopResults = props.host.onFindResults((next) => {
  results.value = next;
});

const run = (direction: 'next' | 'previous', incremental = false): void => {
  if (query.value === '' || !valid.value) {
    props.host.clearFind();
    results.value = NO_RESULTS;
    return;
  }
  props.host.find(query.value, toggles.value, direction, incremental);
};

watch([query, toggles], () => run('next', true));

const focus = (): void => {
  bar.value?.focus();
};

onBeforeUnmount(() => {
  stopResults();
  props.host.clearFind();
});

defineExpose({ focus });
</script>

<template>
  <FindBar
    ref="bar"
    v-model:query="query"
    placeholder="Search..."
    :counter="counter"
    :can-step="results.count > 0"
    :toggles="toggles"
    @toggles="toggles = $event"
    @next="run('next')"
    @previous="run('previous')"
    @close="emit('close')"
  />
</template>
