<script setup lang="ts">
import {
  activePaneId,
  type ConflictResolution,
  type DiffTarget,
  type GitChange,
  type GitSection,
  layoutPanes,
  type Project,
  type RelativePath,
} from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { activeTab } from '../../core/selectors';
import { SOURCE_CONTROL_ELEMENT_CLASS, useExplorerPanel } from '../../explorer/explorer-panel';
import {
  ALL_CHANGES,
  allChangesCount,
  allChangesDetail,
  type ChangeScope,
  commitDetail,
  effectiveBase,
  scopeLabel,
  shortRef,
  suppressesPull,
  uncommittedCount,
  uncommittedDetail,
} from '../../git/branch-compare';
import { type ChangeRow, changeLetter, fileIcon, listRows, treeRows } from '../../git/change-rows';
import { type CommitActionKind, menuEntries, primaryAction } from '../../git/commit-actions';
import {
  type ConflictEntry,
  conflictBadge,
  conflictKindLabel,
  conflictRank,
  resolutionLabel,
  splitConflicts,
} from '../../git/conflicts';
import { discardFileText, discardSectionText } from '../../git/discard-text';
import { useGitStore } from '../../git/git-store';
import { operationRow } from '../../git/operation-row';
import { useContextMenus } from '../../ui/context-menus';
import { useToasts } from '../../ui/toasts';
import { useUi } from '../../ui/ui-state';
import AppIcon, { type IconName } from '../AppIcon.vue';
import BranchStatusLine from './BranchStatusLine.vue';
import OperationRow from './OperationRow.vue';

const props = defineProps<{ project: Project }>();
const core = useCore();
const git = useGitStore();
const panel = useExplorerPanel();
const ui = useUi();
const menus = useContextMenus();
const toasts = useToasts();
const messageBox = useTemplateRef<HTMLTextAreaElement>('messageBox');

const state = computed(() => git.project(props.project.id));
const load = computed(() => state.value.load.value);
const status = computed(() => (load.value.kind === 'ready' ? load.value.status : null));
const split = computed(() =>
  status.value === null ? null : splitConflicts(status.value, state.value.conflictTracking.value),
);
const operation = computed(() =>
  status.value === null ? null : operationRow(status.value, state.value.rebase.value),
);
type SubmoduleArea = `submodule:${RelativePath}`;
type SectionId = GitSection | 'conflicts' | 'branch' | 'files' | SubmoduleArea;
type RowArea = GitSection | 'branch' | 'files' | SubmoduleArea;

const SUBMODULE_AREA = 'submodule:';

const submoduleOf = (area: RowArea | SectionId): RelativePath | null =>
  area.startsWith(SUBMODULE_AREA) ? area.slice(SUBMODULE_AREA.length) : null;

const COMPARE_REFRESH_MS = 30_000;

const compare = computed(() => state.value.compare);
const defaults = computed(() => compare.value.defaults.value);
const baseRef = computed(() => effectiveBase(props.project.baseRef, defaults.value?.ref ?? null));
const compareLoad = computed(() => compare.value.load.value);
const branchCompare = computed(() => (compareLoad.value.kind === 'done' ? compareLoad.value.compare : null));
const readyCompare = computed(() => (branchCompare.value?.status === 'ready' ? branchCompare.value : null));

const scope = shallowRef<ChangeScope>(ALL_CHANGES);

type FilesLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly files: readonly GitChange[] };

const commitFiles = shallowRef<FilesLoad>({ kind: 'loading' });
let filesSerial = 0;

const loadCommitFiles = (): void => {
  const current = scope.value;
  if (current.kind !== 'commit') {
    return;
  }
  const mine = ++filesSerial;
  commitFiles.value = { kind: 'loading' };
  core.requestQuietly('git.commitFiles', { projectId: props.project.id, commit: current.commit.hash }).then(
    ({ files }) => {
      if (mine === filesSerial) {
        commitFiles.value = { kind: 'ready', files };
      }
    },
    () => {
      if (mine === filesSerial) {
        commitFiles.value = { kind: 'failed' };
      }
    },
  );
};

watch(scope, loadCommitFiles);
watch(
  () => props.project.id,
  () => {
    scope.value = ALL_CHANGES;
  },
);

const collapsedSections = ref<ReadonlySet<SectionId>>(new Set());
const NO_FOLDERS: ReadonlySet<RelativePath> = new Set();
const collapsedFolders = ref<Readonly<Partial<Record<SectionId, ReadonlySet<RelativePath>>>>>({});
const showDetails = ref(false);
const failure = computed(() => state.value.failure.value);
const failureText = computed(() => {
  if (failure.value === null || showDetails.value) {
    return failure.value;
  }
  return (
    failure.value
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
  );
});
const ACTION_MENU_WIDTH = 232;
const POPOVER_OFFSET = 4;

const actionInput = computed(() =>
  status.value === null
    ? null
    : {
        status: status.value,
        hasMessage: state.value.message.value.trim() !== '',
        committing: state.value.running.value === 'commit',
        running: state.value.running.value === 'commit' ? null : state.value.running.value,
        rebase: {
          base: baseRef.value,
          behind: readyCompare.value?.behind ?? null,
          autoStash: defaults.value?.autoStash ?? false,
        },
        suppressPull: suppressesPull(state.value.rebaseMark.value),
      },
);
const primary = computed(() => (actionInput.value === null ? null : primaryAction(actionInput.value)));
const actionBusy = computed(() => state.value.running.value !== null);
const primaryTitle = computed(() =>
  primary.value === null
    ? ''
    : primary.value.kind === 'commit' && !primary.value.disabled
      ? `${primary.value.title} (Ctrl+Enter)`
      : primary.value.title,
);
const shortHead = computed(() => status.value?.head?.slice(0, 7) ?? '');

