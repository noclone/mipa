<script setup lang="ts">
import type { BranchCommits, GitCommit } from '@mipa/protocol';
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef } from 'vue';
import { useCore } from '../../core/connection';
import {
  type ChangeScope,
  COMMIT_FILTER_THRESHOLD,
  commitDetail,
  filterCommits,
  SCOPE_COMMIT_LIMIT,
  sameScope,
  shortRef,
} from '../../git/branch-compare';
import { type ScopeMenuModel, useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ menu: ScopeMenuModel }>();
const ui = useUi();
const core = useCore();
const panel = useTemplateRef<HTMLDivElement>('panel');

const MARGIN = 8;
const WIDTH = 340;

type CommitsLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly result: BranchCommits };

const commits = shallowRef<CommitsLoad>({ kind: 'loading' });
const filter = ref('');
const now = Date.now();
const position = ref({ left: props.menu.left, top: props.menu.top });

const loaded = computed(() => (commits.value.kind === 'ready' ? commits.value.result.commits : []));
const shown = computed(() => filterCommits(loaded.value, filter.value));
const heading = computed(() =>
  commits.value.kind === 'ready' && commits.value.result.mode === 'branch' ? 'Commits on this branch' : 'Recent commits',
);
const showFilter = computed(() => loaded.value.length > COMMIT_FILTER_THRESHOLD || filter.value !== '');
const footer = computed(() => {
  if (commits.value.kind === 'loading') {
    return 'Loading commits…';
  }
  if (commits.value.kind === 'failed') {
    return "Couldn't load commits.";
  }
  if (shown.value.length > 0) {
    return null;
  }
  if (filter.value.trim() !== '') {
    return 'No matching commits';
  }
  return commits.value.result.mode === 'branch' ? 'No commits on this branch yet' : 'No commits yet';
});

const focusables = (): HTMLElement[] => [
  ...(panel.value?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"]), .filter') ?? []),
];

const load = (): void => {
  commits.value = { kind: 'loading' };
  core
    .requestQuietly('git.branchCommits', {
      projectId: props.menu.projectId,
      baseRef: props.menu.baseRef,
      limit: SCOPE_COMMIT_LIMIT,
    })
    .then(
      (result) => {
        commits.value = { kind: 'ready', result };
      },
      () => {
        commits.value = { kind: 'failed' };
      },
    );
};

onMounted(async () => {
  load();
  await nextTick();
  const element = panel.value;
  if (element === null) {
    return;
  }
  const rect = element.getBoundingClientRect();
  position.value = {
    left: Math.max(MARGIN, Math.min(props.menu.left, window.innerWidth - rect.width - MARGIN)),
    top: Math.max(MARGIN, Math.min(props.menu.top, window.innerHeight - rect.height - MARGIN)),
  };
  (element.querySelector<HTMLElement>('[aria-checked="true"]') ?? element).focus();
});

const moveFocus = (delta: number): void => {
  const entries = focusables();
  if (entries.length === 0) {
    return;
  }
  const current = entries.indexOf(document.activeElement as HTMLElement);
  const next = current === -1 ? (delta > 0 ? 0 : entries.length - 1) : (current + delta + entries.length) % entries.length;
  entries[next]?.focus();
};

const choose = (scope: ChangeScope): void => {
  ui.close();
  props.menu.choose(scope);
};

const run = (action: () => void): void => {
  ui.close();
  action();
};

const isCurrent = (scope: ChangeScope): boolean => sameScope(scope, props.menu.current);
const commitScope = (commit: GitCommit): ChangeScope => ({ kind: 'commit', commit });

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveFocus(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveFocus(-1);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    ui.close();
  } else if (event.key === 'Tab') {
    event.preventDefault();
    moveFocus(event.shiftKey ? -1 : 1);
  }
};

const onFilterKey = (event: KeyboardEvent): void => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Escape' && event.key !== 'Tab') {
    event.stopPropagation();
  }
};
</script>

