<script setup lang="ts">
import type { ProjectId, SetupRun, WorktreeSettings } from '@mipa/protocol';
import { computed, ref } from 'vue';
import { useCore } from '../../core/connection';
import { useUi } from '../../ui/ui-state';
import DialogShell from './DialogShell.vue';

const props = defineProps<{ projectId: ProjectId }>();
const core = useCore();
const ui = useUi();

const project = computed(() => core.workspace.value?.projects.find((candidate) => candidate.id === props.projectId) ?? null);
const initial = project.value?.worktreeSettings;
const baseRef = ref(initial?.baseRef ?? '');
const setupScript = ref(initial?.setupScript ?? '');
const archiveScript = ref(initial?.archiveScript ?? '');
const runSetup = ref<SetupRun>(initial?.runSetup ?? 'ask');
const whenAgentsFinish = ref(project.value?.todoSettings.whenAgentsFinish ?? '');
const error = ref<string | null>(null);
const saving = ref(false);

const RUN_CHOICES: readonly { value: SetupRun; label: string; detail: string }[] = [
  { value: 'ask', label: 'Ask every time', detail: 'Prompt before running setup.' },
  { value: 'always', label: 'Run by default', detail: 'Run setup automatically.' },
  { value: 'never', label: 'Skip by default', detail: 'Only run setup when chosen.' },
];

const VARIABLES: readonly { name: string; detail: string }[] = [
  {
    name: 'MIPA_ROOT_PATH',
    detail: 'Path to the main repo checkout. Useful for copying shared files, like .env, into a worktree.',
  },
  { name: 'MIPA_WORKTREE_PATH', detail: 'Path to the worktree being created. Setup commands run from this directory.' },
  { name: 'MIPA_WORKSPACE_NAME', detail: 'Name of the workspace, usually based on the branch name.' },
];

const save = async (): Promise<void> => {
  const current = project.value;
  if (current === null || saving.value) {
    return;
  }
  saving.value = true;
  error.value = null;
  const settings: WorktreeSettings = {
    ...current.worktreeSettings,
    baseRef: baseRef.value.trim() === '' ? null : baseRef.value.trim(),
    setupScript: setupScript.value,
    archiveScript: archiveScript.value,
    runSetup: runSetup.value,
  };
  try {
    await core.requestQuietly('worktree.setSettings', { projectId: current.id, settings });
    await core.requestQuietly('todo.setSettings', {
      projectId: current.id,
      settings: { ...current.todoSettings, whenAgentsFinish: whenAgentsFinish.value },
    });
    ui.close();
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <DialogShell
    title-id="project-settings-title"
    :title="`${project?.name ?? 'Project'} settings`"
    description="Worktree and agent settings of this project. Saved on this machine."
    @close="ui.close()"
  >
    <label class="form-field">
      <span class="field-label">Default worktree base</span>
      <input v-model="baseRef" class="input" placeholder="origin/main" spellcheck="false" />
      <span class="hint">Default base branch or ref when creating worktrees.</span>
    </label>
    <label class="form-field">
      <span class="field-label">Setup script</span>
      <span class="hint">Runs after a new worktree is created; install deps, copy env files, run migrations.</span>
      <textarea
        v-model="setupScript"
        class="textarea mono"
        spellcheck="false"
        placeholder='# e.g. pnpm install
cp "$MIPA_ROOT_PATH/.env" "$MIPA_WORKTREE_PATH/.env"'
      />
    </label>
    <label class="form-field">
      <span class="field-label">Archive script</span>
      <span class="hint">Runs before a worktree is archived or removed.</span>
      <textarea
        v-model="archiveScript"
        class="textarea mono"
        spellcheck="false"
        placeholder='# e.g. echo "Cleaning up $MIPA_WORKSPACE_NAME"'
      />
    </label>
    <fieldset class="form-field choices">
      <legend class="field-label">When to run setup</legend>
      <label v-for="choice in RUN_CHOICES" :key="choice.value" class="choice">
        <input v-model="runSetup" type="radio" :value="choice.value" />
        <span>
          <span class="choice-title">{{ choice.label }}</span>
          <span class="hint">{{ choice.detail }}</span>
        </span>
      </label>
    </fieldset>
    <div class="form-field">
      <span class="field-label">Available environment variables</span>
      <dl class="variables">
        <template v-for="variable in VARIABLES" :key="variable.name">
          <dt>{{ variable.name }}</dt>
          <dd class="hint">{{ variable.detail }}</dd>
        </template>
      </dl>
    </div>
    <label class="form-field">
      <span class="field-label">When every agent has finished</span>
      <span class="hint">
        Given to the TODO coordinator with the summary of its agents' items, once they all have their items done and
        their turn ended.
      </span>
      <textarea
        v-model="whenAgentsFinish"
        class="textarea"
        maxlength="4000"
        placeholder="e.g. Run task release"
      />
    </label>
    <p v-if="error !== null" class="error" role="alert">{{ error }}</p>
    <template #footer>
      <button type="button" class="outline" @click="ui.close()">Cancel</button>
      <button type="button" class="primary" :disabled="saving" @click="save">Save</button>
    </template>
  </DialogShell>
</template>

<style scoped>
.mono {
  font-family: var(--font-mono);
  font-size: 12px;
}

.choices {
  margin: 0;
  padding: 0;
  border: 0;
}

.choice {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  cursor: pointer;
}

.choice > span {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.choice-title {
  font-size: 13px;
}

.variables {
  margin: 0;
}

.variables dt {
  margin-top: 6px;
  font-family: var(--font-mono);
  font-size: 12px;
}

.variables dd {
  margin: 2px 0 0;
}
</style>
