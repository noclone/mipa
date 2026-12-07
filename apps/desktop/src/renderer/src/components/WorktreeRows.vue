<script setup lang="ts">
import type { Project, ProjectId, WorkspaceState, WorktreeCreation } from '@mipa/protocol';
import { onBeforeUnmount, ref } from 'vue';
import type { BadgeReason } from '../conversation/attention';
import type { OngoingRow } from '../conversation/ongoing';
import { useCore } from '../core/connection';
import { useContextMenus } from '../ui/context-menus';
import { ageLabel, CREATION_FAILED, CREATION_STEPS, worktreeActivity } from '../worktrees/worktree-texts';
import AppIcon from './AppIcon.vue';
import AttentionBadge from './AttentionBadge.vue';
import OngoingList from './OngoingList.vue';

const props = defineProps<{
  workspace: WorkspaceState;
  worktrees: readonly Project[];
  creations: readonly WorktreeCreation[];
  attention: ReadonlyMap<ProjectId, BadgeReason | null>;
  ongoing: ReadonlyMap<ProjectId, readonly OngoingRow[]>;
  startedBy: ReadonlyMap<ProjectId, string>;
}>();
const core = useCore();
const menus = useContextMenus();

const AGE_REFRESH_MS = 30_000;
const now = ref(Date.now());
const timer = setInterval(() => {
  now.value = Date.now();
}, AGE_REFRESH_MS);
onBeforeUnmount(() => clearInterval(timer));

const activate = (projectId: ProjectId): void => {
  if (projectId !== props.workspace.activeProjectId) {
    void core.request('project.activate', { projectId }).catch(() => undefined);
  }
};

const dismiss = (creation: WorktreeCreation): void => {
  void core.requestQuietly('worktree.dismissCreation', { creationId: creation.id }).catch(() => undefined);
};
</script>

<template>
  <div v-for="worktree in worktrees" :key="worktree.id" class="worktree-block">
    <button
      type="button"
      class="worktree"
      :class="{ active: worktree.id === workspace.activeProjectId }"
      :title="worktree.worktree?.note ? `${worktree.rootPath}\n${worktree.worktree.note}` : worktree.rootPath"
      @click="activate(worktree.id)"
      @contextmenu="menus.openForProject($event, worktree)"
    >
      <AppIcon name="gitBranch" :size="13" class="branch-icon" />
      <span v-if="startedBy.has(worktree.id)" class="pending-text">
        <span class="worktree-name">{{ worktree.name }}</span>
        <span class="step">started by {{ startedBy.get(worktree.id) }}</span>
      </span>
      <span v-else class="worktree-name">{{ worktree.name }}</span>
      <AttentionBadge v-if="attention.get(worktree.id)" :reason="attention.get(worktree.id) ?? null" />
      <span v-else class="age">{{ ageLabel(worktreeActivity(workspace, worktree), now) }}</span>
    </button>
    <OngoingList :conversations="ongoing.get(worktree.id) ?? []" :indent="52" />
  </div>
  <div v-for="creation in creations" :key="creation.id" class="pending" :aria-busy="creation.error === null">
    <AppIcon v-if="creation.error === null" name="loader" :size="13" class="spinner" />
    <AppIcon v-else name="circleAlert" :size="13" class="failed-icon" />
    <span class="pending-text">
      <span class="worktree-name">{{ creation.name }}</span>
      <span class="step" :class="{ failed: creation.error !== null }" :title="creation.error ?? undefined">
        {{ creation.error === null ? CREATION_STEPS[creation.step] : CREATION_FAILED }}
      </span>
    </span>
    <button
      v-if="creation.error !== null"
      type="button"
      class="dismiss"
      title="Dismiss"
      aria-label="Dismiss"
      @click="dismiss(creation)"
    >
      <AppIcon name="cross" :size="12" />
    </button>
  </div>
</template>

<style scoped>
.worktree-block {
  display: flex;
  flex-direction: column;
}

.worktree,
.pending {
  display: flex;
  gap: 8px;
  align-items: center;
  box-sizing: border-box;
  width: calc(100% - 22px);
  min-height: 30px;
  margin-left: 22px;
  padding: 4px 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-soft);
  text-align: left;
}

.worktree {
  cursor: pointer;
}

.worktree:hover {
  background: var(--bg-hover);
}

.worktree:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.worktree.active {
  border-color: var(--border-strong);
  background: var(--bg-sidebar-active);
  color: var(--fg);
}

.branch-icon {
  flex: none;
  color: var(--fg-muted);
}

.worktree-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.age {
  flex: none;
  min-width: 2.5em;
  color: rgb(172 172 172 / 70%);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.pending-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.step {
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step.failed {
  color: var(--danger-fg);
}

.spinner {
  flex: none;
  color: var(--fg-muted);
  animation: spin 0.9s linear infinite;
}

.failed-icon {
  flex: none;
  color: var(--danger-fg);
}

.dismiss {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}

.dismiss:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