interface SectionView {
  readonly id: SectionId;
  readonly title: string;
  readonly submodule: RelativePath | null;
  readonly changes: readonly GitChange[];
  readonly rows: readonly ChangeRow[];
  readonly items: readonly RowView[];
  readonly conflicts: readonly ConflictEntry[];
}

interface RowView {
  readonly row: ChangeRow;
  readonly conflict: ConflictEntry | null;
  readonly area: RowArea;
}

const sections = computed<SectionView[]>(() => {
  const conflicts = split.value?.conflicts ?? [];
  const rank = conflictRank(conflicts);
  const uncommitted: { id: SectionId; title: string; changes: readonly GitChange[] }[] = [
    { id: 'conflicts', title: 'Conflicts', changes: conflicts.map((entry) => entry.change) },
    { id: 'changes', title: 'Changes', changes: split.value?.changes ?? [] },
    { id: 'staged', title: 'Staged Changes', changes: split.value?.staged ?? [] },
    ...(status.value?.submodules ?? []).map((submodule) => ({
      id: `${SUBMODULE_AREA}${submodule.path}` as const,
      title: 'Submodule',
      changes: submodule.changes,
    })),
  ];
  const views =
    scope.value.kind === 'commit'
      ? [
          {
            id: 'files' as const,
            title: 'Files',
            changes: commitFiles.value.kind === 'ready' ? commitFiles.value.files : [],
          },
        ]
      : scope.value.kind === 'uncommitted'
        ? uncommitted
        : [
            ...uncommitted,
            { id: 'branch' as const, title: 'Committed on Branch', changes: readyCompare.value?.changes ?? [] },
          ];
  return views
    .filter((entry) => entry.changes.length > 0 || entry.id === 'files')
    .map((entry) => {
      const submodule = submoduleOf(entry.id);
      const root = submodule === null ? '' : `${submodule}/`;
      const rows = panel.changesAsTree.value
        ? treeRows(entry.changes, collapsedFolders.value[entry.id] ?? NO_FOLDERS, rank, root)
        : listRows(entry.changes, rank, root);
      const listed = entry.id === 'conflicts' ? conflicts : [];
      return {
        ...entry,
        submodule,
        rows,
        conflicts: listed,
        items: rows.map((row) => {
          const conflict = row.kind === 'file' ? (listed.find((item) => item.change === row.change) ?? null) : null;
          return { row, conflict, area: entry.id === 'conflicts' ? (conflict?.section ?? 'changes') : entry.id };
        }),
      };
    });
});

const conflictChanges = (view: SectionView, section: GitSection): RelativePath[] =>
  view.conflicts
    .filter((entry) => entry.section === section && entry.state === 'resolvedLocally')
    .map((entry) => entry.change.path);

const openedDiff = computed(() => {
  const tab = activeTab(props.project);
  if (tab === null) {
    return null;
  }
  const paneId = activePaneId(tab);
  const pane = layoutPanes(tab.root).find((candidate) => candidate.id === paneId);
  return pane?.content.kind === 'diff' ? pane.content.target : null;
});

const isOpened = (item: RowView): boolean => {
  const target = openedDiff.value;
  if (item.row.kind !== 'file' || target === null) {
    return false;
  }
  const path = item.row.change.path;
  const submodule = submoduleOf(item.area);
  if (submodule !== null) {
    return target.kind === 'submoduleFile' && target.submodule === submodule && target.path === path;
  }
  switch (item.area) {
    case 'branch':
      return target.kind === 'branchFile' && target.path === path;
    case 'files':
      return target.kind === 'commitFile' && target.path === path && scope.value.kind === 'commit' && target.commit === scope.value.commit.hash;
    default:
      return target.kind === 'file' && target.section === item.area && target.path === path;
  }
};

const pathsUnder = (section: SectionView, row: ChangeRow): RelativePath[] =>
  row.kind === 'file'
    ? [row.change.path]
    : section.changes.filter((change) => change.path.startsWith(`${row.path}/`)).map((change) => change.path);

const toggleSection = (section: SectionId): void => {
  const next = new Set(collapsedSections.value);
  if (next.has(section)) {
    next.delete(section);
  } else {
    next.add(section);
  }
  collapsedSections.value = next;
};

const toggleFolder = (section: SectionId, path: RelativePath): void => {
  const next = new Set(collapsedFolders.value[section] ?? NO_FOLDERS);
  if (next.has(path)) {
    next.delete(path);
  } else {
    next.add(path);
  }
  collapsedFolders.value = { ...collapsedFolders.value, [section]: next };
};

const openTarget = (target: DiffTarget, keep: boolean): void => {
  void core.request('diff.open', { projectId: props.project.id, target, keep }).catch(() => undefined);
};

const diffTarget = (area: RowArea, change: GitChange | null): DiffTarget | null => {
  const submodule = submoduleOf(area);
  if (submodule !== null) {
    return change === null ? { kind: 'submodule', submodule } : { kind: 'submoduleFile', submodule, path: change.path };
  }
  switch (area) {
    case 'branch': {
      const ready = readyCompare.value;
      if (ready === null) {
        return null;
      }
      const range = { baseRef: ready.baseRef, mergeBase: ready.mergeBase, head: ready.head };
      return change === null ? { kind: 'branch', ...range } : { kind: 'branchFile', ...range, path: change.path, change: change.kind };
    }
    case 'files': {
      const current = scope.value;
      if (current.kind !== 'commit') {
        return null;
      }
      return change === null
        ? { kind: 'commit', commit: current.commit.hash, subject: current.commit.subject }
        : { kind: 'commitFile', commit: current.commit.hash, path: change.path, change: change.kind };
    }
    case 'changes':
    case 'staged':
      return change === null ? { kind: 'section', section: area } : { kind: 'file', path: change.path, section: area };
    default:
      return null;
  }
};

