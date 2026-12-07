<script setup lang="ts">
import type { LocalBranch, ProjectId, WorktreeContext } from '@mipa/protocol';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { BASE_REF_SEARCH_DELAY_MS, BASE_REF_SEARCH_LIMIT, shortRef } from '../../git/branch-compare';
import { useUi } from '../../ui/ui-state';
import {
  type BranchMode,
  createRequest,
  defaultRunSetup,
  type Suggestion,
  setupDecisionShown,
  suggestions,
} from '../../worktrees/create-form';
import { useWorktreeActions } from '../../worktrees/worktree-actions';
import AppIcon from '../AppIcon.vue';
import DialogShell from './DialogShell.vue';

const props = defineProps<{ parentId: ProjectId; branch: string | null }>();
const core = useCore();
const ui = useUi();
const worktrees = useWorktreeActions();
const nameInput = useTemplateRef<HTMLInputElement>('nameInput');

const parentId = ref<ProjectId>(props.parentId);
const name = ref('');
const pickedBranch = ref<string | null>(props.branch);
const branchMode = ref<BranchMode>('existing');
const newBranchName = ref('');
const advancedBranchName = ref('');
const showAdvanced = ref(false);
const note = ref('');
const base = ref<string | null>(null);
const createMore = ref(false);
const context = shallowRef<WorktreeContext | null>(null);
const branches = shallowRef<readonly LocalBranch[]>([]);
const suggestionsOpen = ref(false);
const baseOpen = ref(false);
const baseQuery = ref('');
const baseResults = shallowRef<readonly string[]>([]);
const baseSearching = ref(false);
const contextError = ref<string | null>(null);

const projects = computed(() => core.workspace.value?.projects ?? []);
const parents = computed(() => projects.value.filter((project) => project.worktree === null));
const parent = computed(() => projects.value.find((project) => project.id === parentId.value) ?? null);
const setupScript = computed(() => parent.value?.worktreeSettings.setupScript ?? '');
const runSetup = ref(defaultRunSetup(parent.value?.worktreeSettings.runSetup ?? 'ask'));
const projectDefault = computed(() => parent.value?.worktreeSettings.baseRef ?? null);
const effectiveBase = computed(() => base.value ?? context.value?.defaultBase ?? null);
const rows = computed((): Suggestion[] => suggestions(name.value, branches.value, projects.value));
const picked = computed(() => branches.value.find((branch) => branch.name === pickedBranch.value) ?? null);

let contextSerial = 0;
const load = async (): Promise<void> => {
  const mine = ++contextSerial;
  context.value = null;
  contextError.value = null;
  branches.value = [];
  const projectId = parentId.value;
  try {
    const [loaded, local] = await Promise.all([
      core.requestQuietly('worktree.context', { parentId: projectId }),
      core.requestQuietly('git.localBranches', { projectId }),
    ]);
    if (mine === contextSerial) {
      context.value = loaded;
      branches.value = local.branches;
    }
  } catch (error) {
    if (mine === contextSerial) {
      contextError.value = error instanceof Error ? error.message : String(error);
    }
  }
};

watch(parentId, () => {
  base.value = null;
  pickedBranch.value = null;
  runSetup.value = defaultRunSetup(parent.value?.worktreeSettings.runSetup ?? 'ask');
  void load();
});

onMounted(() => {
  void load();
  nameInput.value?.focus();
});

let baseTimer: ReturnType<typeof setTimeout> | null = null;
let baseSerial = 0;
watch(baseQuery, (value) => {
  if (baseTimer !== null) {
    clearTimeout(baseTimer);
  }
  const mine = ++baseSerial;
  const query = value.trim();
  baseSearching.value = true;
  baseTimer = setTimeout(() => {
    baseTimer = null;
    core
      .requestQuietly('git.searchBaseRefs', { projectId: parentId.value, query, limit: BASE_REF_SEARCH_LIMIT })
      .then(
        ({ refs }) => {
          if (mine === baseSerial) {
            baseResults.value = refs.map(shortRef);
            baseSearching.value = false;
          }
        },
        () => {
          if (mine === baseSerial) {
            baseResults.value = [];
            baseSearching.value = false;
          }
        },
      );
  }, BASE_REF_SEARCH_DELAY_MS);
});

onBeforeUnmount(() => {
  baseSerial += 1;
  contextSerial += 1;
  if (baseTimer !== null) {
    clearTimeout(baseTimer);
  }
});

const openBase = (): void => {
  baseOpen.value = !baseOpen.value;
  if (baseOpen.value) {
    baseQuery.value = '';
  }
};

const chooseBase = (ref: string): void => {
  base.value = ref;
  baseOpen.value = false;
};

