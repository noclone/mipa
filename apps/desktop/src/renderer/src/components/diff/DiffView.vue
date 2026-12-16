<script setup lang="ts">
import type { DiffTarget, FileDiff, GitChange, PaneId, ProjectId, RelativePath } from '@mipa/protocol';
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { paneLocation } from '../../core/selectors';
import { diffContent } from '../../diff/diff-sides';
import { absolutePath, useFileActions } from '../../explorer/file-actions';
import { lineTotals, sortChanges } from '../../git/change-rows';
import { useGitStore } from '../../git/git-store';
import { shortHash } from '../../git/graph-actions';
import { useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';
import type MonacoDiffComponent from './MonacoDiff.vue';
import SubmoduleCommits from './SubmoduleCommits.vue';

const MonacoDiff = defineAsyncComponent(() => import('./MonacoDiff.vue'));

const props = defineProps<{ paneId: PaneId; target: DiffTarget; active: boolean }>();
const core = useCore();
const git = useGitStore();
const ui = useUi();
const actions = useFileActions();
const view = useTemplateRef<HTMLDivElement>('view');
const single = useTemplateRef<InstanceType<typeof MonacoDiffComponent>>('single');

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly files: readonly FileDiff[]; readonly changes: readonly GitChange[] | null }
  | { readonly kind: 'failed'; readonly message: string };

const load = shallowRef<Load>({ kind: 'loading' });
const inline = ref(props.target.kind !== 'section');
const collapsed = ref<ReadonlySet<RelativePath>>(new Set());

const project = computed(() => {
  const state = core.workspace.value;
  return state === null ? null : (paneLocation(state, props.paneId)?.project ?? null);
});
const projectId = computed<ProjectId | null>(() => project.value?.id ?? null);
const targetKey = computed(() => JSON.stringify(props.target));
const files = computed(() => (load.value.kind === 'ready' ? sortChanges(load.value.files) : []));
const singlePath = computed((): RelativePath | null =>
  props.target.kind === 'file' ||
  props.target.kind === 'commitFile' ||
  props.target.kind === 'branchFile' ||
  props.target.kind === 'submoduleFile'
    ? props.target.path
    : null,
);
const singleFile = computed(() => singlePath.value !== null);
const file = computed(() => (singleFile.value ? (files.value[0] ?? null) : null));
const fileContent = computed(() => (file.value === null ? null : diffContent(file.value)));
const fileLabel = computed(() => {
  switch (props.target.kind) {
    case 'commitFile':
      return 'commit diff';
    case 'branchFile':
      return 'branch diff';
    case 'file':
      return props.target.section === 'staged' ? 'staged diff' : 'diff';
    case 'submoduleFile':
      return 'diff';
    default:
      return null;
  }
});
const countLabel = computed(() => {
  const count = `${files.value.length} changed ${files.value.length === 1 ? 'file' : 'files'}`;
  return props.target.kind === 'commit' ? `${count} in ${shortHash(props.target.commit)}` : count;
});
const filePath = computed(() =>
  singlePath.value !== null && project.value !== null ? absolutePath(project.value.rootPath, singlePath.value) : null,
);
const allCollapsed = computed(
  () => files.value.length > 0 && files.value.every((entry) => collapsed.value.has(entry.path)),
);

let serial = 0;

