<script setup lang="ts">
import type { GitCommit, GitRef, PaneId } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { paneLocation } from '../../core/selectors';
import { formatCommitDate } from '../../git/commit-format';
import { actionDisabled, actionLabel, COMMIT_ACTIONS, isMerge, MERGE_REASON } from '../../git/graph-actions';
import {
  buildGraphRows,
  DEFAULT_GRAPH_WIDTH,
  graphWidthLimit,
  LANE_WIDTH,
  MIN_GRAPH_WIDTH,
  ROW_HEIGHT,
  refColors,
  sortRefs,
} from '../../git/graph-lanes';
import { type GraphSession, useGraphStore } from '../../git/graph-store';
import { usePointerDrags } from '../../ui/pointer-drag';
import { useToasts } from '../../ui/toasts';
import { type MenuEntry, type MenuItem, useUi } from '../../ui/ui-state';
import AppIcon, { type IconName } from '../AppIcon.vue';
import GraphDetails from './GraphDetails.vue';
import GraphFilter from './GraphFilter.vue';
import GraphRowSvg from './GraphRowSvg.vue';
import RefPills from './RefPills.vue';

const props = defineProps<{ paneId: PaneId; active: boolean }>();

const OVERSCAN = 12;
const LOAD_AHEAD = 8;
const FIXED_COLUMNS_WIDTH = 604;

const core = useCore();
const graphs = useGraphStore();
const ui = useUi();
const toasts = useToasts();
const drags = usePointerDrags();
const scroller = useTemplateRef<HTMLDivElement>('scroller');
const scrollTop = ref(0);
const viewport = ref(0);
const draftWidth = ref<number | null>(null);

const projectId = computed(() => {
  const state = core.workspace.value;
  return state === null ? null : (paneLocation(state, props.paneId)?.project.id ?? null);
});
const session = computed<GraphSession | null>(() =>
  projectId.value === null ? null : graphs.session(projectId.value),
);
const history = computed(() => session.value?.history.value ?? null);
const head = computed(() => history.value?.head ?? null);
const upstream = computed(() => history.value?.upstream ?? null);
const currentRefId = computed(() =>
  head.value === null ? null : head.value.branch === null ? head.value.revision : `refs/heads/${head.value.branch}`,
);
const rows = computed(() =>
  buildGraphRows(history.value?.commits ?? [], head.value, refColors(head.value, upstream.value)),
);
const maxWidth = computed(() => graphWidthLimit(rows.value));
const graphWidth = computed(() => draftWidth.value ?? session.value?.graphWidth.value ?? DEFAULT_GRAPH_WIDTH);
const columns = computed(() => `160px ${graphWidth.value}px minmax(200px, 1fr) 120px 100px`);
const minWidth = computed(() => graphWidth.value + FIXED_COLUMNS_WIDTH);
const selectedHash = computed(() => session.value?.selected.value ?? null);
const selected = computed(
  () => history.value?.commits.find((commit) => commit.hash === selectedHash.value) ?? null,
);

const firstVisible = computed(() => Math.floor(scrollTop.value / ROW_HEIGHT));
const lastVisible = computed(() =>
  viewport.value > 0 ? Math.min(rows.value.length - 1, Math.ceil((scrollTop.value + viewport.value) / ROW_HEIGHT) - 1) : -1,
);
const visibleRows = computed(() => {
  const from = Math.max(0, Math.min(rows.value.length - 1, firstVisible.value) - OVERSCAN);
  const to = lastVisible.value < 0 ? -1 : Math.min(rows.value.length - 1, lastVisible.value + OVERSCAN);
  return rows.value.slice(from, to + 1).map((row, offset) => ({ row, index: from + offset }));
});

let resizeObserver: ResizeObserver | null = null;

const measure = (): void => {
  const element = scroller.value;
  if (element !== null) {
    viewport.value = element.clientHeight;
    scrollTop.value = element.scrollTop;
  }
};

