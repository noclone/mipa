<script setup lang="ts">
import {
  type BranchPrefix,
  type CleanupReport,
  DEFAULT_SETTINGS,
  type PermissionMode,
  type Settings,
  type WorkspaceCleanup,
  type WorkspaceSettings,
} from '@mipa/protocol';
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import { useCore } from '../../core/connection';
import { PERMISSION_MODES } from '../../keyboard/conversation-commands';
import { useUi } from '../../ui/ui-state';
import { branchExample, isValidPrefix } from '../../worktrees/worktree-texts';
import AppIcon from '../AppIcon.vue';
import OverlayFrame from './OverlayFrame.vue';

const core = useCore();
const ui = useUi();
const list = useTemplateRef<HTMLFieldSetElement>('list');
const error = ref<string | null>(null);

const settings = computed(() => core.workspace.value?.settings ?? DEFAULT_SETTINGS);

onMounted(() => list.value?.querySelector<HTMLInputElement>('input:checked')?.focus());

const save = async (change: Partial<Settings>): Promise<void> => {
  error.value = null;
  try {
    await core.request('settings.update', { settings: { ...settings.value, ...change } });
  } catch (caught) {
    error.value = `The setting could not be saved: ${caught instanceof Error ? caught.message : String(caught)}`;
  }
};

const choose = (mode: PermissionMode): Promise<void> => save({ defaultPermissionMode: mode });

const terminalFont = ref(settings.value.terminalFont ?? '');
const saveTerminalFont = (): Promise<void> =>
  save({ terminalFont: terminalFont.value.trim() === '' ? null : terminalFont.value.trim() });

const workspaces = computed(() => settings.value.workspaces);
const saveWorkspaces = (change: Partial<WorkspaceSettings>): Promise<void> =>
  save({ workspaces: { ...workspaces.value, ...change } });
const saveCleanup = (change: Partial<WorkspaceCleanup>): Promise<void> =>
  saveWorkspaces({ cleanup: { ...workspaces.value.cleanup, ...change } });

const directory = ref(workspaces.value.directory ?? '');
const saveDirectory = (): Promise<void> =>
  saveWorkspaces({ directory: directory.value.trim() === '' ? null : directory.value.trim() });
const browse = async (): Promise<void> => {
  const picked = await window.mipa.pickDirectory(directory.value.trim() === '' ? null : directory.value.trim());
  if (picked !== null) {
    directory.value = picked;
    await saveDirectory();
  }
};

const customPrefix = ref(workspaces.value.branchPrefix.kind === 'custom' ? workspaces.value.branchPrefix.prefix : '');
const prefixKind = computed(() => workspaces.value.branchPrefix.kind);
const choosePrefix = (kind: BranchPrefix['kind']): Promise<void> =>
  saveWorkspaces({ branchPrefix: kind === 'custom' ? { kind, prefix: customPrefix.value.trim() } : { kind } });
const saveCustomPrefix = (): Promise<void> | undefined =>
  isValidPrefix(customPrefix.value) ? choosePrefix('custom') : undefined;

const username = ref<string | null>(null);
onMounted(() => {
  const parent = core.workspace.value?.projects.find((project) => project.worktree === null);
  if (parent !== undefined) {
    core.requestQuietly('worktree.context', { parentId: parent.id }).then(
      (context) => {
        username.value = context.username;
      },
      () => undefined,
    );
  }
});
const prefixFeedback = computed(() => {
  if (prefixKind.value === 'custom' && !isValidPrefix(customPrefix.value)) {
    return 'Prefix cannot contain spaces or special characters like ~ ^ : ? * [ \\';
  }
  const example = branchExample(
    prefixKind.value === 'custom' ? { kind: 'custom', prefix: customPrefix.value } : workspaces.value.branchPrefix,
    username.value,
  );
  return example === null ? 'No prefix will be applied' : `Branches will be named ${example}`;
});

const inactiveDays = ref(String(workspaces.value.cleanup.inactiveDays ?? 30));
const DEFAULT_INACTIVE_DAYS = 30;
const toggleInactive = (): Promise<void> =>
  saveCleanup({
    inactiveDays:
      workspaces.value.cleanup.inactiveDays === null ? Number(inactiveDays.value) || DEFAULT_INACTIVE_DAYS : null,
  });
