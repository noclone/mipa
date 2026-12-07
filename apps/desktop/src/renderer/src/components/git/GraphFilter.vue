<script setup lang="ts">
import type { GitHistoryScope, GitRef, ProjectId, RefName } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ projectId: ProjectId; selection: GitHistoryScope }>();
const emit = defineEmits<{ change: [scope: GitHistoryScope] }>();

const SEARCH_DELAY_MS = 150;

const core = useCore();
const root = useTemplateRef<HTMLDivElement>('root');
const firstScope = useTemplateRef<HTMLButtonElement>('firstScope');
const draft = ref<readonly RefName[] | null>(null);
const query = ref('');
const refs = ref<readonly GitRef[]>([]);
const error = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | null = null;
let serial = 0;

const open = computed(() => draft.value !== null);
const label = computed(() =>
  props.selection === 'head' ? 'Current branch' : props.selection === 'all' ? 'All branches' : 'Chosen branches',
);
const chosen = computed(() => new Set(draft.value ?? []));

const loadRefs = (): void => {
  const current = ++serial;
  core.requestQuietly('git.refs', { projectId: props.projectId, query: query.value }).then(
    (result) => {
      if (current === serial) {
        refs.value = result.refs;
        error.value = null;
      }
    },
    (failure: unknown) => {
      if (current === serial) {
        error.value = failure instanceof Error ? failure.message : String(failure);
      }
    },
  );
};

watch(query, () => {
  if (timer !== null) {
    clearTimeout(timer);
  }
  timer = setTimeout(loadRefs, SEARCH_DELAY_MS);
});

const onOutside = (event: PointerEvent): void => {
  if (event.target instanceof Node && root.value?.contains(event.target) !== true) {
    close(true);
  }
};

const close = (apply: boolean): void => {
  const selected = draft.value;
  draft.value = null;
  query.value = '';
  window.removeEventListener('pointerdown', onOutside, true);
  if (apply && selected !== null) {
    const next: GitHistoryScope = selected.length === 0 ? 'all' : [...selected];
    if (JSON.stringify(next) !== JSON.stringify(props.selection)) {
      emit('change', next);
    }
  }
};

const toggleOpen = async (): Promise<void> => {
  if (open.value) {
    close(true);
    return;
  }
  draft.value = Array.isArray(props.selection) ? [...props.selection] : [];
  loadRefs();
  window.addEventListener('pointerdown', onOutside, true);
  await nextTick();
  firstScope.value?.focus();
};

const choose = (scope: 'all' | 'head'): void => {
  draft.value = null;
  query.value = '';
  window.removeEventListener('pointerdown', onOutside, true);
  if (scope !== props.selection) {
    emit('change', scope);
  }
};

const toggleRef = (id: RefName): void => {
  const next = new Set(draft.value ?? []);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  draft.value = [...next].sort();
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(false);
  }
};

onBeforeUnmount(() => {
  if (timer !== null) {
    clearTimeout(timer);
  }
  window.removeEventListener('pointerdown', onOutside, true);
});
</script>

<template>
  <div ref="root" class="graph-filter">
    <button type="button" class="trigger" :aria-expanded="open" @click="toggleOpen" @keydown="onKeydown">
      {{ label }}
    </button>
    <div v-if="open" class="popover" role="dialog" aria-label="Branches to show" @keydown="onKeydown">
      <div class="scopes">
        <button ref="firstScope" type="button" class="scope" @click="choose('all')">All branches</button>
        <button type="button" class="scope" @click="choose('head')">Current branch</button>
      </div>
      <input v-model="query" class="search" type="text" placeholder="Search branches and tags" />
      <p v-if="error !== null" class="error">{{ error }}</p>
      <div class="refs">
        <label v-for="entry in refs" :key="entry.id" class="ref">
          <input type="checkbox" class="native" :checked="chosen.has(entry.id)" @change="toggleRef(entry.id)" />
          <span class="box" :class="{ checked: chosen.has(entry.id) }" aria-hidden="true">
            <AppIcon v-if="chosen.has(entry.id)" name="check" :size="12" />
          </span>
          <span class="name">{{ entry.name }}</span>
        </label>
      </div>
    </div>
  </div>
</template>

<style scoped>
.graph-filter {
  position: relative;
  min-width: 0;
}

.trigger {
  height: 32px;
  padding: 0 12px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
}

.trigger:hover {
  background: rgb(255 255 255 / 8%);
}

.popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 15;
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  width: 320px;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 8px;
  background: rgb(0 0 0 / 72%);
  backdrop-filter: blur(24px);
  box-shadow: 0 24px 44px rgb(0 0 0 / 50%);
}

.scopes {
  display: flex;
  gap: 8px;
}

.scope {
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
}

.scope:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.scope:hover {
  background: var(--graph-selected);
}

.search {
  box-sizing: border-box;
  width: 100%;
  height: 36px;
  padding: 4px 12px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  outline: none;
}

.search::placeholder {
  color: var(--fg-muted);
}

.search:focus {
  border-color: var(--ring);
}

.error {
  margin: 0;
  padding: 0 8px;
  color: var(--danger-fg);
  font-size: 12px;
}

.refs {
  max-height: 288px;
  overflow: auto;
}

.ref {
  position: relative;
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px 8px;
  border-radius: 4px;
  font-size: 12px;
  line-height: 16px;
  cursor: pointer;
}

.ref:hover {
  background: var(--graph-selected);
}

.native {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.box {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  border: 1px solid rgb(172 172 172 / 60%);
  border-radius: 4px;
  background: var(--bg);
}

.box.checked {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-fg);
}

.native:focus-visible + .box {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
