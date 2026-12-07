<script setup lang="ts">
import type { LineCount, LineTotals } from '@mipa/protocol';
import { computed, onBeforeUnmount, ref } from 'vue';
import { compareChips, shortRef } from '../../git/branch-compare';
import type { CompareLoad } from '../../git/compare-tracker';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ load: CompareLoad; totals: LineTotals | null }>();
const emit = defineEmits<{ retry: [] }>();

const HOVER_OPEN_MS = 200;
const HOVER_CLOSE_MS = 100;

const chips = computed(() => (props.load.kind === 'done' ? compareChips(props.load.compare) : []));
const failure = computed(() => {
  if (props.load.kind === 'failed') {
    return props.load.message;
  }
  if (props.load.kind === 'done' && props.load.compare.status !== 'ready') {
    return props.load.compare.message;
  }
  return null;
});
const total = computed(() => props.totals?.total ?? null);
const showTotals = computed(() => total.value !== null && (total.value.additions > 0 || total.value.deletions > 0));
const visible = computed(
  () => props.load.kind === 'loading' || failure.value !== null || chips.value.length > 0 || showTotals.value,
);

const format = (value: number): string => value.toLocaleString();

const describe = (count: LineCount): string =>
  [
    count.additions > 0 ? `${format(count.additions)} lines added` : null,
    count.deletions > 0 ? `${format(count.deletions)} lines deleted` : null,
  ]
    .filter((part) => part !== null)
    .join(', ');

const totalsLabel = computed(() => {
  if (props.totals === null) {
    return '';
  }
  const { tests, generated } = props.totals;
  return [
    describe(props.totals.total),
    tests.additions + tests.deletions > 0 ? ` — test code: ${describe(tests)}` : '',
    generated.additions + generated.deletions > 0 ? ` — generated: ${describe(generated)}` : '',
  ].join('');
});

const breakdown = computed(() => {
  if (props.totals === null) {
    return [];
  }
  const { total: all, tests, generated } = props.totals;
  return [
    {
      label: 'Source',
      count: {
        additions: all.additions - tests.additions - generated.additions,
        deletions: all.deletions - tests.deletions - generated.deletions,
      },
    },
    { label: 'Tests', count: tests },
    ...(generated.additions + generated.deletions > 0 ? [{ label: 'Generated', count: generated }] : []),
  ];
});

const card = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;

const schedule = (open: boolean): void => {
  if (timer !== null) {
    clearTimeout(timer);
  }
  timer = setTimeout(
    () => {
      timer = null;
      card.value = open;
    },
    open ? HOVER_OPEN_MS : HOVER_CLOSE_MS,
  );
};

onBeforeUnmount(() => {
  if (timer !== null) {
    clearTimeout(timer);
  }
});

const comparingLabel = computed(() =>
  props.load.kind === 'loading' ? `Comparing against ${shortRef(props.load.baseRef)}` : '',
);
</script>

<template>
  <div v-if="load.kind === 'loading'" class="line">
    <AppIcon name="loader" :size="12" class="spinner" />
    <span class="sr-only">{{ comparingLabel }}</span>
  </div>
  <div v-else-if="failure !== null" class="line failed">
    <span class="failure" :title="failure">{{ failure || 'Branch compare unavailable' }}</span>
    <button type="button" class="retry" title="Retry" aria-label="Retry" @click="emit('retry')">
      <AppIcon name="refresh" :size="14" />
    </button>
  </div>
  <div v-else-if="visible" class="line">
    <span v-for="chip in chips" :key="chip.text" class="chip" :title="chip.title">{{ chip.text }}</span>
    <span class="spacer" />
    <button
      v-if="showTotals && total !== null"
      type="button"
      class="totals"
      tabindex="-1"
      :aria-label="totalsLabel"
      @mouseenter="schedule(true)"
      @mouseleave="schedule(false)"
    >
      <span v-if="total.additions > 0" class="additions">+{{ format(total.additions) }}</span>
      <span v-if="total.deletions > 0" class="deletions">-{{ format(total.deletions) }}</span>
      <span v-if="card" class="card">
        <span class="card-head">
          <span class="card-title">Code breakdown</span>
          <span class="card-subtitle">Lines of code</span>
        </span>
        <span class="card-rows">
          <span v-for="row in breakdown" :key="row.label" class="card-row">
            <span class="card-label">{{ row.label }}</span>
            <span class="card-counts">
              <span class="additions">+{{ format(row.count.additions) }}</span>
              <span class="deletions">-{{ format(row.count.deletions) }}</span>
            </span>
          </span>
        </span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.line {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  height: 20px;
  color: var(--fg-muted);
  font-size: 11px;
}

.line.failed {
  height: auto;
  min-height: 20px;
}

.chip {
  flex: none;
  border-radius: 6px;
  font-variant-numeric: tabular-nums;
}

.spacer {
  flex: 1;
  min-width: 0;
}

.failure {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.retry {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}

.retry:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.totals {
  position: relative;
  display: inline-flex;
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  flex: none;
  gap: 4px;
  align-items: center;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: help;
}

.additions {
  color: var(--git-added);
}

.deletions {
  color: var(--git-deleted);
}

.card {
  position: absolute;
  display: block;
  text-align: left;
  top: calc(100% + 6px);
  right: 0;
  z-index: 5;
  min-width: 224px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: rgb(23 23 23);
  box-shadow: var(--shadow-menu);
  cursor: default;
}

.card-head {
  display: block;
  padding: 10px 12px;
  border-bottom: 1px solid rgb(255 255 255 / 4%);
}

.card-title {
  display: block;
  color: var(--fg);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.card-subtitle {
  display: block;
  margin-top: 2px;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.card-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
}

.card-row {
  display: flex;
  gap: 16px;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  line-height: 20px;
}

.card-label {
  color: var(--fg-muted);
}

.card-counts {
  display: inline-flex;
  gap: 6px;
  align-items: center;
}

.spinner {
  flex: none;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
