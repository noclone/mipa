<script setup lang="ts">
import { FILE_SEARCH_LIMIT, type Project, type RelativePath } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, useTemplateRef, watch } from 'vue';
import { EXPLORER_ELEMENT_CLASS, useExplorerPanel } from '../../explorer/explorer-panel';
import { searchRows, type TreeKey, type TreeRow, treeKeyAction, treeRows } from '../../explorer/explorer-tree';
import { useFileActions } from '../../explorer/file-actions';
import { useFileExplorer } from '../../explorer/file-explorer';
import { entryIconUrl } from '../../explorer/file-icon-urls';
import { entryIcon } from '../../explorer/file-icons';
import { explorerDecorations } from '../../git/change-rows';
import { useGitStore } from '../../git/git-store';
import { useContextMenus } from '../../ui/context-menus';
import { useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ project: Project }>();

const explorer = useFileExplorer();
const panel = useExplorerPanel();
const actions = useFileActions();
const menus = useContextMenus();
const ui = useUi();
const git = useGitStore();
const tree = useTemplateRef<HTMLElement>('tree');
const filter = useTemplateRef<HTMLInputElement>('filter');

watch(
  () => props.project.id,
  (projectId) => explorer.show(projectId),
  { immediate: true },
);
onBeforeUnmount(() => explorer.show(null));

const files = computed(() => explorer.current.value);
const search = computed(() => files.value?.search.value ?? null);
const query = computed(() => files.value?.query.value ?? '');
const selected = computed(() => files.value?.selected.value ?? null);
const rows = computed<TreeRow[]>(() => {
  const shown = files.value;
  if (shown === null) {
    return [];
  }
  const found = shown.search.value;
  return found === null ? treeRows(shown.listings.value, shown.expanded.value) : searchRows(found.matches);
});
const decorations = computed(() => {
  const load = git.current.value?.load.value;
  return explorerDecorations(load?.kind === 'ready' ? load.status : null);
});
const loaded = computed(() => files.value?.listings.value.has('') ?? false);
const rootError = computed(() => files.value?.rootError.value ?? null);
const canCollapse = computed(() => search.value === null && (files.value?.expanded.value.size ?? 0) > 0);

const INDENT = 14;
const ROW_START = 6;

const rowId = (index: number): string => `explorer-row-${index}`;
const rowIcon = (row: TreeRow): string => entryIconUrl(entryIcon(row.name, row.kind, row.ignored));
const guideLeft = (level: number): string => `${ROW_START + level * INDENT + INDENT / 2}px`;
const activeIndex = computed(() => rows.value.findIndex((row) => row.path === selected.value));

const select = (path: RelativePath | null): void => {
  if (files.value !== null) {
    files.value.selected.value = path;
  }
};

const setExpanded = (path: RelativePath, open: boolean): void => {
  if (search.value === null) {
    files.value?.setExpanded(path, open);
  }
};

const open = (path: RelativePath): void => {
  void actions.edit(props.project, path);
};

const activate = (row: TreeRow): void => {
  tree.value?.focus();
  select(row.path);
  if (row.kind === 'directory' && search.value !== null) {
    files.value?.reveal(row.path);
  } else if (row.kind === 'directory') {
    setExpanded(row.path, !row.expanded);
  } else {
    open(row.path);
  }
};

const openMenu = (event: MouseEvent, row: TreeRow): void => {
  select(row.path);
  menus.openForFile(event, props.project, row.path, row.kind);
};

const TREE_KEYS: readonly string[] = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'];

const isTreeKey = (key: string): key is TreeKey => TREE_KEYS.includes(key);

const focusFilter = (): void => {
  filter.value?.focus();
  filter.value?.select();
};

const isFindChord = (event: KeyboardEvent): boolean =>
  event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'f';

const onTreeKey = (event: KeyboardEvent): void => {
  if (isFindChord(event)) {
    event.preventDefault();
    focusFilter();
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    ui.requestPaneFocus();
    return;
  }
  if (event.key.length === 1 && event.key !== ' ') {
    event.preventDefault();
    files.value?.setQuery(`${query.value}${event.key}`);
    focusFilter();
    return;
  }
  if (!isTreeKey(event.key)) {
    return;
  }
  event.preventDefault();
  const action = treeKeyAction(rows.value, selected.value, event.key);
  const row = rows.value.find((candidate) => candidate.path === action?.path);
  if (search.value !== null && event.key === 'Enter' && row?.kind === 'directory') {
    files.value?.reveal(row.path);
    return;
  }
  switch (action?.kind) {
    case 'select':
      select(action.path);
      break;
    case 'expand':
      setExpanded(action.path, true);
      break;
    case 'collapse':
      setExpanded(action.path, false);
      break;
    case 'open':
      open(action.path);
      break;
  }
};

const focusTree = (): void => {
  if (activeIndex.value === -1) {
    select(rows.value[0]?.path ?? null);
  }
  tree.value?.focus();
};

const onFilterKey = (event: KeyboardEvent): void => {
  if (isFindChord(event)) {
    event.preventDefault();
    focusFilter();
  } else if (event.key === 'ArrowDown' || event.key === 'Enter') {
    event.preventDefault();
    focusTree();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    if (query.value !== '') {
      files.value?.setQuery('');
    } else {
      ui.requestPaneFocus();
    }
  }
};

const onFilterInput = (event: Event): void => {
  if (event.target instanceof HTMLInputElement) {
    files.value?.setQuery(event.target.value);
  }
};

watch(activeIndex, async (index) => {
  if (index === -1) {
    return;
  }
  await nextTick();
  tree.value?.querySelector(`#${rowId(index)}`)?.scrollIntoView({ block: 'nearest' });
});