const openDiff = (area: RowArea, change: GitChange | null, keep: boolean): void => {
  const target = diffTarget(area, change);
  if (target !== null) {
    openTarget(target, keep);
  }
};

const trackOpened = (item: RowView): void => {
  if (item.conflict?.state === 'unresolved') {
    state.value.trackConflict(item.conflict.change.path, item.conflict.kind);
  }
};

const RESOLUTION_ICONS: Record<ConflictResolution, IconName> = {
  markResolved: 'tick',
  keepFile: 'fileCheck',
  keepDeletion: 'fileX',
  acceptYours: 'arrowLeftToLine',
  acceptTheirs: 'arrowRightToLine',
};

const openMerge = (path: RelativePath): void => {
  void core.request('merge.open', { projectId: props.project.id, path }).catch(() => undefined);
};

const activateRow = (view: SectionView, item: RowView): void => {
  if (item.row.kind === 'folder') {
    toggleFolder(view.id, item.row.path);
  } else if (item.conflict?.state === 'unresolved') {
    trackOpened(item);
    openMerge(item.row.change.path);
  } else {
    trackOpened(item);
    openDiff(item.area, item.row.change, false);
  }
};

const firstUnresolved = (view: SectionView): RelativePath | null =>
  view.items.find((item) => item.conflict?.state === 'unresolved')?.conflict?.change.path ?? null;

const keepRow = (item: RowView): void => {
  if (item.row.kind === 'file') {
    trackOpened(item);
    openDiff(item.area, item.row.change, true);
  }
};

const resolve = async (entry: ConflictEntry, resolution: ConflictResolution): Promise<void> => {
  const failed = await state.value.resolveConflict(entry.change.path, entry.kind, resolution);
  if (failed !== null) {
    toasts.show({ kind: 'error', title: failed });
  }
};

const stageOrUnstage = (section: GitSection, paths: readonly RelativePath[]): void => {
  if (section === 'changes') {
    void state.value.stage(paths);
  } else {
    void state.value.unstage(paths);
  }
};