const saveInactiveDays = (): Promise<void> | undefined => {
  const days = Math.floor(Number(inactiveDays.value));
  return workspaces.value.cleanup.inactiveDays !== null && days > 0 ? saveCleanup({ inactiveDays: days }) : undefined;
};

const cleaning = ref(false);
const cleanupResult = ref<string | null>(null);
const describeCleanup = (report: CleanupReport): string => {
  if (report.deleted.length === 0 && report.failed.length === 0) {
    return 'No workspace matched the rules.';
  }
  const parts = [
    report.deleted.length > 0 ? `Deleted ${report.deleted.join(', ')}.` : '',
    report.failed.length > 0 ? `${report.failed.length} couldn't be deleted.` : '',
    report.keptBranches.length > 0 ? `Kept unmerged branches ${report.keptBranches.join(', ')}.` : '',
  ];
  return parts.filter((part) => part !== '').join(' ');
};
const runCleanup = async (): Promise<void> => {
  cleaning.value = true;
  cleanupResult.value = null;
  try {
    cleanupResult.value = describeCleanup((await core.requestQuietly('worktree.runCleanup', {})).report);
  } catch (caught) {
    cleanupResult.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    cleaning.value = false;
  }
};

</script>

<template>
  <OverlayFrame label="Settings" @dismiss="ui.close()">
    <header class="header">
      <h2 class="title">Settings</h2>
    </header>
    <section class="section">
      <fieldset ref="list" class="choices">
        <legend class="section-title">Permission mode of new conversations</legend>
        <p class="help">Change it for one conversation from the command palette.</p>
        <label v-for="choice in PERMISSION_MODES" :key="choice.mode" class="choice">
          <input
            type="radio"
            class="radio"
            name="default-permission-mode"
            :value="choice.mode"
            :checked="choice.mode === settings.defaultPermissionMode"
            @change="choose(choice.mode)"
          />
          <span class="label">{{ choice.label }}</span>
          <span class="detail">{{ choice.detail }}</span>
          <AppIcon v-if="choice.mode === settings.defaultPermissionMode" class="check" name="check" :size="14" />
        </label>
      </fieldset>
      <div class="toggle-row">
        <div class="toggle-text">
          <div id="resume-after-restart" class="section-title">Resume working chats automatically after a restart</div>
          <p class="help">
            When mipa stops or your computer restarts, chats that were working are automatically resumed when mipa
            starts again.
          </p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-labelledby="resume-after-restart"
          :aria-checked="settings.resumeAfterRestart"
          @click="save({ resumeAfterRestart: !settings.resumeAfterRestart })"
        >
          <span class="knob" />
        </button>
      </div>
      <div class="toggle-row">
        <div class="toggle-text">
          <div id="prevent-sleep" class="section-title">Keep the computer awake while agents work</div>
          <p class="help">
            While an agent is working or has background tasks running, the computer does not go to sleep. The screen
            can still turn off.
          </p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-labelledby="prevent-sleep"
          :aria-checked="settings.preventSleep"
          @click="save({ preventSleep: !settings.preventSleep })"
        >
          <span class="knob" />
        </button>
      </div>
      <h3 class="group-title">Terminal</h3>
      <div class="field-row">
        <div id="terminal-font" class="section-title">Font</div>
        <p class="help">Name of a monospace font installed on this computer. Leave empty for the default font.</p>
        <div class="inline">
          <input
            v-model="terminalFont"
            class="text-input"
            aria-labelledby="terminal-font"
            placeholder="DejaVu Sans Mono"
            spellcheck="false"
            @change="saveTerminalFont"
          />
        </div>
        <p class="help">Nerd Font icons show with any font.</p>
      </div>
      <h3 class="group-title">Workspaces</h3>
      <div class="field-row">
        <div id="workspace-directory" class="section-title">Workspace directory</div>
        <p class="help">Root directory where workspace folders are created.</p>
        <div class="inline">
          <input
            v-model="directory"
            class="text-input"
            aria-labelledby="workspace-directory"
            placeholder="~/mipa/workspaces"
            spellcheck="false"
            @change="saveDirectory"
          />
          <button type="button" class="small-button" @click="browse">Browse</button>
        </div>
        <p class="help">
          Use a relative path (e.g. .mipa/worktrees) for a per-project location, or an absolute path for one shared
          folder.
        </p>
      </div>
      <div class="toggle-row">
        <div class="toggle-text">
          <div id="nest-workspaces" class="section-title">Nest workspaces</div>
          <p class="help">Create workspaces inside a repo-named subfolder.</p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-labelledby="nest-workspaces"
          :aria-checked="workspaces.nest"
          @click="saveWorkspaces({ nest: !workspaces.nest })"
        >
          <span class="knob" />
        </button>
      </div>
      <div class="field-row" role="radiogroup" aria-labelledby="branch-prefix">
        <div id="branch-prefix" class="section-title">Branch prefix</div>
        <p class="help">Prefix added to branch names when creating worktrees.</p>
        <div class="inline">
          <label class="pill" :class="{ on: prefixKind === 'gitUsername' }">
            <input type="radio" class="radio" :checked="prefixKind === 'gitUsername'" @change="choosePrefix('gitUsername')" />
            Git username
          </label>
          <label class="pill" :class="{ on: prefixKind === 'custom' }">
            <input type="radio" class="radio" :checked="prefixKind === 'custom'" @change="choosePrefix('custom')" />
            Custom
          </label>
          <label class="pill" :class="{ on: prefixKind === 'none' }">
            <input type="radio" class="radio" :checked="prefixKind === 'none'" @change="choosePrefix('none')" />
            None
          </label>
        </div>
        <input
          v-if="prefixKind === 'custom'"
          v-model="customPrefix"
          class="text-input"
          aria-label="Custom branch prefix"
          placeholder="e.g. feature"
          spellcheck="false"
          @change="saveCustomPrefix"
        />
        <p class="help">{{ prefixFeedback }}</p>
      </div>
      <div class="toggle-row">
        <div class="toggle-text">
          <div id="keep-main" class="section-title">Keep local main up to date</div>
          <p class="help">
            When you create a workspace, mipa refreshes the remote base and safely fast-forwards your matching local
            branch, such as main or master. This keeps commands like git diff main...HEAD from comparing against stale
            history. mipa skips the update if that branch has uncommitted changes or local-only commits.
          </p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-labelledby="keep-main"
          :aria-checked="workspaces.keepMainUpToDate"
          @click="saveWorkspaces({ keepMainUpToDate: !workspaces.keepMainUpToDate })"
        >
          <span class="knob" />
        </button>
      </div>
      <div class="toggle-row">
        <div class="toggle-text">
          <div id="ask-before-deleting" class="section-title">Ask before deleting workspaces</div>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-labelledby="ask-before-deleting"
          :aria-checked="workspaces.askBeforeDeleting"
          @click="saveWorkspaces({ askBeforeDeleting: !workspaces.askBeforeDeleting })"
        >
          <span class="knob" />
        </button>
      </div>
      <h3 class="group-title">Workspace cleanup</h3>
      <div class="toggle-row first">
        <div class="toggle-text">
          <div id="delete-merged" class="section-title">Delete merged workspaces</div>
          <p class="help">The branch is merged and everything in the workspace is in it.</p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-labelledby="delete-merged"
          :aria-checked="workspaces.cleanup.deleteMerged"
          @click="saveCleanup({ deleteMerged: !workspaces.cleanup.deleteMerged })"
        >
          <span class="knob" />
        </button>
      </div>
      <div class="toggle-row">
        <div class="toggle-text">
          <div id="delete-unchanged" class="section-title">Delete unchanged workspaces</div>
          <p class="help">No commits beyond the default branch and no edits.</p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-labelledby="delete-unchanged"
          :aria-checked="workspaces.cleanup.deleteUnchanged"
          @click="saveCleanup({ deleteUnchanged: !workspaces.cleanup.deleteUnchanged })"
        >
          <span class="knob" />
        </button>
      </div>
      <div class="toggle-row">
        <div class="toggle-text">
          <div id="delete-inactive" class="section-title">Delete inactive workspaces</div>
          <p class="help inline">
            Inactive for
            <input
              v-model="inactiveDays"
              class="days"
              type="number"
              min="1"
              aria-label="Days"
              :disabled="workspaces.cleanup.inactiveDays === null"
              @change="saveInactiveDays"
            />
            days
          </p>
        </div>
        <button
          type="button"
          class="switch"
          role="switch"
          aria-labelledby="delete-inactive"
          :aria-checked="workspaces.cleanup.inactiveDays !== null"
          @click="toggleInactive"
        >
          <span class="knob" />
        </button>
      </div>
      <p class="help spaced">
        Merged branches are deleted with their workspace. Unmerged branches are kept. Protected: running agents or
        terminals, uncommitted changes, unpushed commits. Rules run on startup, hourly and after a rule change.
      </p>
      <div class="inline">
        <button type="button" class="small-button" :disabled="cleaning" @click="runCleanup">
          {{ cleaning ? 'Running…' : 'Run rules now' }}
        </button>
        <span v-if="cleanupResult !== null" class="help">{{ cleanupResult }}</span>
      </div>
      <p v-if="error !== null" class="error" role="alert">{{ error }}</p>
    </section>
    <footer class="footer">
      <span class="muted">Esc to close</span>
    </footer>
  </OverlayFrame>
