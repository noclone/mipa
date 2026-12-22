<script setup lang="ts">
import { FILE_SEARCH_LIMIT, type Project, type RelativePath } from '@mipa/protocol';
import { computed, nextTick, onMounted, useId, useTemplateRef, watch } from 'vue';
import { searchRows, type TreeKey, type TreeRow, treeKeyAction, treeRows } from '../../explorer/explorer-tree';
import type { ExplorerView } from '../../explorer/file-explorer';
import { entryIconUrl } from '../../explorer/file-icon-urls';
import { entryIcon } from '../../explorer/file-icons';
import { explorerDecorations } from '../../git/change-rows';
import { useGitStore } from '../../git/git-store';
import { useContextMenus } from '../../ui/context-menus';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ project: Project; view: ExplorerView; openOnClick: boolean }>();
const emit = defineEmits<{ open: [path: RelativePath]; escape: [] }>();

const menus = useContextMenus();
const git = useGitStore();
const tree = useTemplateRef<HTMLElement>('tree');
const filter = useTemplateRef<HTMLInputElement>('filter');
const idPrefix = useId();

const files = computed(() => props.view.files);
const search = computed(() => props.view.search.value);
const query = computed(() => props.view.query.value);
const selected = computed(() => props.view.selected.value);
const rows = computed<TreeRow[]>(() => {
  const found = search.value;
  return found === null ? treeRows(files.value.listings.value, files.value.expanded.value) : searchRows(found.matches);
});
const decorations = computed(() => {
  const load = git.current.value?.load.value;
  return explorerDecorations(load?.kind === 'ready' ? load.status : null);
});
const loaded = computed(() => files.value.listings.value.has(''));
const rootError = computed(() => files.value.rootError.value);

const INDENT = 14;
const ROW_START = 6;

const rowId = (index: number): string => `${idPrefix}-row-${index}`;
const rowIcon = (row: TreeRow): string => entryIconUrl(entryIcon(row.name, row.kind, row.ignored));
const guideLeft = (level: number): string => `${ROW_START + level * INDENT + INDENT / 2}px`;
const activeIndex = computed(() => rows.value.findIndex((row) => row.path === selected.value));

const scrollToRow = (index: number): void => {
  tree.value?.querySelector(`[id="${rowId(index)}"]`)?.scrollIntoView({ block: 'nearest' });
};

const select = (path: RelativePath | null): void => {
  props.view.select(path);
};

const setExpanded = (path: RelativePath, open: boolean): void => {
  if (search.value === null) {
    files.value.setExpanded(path, open);
  }
};

const activate = (row: TreeRow): void => {
  tree.value?.focus();
  select(row.path);
  if (row.kind === 'directory' && search.value !== null) {
    props.view.reveal(row.path);
  } else if (row.kind === 'directory') {
    setExpanded(row.path, !row.expanded);
  } else if (props.openOnClick) {
    emit('open', row.path);
  }
};

const openFile = (row: TreeRow): void => {
  if (row.kind === 'file' && !props.openOnClick) {
    emit('open', row.path);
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
    emit('escape');
    return;
  }
  if (event.key.length === 1 && event.key !== ' ') {
    event.preventDefault();
    props.view.setQuery(`${query.value}${event.key}`);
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
    props.view.reveal(row.path);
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
      emit('open', action.path);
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
      props.view.setQuery('');
    } else {
      emit('escape');
    }
  }
};

const onFilterInput = (event: Event): void => {
  if (event.target instanceof HTMLInputElement) {
    props.view.setQuery(event.target.value);
  }
};

watch(activeIndex, async (index) => {
  if (index === -1) {
    return;
  }
  await nextTick();
  scrollToRow(index);
});
onMounted(() => scrollToRow(activeIndex.value));

defineExpose({ focusTree, focusFilter });
</script>

<template>
  <div class="explorer-tree">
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
        @click="view.setQuery('')"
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
        @dblclick="openFile(row)"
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
  </div>
</template>

<style scoped>
.explorer-tree {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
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
</style>