const onScroll = (): void => {
  measure();
  if (session.value !== null) {
    session.value.scrollTop = scrollTop.value;
  }
};

onMounted(async () => {
  session.value?.load();
  await nextTick();
  const element = scroller.value;
  if (element !== null) {
    element.scrollTop = session.value?.scrollTop ?? 0;
    resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(element);
    measure();
  }
});

onBeforeUnmount(() => resizeObserver?.disconnect());

watch(
  () => [lastVisible.value, rows.value.length, history.value?.hasMore, session.value?.loading.value] as const,
  ([last, count, hasMore, loading]) => {
    if (last >= 0 && last >= count - 1 - LOAD_AHEAD && hasMore === true && loading !== true) {
      void session.value?.loadMore();
    }
  },
);

const scrollToIndex = (index: number): void => {
  const element = scroller.value;
  if (element === null) {
    return;
  }
  const top = index * ROW_HEIGHT;
  const bottom = top + ROW_HEIGHT;
  if (bottom >= element.scrollTop + element.clientHeight) {
    element.scrollTop = Math.max(0, bottom - element.clientHeight);
  } else if (top <= element.scrollTop) {
    element.scrollTop = top;
  }
  onScroll();
};

watch(
  () => session.value?.revealing.value ?? null,
  async (hash) => {
    if (hash === null) {
      return;
    }
    await nextTick();
    const index = rows.value.findIndex((row) => row.commit.hash === hash);
    if (index !== -1) {
      scrollToIndex(index);
    }
    session.value?.revealed();
  },
);

const setGraphWidth = (width: number): void => {
  if (session.value !== null) {
    session.value.graphWidth.value = Math.max(MIN_GRAPH_WIDTH, Math.min(maxWidth.value, width));
  }
};

const startResize = (event: PointerEvent): void => {
  const origin = event.clientX;
  const initial = graphWidth.value;
  const clamp = (width: number): number => Math.max(MIN_GRAPH_WIDTH, Math.min(maxWidth.value, width));
  drags.start(event, {
    move: (moved) => {
      draftWidth.value = clamp(initial + moved.clientX - origin);
    },
    drop: (dropped) => {
      draftWidth.value = null;
      setGraphWidth(initial + dropped.clientX - origin);
    },
    cancel: () => {
      draftWidth.value = null;
    },
  });
};

const onResizeKey = (event: KeyboardEvent): void => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    setGraphWidth(graphWidth.value + (event.key === 'ArrowLeft' ? -LANE_WIDTH : LANE_WIDTH));
  } else if (event.key === 'Home') {
    event.preventDefault();
    setGraphWidth(DEFAULT_GRAPH_WIDTH);
  } else if (event.key === 'End') {
    event.preventDefault();
    setGraphWidth(maxWidth.value);
  }
};

const openCommitDiff = (commit: GitCommit): void => {
  if (projectId.value === null) {
    return;
  }
  void core
    .request('diff.open', {
      projectId: projectId.value,
      target: { kind: 'commit', commit: commit.hash, subject: commit.subject },
      keep: true,
    })
    .catch(() => undefined);
};

const copy = async (text: string, what: string): Promise<void> => {
  try {
    await navigator.clipboard.writeText(text);
    toasts.show({ kind: 'success', title: `${what} copied` });
  } catch {
    toasts.show({ kind: 'error', title: `Failed to copy ${what.toLowerCase()}` });
  }
};

const item = (label: string, run: () => void, enabled = true, icon?: IconName): MenuItem => ({
  label,
  hint: null,
  enabled,
  destructive: false,
  ...(icon === undefined ? {} : { icon }),
  run,
});