</template>

<style scoped>
.header {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}

.title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.section {
  min-height: 0;
  padding: 12px 14px;
  overflow-y: auto;
}

.group-title {
  margin: 20px 0 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  color: var(--fg-faint);
  font-size: 12px;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.field-row {
  margin: 16px 0 0;
  padding: 12px 0 0;
  border: 0;
  border-top: 1px solid var(--border);
}

.group-title + .field-row {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}

.toggle-row.first {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}

.inline {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.text-input,
.days {
  box-sizing: border-box;
  height: 28px;
  padding: 0 8px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 6px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
}

.text-input {
  flex: 1;
  min-width: 0;
}

.days {
  width: 56px;
}

.small-button {
  height: 28px;
  padding: 0 10px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 6px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.small-button:disabled {
  opacity: 0.5;
  cursor: default;
}

.pill {
  position: relative;
  padding: 4px 10px;
  border: 1px solid rgb(255 255 255 / 12%);
  border-radius: 999px;
  color: var(--fg-muted);
  font-size: 12px;
  cursor: pointer;
}

.pill.on {
  border-color: rgb(255 255 255 / 30%);
  color: var(--fg);
}

.spaced {
  margin-top: 12px;
}

.section-title {
  margin: 0;
  padding: 0;
  color: var(--fg-soft);
  font-size: 13px;
  font-weight: 600;
}

.help {
  margin: 2px 0 10px;
  color: var(--fg-muted);
  font-size: 12px;
}

.choices {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.radio {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.choice {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, auto) minmax(0, 1fr) 16px;
  gap: 12px;
  align-items: center;
  min-height: 34px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-soft);
  text-align: left;
  cursor: pointer;
}

.choice:hover,
.choice:has(.radio:focus-visible) {
  outline: none;
  background: rgb(255 255 255 / 6%);
}

.choice:has(.radio:checked) {
  color: var(--fg);
}

.detail {
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 12px;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.check {
  color: var(--fg);
}

.toggle-row {
  display: flex;
  gap: 16px;
  align-items: center;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}

.toggle-text {
  flex: 1;
  min-width: 0;
}

.toggle-row .help {
  margin-bottom: 0;
}

.switch {
  position: relative;
  flex: none;
  width: 26px;
  height: 14px;
  padding: 0;
  border: 0;
  border-radius: 9999px;
  background: rgb(255 255 255 / 15%);
  cursor: pointer;
}

.switch[aria-checked='true'] {
  background: rgb(229 229 229);
}

.switch:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 9999px;
  background: var(--bg-card);
  transition: transform 0.15s ease;
}

.switch[aria-checked='true'] .knob {
  transform: translateX(12px);
}

.error {
  margin: 8px 0 0;
  color: var(--danger-fg);
}

.footer {
  padding: 8px 14px;
  border-top: 1px solid var(--border);
}

.muted {
  color: var(--fg-faint);
  font-size: 12px;
}
</style>