const fetchDiff = (): void => {
  const id = projectId.value;
  if (id === null) {
    return;
  }
  const current = ++serial;
  const target = props.target;
  const changes =
    target.kind === 'commit'
      ? core.requestQuietly('git.commitFiles', { projectId: id, commit: target.commit }).then((result) => result.files)
      : target.kind === 'branch'
        ? core
            .requestQuietly('git.branchFiles', { projectId: id, mergeBase: target.mergeBase, head: target.head })
            .then((result) => result.files)
        : Promise.resolve(null);
  Promise.all([core.requestQuietly('git.diff', { projectId: id, target }), changes]).then(
    ([result, listed]) => {
      if (current === serial) {
        load.value = { kind: 'ready', files: result.files, changes: listed };
      }
    },
    (error: unknown) => {
      if (current === serial) {
        load.value = { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
      }
    },
  );
};

watch([projectId, targetKey], fetchDiff, { immediate: true });

const stopChanges = git.onChanged((changed) => {
  if (changed === projectId.value) {
    fetchDiff();
  }
});
onBeforeUnmount(stopChanges);

const listedChanges = computed((): readonly GitChange[] => {
  if (props.target.kind === 'commit' || props.target.kind === 'branch') {
    return load.value.kind === 'ready' ? (load.value.changes ?? []) : [];
  }
  if (props.target.kind !== 'section' && props.target.kind !== 'submodule') {
    return [];
  }
  const status = git.current.value?.load.value;
  if (status?.kind !== 'ready' || status.status === null) {
    return [];
  }
  if (props.target.kind === 'submodule') {
    const submodule = props.target.submodule;
    return status.status.submodules.find((entry) => entry.path === submodule)?.changes ?? [];
  }
  return props.target.section === 'staged' ? status.status.staged : status.status.changes;
});

const blocks = computed(() =>
  files.value.map((entry) => {
    const change = listedChanges.value.find((candidate) => candidate.path === entry.path);
    return {
      file: entry,
      content: diffContent(entry),
      totals: change === undefined ? { additions: 0, deletions: 0 } : lineTotals([change]),
    };
  }),
);

const openFile = (path: RelativePath): void => {
  if (project.value !== null) {
    void actions.open(project.value.rootPath, path);
  }
};

const toggleCollapsed = (path: RelativePath): void => {
  const next = new Set(collapsed.value);
  if (next.has(path)) {
    next.delete(path);
  } else {
    next.add(path);
  }
  collapsed.value = next;
};

const toggleAll = (): void => {
  collapsed.value = allCollapsed.value ? new Set() : new Set(files.value.map((entry) => entry.path));
};

const focusView = (): void => {
  if (!props.active || ui.overlay.value !== null) {
    return;
  }
  if (single.value !== null) {
    single.value.focus();
  } else if (view.value !== null && !view.value.contains(document.activeElement)) {
    view.value.focus();
  }
};

watch([() => props.active, ui.focusRequest, () => load.value.kind], () => void nextTick(focusView), {
  immediate: true,
});
</script>

<template>
  <div ref="view" class="diff-view" tabindex="-1">
    <template v-if="singleFile">
      <header class="file-header">
        <span class="path" :title="filePath ?? undefined">{{ filePath }} ({{ fileLabel }})</span>
        <div class="tools">
          <button
            type="button"
            class="icon-button"
            title="Open file"
            aria-label="Open file"
            @click="singlePath !== null && openFile(singlePath)"
          >
            <AppIcon name="fileText" :size="14" />
          </button>
          <button
            type="button"
            class="icon-button"
            :class="{ on: !inline }"
            :title="inline ? 'Switch to side-by-side view' : 'Switch to inline view'"
            :aria-label="inline ? 'Switch to side-by-side view' : 'Switch to inline view'"
            :aria-pressed="!inline"
            @click="inline = !inline"
          >
            <AppIcon name="columns" :size="14" />
          </button>
          <button
            type="button"
            class="icon-button"
            title="Previous change"
            aria-label="Previous change"
            :disabled="file === null"
            @click="single?.goTo('previous')"
          >
            <AppIcon name="arrowUp" :size="14" />
          </button>
          <button
            type="button"
            class="icon-button"
            title="Next change"
            aria-label="Next change"
            :disabled="file === null"
            @click="single?.goTo('next')"
          >
            <AppIcon name="arrowDown" :size="14" />
          </button>
        </div>
      </header>
      <p v-if="load.kind === 'failed'" class="notice">{{ load.message }}</p>
      <p v-else-if="load.kind === 'ready' && file === null" class="notice">No changes.</p>
      <template v-else-if="file !== null && fileContent !== null">
        <SubmoduleCommits v-if="file.submodule !== null" :move="file.submodule" />
        <p v-if="fileContent.kind === 'notice'" class="notice">{{ fileContent.message }}</p>
        <MonacoDiff
          v-else
          ref="single"
          class="editor"
          :path="file.path"
          :original="fileContent.original"
          :modified="fileContent.modified"
          :inline="inline"
          :fit="false"
        />
      </template>
    </template>
    <template v-else>
      <header class="section-header">
        <span class="count">{{ countLabel }}</span>
        <div class="tools">
          <button type="button" class="text-button" :disabled="files.length === 0" @click="toggleAll">
            {{ allCollapsed ? 'Expand All' : 'Collapse All' }}
          </button>
          <button type="button" class="toggle-button" :aria-pressed="inline" @click="inline = !inline">
            {{ inline ? 'Side by Side' : 'Inline' }}
          </button>
        </div>
      </header>
      <div v-if="target.kind === 'commit'" class="commit-summary">
        <span class="commit-subject" :title="target.subject">{{ target.subject }}</span>
        <span class="commit-hash">{{ shortHash(target.commit) }}</span>
      </div>
      <div class="blocks">
        <p v-if="load.kind === 'failed'" class="notice">{{ load.message }}</p>
        <p v-else-if="load.kind === 'ready' && files.length === 0" class="notice">No changes.</p>
        <section v-for="{ file: entry, content, totals } in blocks" :key="entry.path" class="block">
          <header class="block-header">
            <span class="block-path" :title="entry.path">{{ entry.path }}</span>
            <span class="counts">
              <span v-if="totals.additions > 0" class="additions">+{{ totals.additions }}</span>
              <span v-if="totals.deletions > 0" class="deletions">-{{ totals.deletions }}</span>
            </span>
            <button
              type="button"
              class="icon-button small"
              title="Open file"
              aria-label="Open file"
              @click="openFile(entry.path)"
            >
              <AppIcon name="externalLink" :size="13" />
            </button>
            <button
              type="button"
              class="icon-button small"
              :title="collapsed.has(entry.path) ? 'Expand' : 'Collapse'"
              :aria-label="collapsed.has(entry.path) ? 'Expand' : 'Collapse'"
              :aria-expanded="!collapsed.has(entry.path)"
              @click="toggleCollapsed(entry.path)"
            >
              <AppIcon :name="collapsed.has(entry.path) ? 'chevronRight' : 'chevronDown'" :size="13" />
            </button>
          </header>
          <template v-if="!collapsed.has(entry.path)">
            <SubmoduleCommits v-if="entry.submodule !== null" :move="entry.submodule" />
            <p v-if="content.kind === 'notice'" class="notice block-notice">{{ content.message }}</p>
            <MonacoDiff
              v-else
              :path="entry.path"
              :original="content.original"
              :modified="content.modified"
              :inline="inline"
              fit
            />
          </template>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.diff-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  outline: none;
}