const openRowMenu = (event: MouseEvent, commit: GitCommit): void => {
  const current = session.value;
  if (current === null) {
    return;
  }
  const running = current.running.value;
  const entries: MenuEntry[] = COMMIT_ACTIONS.map((action) =>
    item(actionLabel(action), () => current.request(action, commit), !actionDisabled(action, commit, running)),
  );
  if (isMerge(commit)) {
    entries.push({ note: MERGE_REASON });
  }
  entries.push(
    'separator',
    item('Copy commit hash', () => void copy(commit.hash, 'Commit hash'), true, 'hash'),
    item('Copy commit message', () => void copy(commit.message === '' ? commit.subject : commit.message, 'Commit message'), true, 'copy'),
  );
  ui.open({ kind: 'contextMenu', menu: { x: event.clientX, y: event.clientY, entries } });
};

const openRefMenu = (event: MouseEvent, commit: GitCommit, entry: GitRef): void => {
  const current = session.value;
  if (current === null) {
    return;
  }
  const entries: MenuEntry[] = [
    item('Copy branch name', () => void navigator.clipboard.writeText(entry.name).catch(() => undefined)),
  ];
  if (entry.id !== currentRefId.value && entry.kind !== 'tag') {
    entries.push(
      item('Check out branch', () => current.request('checkoutBranch', commit, entry), !current.running.value),
    );
  }
  ui.open({ kind: 'contextMenu', menu: { x: event.clientX, y: event.clientY, entries } });
};

const select = (commit: GitCommit): void => {
  session.value?.select(commit.hash);
};

const focusRow = (hash: string): void => {
  scroller.value?.querySelector<HTMLElement>(`[data-commit="${hash}"]`)?.focus();
};

const moveSelection = async (from: GitCommit, delta: number): Promise<void> => {
  const index = rows.value.findIndex((row) => row.commit.hash === from.hash);
  const target = index + delta;
  const next = rows.value[target];
  if (index === -1 || next === undefined) {
    return;
  }
  select(next.commit);
  scrollToIndex(target);
  await nextTick();
  focusRow(next.commit.hash);
};

const onRowKeydown = (event: KeyboardEvent, commit: GitCommit): void => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    void moveSelection(commit, event.key === 'ArrowDown' ? 1 : -1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    openCommitDiff(commit);
  }
};
</script>

<template>
  <section class="git-graph">
    <div class="toolbar">
      <GraphFilter
        v-if="session !== null && projectId !== null"
        :project-id="projectId"
        :selection="session.scope.value"
        @change="session.setScope($event)"
      />
      <button
        type="button"
        class="refresh"
        title="Refresh commits"
        aria-label="Refresh commits"
        @click="session?.refresh()"
      >
        <AppIcon name="refresh" :size="16" />
      </button>
    </div>
    <div v-if="session?.error.value != null" class="error">{{ session.error.value }}</div>
    <div class="body">
      <div class="table">
        <div class="header" :style="{ gridTemplateColumns: columns, minWidth: `${minWidth}px` }">
          <span>Branch / Tag</span>
          <div class="graph-head">
            <span>Graph</span>
            <button
              type="button"
              class="resize"
              aria-label="Resize graph column"
              @pointerdown="startResize"
              @dblclick="setGraphWidth(DEFAULT_GRAPH_WIDTH)"
              @keydown="onResizeKey"
            />
          </div>
          <span>Message</span>
          <span>Author</span>
          <span>Date</span>
        </div>
        <div
          ref="scroller"
          class="rows"
          role="listbox"
          aria-label="Commits"
          @scroll="onScroll"
        >
          <div class="rows-inner" :style="{ height: `${rows.length * ROW_HEIGHT}px`, minWidth: `${minWidth}px` }">
            <div
              v-for="{ row, index } in visibleRows"
              :key="row.commit.hash"
              class="row"
              role="option"
              :data-commit="row.commit.hash"
              :tabindex="row.commit.hash === selectedHash ? 0 : -1"
              :aria-selected="row.commit.hash === selectedHash"
              :class="{ selected: row.commit.hash === selectedHash }"
              :style="{ transform: `translateY(${index * ROW_HEIGHT}px)`, gridTemplateColumns: columns }"
              @click="select(row.commit)"
              @keydown="onRowKeydown($event, row.commit)"
              @contextmenu.stop.prevent="openRowMenu($event, row.commit)"
            >
              <div class="refs">
                <RefPills
                  :refs="sortRefs(row.commit.refs, head, upstream)"
                  :current-ref-id="currentRefId"
                  @menu="(event, entry) => openRefMenu(event, row.commit, entry)"
                />
              </div>
              <div class="graph-cell">
                <GraphRowSvg :row="row" :visible-width="graphWidth" />
              </div>
              <button
                type="button"
                class="message"
                tabindex="-1"
                :title="row.commit.message"
                @dblclick="openCommitDiff(row.commit)"
              >
                {{ row.commit.subject }}
              </button>
              <span class="author">{{ row.commit.authorName }}</span>
              <span class="date">{{ formatCommitDate(row.commit.authoredAt) }}</span>
            </div>
          </div>
          <button
            v-if="history?.hasMore === true"
            type="button"
            class="load-more"
            :disabled="session?.loading.value === true"
            @click="session?.loadMore()"
          >
            Load more
          </button>
          <p v-if="history !== null && history.commits.length === 0" class="no-commits">No commits yet</p>
        </div>
      </div>
      <GraphDetails
        v-if="session !== null && (selected !== null || session.pending.value !== null)"
        :session="session"
        :commit="selected"
        @copy-hash="copy($event.hash, 'Commit hash')"
      />
    </div>
  </section>