const setAsDefault = async (): Promise<void> => {
  const current = parent.value;
  if (current === null || effectiveBase.value === null) {
    return;
  }
  try {
    await core.requestQuietly('worktree.setSettings', {
      projectId: current.id,
      settings: { ...current.worktreeSettings, baseRef: effectiveBase.value },
    });
  } catch {
    contextError.value = 'Could not update the project default branch. Try again.';
  }
};

const choose = (row: Suggestion): void => {
  suggestionsOpen.value = false;
  if (row.kind === 'name') {
    name.value = row.name;
    pickedBranch.value = null;
    return;
  }
  if (row.openProjectId !== null) {
    ui.close();
    void core.request('project.activate', { projectId: row.openProjectId }).catch(() => undefined);
    return;
  }
  if (!row.disabled) {
    pickedBranch.value = row.branch;
    branchMode.value = 'existing';
    name.value = '';
  }
};

const reset = (): void => {
  name.value = '';
  pickedBranch.value = null;
  newBranchName.value = '';
  advancedBranchName.value = '';
  note.value = '';
  nameInput.value?.focus();
};

const create = (): void => {
  if (parent.value === null) {
    return;
  }
  const request = createRequest({
    parentId: parentId.value,
    name: name.value,
    pickedBranch: pickedBranch.value,
    branchMode: branchMode.value,
    newBranchName: newBranchName.value,
    advancedBranchName: advancedBranchName.value,
    base: base.value,
    note: note.value,
    runSetup: setupDecisionShown(setupScript.value) && runSetup.value,
  });
  void worktrees.create(request);
  if (createMore.value) {
    reset();
    void load();
  } else {
    ui.close();
  }
};

const onNameKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Enter') {
    event.preventDefault();
    suggestionsOpen.value = false;
    create();
  }
};
</script>

<template>
  <DialogShell
    title-id="create-worktree-title"
    title="Create worktree"
    description="Choose the project and workspace name."
    @close="ui.close()"
  >
    <label class="form-field">
      <span class="field-label">Project</span>
      <select v-model="parentId" class="select">
        <option v-for="candidate in parents" :key="candidate.id" :value="candidate.id">{{ candidate.name }}</option>
      </select>
    </label>
    <div class="form-field">
      <div class="label-row">
        <span class="field-label">Create From <span class="optional">[Optional]</span></span>
        <div class="base">
          <button type="button" class="base-button" :aria-expanded="baseOpen" @click="openBase">
            <AppIcon name="gitBranch" :size="12" />
            <span class="base-text">Branch from {{ effectiveBase ?? '…' }}</span>
            <AppIcon name="chevronDown" :size="12" />
          </button>
          <div v-if="baseOpen" class="base-menu">
            <input
              v-model="baseQuery"
              class="input"
              placeholder="Search repo branches..."
              aria-label="Search repo branches"
              spellcheck="false"
              autocomplete="off"
            />
            <p v-if="baseSearching" class="hint">Searching branches...</p>
            <p v-else-if="baseResults.length === 0" class="hint">No branches found.</p>
            <div class="base-results">
              <button
                v-for="candidate in baseResults"
                :key="candidate"
                type="button"
                class="row"
                @click="chooseBase(candidate)"
              >
                <span class="row-label">
                  {{ candidate === context?.defaultBase ? `${candidate} (default)` : candidate }}
                </span>
                <span v-if="candidate === projectDefault" class="chip">Project default</span>
                <span v-else-if="candidate === effectiveBase" class="chip">Current default</span>
              </button>
            </div>
            <button
              type="button"
              class="outline small"
              :disabled="effectiveBase === null || effectiveBase === projectDefault"
              @click="setAsDefault"
            >
              Set as default
            </button>
          </div>
        </div>
      </div>
      <input
        ref="nameInput"
        v-model="name"
        class="input"
        :placeholder="pickedBranch === null ? 'Type a workspace name' : 'Automatic name'"
        aria-label="Workspace name"
        spellcheck="false"
        autocomplete="off"
        @focus="suggestionsOpen = true"
        @input="suggestionsOpen = true"
        @keydown="onNameKeydown"
      />
      <div v-if="suggestionsOpen && name.trim() !== ''" class="suggestions">
        <button
          v-for="row in rows"
          :key="row.kind === 'name' ? 'name' : row.branch"
          type="button"
          class="row"
          :disabled="row.kind === 'branch' && row.disabled"
          @mousedown.prevent="choose(row)"
        >
          <AppIcon :name="row.kind === 'name' ? 'plus' : 'gitBranch'" :size="13" />
          <span class="row-label">{{ row.label }}</span>
          <span v-if="row.kind === 'branch' && row.trailing !== null" class="trailing">{{ row.trailing }}</span>
        </button>
        <p v-if="rows.length === 1" class="hint pad">No matching branches.</p>
      </div>
      <p v-else-if="name.trim() === '' && pickedBranch === null" class="hint">
        Start typing to create a name or find a source.
      </p>
    </div>
    <fieldset v-if="pickedBranch !== null" class="form-field radios">
      <legend class="field-label">Branch for this worktree</legend>
      <label class="radio-row">
        <input v-model="branchMode" type="radio" value="existing" />
        <span>
          <span class="radio-title">Existing branch</span>
          <span class="hint">New commits go on {{ pickedBranch }}.</span>
        </span>
      </label>
      <label class="radio-row">
        <input v-model="branchMode" type="radio" value="new" />
        <span>
          <span class="radio-title">New branch</span>
          <span class="hint">Create a new local branch from {{ pickedBranch }}.</span>
        </span>
      </label>
      <input
        v-if="branchMode === 'new'"
        v-model="newBranchName"
        class="input"
        placeholder="Automatic name"
        aria-label="New branch name"
        spellcheck="false"
      />
      <p v-if="picked !== null && picked.checkedOutIn !== null" class="hint">
        Checked out in {{ picked.checkedOutIn }}
      </p>
    </fieldset>
    <label class="form-field">
      <span class="field-label">Note</span>
      <textarea v-model="note" class="textarea" placeholder="Write a note" />
    </label>
    <div v-if="setupDecisionShown(setupScript)" class="form-field">
      <span class="field-label">Setup script <span class="optional">local settings</span></span>
      <p class="hint">Run setup now?</p>
      <fieldset class="segmented" aria-label="Run setup now?">
        <label :class="{ on: runSetup }">
          <input v-model="runSetup" class="hidden-radio" type="radio" :value="true" />
          Run setup now
        </label>
        <label :class="{ on: !runSetup }">
          <input v-model="runSetup" class="hidden-radio" type="radio" :value="false" />
          Skip for now
        </label>
      </fieldset>
    </div>
    <div class="form-field">
      <button type="button" class="advanced" :aria-expanded="showAdvanced" @click="showAdvanced = !showAdvanced">
        <AppIcon :name="showAdvanced ? 'chevronDown' : 'chevronRight'" :size="12" />
        Advanced
      </button>
      <label v-if="showAdvanced && pickedBranch === null" class="form-field">
        <span class="field-label">Branch name</span>
        <input
          v-model="advancedBranchName"
          class="input"
          placeholder="feature/my-branch"
          aria-label="Branch name"
          spellcheck="false"
        />
      </label>
    </div>
    <p v-if="contextError !== null" class="error" role="alert">{{ contextError }}</p>
    <template #footer>
      <label class="more">
        <input v-model="createMore" type="checkbox" />
        Create more
      </label>
      <button type="button" class="primary" :disabled="parent === null" @click="create">Create</button>
    </template>
  </DialogShell>
