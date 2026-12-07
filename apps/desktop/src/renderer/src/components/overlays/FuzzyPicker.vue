<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, useTemplateRef, watch } from 'vue';
import { fuzzyFilter } from '../../keyboard/fuzzy';
import type { PickerItem } from '../../ui/picker';
import AppIcon from '../AppIcon.vue';
import OverlayFrame from './OverlayFrame.vue';

const props = defineProps<{
  label: string;
  placeholder: string;
  items: readonly PickerItem[];
  empty: string;
  initialQuery?: string;
}>();
const emit = defineEmits<{ choose: [id: string]; dismiss: [] }>();

const query = ref(props.initialQuery ?? '');
const selected = ref(0);
const input = useTemplateRef<HTMLInputElement>('input');
const list = useTemplateRef<HTMLDivElement>('list');
const listId = useId();
const optionId = (index: number): string => `${listId}-${index}`;

const results = computed(() => fuzzyFilter(props.items, query.value, (item) => item.label));

const segments = (label: string, positions: readonly number[]): { text: string; match: boolean }[] => {
  const marked = new Set(positions);
  const parts: { text: string; match: boolean }[] = [];
  [...label].forEach((character, index) => {
    const match = marked.has(index);
    const last = parts.at(-1);
    if (last !== undefined && last.match === match) {
      last.text += character;
    } else {
      parts.push({ text: character, match });
    }
  });
  return parts;
};

watch(results, () => {
  selected.value = 0;
});

watch(selected, async (index) => {
  await nextTick();
  list.value?.children[index]?.scrollIntoView({ block: 'nearest' });
});

onMounted(() => input.value?.focus());

const move = (delta: number): void => {
  const count = results.value.length;
  if (count > 0) {
    selected.value = (selected.value + delta + count) % count;
  }
};

const choose = (index: number): void => {
  const result = results.value[index];
  if (result !== undefined) {
    emit('choose', result.item.id);
  }
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    move(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    move(-1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    choose(selected.value);
  }
};
</script>

<template>
  <OverlayFrame :label="label" @dismiss="emit('dismiss')">
    <div class="query-row">
      <AppIcon name="search" class="search" />
      <input
        ref="input"
      v-model="query"
      class="query"
      type="text"
      spellcheck="false"
      :placeholder="placeholder"
      :aria-label="placeholder"
      role="combobox"
      aria-autocomplete="list"
      :aria-expanded="results.length > 0"
      :aria-controls="listId"
      :aria-activedescendant="results.length > 0 ? optionId(selected) : undefined"
      @keydown="onKeydown"
      />
    </div>
    <div v-if="results.length > 0" :id="listId" ref="list" class="results" role="listbox" :aria-label="label">
      <div
        v-for="(result, index) in results"
        :id="optionId(index)"
        :key="result.item.id"
        role="option"
        tabindex="-1"
        class="result"
        :class="{ selected: index === selected }"
        :aria-selected="index === selected"
        @mousemove="selected = index"
        @mousedown.prevent="choose(index)"
      >
        <span class="label">
          <template v-for="(segment, part) in segments(result.item.label, result.match.positions)" :key="part">
            <mark v-if="segment.match">{{ segment.text }}</mark>
            <template v-else>{{ segment.text }}</template>
          </template>
          <span v-if="result.item.current" class="current">current</span>
        </span>
        <span v-if="result.item.detail" class="detail">{{ result.item.detail }}</span>
        <span v-if="result.item.hints?.length" class="hints">
          <kbd v-for="hint in result.item.hints" :key="hint">{{ hint }}</kbd>
        </span>
      </div>
    </div>
    <p v-else class="none">{{ empty }}</p>
  </OverlayFrame>
</template>

<style scoped>
.query-row {
  display: flex;
  flex: none;
  gap: 10px;
  align-items: center;
  height: 46px;
  padding: 0 14px;
  border-bottom: 1px solid var(--border);
}

.search {
  color: var(--fg-faint);
}

.query {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  outline: none;
}

.query::placeholder {
  color: var(--fg-dim);
}

.results {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px;
  overflow-y: auto;
}

.result {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  min-height: 32px;
  box-sizing: border-box;
  padding: 0 10px;
  border-radius: 8px;
  color: var(--fg-soft);
  cursor: pointer;
}

.result.selected {
  background: var(--bg-selected);
  color: var(--fg);
}

.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

mark {
  background: transparent;
  color: var(--fg-strong);
  font-weight: 600;
}

.current {
  margin-left: 8px;
  padding: 0 6px;
  border-radius: 999px;
  background: rgb(255 255 255 / 8%);
  color: var(--fg-muted);
  font-size: 11px;
}

.detail {
  max-width: 45%;
  overflow: hidden;
  color: var(--fg-faint);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hints {
  display: flex;
  gap: 4px;
}

.none {
  margin: 0;
  padding: 14px 16px;
  color: var(--fg-muted);
}
</style>