<template>
  <div class="layer">
    <button
      type="button"
      class="backdrop"
      tabindex="-1"
      aria-label="Close the menu"
      @mousedown.prevent="ui.close()"
      @contextmenu.prevent="ui.close()"
    />
    <div
      ref="panel"
      class="menu"
      role="menu"
      tabindex="-1"
      :style="{ left: `${position.left}px`, top: `${position.top}px`, width: `min(${WIDTH}px, calc(100vw - 16px))` }"
      @keydown="onKeydown"
      @contextmenu.prevent
    >
      <template v-if="menu.baseRef !== null">
        <button
          type="button"
          class="item"
          role="menuitem"
          tabindex="-1"
          @click="run(menu.changeBase)"
          @mousemove="($event.currentTarget as HTMLElement).focus()"
        >
          <span class="label">Compare to {{ shortRef(menu.baseRef) }}</span>
          <AppIcon name="chevronsUpDown" :size="12" class="trailing-icon" />
        </button>
        <hr class="separator" />
      </template>
      <button
        type="button"
        class="item radio"
        role="menuitemradio"
        tabindex="-1"
        :aria-checked="isCurrent({ kind: 'all' })"
        @click="choose({ kind: 'all' })"
        @mousemove="($event.currentTarget as HTMLElement).focus()"
      >
        <span class="dot-box"><span v-if="isCurrent({ kind: 'all' })" class="dot" /></span>
        <span class="text">
          <span class="title">All changes</span>
          <span class="detail">{{ menu.allDetail }}</span>
        </span>
      </button>
      <button
        type="button"
        class="item radio"
        role="menuitemradio"
        tabindex="-1"
        :aria-checked="isCurrent({ kind: 'uncommitted' })"
        @click="choose({ kind: 'uncommitted' })"
        @mousemove="($event.currentTarget as HTMLElement).focus()"
      >
        <span class="dot-box"><span v-if="isCurrent({ kind: 'uncommitted' })" class="dot" /></span>
        <span class="text">
          <span class="title">Uncommitted</span>
          <span class="detail">{{ menu.uncommittedDetail }}</span>
        </span>
      </button>
      <hr class="separator" />
      <div class="heading">{{ heading }}</div>
      <div v-if="showFilter" class="filter-box">
        <input
          v-model="filter"
          class="filter"
          placeholder="Filter commits"
          aria-label="Filter commits"
          spellcheck="false"
          @keydown="onFilterKey"
        />
      </div>
      <div class="commits">
        <button
          v-for="commit in shown"
          :key="commit.hash"
          type="button"
          class="item radio"
          role="menuitemradio"
          tabindex="-1"
          :aria-checked="isCurrent(commitScope(commit))"
          @click="choose(commitScope(commit))"
          @mousemove="($event.currentTarget as HTMLElement).focus()"
        >
          <span class="dot-box"><span v-if="isCurrent(commitScope(commit))" class="dot" /></span>
          <span class="text">
            <span class="title">{{ commit.subject }}</span>
            <span class="detail">{{ commitDetail(commit, now) }}</span>
          </span>
        </button>
      </div>
      <p v-if="footer !== null" class="footer">{{ footer }}</p>
      <button
        v-if="commits.kind === 'failed'"
        type="button"
        class="item"
        role="menuitem"
        tabindex="-1"
        @click="load"
        @mousemove="($event.currentTarget as HTMLElement).focus()"
      >
        <span class="label">Retry</span>
      </button>
      <hr class="separator" />
      <button
        type="button"
        class="item"
        role="menuitem"
        tabindex="-1"
        @click="run(menu.openGraph)"
        @mousemove="($event.currentTarget as HTMLElement).focus()"
      >
        <AppIcon name="gitGraph" :size="14" class="leading-icon" />
        <span class="label">Older history in Git Graph</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.layer {
  position: fixed;
  inset: 0;
  z-index: 20;
}

.backdrop {
  position: absolute;
  inset: 0;
  border: 0;
  background: transparent;
  cursor: default;
}

.menu {
  position: absolute;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  max-height: calc(100vh - 16px);
  padding: 6px;
  overflow-x: hidden;
  overflow-y: auto;
  border: 1px solid rgb(255 255 255 / 9%);
  border-radius: 12px;
  background: rgb(23 23 23);
  color: var(--fg);
  box-shadow: 0 12px 32px rgb(0 0 0 / 45%);
}

.menu:focus {
  outline: none;
}

.item {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-height: 24px;
  padding: 4px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  line-height: 16px;
  text-align: left;
  cursor: default;
  user-select: none;
}

.item:focus {
  outline: none;
  background: rgb(255 255 255 / 14%);
}

.item.radio {
  position: relative;
  align-items: flex-start;
  padding-left: 32px;
}

.dot-box {
  position: absolute;
  top: 4px;
  left: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 9999px;
  background: currentcolor;
}

.text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.title,
.detail,
.label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.label {
  flex: 1;
  min-width: 0;
}

.detail {
  color: var(--fg-muted);
  font-size: 11px;
  line-height: 16px;
}

.trailing-icon,
.leading-icon {
  flex: none;
  color: var(--fg-muted);
}

.heading {
  padding: 5px 10px 3px;
  color: var(--fg-muted);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
}

.filter-box {
  padding: 0 6px 4px;
}

.filter {
  box-sizing: border-box;
  width: 100%;
  height: 24px;
  padding: 0 8px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  outline: none;
}

.filter::placeholder {
  color: var(--fg-muted);
}

.filter:focus-visible {
  border-color: var(--ring);
}

.footer {
  margin: 0;
  padding: 4px 10px;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.separator {
  flex: none;
  height: 1px;
  margin: 5px -6px;
  border: 0;
  background: rgb(255 255 255 / 10%);
}
</style>
