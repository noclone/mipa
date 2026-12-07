<script setup lang="ts">
import type { BranchTarget, LocalBranch, RemoteBranch } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import {
  type BranchRow,
  pickerBlocker,
  pickerRows,
  REMOTE_SEARCH_DELAY_MS,
  REMOTE_SEARCH_LIMIT,
} from '../../git/branch-picker';
import { useGitStore } from '../../git/git-store';
import { useToasts } from '../../ui/toasts';
import { type BranchPickerAnchor, useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ anchor: BranchPickerAnchor }>();
const core = useCore();
const ui = useUi();
const toasts = useToasts();
const git = useGitStore();
const input = useTemplateRef<HTMLInputElement>('input');
const list = useTemplateRef<HTMLDivElement>('list');

const FAILURE_TOAST_MS = 15000;
const WIDTH = 320;
const MARGIN = 8;

const state = git.project(props.anchor.projectId);
const status = computed(() => (state.load.value.kind === 'ready' ? state.load.value.status : null));
const query = ref('');
const locals = shallowRef<readonly LocalBranch[]>([]);
const remotes = shallowRef<readonly RemoteBranch[]>([]);
const localFailure = ref<string | null>(null);
const remoteFailure = ref<string | null>(null);
const selectedKey = ref<string | null>(null);
const now = ref(Date.now());
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let searchSerial = 0;

const blocker = computed(() => (status.value === null ? null : pickerBlocker(status.value)));
const rows = computed(() =>
  status.value?.branch == null
    ? []
    : pickerRows({
        current: status.value.branch,
        locals: locals.value,
        remotes: remotes.value,
        query: query.value,
        blocker: blocker.value,
        now: now.value,
        projects: core.workspace.value?.projects ?? [],
      }),
);
const enabledRows = computed(() => rows.value.filter((row) => !row.disabled));
const selectedRow = computed(() => enabledRows.value.find((row) => row.key === selectedKey.value) ?? null);
const optionId = (row: BranchRow): string => `branch-option-${rows.value.indexOf(row)}`;
const banners = computed(() =>
  [blocker.value?.text ?? null, localFailure.value ?? remoteFailure.value].filter((text) => text !== null),
);
const left = computed(() => Math.max(MARGIN, Math.min(props.anchor.left, window.innerWidth - WIDTH - MARGIN)));

watch(
  enabledRows,
  (enabled) => {
    if (!enabled.some((row) => row.key === selectedKey.value)) {
      selectedKey.value = enabled[0]?.key ?? null;
    }
  },
  { immediate: true },
);

const errorText = (error: unknown): string => (error instanceof Error && error.message !== '' ? error.message : '');

const searchRemotes = (): void => {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
  }
  const serial = ++searchSerial;
  searchTimer = setTimeout(() => {
    searchTimer = null;
    core
      .requestQuietly('git.remoteBranches', {
        projectId: props.anchor.projectId,
        query: query.value.trim(),
        limit: REMOTE_SEARCH_LIMIT,
      })
      .then(
        ({ branches }) => {
          if (serial === searchSerial) {
            remotes.value = branches;
            remoteFailure.value = null;
          }
        },
        () => {
          if (serial === searchSerial) {
            remoteFailure.value =
              "mipa couldn't find remote branches. You can still switch local branches or create a branch.";
          }
        },
      );
  }, REMOTE_SEARCH_DELAY_MS);
};

watch(query, searchRemotes);

onMounted(async () => {
  searchRemotes();
  core.requestQuietly('git.localBranches', { projectId: props.anchor.projectId }).then(
    ({ branches }) => {
      locals.value = branches;
      now.value = Date.now();
    },
    () => {
      localFailure.value = "mipa couldn't list local branches. Try reopening the picker.";
    },
  );
  await nextTick();
  input.value?.focus();
});

onBeforeUnmount(() => {
  searchSerial += 1;
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
  }
});

const switchTo = async (target: BranchTarget): Promise<void> => {
  const projectId = props.anchor.projectId;
  try {
    const { outcome } = await core.requestQuietly('git.switchBranch', { projectId, target });
    if (outcome.kind === 'localExists') {
      toasts.show({
        kind: 'error',
        title: "Couldn't switch branches",
        description: `A local branch named ${outcome.branch} already exists. Switch to that branch instead.`,
        durationMs: FAILURE_TOAST_MS,
        action: {
          label: `Switch to ${outcome.branch}`,
          run: () => void switchTo({ kind: 'local', name: outcome.branch }),
        },
      });
    } else if (outcome.warning !== null) {
      toasts.show({ kind: 'warning', title: outcome.warning, durationMs: FAILURE_TOAST_MS });
    }
  } catch (error) {
    toasts.show({
      kind: 'error',
      title: "Couldn't switch branches",
      description: errorText(error) || "mipa couldn't switch branches. Try again.",
      durationMs: FAILURE_TOAST_MS,
    });
  } finally {
    git.project(projectId).refresh();
  }
};

