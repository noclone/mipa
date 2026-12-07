<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { BASE_REF_SEARCH_DELAY_MS, BASE_REF_SEARCH_LIMIT, baseRefLabels, fullBaseRef, shortRef } from '../../git/branch-compare';
import { useToasts } from '../../ui/toasts';
import { type BaseRefChoice, useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ choice: BaseRefChoice }>();
const ui = useUi();
const core = useCore();
const toasts = useToasts();
const input = useTemplateRef<HTMLInputElement>('input');

const MIN_QUERY = 2;

const query = ref('');
const searching = ref(false);
const results = shallowRef<readonly string[]>([]);
let timer: ReturnType<typeof setTimeout> | null = null;
let serial = 0;

const current = computed(() => props.choice.pinned ?? props.choice.fallback);
const currentFull = computed(() => (current.value === null ? null : fullBaseRef(current.value)));
const status = computed(() => {
  if (props.choice.pinned !== null) {
    return 'Pinned for this repo';
  }
  return props.choice.fallback === null ? 'Pick a base branch below' : `Following primary branch (${shortRef(props.choice.fallback)})`;
});
const labels = computed(() => baseRefLabels(results.value));
const searched = computed(() => query.value.trim().length >= MIN_QUERY);

watch(query, (value) => {
  if (timer !== null) {
    clearTimeout(timer);
  }
  const trimmed = value.trim();
  const mine = ++serial;
  if (trimmed.length < MIN_QUERY) {
    searching.value = false;
    results.value = [];
    return;
  }
  searching.value = true;
  timer = setTimeout(() => {
    timer = null;
    core
      .requestQuietly('git.searchBaseRefs', {
        projectId: props.choice.projectId,
        query: trimmed,
        limit: BASE_REF_SEARCH_LIMIT,
      })
      .then(
        ({ refs }) => {
          if (mine === serial) {
            results.value = refs;
            searching.value = false;
          }
        },
        () => {
          if (mine === serial) {
            results.value = [];
            searching.value = false;
          }
        },
      );
  }, BASE_REF_SEARCH_DELAY_MS);
});

onMounted(() => input.value?.focus());

onBeforeUnmount(() => {
  serial += 1;
  if (timer !== null) {
    clearTimeout(timer);
  }
});

const apply = (baseRef: string | null): void => {
  ui.close();
  core.requestQuietly('project.setBaseRef', { projectId: props.choice.projectId, baseRef }).catch((error: unknown) => {
    toasts.show({
      kind: 'error',
      title: "Couldn't change the base ref",
      description: error instanceof Error ? error.message : null,
    });
  });
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && !event.defaultPrevented) {
    event.preventDefault();
    ui.close();
  }
};
</script>

<template>
  <div class="layer">
    <button type="button" class="backdrop" tabindex="-1" aria-label="Close" @mousedown.prevent="ui.close()" />
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="base-ref-title" @keydown="onKeydown">
      <div class="header">
        <h2 id="base-ref-title" class="title">Change Base Ref</h2>
        <p class="description">Pick the branch compare target for this repository.</p>
      </div>
      <div class="body">
        <div class="current-row">
          <div>
            <div class="current">{{ current === null ? 'No default base ref' : shortRef(current) }}</div>
            <p class="hint">{{ status }}</p>
            <p v-if="choice.remoteCount > 1" class="hint">
              Multiple remotes detected. Type a remote name (e.g. <code>upstream</code>) or a full ref (e.g.
              <code>upstream/main</code>) to scope results.
            </p>
          </div>
          <button type="button" class="outline" :disabled="choice.pinned === null" @click="apply(null)">
            Use Primary
          </button>
        </div>
        <input
          ref="input"
          v-model="query"
          class="search"
          placeholder="Search branches by name..."
          aria-label="Search branches by name"
          spellcheck="false"
          autocomplete="off"
        />
        <p v-if="searching" class="hint">Searching branches...</p>
        <template v-else-if="searched">
          <div v-if="results.length > 0" class="results">
            <div class="results-inner">
              <button
                v-for="candidate in results"
                :key="candidate"
                type="button"
                class="result"
                :class="{ current: candidate === currentFull }"
                @click="apply(candidate)"
              >
                <span class="result-label">{{ labels.get(candidate) }}</span>
                <span v-if="candidate === currentFull" class="tag">Current</span>
              </button>
            </div>
          </div>
          <p v-else class="hint">No matching branches found.</p>
        </template>
      </div>
      <button type="button" class="close" aria-label="Close" @click="ui.close()">
        <AppIcon name="cross" :size="16" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.layer {
  position: fixed;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.backdrop {
  position: absolute;
  inset: 0;
  border: 0;
  background: rgb(0 0 0 / 55%);
  cursor: default;
}

.dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
  box-sizing: border-box;
  width: min(512px, calc(100vw - 32px));
  max-height: min(85vh, 36rem);
  padding: 24px;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 10px;
  background: rgb(23 23 23 / 96%);
  color: var(--fg);
  box-shadow:
    0 24px 72px rgb(0 0 0 / 55%),
    inset 0 1px 0 rgb(255 255 255 / 6%);
}

.header {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 8px;
}

.title {
  margin: 0;
  padding-right: 32px;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.description,
.hint {
  margin: 0;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.hint code {
  font-family: var(--font-mono);
}

.body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  margin: -4px;
  padding: 4px;
  overflow-y: auto;
}

.current-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.current {
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
}

.outline {
  flex: none;
  height: 32px;
  padding: 0 12px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
}

.outline:disabled {
  opacity: 0.5;
  cursor: default;
}

.search {
  box-sizing: border-box;
  width: 100%;
  max-width: 448px;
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

.search:focus-visible {
  border-color: var(--ring);
  box-shadow: 0 0 0 3px rgb(115 115 115 / 50%);
}

.results {
  max-height: min(12rem, 40vh);
  overflow-x: hidden;
  overflow-y: auto;
  border: 1px solid rgb(255 255 255 / 4%);
  border-radius: 8px;
}

.results-inner {
  padding: 4px;
}

.result {
  display: flex;
  align-items: center;
  justify-content: space-between;
  box-sizing: border-box;
  width: 100%;
  padding: 8px 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}

.result:hover {
  background: rgb(38 38 38 / 60%);
}

.result.current {
  background: rgb(64 64 64);
}

.result-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tag {
  flex: none;
  font-size: 10px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
}

.close {
  position: absolute;
  top: 16px;
  right: 16px;
  display: flex;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: var(--fg);
  opacity: 0.7;
  cursor: pointer;
}

.close:hover {
  opacity: 1;
}

.outline:focus-visible,
.result:focus-visible,
.close:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
.outline:hover:not(:disabled) {
  background: rgb(255 255 255 / 7.5%);
}
</style>
