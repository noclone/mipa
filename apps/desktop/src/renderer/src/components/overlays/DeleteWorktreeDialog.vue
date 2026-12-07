<script setup lang="ts">
import type { ProjectId, WorktreeDeleteOutcome, WorktreeLoss } from '@mipa/protocol';
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue';
import { useCore } from '../../core/connection';
import { useUi } from '../../ui/ui-state';
import { useWorktreeActions } from '../../worktrees/worktree-actions';
import { deleteFailureText, lossSummary } from '../../worktrees/worktree-texts';
import DialogShell from './DialogShell.vue';

const props = defineProps<{ projectId: ProjectId }>();
const core = useCore();
const ui = useUi();
const worktrees = useWorktreeActions();
const deleteButton = useTemplateRef<HTMLButtonElement>('deleteButton');

const project = computed(() => core.workspace.value?.projects.find((candidate) => candidate.id === props.projectId) ?? null);
const loss = shallowRef<WorktreeLoss | null>(null);
const showPaths = ref(false);
const dontAsk = ref(false);
const deleting = ref(false);
const failure = shallowRef<Extract<WorktreeDeleteOutcome, { kind: 'failed' }> | null>(null);
const error = ref<string | null>(null);

onMounted(() => {
  deleteButton.value?.focus();
  core.requestQuietly('worktree.loss', { projectId: props.projectId }).then(
    (result) => {
      loss.value = result;
    },
    () => {
      loss.value = null;
    },
  );
});

const rememberChoice = async (): Promise<void> => {
  const settings = core.workspace.value?.settings;
  if (!dontAsk.value || settings === undefined) {
    return;
  }
  await core.requestQuietly('settings.update', {
    settings: { ...settings, workspaces: { ...settings.workspaces, askBeforeDeleting: false } },
  });
};

const run = async (force: boolean): Promise<void> => {
  const current = project.value;
  if (current === null || deleting.value) {
    return;
  }
  deleting.value = true;
  error.value = null;
  try {
    await rememberChoice().catch(() => undefined);
    const outcome = await worktrees.deleteNow(current, force);
    if (outcome.kind === 'failed') {
      failure.value = outcome;
      return;
    }
    ui.close();
    worktrees.report(outcome, current);
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    deleting.value = false;
  }
};
</script>

<template>
  <DialogShell
    title-id="delete-worktree-title"
    :title="`Delete ${project?.name ?? 'workspace'}?`"
    description="Deletes this workspace from disk. Merged branches are deleted too."
    @close="ui.close()"
  >
    <p class="loss" :class="{ warn: loss !== null && (loss.changes > 0 || loss.localOnlyCount > 0 || loss.conflict) }">
      {{ loss === null ? 'Checking for changes…' : lossSummary(loss) }}
    </p>
    <template v-if="loss !== null && loss.localOnlyCount > 0">
      <button type="button" class="link" :aria-expanded="showPaths" @click="showPaths = !showPaths">
        Show local-only paths
      </button>
      <ul v-if="showPaths" class="paths">
        <li v-for="path in loss.localOnly" :key="path">{{ path }}</li>
      </ul>
    </template>
    <div v-if="failure !== null" class="failure" role="alert">
      <p class="failure-title">Failed to delete workspace {{ failure.name }}</p>
      <p class="hint">{{ deleteFailureText(failure) }}</p>
      <pre v-if="failure.detail !== null" class="detail">{{ failure.detail }}</pre>
    </div>
    <p v-if="error !== null" class="error" role="alert">{{ error }}</p>
    <label class="dont-ask">
      <input v-model="dontAsk" type="checkbox" />
      <span>
        Don't ask again
        <span class="hint">{{ dontAsk ? 'You can change this in Settings.' : "We'll skip this confirmation next time." }}</span>
      </span>
    </label>
    <template #footer>
      <button type="button" class="outline" @click="ui.close()">Cancel</button>
      <button v-if="failure !== null" type="button" class="destructive" :disabled="deleting" @click="run(true)">
        {{ deleting ? 'Deleting…' : 'Force delete' }}
      </button>
      <button v-else ref="deleteButton" type="button" class="destructive" :disabled="deleting" @click="run(false)">
        {{ deleting ? 'Deleting…' : 'Delete' }}
      </button>
    </template>
  </DialogShell>
</template>

<style scoped>
.loss {
  margin: 0;
  color: var(--fg-muted);
  font-size: 13px;
}

.loss.warn {
  color: var(--waiting-fg);
}

.link {
  align-self: flex-start;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
}

.paths {
  max-height: 8rem;
  margin: 0;
  padding: 6px 10px;
  overflow-y: auto;
  border: 1px solid rgb(255 255 255 / 6%);
  border-radius: 8px;
  color: var(--fg-soft);
  font-family: var(--font-mono);
  font-size: 12px;
  list-style: none;
}

.failure {
  padding: 8px 10px;
  border: 1px solid var(--danger-border);
  border-radius: 8px;
  background: var(--danger-bg);
}

.failure-title {
  margin: 0 0 4px;
  color: var(--danger-fg);
  font-size: 13px;
  font-weight: 500;
}

.detail {
  max-height: 6rem;
  margin: 6px 0 0;
  overflow: auto;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: pre-wrap;
}

.dont-ask {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 13px;
  cursor: pointer;
}

.dont-ask > span {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
</style>