</template>

<style scoped>
.git-graph {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg);
  color: var(--fg);
}

.toolbar {
  display: flex;
  flex: none;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  height: 44px;
  box-sizing: border-box;
  padding: 0 calc(var(--pane-overlay-right) + 4px) 0 12px;
  border-bottom: 1px solid var(--border);
}

.refresh {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  cursor: pointer;
}

.refresh:hover {
  background: var(--graph-selected);
}

.error {
  flex: none;
  padding: 8px 12px;
  color: var(--danger-fg);
  font-size: 12px;
}

.body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.table {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  overflow-x: auto;
}

.header {
  display: grid;
  flex: none;
  align-items: center;
  height: 28px;
  box-sizing: border-box;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 11px;
  line-height: 16px;
}

.graph-head {
  position: relative;
  display: flex;
  align-items: center;
  height: 100%;
}

.resize {
  position: absolute;
  padding: 0;
  border: 0;
  background: transparent;
  top: 0;
  right: 0;
  bottom: 0;
  width: 8px;
  cursor: col-resize;
}

.resize:hover {
  background: var(--graph-selected);
}

.resize:focus-visible {
  outline: 1px solid var(--ring);
}

.rows {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.rows:focus {
  outline: none;
}

.rows-inner {
  position: relative;
}

.row {
  position: absolute;
  top: 0;
  left: 0;
  display: grid;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  height: 24px;
  padding: 0 12px;
  font-size: 12px;
  line-height: 16px;
  cursor: default;
}

.row:focus-visible {
  outline: 1px solid var(--ring);
  outline-offset: -1px;
}

.row:hover,
.row.selected {
  background: var(--graph-selected);
}

.refs {
  display: flex;
  gap: 4px;
  min-width: 0;
  padding-right: 8px;
  overflow: hidden;
}

.graph-cell {
  min-width: 0;
  overflow: hidden;
}

.message,
.author,
.date {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.message {
  padding: 0 12px 0 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: default;
}

.author {
  padding-right: 8px;
  color: var(--fg-muted);
}

.date {
  color: var(--fg-muted);
  font-size: 11px;
}

.load-more {
  height: 32px;
  margin: 8px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
}

.load-more:hover:not(:disabled) {
  background: var(--graph-selected);
}

.no-commits {
  margin: 0;
  padding: 16px;
  color: var(--fg-muted);
  font-size: 12px;
}
</style>