const choose = (row: BranchRow): void => {
  if (row.openProjectId !== null) {
    const projectId = row.openProjectId;
    ui.close();
    void core.request('project.activate', { projectId }).catch(() => undefined);
    return;
  }
  if (row.disabled || row.target === null) {
    return;
  }
  ui.close();
  void switchTo(row.target);
};

const moveSelection = async (delta: number): Promise<void> => {
  const enabled = enabledRows.value;
  if (enabled.length === 0) {
    return;
  }
  const index = enabled.findIndex((row) => row.key === selectedKey.value);
  const next = index === -1 ? 0 : Math.max(0, Math.min(enabled.length - 1, index + delta));
  selectedKey.value = enabled[next]?.key ?? null;
  await nextTick();
  list.value?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' });
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.isComposing) {
    return;
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    void moveSelection(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    void moveSelection(-1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (selectedRow.value !== null) {
      choose(selectedRow.value);
    }
  } else if (event.key === 'Escape') {
    event.preventDefault();
    ui.close();
  }
};
</script>

<template>
  <div class="layer">
    <button
      type="button"
      class="backdrop"
      tabindex="-1"
      aria-label="Close the branch picker"
      @mousedown.prevent="ui.close()"
      @contextmenu.prevent="ui.close()"
    />
    <div
      class="popover"
      role="dialog"
      aria-label="Switch branch"
      :style="{ left: `${left}px`, top: `${anchor.top}px` }"
      @keydown="onKeydown"
    >
      <div class="search">
        <AppIcon name="search" :size="16" class="search-icon" />
        <input
          ref="input"
          v-model="query"
          class="query"
          placeholder="Search branches"
          aria-label="Search branches"
          role="combobox"
          aria-expanded="true"
          aria-controls="branch-picker-list"
          :aria-activedescendant="selectedRow === null ? undefined : optionId(selectedRow)"
          spellcheck="false"
          autocomplete="off"
        />
      </div>
      <p v-for="text in banners" :key="text" class="banner" role="status">
        <AppIcon name="info" :size="14" class="banner-icon" />
        <span>{{ text }}</span>
      </p>
      <div id="branch-picker-list" ref="list" class="list" role="listbox" aria-label="Branches">
        <button
          v-for="row in rows"
          :id="optionId(row)"
          :key="row.key"
          type="button"
          class="row"
          role="option"
          tabindex="-1"
          :aria-selected="row.key === selectedKey"
          :aria-disabled="row.disabled"
          :data-selected="row.key === selectedKey"
          :data-disabled="row.disabled"
          :data-current="row.kind === 'current'"
          @mousemove="!row.disabled && (selectedKey = row.key)"
          @mousedown.prevent
          @click="choose(row)"
        >
          <span class="label">{{ row.label }}</span>
          <AppIcon v-if="row.kind === 'current'" name="tick" :size="12" class="current-mark" />
          <span v-else-if="row.trailing !== null" class="trailing">{{ row.trailing }}</span>
        </button>
      </div>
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

.popover {
  position: absolute;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 320px;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 8px;
  background: rgb(23 23 23);
  color: var(--fg);
  box-shadow:
    0 20px 44px rgb(0 0 0 / 42%),
    inset 0 1px 0 rgb(255 255 255 / 4%);
}

.search {
  display: flex;
  flex: none;
  align-items: center;
  padding: 4px 12px;
  border-bottom: 1px solid var(--border);
  background: rgb(38 38 38 / 30%);
}

.search-icon {
  flex: none;
  margin-right: 8px;
  opacity: 0.5;
}

.query {
  width: 100%;
  height: 40px;
  padding: 12px 0;
  box-sizing: border-box;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  line-height: 20px;
  outline: none;
}

.query::placeholder {
  color: var(--fg-muted);
}

.banner {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: flex-start;
  margin: 0;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  background: rgb(38 38 38 / 50%);
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.banner-icon {
  flex: none;
  margin-top: 1px;
}

.list {
  max-height: 300px;
  overflow-x: hidden;
  overflow-y: auto;
}

.row {
  display: flex;
  gap: 8px;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 14px;
  line-height: 20px;
  cursor: default;
  user-select: none;
}

.row[data-selected='true'] {
  background: rgb(64 64 64);
}

.row[data-disabled='true'] {
  opacity: 0.5;
  pointer-events: none;
}

.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.current-mark {
  flex: none;
}

.trailing {
  flex: none;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}
</style>