const openMoreMenu = (event: MouseEvent): void => {
  if (!(event.currentTarget instanceof HTMLElement)) {
    return;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  const projectId = props.project.id;
  ui.open({
    kind: 'contextMenu',
    menu: {
      x: rect.left,
      y: rect.bottom + 4,
      entries: [
        {
          label: 'Graph',
          hint: null,
          enabled: true,
          destructive: false,
          icon: 'gitGraph',
          run: () => void core.request('graph.open', { projectId }).catch(() => undefined),
        },
        {
          label: 'Change Base Ref…',
          hint: null,
          enabled: true,
          destructive: false,
          run: openBaseRefDialog,
        },
        {
          label: 'Refresh branch compare',
          hint: null,
          enabled: compareLoad.value.kind === 'done' || compareLoad.value.kind === 'failed',
          destructive: false,
          run: refreshCompare,
        },
      ],
    },
  });
};

const openBaseRefDialog = (): void => {
  ui.open({
    kind: 'baseRef',
    choice: {
      projectId: props.project.id,
      pinned: props.project.baseRef,
      fallback: defaults.value?.ref ?? null,
      remoteCount: defaults.value?.remoteCount ?? 0,
    },
  });
};

const refreshCompare = (): void => {
  compare.value.update(baseRef.value, status.value, true);
};

const openGraph = (): void => {
  void core.request('graph.open', { projectId: props.project.id }).catch(() => undefined);
};

const scopeCount = computed((): number | null => {
  if (status.value === null) {
    return null;
  }
  if (scope.value.kind === 'all') {
    return allChangesCount(status.value, branchCompare.value);
  }
  if (scope.value.kind === 'uncommitted') {
    return uncommittedCount(status.value);
  }
  return commitFiles.value.kind === 'ready' ? commitFiles.value.files.length : null;
});

const scopeTitle = computed(() => {
  const label = scopeLabel(scope.value);
  const detail = scope.value.kind === 'commit' ? ` · ${commitDetail(scope.value.commit, Date.now())}` : '';
  return `${label}${detail}`;
});

const openScopeMenu = (event: MouseEvent): void => {
  if (!(event.currentTarget instanceof HTMLElement) || status.value === null) {
    return;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  const current = status.value;
  ui.open({
    kind: 'scopeMenu',
    menu: {
      projectId: props.project.id,
      left: rect.left,
      top: rect.bottom + POPOVER_OFFSET,
      baseRef: baseRef.value,
      allDetail: allChangesDetail(current, branchCompare.value),
      uncommittedDetail: uncommittedDetail(current),
      current: scope.value,
      choose: (next) => {
        scope.value = next;
      },
      changeBase: openBaseRefDialog,
      openGraph,
    },
  });
};

const branchSectionTitle = (count: number): string =>
  `${count} ${count === 1 ? 'file' : 'files'} changed vs ${readyCompare.value === null ? 'base' : shortRef(readyCompare.value.baseRef)}`;

const nothingAhead = computed(
  () =>
    scope.value.kind === 'all' &&
    status.value !== null &&
    uncommittedCount(status.value) === 0 &&
    readyCompare.value !== null &&
    readyCompare.value.changes.length === 0,
);

const compareError = computed(() => {
  if (scope.value.kind !== 'all') {
    return null;
  }
  if (compareLoad.value.kind === 'failed') {
    return { title: 'Branch compare failed', message: compareLoad.value.message, changeBase: true };
  }
  const current = branchCompare.value;
  if (current === null || current.status === 'ready') {
    return null;
  }
  return {
    title: current.status === 'error' ? 'Branch compare failed' : 'Branch compare unavailable',
    message: current.message || 'Unable to load branch compare.',
    changeBase: current.status !== 'unbornHead',
  };
});

const confirmDiscard = (
  section: GitSection,
  listed: readonly GitChange[],
  text: ReturnType<typeof discardSectionText>,
): void => {
  const paths = listed.map((change) => change.path);
  ui.open({
    kind: 'confirm',
    confirmation: {
      ...text,
      confirmIcon: text.confirmLabel === 'Delete' ? 'trash' : 'undo',
      confirm: () => state.value.discard(section, paths),
    },
  });
};

const discardRow = (view: SectionView, section: GitSection, row: ChangeRow): void => {
  if (row.kind === 'file') {
    confirmDiscard(section, [row.change], discardFileText(section, row.change));
    return;
  }
  const listed = view.changes.filter((change) => change.path.startsWith(`${row.path}/`));
  confirmDiscard(section, listed, discardSectionText(section, listed));
};

const discardSection = (view: SectionView, section: GitSection): void => {
  confirmDiscard(section, view.changes, discardSectionText(section, view.changes));
};

const openMenu = (event: MouseEvent, item: RowView): void => {
  const row = item.row;
  if (row.kind === 'file') {
    menus.openForChange(event, props.project, row.change.path, () => {
      trackOpened(item);
      openDiff(item.area, row.change, false);
    });
  }
};

const perform = async (kind: CommitActionKind): Promise<void> => {
  showDetails.value = false;
  const feedback = await state.value.perform(kind, baseRef.value);
  if (feedback !== null) {
    toasts.show({ kind: feedback.kind, title: feedback.text });
  }
  compare.value.refreshDefaults();
};

const runPrimary = (): void => {
  if (primary.value !== null && !primary.value.disabled) {
    void perform(primary.value.kind);
  }
};

const commit = (): void => {
  if (primary.value?.kind === 'commit' && !primary.value.disabled) {
    void perform('commit');
  }
};

const openActions = (event: MouseEvent): void => {
  if (!(event.currentTarget instanceof HTMLElement) || actionInput.value === null) {
    return;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  ui.open({
    kind: 'actionMenu',
    menu: {
      right: rect.right,
      top: rect.bottom + POPOVER_OFFSET,
      width: ACTION_MENU_WIDTH,
      focusFirst: event.detail === 0,
      entries: menuEntries(actionInput.value).map((entry) =>
        entry === 'separator'
          ? entry
          : {
              label: entry.label,
              status: entry.status,
              tone: entry.tone,
              description: entry.title,
              enabled: !entry.disabled,
              run: () => void perform(entry.kind),
            },
      ),
    },
  });
};

const openBranchPicker = (event: MouseEvent): void => {
  if (!(event.currentTarget instanceof HTMLElement)) {
    return;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  ui.open({
    kind: 'branchPicker',
    anchor: { projectId: props.project.id, left: rect.left, top: rect.bottom + POPOVER_OFFSET },
  });
};

const onMessageKey = (event: KeyboardEvent): void => {
  if (event.key === 'Enter' && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
    event.preventDefault();
    commit();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    ui.requestPaneFocus();
  }
};

const onMessageInput = (event: Event): void => {
  if (event.target instanceof HTMLTextAreaElement) {
    state.value.message.value = event.target.value;
  }
};

watch(
  [baseRef, status],
  ([base, current]) => {
    compare.value.update(base, current);
  },
  { immediate: true },
);

watch(
  () => [status.value?.branch, status.value?.head, status.value?.upstream?.revision] as const,
  () => compare.value.refreshDefaults(),
);

let compareTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  compare.value.refreshDefaults();
  compareTimer = setInterval(() => compare.value.update(baseRef.value, status.value, true), COMPARE_REFRESH_MS);
});

onBeforeUnmount(() => {
  if (compareTimer !== null) {
    clearInterval(compareTimer);
  }
});

watch(
  panel.pendingFocus,
  async (pending) => {
    if (pending !== 'message') {
      return;
    }
    panel.focusHandled();
    await nextTick();
    messageBox.value?.focus();
  },
  { immediate: true },
);
</script>

<template>
  <section :class="SOURCE_CONTROL_ELEMENT_CLASS" aria-label="Source control">
    <p v-if="load.kind === 'loading'" class="empty">Loading…</p>
    <p v-else-if="status === null" class="empty">This project is not in a git repository.</p>
    <template v-else>
      <OperationRow v-if="operation !== null" :row="operation" :state="state" />
      <header v-else class="head">
        <div class="head-row">
          <button
            v-if="status.branch !== null"
            type="button"
            class="branch-trigger"
            :aria-label="`Switch branch: ${status.branch}`"
            @click="openBranchPicker"
          >
            <AppIcon name="gitBranch" :size="12" />
            <span class="branch-name">{{ status.branch }}</span>
            <AppIcon name="chevronDown" :size="12" />
          </button>
          <span
            v-else
            class="detached"
            :title="`Detached HEAD at ${shortHead}. You are viewing a commit, not a branch.`"
          >
            <AppIcon name="gitCommit" :size="10" />
            <span class="detached-label">Detached HEAD · {{ shortHead }}</span>
          </span>
        </div>
        <BranchStatusLine :load="compareLoad" :totals="compare.totals.value" @retry="refreshCompare" />
      </header>
      <div v-if="operation === null" class="compose">
        <textarea
          v-if="!nothingAhead"
          ref="messageBox"
          class="message"
          :value="state.message.value"
          placeholder="Message"
          aria-label="Commit message"
          spellcheck="false"
          @input="onMessageInput"
          @keydown="onMessageKey"
        />
        <div v-if="primary !== null" class="action-area">
        <div class="actions">
          <button
            type="button"
            class="primary"
            :disabled="primary.disabled"
            :title="primaryTitle"
            @click="runPrimary"
          >
            <AppIcon v-if="primary.spinning" name="loader" :size="14" class="spinner" />
            <AppIcon v-else-if="primary.icon !== null" :name="primary.icon" :size="14" />
            <span class="primary-label">{{ primary.label }}</span>
          </button>
          <button
            type="button"
            class="more"
            :class="{ faded: primary.disabled }"
            title="More commit and remote actions"
            aria-label="More commit and remote actions"
            @click="openActions"
          >
            <AppIcon v-if="actionBusy && !primary.spinning" name="loader" :size="14" class="spinner" />
            <AppIcon v-else name="chevronDown" :size="14" />
          </button>
        </div>
        <p v-if="state.remoteFailure.value !== null" class="remote-failure" role="alert">
          {{ state.remoteFailure.value }}
        </p>
        </div>
        <div v-if="failure !== null" class="failure" role="alert">
          <AppIcon name="alert" :size="15" class="failure-icon" />
          <div class="failure-body">
            <div class="failure-head">
              <strong>Commit blocked</strong>
              <button
                type="button"
                class="icon-button dismiss"
                title="Dismiss"
                aria-label="Dismiss"
                @click="state.dismissFailure()"
              >
                <AppIcon name="cross" :size="12" />
              </button>
            </div>
            <pre class="failure-text" v-text="failureText" />
            <button type="button" class="details" :aria-expanded="showDetails" @click="showDetails = !showDetails">
              {{ showDetails ? 'Less' : 'Details' }}
            </button>
          </div>
        </div>
      </div>
      <div class="list-head">
        <button type="button" class="scope" :title="scopeTitle" @click="openScopeMenu">
          <span class="scope-label">{{ scopeLabel(scope) }}</span>
          <AppIcon name="chevronDown" :size="12" class="scope-chevron" />
        </button>
        <button
          v-if="scope.kind !== 'all'"
          type="button"
          class="icon-button scope-clear"
          title="Show all changes"
          aria-label="Show all changes"
          @click="scope = ALL_CHANGES"
        >
          <AppIcon name="cross" :size="12" />
        </button>
        <span class="scope-count">{{ scopeCount ?? '' }}</span>
        <button
          type="button"
          class="icon-button tool"
          :class="{ on: panel.changesAsTree.value }"
          :title="panel.changesAsTree.value ? 'View as list' : 'View as tree'"
          :aria-label="panel.changesAsTree.value ? 'View as list' : 'View as tree'"
          :aria-pressed="panel.changesAsTree.value"
          @click="panel.setChangesAsTree(!panel.changesAsTree.value)"
        >
          <AppIcon :name="panel.changesAsTree.value ? 'list' : 'listTree'" :size="14" />
        </button>
        <button
          type="button"
          class="icon-button tool"
          title="More source control actions"
          aria-label="More source control actions"
          @click="openMoreMenu"
        >
          <AppIcon name="ellipsis" :size="14" />
        </button>
      </div>
      <div class="sections">
        <div v-if="compareError !== null" class="compare-error">
          <div class="compare-error-title">{{ compareError.title }}</div>
          <div class="compare-error-message">{{ compareError.message }}</div>
          <div class="compare-error-actions">
            <button v-if="compareError.changeBase" type="button" class="outline-small" @click="openBaseRefDialog">
              Change Base Ref
            </button>
            <button type="button" class="outline-small" @click="refreshCompare">Retry</button>
          </div>
        </div>
        <div v-if="nothingAhead" class="nothing">
          <div class="nothing-title">No changes</div>
          <div class="nothing-detail">Nothing ahead of {{ baseRef === null ? 'base' : shortRef(baseRef) }}</div>
        </div>
        <p v-else-if="scope.kind === 'uncommitted' && sections.length === 0" class="empty-small">
          No uncommitted changes.
        </p>
        <p v-else-if="scope.kind === 'all' && sections.length === 0 && compareError === null" class="empty">
          No changes.
        </p>
        <section v-for="view in sections" :key="view.id" class="section">
          <div class="section-head">
            <button
              type="button"
              class="section-title"
              :title="
                view.id === 'branch'
                  ? branchSectionTitle(view.changes.length)
                  : view.submodule !== null
                    ? `Uncommitted changes inside the submodule ${view.submodule}`
                    : undefined
              "
              :aria-expanded="!collapsedSections.has(view.id)"
              @click="toggleSection(view.id)"
            >
              <span class="section-name">{{ view.title }}</span>
              <span v-if="view.submodule !== null" class="section-path" :title="view.submodule">{{
                view.submodule
              }}</span>
              <span class="section-count">{{ view.changes.length }}</span>
              <AppIcon
                :name="collapsedSections.has(view.id) ? 'chevronRight' : 'chevronDown'"
                :size="12"
                class="section-chevron"
              />
            </button>
            <div v-if="view.id === 'conflicts'" class="section-actions">
              <button
                v-if="conflictChanges(view, 'changes').length > 0"
                type="button"
                class="icon-button action"
                title="Stage all"
                aria-label="Stage all"
                :disabled="state.busy.value"
                @click="stageOrUnstage('changes', conflictChanges(view, 'changes'))"
              >
                <AppIcon name="plus" :size="13" />
              </button>
              <button
                v-if="conflictChanges(view, 'staged').length > 0"
                type="button"
                class="icon-button action"
                title="Unstage all"
                aria-label="Unstage all"
                :disabled="state.busy.value"
                @click="stageOrUnstage('staged', conflictChanges(view, 'staged'))"
              >
                <AppIcon name="minus" :size="13" />
              </button>
              <button
                v-if="firstUnresolved(view) !== null"
                type="button"
                class="view-all"
                @click="openMerge(firstUnresolved(view) ?? '')"
              >
                View all
              </button>
            </div>
            <div
              v-else-if="view.id === 'branch' || view.id === 'files' || view.submodule !== null"
              class="section-actions"
            >
              <button
                v-if="view.changes.length > 0"
                type="button"
                class="view-all"
                @click="openDiff(view.id, null, false)"
              >
                View all
              </button>
            </div>
            <div v-else-if="view.id === 'changes' || view.id === 'staged'" class="section-actions">
              <button
                type="button"
                class="icon-button action"
                :title="view.id === 'staged' ? 'Discard all staged changes' : 'Discard all changes'"
                :aria-label="view.id === 'staged' ? 'Discard all staged changes' : 'Discard all changes'"
                :disabled="state.busy.value"
                @click="discardSection(view, view.id)"
              >
                <AppIcon name="undo" :size="13" />
              </button>
              <button
                type="button"
                class="icon-button action"
                :title="view.id === 'staged' ? 'Unstage all' : 'Stage all'"
                :aria-label="view.id === 'staged' ? 'Unstage all' : 'Stage all'"
                :disabled="state.busy.value"
                @click="stageOrUnstage(view.id, view.changes.map((change) => change.path))"
              >
                <AppIcon :name="view.id === 'staged' ? 'minus' : 'plus'" :size="13" />
              </button>
              <button type="button" class="view-all" @click="openDiff(view.id, null, false)">View all</button>
            </div>
          </div>
          <p v-if="view.id === 'files' && commitFiles.kind === 'loading'" class="section-note">Loading files…</p>
          <p v-else-if="view.id === 'files' && commitFiles.kind === 'failed'" class="section-note">
            Couldn't load files.
            <button type="button" class="outline-small" @click="loadCommitFiles">Retry</button>
          </p>
          <div v-if="!collapsedSections.has(view.id)" class="rows" role="tree" :aria-label="view.title">
            <div
              v-for="item in view.items"
              :key="item.row.key"
              class="row"
              :class="{
                folder: item.row.kind === 'folder',
                opened: isOpened(item),
                conflict: item.conflict !== null,
              }"
              role="treeitem"
              tabindex="0"
              :aria-level="item.row.depth + 1"
              :aria-expanded="item.row.kind === 'folder' ? item.row.expanded : undefined"
              :title="item.row.kind === 'file' ? item.row.change.path : item.row.path"
              :style="{ paddingLeft: `${(panel.changesAsTree.value ? 8 : 20) + item.row.depth * 16}px` }"
              @click="activateRow(view, item)"
              @dblclick="keepRow(item)"
              @keydown.enter.self.prevent="activateRow(view, item)"
              @contextmenu="openMenu($event, item)"
            >
              <template v-if="item.row.kind === 'folder'">
                <AppIcon :name="item.row.expanded ? 'chevronDown' : 'chevronRight'" :size="12" class="folder-chevron" />
                <AppIcon :name="item.row.expanded ? 'folderOpen' : 'folder'" :size="14" class="folder-icon" />
                <span class="folder-name">{{ item.row.name }}</span>
                <span class="end">
                  <span class="folder-count">{{ item.row.count }}</span>
                </span>
              </template>
              <template v-else-if="item.conflict !== null">
                <AppIcon :name="fileIcon(item.row.change.path)" :size="14" class="file-icon git-modified" />
                <span class="conflict-text">
                  <span class="conflict-name">
                    <span class="file-name">{{ item.row.name }}</span>
                    <span v-if="!panel.changesAsTree.value && item.row.directory !== ''" class="directory">{{
                      item.row.directory
                    }}</span>
                  </span>
                  <span class="conflict-kind">{{ conflictKindLabel(item.conflict.kind) }}</span>
                </span>
                <span
                  class="badge"
                  :class="item.conflict.state"
                  role="status"
                  :aria-label="conflictBadge(item.conflict).title"
                  :title="conflictBadge(item.conflict).title"
                >
                  <AppIcon
                    :name="item.conflict.state === 'unresolved' ? 'alert' : 'circleCheck'"
                    :size="12"
                  />
                  <span>{{ conflictBadge(item.conflict).label }}</span>
                </span>
              </template>
              <template v-else>
                <AppIcon :name="fileIcon(item.row.change.path)" :size="14" class="file-icon" :class="`git-${item.row.change.kind}`" />
                <span class="file-name">{{ item.row.name }}</span>
                <span v-if="!panel.changesAsTree.value && item.row.directory !== ''" class="directory">{{
                  item.row.directory
                }}</span>
                <span class="end">
                  <span v-if="(item.row.change.additions ?? 0) > 0" class="additions">+{{ item.row.change.additions }}</span>
                  <span v-if="(item.row.change.deletions ?? 0) > 0" class="deletions">-{{ item.row.change.deletions }}</span>
                  <span class="letter" :class="`git-${item.row.change.kind}`">{{ changeLetter(item.row.change.kind) }}</span>
                </span>
              </template>
              <span v-if="item.conflict?.state === 'unresolved'" class="row-actions conflict-actions">
                <button
                  v-for="resolution in item.conflict.resolutions"
                  :key="resolution"
                  type="button"
                  class="icon-button resolve"
                  :title="resolutionLabel(resolution)"
                  :aria-label="resolutionLabel(resolution)"
                  :disabled="state.busy.value"
                  @click.stop="resolve(item.conflict, resolution)"
                  @dblclick.stop
                >
                  <AppIcon
                    :name="RESOLUTION_ICONS[resolution]"
                    :size="14"
                  />
                </button>
              </span>
              <span v-else-if="item.conflict !== null" class="row-actions conflict-actions">
                <button
                  type="button"
                  class="icon-button resolve"
                  :title="item.area === 'staged' ? 'Unstage' : 'Stage'"
                  :aria-label="item.area === 'staged' ? 'Unstage' : 'Stage'"
                  :disabled="state.busy.value"
                  @click.stop="stageOrUnstage(item.conflict.section, pathsUnder(view, item.row))"
                  @dblclick.stop
                >
                  <AppIcon :name="item.area === 'staged' ? 'minus' : 'plus'" :size="14" />
                </button>
              </span>
              <span v-else-if="view.id === 'changes' || view.id === 'staged'" class="row-actions">
                <button
                  type="button"
                  class="icon-button action"
                  :title="
                    item.row.kind === 'file' && view.id === 'changes' && item.row.change.kind === 'untracked'
                      ? 'Delete file'
                      : 'Discard changes'
                  "
                  :aria-label="
                    item.row.kind === 'file' && view.id === 'changes' && item.row.change.kind === 'untracked'
                      ? 'Delete file'
                      : 'Discard changes'
                  "
                  :disabled="state.busy.value"
                  @click.stop="discardRow(view, view.id, item.row)"
                  @dblclick.stop
                >
                  <AppIcon
                    :name="
                      item.row.kind === 'file' && view.id === 'changes' && item.row.change.kind === 'untracked'
                        ? 'trash'
                        : 'undo'
                    "
                    :size="13"
                  />
                </button>
                <button
                  type="button"
                  class="icon-button action"
                  :title="view.id === 'staged' ? 'Unstage' : 'Stage'"
                  :aria-label="view.id === 'staged' ? 'Unstage' : 'Stage'"
                  :disabled="state.busy.value"
                  @click.stop="stageOrUnstage(view.id, pathsUnder(view, item.row))"
                  @dblclick.stop
                >
                  <AppIcon :name="view.id === 'staged' ? 'minus' : 'plus'" :size="13" />
                </button>
              </span>
            </div>
          </div>
        </section>
      </div>
    </template>
  </section>
</template>

<style scoped>
.source-control {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  font-size: 12px;
}

.empty {
  margin: 12px;
  color: var(--fg-faint);
  font-size: 12px;
}

.head {
  display: flex;
  flex: none;
  flex-direction: column;
  padding: 4px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 11px;
}

.head-row {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  min-height: 28px;
}

.branch-trigger {
  display: flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg);
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
}