.file-header,
.section-header {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
  height: 32px;
  box-sizing: border-box;
  padding: 0 calc(var(--pane-overlay-right) + 4px) 0 14px;
  border-bottom: 1px solid var(--border);
}

.section-header {
  height: 36px;
}

.path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.commit-summary {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: flex-start;
  justify-content: space-between;
  min-width: 0;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}

.commit-subject {
  min-width: 0;
  overflow: hidden;
  color: var(--fg);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.commit-hash {
  flex: none;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 20px;
}

.count {
  flex: 1;
  color: var(--fg-soft);
  font-size: 12px;
}

.tools {
  display: flex;
  flex: none;
  gap: 2px;
  align-items: center;
}

.section-header .tools {
  gap: 8px;
}

.icon-button {
  width: 26px;
  height: 26px;
}

.icon-button.small {
  width: 22px;
  height: 22px;
}

.icon-button:disabled {
  color: var(--fg-dim);
  cursor: default;
}

.icon-button:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--fg);
}

.icon-button.on {
  background: var(--bg-selected);
  color: var(--fg);
}

.text-button,
.toggle-button {
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--fg-soft);
  font-size: 12px;
  cursor: pointer;
}

.toggle-button {
  min-width: 96px;
  border: 1px solid var(--border-strong);
}

.text-button:disabled {
  color: var(--fg-dim);
  cursor: default;
}

.text-button:hover:not(:disabled),
.toggle-button:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.editor {
  flex: 1 1 0;
  min-height: 0;
}

.blocks {
  flex: 1;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}

.block {
  border-bottom: 1px solid var(--border);
}

.block-header {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  gap: 6px;
  align-items: center;
  height: 30px;
  padding: 0 16px 0 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-card);
}

.block-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--fg-soft);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.counts {
  display: flex;
  gap: 4px;
  font-family: var(--font-mono);
  font-size: 11px;
}

.additions {
  color: var(--git-added);
}

.deletions {
  color: var(--git-deleted);
}

.notice {
  margin: 16px;
  color: var(--fg-faint);
  font-size: 12px;
}

.block-notice {
  margin: 10px 16px;
}
</style>