watch(
  panel.pendingFocus,
  async (pending) => {
    if (pending !== 'tree' && pending !== 'filter') {
      return;
    }
    panel.focusHandled();
    await nextTick();
    if (pending === 'filter') {
      focusFilter();
    } else {
      focusTree();
    }
  },
  { immediate: true },
);
</script>

<template>
  <section :class="EXPLORER_ELEMENT_CLASS" aria-label="File explorer">
    <header class="header">
      <span class="title" :title="project.rootPath">{{ project.name }}</span>
      <button
        type="button"
        class="icon-button"
        title="Collapse all folders"
        aria-label="Collapse all folders"
        :disabled="!canCollapse"
        @click="files?.collapseAll()"
      >
        <AppIcon name="collapseAll" :size="14" />
      </button>
      <button type="button" class="icon-button" title="Refresh" aria-label="Refresh" @click="files?.refresh()">
        <AppIcon name="refresh" :size="14" />
      </button>
    </header>
    <label class="filter">
      <AppIcon name="filter" :size="14" />
      <input
        ref="filter"
        :value="query"
        type="text"
        placeholder="Find files"
        aria-label="Find files by name"
        spellcheck="false"
        @input="onFilterInput"
        @keydown="onFilterKey"
      />
      <button
        v-if="query !== ''"
        type="button"
        class="icon-button clear"
        title="Clear"
        aria-label="Clear the search"
        @click="files?.setQuery('')"
      >
        <AppIcon name="cross" :size="12" />
      </button>
    </label>
    <div
      ref="tree"
      class="tree"
      role="tree"
      tabindex="0"
      :aria-label="`Files of ${project.name}`"
      :aria-activedescendant="activeIndex === -1 ? undefined : rowId(activeIndex)"
      @keydown="onTreeKey"
    >
      <div
        v-for="(row, index) in rows"
        :id="rowId(index)"
        :key="row.path"
        class="row"
        :class="[row.kind, { selected: row.path === selected, ignored: row.ignored }]"
        role="treeitem"
        tabindex="-1"
        :aria-level="row.depth + 1"
        :aria-expanded="row.kind === 'directory' ? row.expanded : undefined"
        :aria-selected="row.path === selected"
        :title="row.path"
        :style="{ paddingLeft: `${ROW_START + row.depth * INDENT}px` }"
        @mousedown.left.prevent="activate(row)"
        @contextmenu="openMenu($event, row)"
      >
        <span v-for="level in row.depth" :key="level" class="guide" :style="{ left: guideLeft(level - 1) }" />
        <span class="chevron">
          <AppIcon v-if="row.kind === 'directory'" :name="row.expanded ? 'chevronDown' : 'chevronRight'" :size="12" />
        </span>
        <img class="kind" :src="rowIcon(row)" alt="" width="16" height="16" draggable="false" />
        <span class="name" :class="decorations.has(row.path) ? `git-${decorations.get(row.path)}` : undefined">{{
          row.name
        }}</span>
      </div>
      <p v-if="rootError !== null" class="empty">{{ rootError }}</p>
      <p v-else-if="search !== null && rows.length === 0" class="empty">No file name contains “{{ search.query }}”.</p>
      <p v-else-if="search === null && loaded && rows.length === 0" class="empty">This folder is empty.</p>
    </div>
    <p v-if="search?.truncated" class="status">Showing the first {{ FILE_SEARCH_LIMIT }} matches.</p>
    <div v-if="actions.notice.value !== null" class="notice" role="alert">
      <span>{{ actions.notice.value }}</span>
      <button
        type="button"
        class="icon-button"
        title="Dismiss"
        aria-label="Dismiss"
        @click="actions.dismissNotice()"
      >
        <AppIcon name="cross" :size="12" />
      </button>
    </div>
  </section>
</template>

<style scoped>
.file-explorer {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.header {
  display: flex;
  gap: 2px;
  align-items: center;
  height: 36px;
  padding: 0 6px 0 12px;
}

.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--fg);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.icon-button:disabled {
  color: var(--fg-dim);
  background: transparent;
  cursor: default;
}

.filter {
  display: flex;
  gap: 8px;
  align-items: center;
  height: 30px;
  margin: 2px 8px 8px;
  padding: 0 4px 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-sidebar-item);
  color: var(--fg-faint);
}

.filter:focus-within {
  border-color: var(--ring);
}

.filter input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.filter input::placeholder {
  color: var(--fg-faint);
}

.clear {
  width: 22px;
  height: 22px;
}

.tree {
  flex: 1;
  min-height: 0;
  padding: 0 6px 8px;
  overflow: auto;
  outline: none;
}

.row {
  position: relative;
  display: flex;
  gap: 4px;
  align-items: center;
  height: 24px;
  padding-right: 8px;
  border-radius: 5px;
  color: var(--fg-soft);
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
}

.row:hover {
  background: var(--bg-hover);
}

.row.selected {
  background: var(--bg-sidebar-active);
  color: var(--fg);
}

.tree:focus-visible .row.selected {
  outline: 1px solid var(--ring);
  outline-offset: -1px;
}

.row.ignored {
  color: var(--fg-dim);
}

.guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--border-strong);
  pointer-events: none;
}

.chevron {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 14px;
  color: var(--fg-faint);
}

.kind {
  flex: none;
  width: 16px;
  height: 16px;
  margin-right: 2px;
}

.row.ignored .chevron {
  color: var(--fg-dim);
}

.row.ignored.file .kind {
  opacity: 0.5;
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.empty,
.status {
  margin: 8px 10px;
  color: var(--fg-faint);
  font-size: 12px;
}

.status {
  margin-top: 0;
}

.notice {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0 8px 8px;
  padding: 6px 4px 6px 10px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-sm);
  background: var(--danger-bg);
  color: var(--danger-fg);
  font-size: 12px;
}

.notice span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