.branch-trigger:focus-visible {
  outline: 1px solid var(--ring);
}

.branch-name,
.detached-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detached {
  display: flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  border-radius: 6px;
  color: var(--git-modified);
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
}

.additions {
  color: var(--git-added);
}

.deletions {
  color: var(--git-deleted);
}

.compose {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-bottom: 1px solid var(--border);
}

.message {
  box-sizing: border-box;
  min-height: 56px;
  padding: 8px;
  resize: vertical;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--bg-sidebar-item);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.message::placeholder {
  color: var(--fg-faint);
}

.message:focus {
  border-color: var(--ring);
}

.action-area {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.actions {
  display: flex;
  align-items: stretch;
  min-width: 0;
}

.primary,
.more {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 6px;
  border: 1px solid rgb(255 255 255 / 15%);
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color 0.15s,
    background-color 0.15s,
    opacity 0.15s;
}

.primary {
  flex: 1;
  min-width: 0;
  border-radius: 8px 0 0 8px;
}

.more {
  flex: none;
  width: 28px;
  border-left: 1px solid rgb(255 255 255 / 15%);
  border-radius: 0 8px 8px 0;
}

.primary:disabled,
.more.faded {
  opacity: 0.5;
}

.primary:disabled {
  cursor: default;
}

.primary:focus-visible,
.more:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.primary:hover:not(:disabled),
.more:hover {
  border-color: rgb(172 172 172 / 35%);
  background: rgb(255 255 255 / 7.5%);
}

.primary-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.spinner {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.remote-failure {
  margin: 0;
  color: rgb(255 101 104);
  font-size: 11px;
}

.failure {
  display: flex;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--danger-border);
  border-top: 2px solid var(--danger);
  border-radius: 8px;
  background: var(--danger-bg);
}

.failure-icon {
  margin-top: 1px;
  color: var(--danger-fg);
}

.failure-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.failure-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
}