</template>

<style scoped>
.label-row {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.base {
  position: relative;
  flex: none;
}

.base-button {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  max-width: 240px;
  height: 22px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.base-button:hover {
  background: rgb(255 255 255 / 6%);
  color: var(--fg);
}

.base-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.base-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  width: 300px;
  padding: 8px;
  border: 1px solid rgb(255 255 255 / 12%);
  border-radius: 8px;
  background: rgb(23 23 23);
  box-shadow: var(--shadow-menu);
}

.base-results,
.suggestions {
  display: flex;
  flex-direction: column;
  max-height: 12rem;
  overflow-y: auto;
}

.suggestions {
  padding: 4px;
  border: 1px solid rgb(255 255 255 / 6%);
  border-radius: 8px;
}

.row {
  display: flex;
  gap: 8px;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.row:disabled {
  color: var(--fg-dim);
  cursor: default;
}

.row:hover:not(:disabled) {
  background: rgb(38 38 38 / 80%);
}

.row-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trailing {
  flex: none;
  max-width: 50%;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chip {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgb(255 255 255 / 8%);
  color: var(--fg-muted);
  font-size: 11px;
}

.pad {
  padding: 4px 8px;
}

.radios {
  margin: 0;
  padding: 0;
  border: 0;
}

.radio-row {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  cursor: pointer;
}

.radio-row > span {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.radio-title {
  font-size: 13px;
  font-weight: 500;
}

.segmented {
  display: inline-flex;
  align-self: flex-start;
  padding: 2px;
  border: 1px solid rgb(255 255 255 / 12%);
  border-radius: 8px;
}

.segmented {
  margin: 0;
}

.segmented label {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  color: var(--fg-muted);
  font-size: 12px;
  cursor: pointer;
}

.segmented label:has(.hidden-radio:focus-visible) {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.hidden-radio {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.segmented label.on {
  background: rgb(255 255 255 / 10%);
  color: var(--fg);
}

.advanced {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  align-self: flex-start;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.more {
  display: inline-flex;
  flex: 1;
  gap: 6px;
  align-items: center;
  color: var(--fg-muted);
  font-size: 12px;
  cursor: pointer;
}

.small {
  height: 26px;
  font-size: 12px;
}
</style>