.dismiss {
  width: 20px;
  height: 20px;
}

.failure-text {
  margin: 0;
  overflow: auto;
  max-height: 160px;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.details {
  align-self: flex-start;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: transparent;
  color: var(--fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.list-head {
  display: flex;
  flex: none;
  gap: 6px;
  align-items: center;
  height: 36px;
  padding: 0 8px 0 12px;
}

.scope {
  display: inline-flex;
  flex-shrink: 1;
  gap: 2px;
  align-items: center;
  min-width: 0;
  height: 24px;
  margin-left: -2px;
  padding: 0 2px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s;
}

.scope:hover {
  background: rgb(64 64 64);
}

.scope:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgb(115 115 115 / 50%);
}

.scope-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-chevron {
  flex: none;
  color: var(--fg-muted);
}

.icon-button.scope-clear {
  flex: none;
  width: 20px;
  height: 20px;
  margin-left: -4px;
}

.scope-count {
  flex: 1;
  margin-left: -4px;
  color: var(--fg-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.compare-error {
  margin: 12px;
  padding: 12px;
  border: 1px solid rgb(255 255 255 / 4%);
  border-radius: 8px;
  background: rgb(38 38 38 / 20%);
  font-size: 12px;
}

.compare-error-title {
  color: var(--fg);
  font-weight: 500;
}

.compare-error-message {
  margin-top: 4px;
  color: var(--fg-muted);
  overflow-wrap: anywhere;
}

.compare-error-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 12px;
}

.outline-small {
  height: 28px;
  padding: 0 10px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.outline-small:hover {
  background: rgb(255 255 255 / 7.5%);
}

.nothing {
  padding: 24px 16px;
}

.nothing-title {
  color: var(--fg);
  font-size: 14px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.nothing-detail {
  margin-top: 4px;
  color: var(--fg-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.empty-small {
  margin: 0;
  padding: 12px 16px;
  color: var(--fg-muted);
  font-size: 12px;
}

.section-note {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 0;
  padding: 4px 12px 4px 20px;
  color: var(--fg-muted);
  font-size: 12px;
}

.icon-button.tool,
.icon-button.action {
  width: 22px;
  height: 22px;
}

.icon-button:disabled {
  color: var(--fg-dim);
  cursor: default;
}

.icon-button.on {
  background: var(--bg-hover);
  color: var(--fg);
}

.icon-button:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--fg);
}

.sections {
  flex: 1;
  min-height: 0;
  padding-bottom: 8px;
  overflow: auto;
}

.section {
  margin-top: 6px;
}

.section-head {
  display: flex;
  align-items: center;
  height: 28px;
  padding: 0 8px 0 12px;
}

.section-title {
  display: flex;
  flex: 1;
  gap: 5px;
  align-items: center;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  cursor: pointer;
}

.section-name {
  overflow: hidden;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.6px;
  text-overflow: ellipsis;
  text-transform: uppercase;
  white-space: nowrap;
  opacity: 0.7;
}

.section-path {
  min-width: 0;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.85;
}

.section-count {
  color: var(--fg-muted);
  font-size: 11px;
}

.section-chevron {
  color: var(--fg-muted);
}

.section-actions {
  display: flex;
  flex: none;
  gap: 2px;
  align-items: center;
}

.view-all {
  height: 22px;
  padding: 0 4px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.view-all:hover {
  color: var(--fg);
}

.row {
  position: relative;
  display: flex;
  gap: 6px;
  align-items: center;
  height: 24px;
  box-sizing: border-box;
  padding: 4px 12px 4px 20px;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
}

.row:hover {
  background: rgb(64 64 64);
}

.row.opened {
  background: var(--bg-sidebar-active);
}

.file-icon,
.folder-icon,
.folder-chevron {
  flex: none;
}

.folder-icon,
.folder-chevron {
  color: var(--fg-muted);
}

.file-name {
  min-width: 0;
  overflow: hidden;
  color: var(--fg);
  font-size: 12px;
  text-overflow: ellipsis;
}

.folder-name {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 12px;
  text-overflow: ellipsis;
}

.directory {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 11px;
  text-overflow: ellipsis;
}

.end {
  display: flex;
  flex: none;
  gap: 4px;
  align-items: center;
  margin-left: auto;
  padding-left: 6px;
  font-size: 10px;
}

.letter {
  width: 10px;
  font-weight: 700;
  text-align: center;
}

.folder-count {
  color: var(--fg-muted);
  font-weight: 700;
}

.row-actions {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  display: none;
  gap: 2px;
  align-items: center;
  padding: 0 8px 0 6px;
  background: rgb(64 64 64);
}

.row:hover .row-actions {
  display: flex;
}

.row:hover .end {
  visibility: hidden;
}

.row.conflict {
  gap: 4px;
  height: auto;
  min-height: 24px;
}

.row.conflict:hover {
  background: rgb(64 64 64 / 40%);
}

.conflict-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  font-size: 12px;
  line-height: 16px;
}

.conflict-name {
  display: flex;
  gap: 6px;
  align-items: baseline;
  min-width: 0;
}

.conflict-kind {
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 11px;
  line-height: 15px;
  text-overflow: ellipsis;
}

.badge {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
  padding: 2px 8px;
  border-radius: 9999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 15px;
}

.badge.unresolved {
  background: rgb(255 101 104 / 12%);
  color: rgb(255 101 104);
}

.badge.resolvedLocally {
  background: rgb(0 188 125 / 12%);
  color: rgb(0 212 146);
}

.conflict-actions {
  gap: 6px;
  padding: 0 12px 0 8px;
}

.row:hover .badge {
  visibility: hidden;
}

.icon-button.resolve {
  width: 24px;
  height: 24px;
  border-radius: 8px;
}
</style>
