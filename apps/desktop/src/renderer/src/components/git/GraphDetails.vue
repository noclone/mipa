<script setup lang="ts">
import { type GitChange, type GitCommit, isValidBranchName, type ProjectId } from '@mipa/protocol';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useCore } from '../../core/connection';
import { changeLetter, fileIcon } from '../../git/change-rows';
import { formatCommitDate, messageBody } from '../../git/commit-format';
import {
  actionDisabled,
  actionLabel,
  COMMIT_ACTIONS,
  confirmQuestion,
  isMerge,
  MERGE_REASON,
  shortHash,
} from '../../git/graph-actions';
import type { GraphSession } from '../../git/graph-store';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ session: GraphSession; commit: GitCommit | null }>();
const emit = defineEmits<{ copyHash: [commit: GitCommit] }>();

type FilesLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly files: readonly GitChange[] }
  | { readonly kind: 'error'; readonly message: string };

const core = useCore();
const nameInput = useTemplateRef<HTMLInputElement>('nameInput');
const files = ref<FilesLoad>({ kind: 'loading' });
let serial = 0;

const pending = computed(() => props.session.pending.value);
const running = computed(() => props.session.running.value);
const branchNameInvalid = computed(
  () => pending.value?.action === 'createBranch' && pending.value.name !== '' && !isValidBranchName(pending.value.name),
);
const canConfirm = computed(
  () => pending.value !== null && (pending.value.action !== 'createBranch' || isValidBranchName(pending.value.name)),
);
const body = computed(() => (props.commit === null ? '' : messageBody(props.commit.subject, props.commit.message)));

const loadFiles = (projectId: ProjectId, commit: GitCommit): void => {
  const current = ++serial;
  files.value = { kind: 'loading' };
  core.requestQuietly('git.commitFiles', { projectId, commit: commit.hash }).then(
    (result) => {
      if (current === serial) {
        files.value = { kind: 'ready', files: result.files };
      }
    },
    (error: unknown) => {
      if (current === serial) {
        files.value = { kind: 'error', message: error instanceof Error ? error.message : String(error) };
      }
    },
  );
};

watch(
  () => [props.session.projectId, props.commit?.hash] as const,
  () => {
    if (props.commit !== null) {
      loadFiles(props.session.projectId, props.commit);
    }
  },
  { immediate: true },
);

watch(
  () => pending.value?.action,
  async (action) => {
    if (action === 'createBranch') {
      await nextTick();
      nameInput.value?.focus();
    }
  },
);

const directoryOf = (path: string): string => {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
};

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const openDiff = (commit: GitCommit): void => {
  void core
    .request('diff.open', {
      projectId: props.session.projectId,
      target: { kind: 'commit', commit: commit.hash, subject: commit.subject },
      keep: true,
    })
    .catch(() => undefined);
};

const openFile = (commit: GitCommit, file: GitChange, keep: boolean): void => {
  void core
    .request('diff.open', {
      projectId: props.session.projectId,
      target: { kind: 'commitFile', commit: commit.hash, path: file.path, change: file.kind },
      keep,
    })
    .catch(() => undefined);
};

const submit = (): void => {
  if (canConfirm.value) {
    void props.session.confirm();
  }
};

const onFormKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') {
    event.preventDefault();
    props.session.cancel();
  }
};
</script>

<template>
  <aside class="graph-details" aria-label="Commit details">
    <form v-if="pending !== null" class="pending" @submit.prevent="submit" @keydown="onFormKeydown">
      <p class="question">{{ confirmQuestion(pending.action, pending.commit, pending.branch) }}</p>
      <p class="pending-subject">{{ pending.commit.subject }}</p>
      <template v-if="pending.action === 'createBranch'">
        <input
          ref="nameInput"
          class="branch-name"
          type="text"
          aria-label="Branch name"
          :aria-invalid="branchNameInvalid"
          :value="pending.name"
          @input="session.setBranchName(($event.target as HTMLInputElement).value)"
        />
        <p v-if="branchNameInvalid" class="invalid" role="status">
          This branch name is invalid. Choose a different name.
        </p>
      </template>
      <div class="pending-buttons">
        <button type="submit" class="confirm" :disabled="!canConfirm">{{ actionLabel(pending.action) }}</button>
        <button type="button" class="cancel" @click="session.cancel()">Cancel</button>
      </div>
    </form>
    <template v-if="commit !== null">
      <div class="summary">
        <h2 class="subject">{{ commit.subject }}</h2>
        <div class="actions">
          <button type="button" class="outline open-diff" @click="openDiff(commit)">
            <AppIcon name="fileDiff" :size="14" />
            Open diff
          </button>
          <button
            v-for="action in COMMIT_ACTIONS"
            :key="action"
            type="button"
            class="outline"
            :disabled="actionDisabled(action, commit, running)"
            @click="session.request(action, commit)"
          >
            {{ actionLabel(action) }}
          </button>
        </div>
        <p v-if="isMerge(commit)" class="reason">{{ MERGE_REASON }}</p>
        <p v-if="body !== ''" class="body">{{ body }}</p>
        <div class="meta">
          <div>{{ commit.authorName }}{{ commit.authorEmail === '' ? '' : ` <${commit.authorEmail}>` }}</div>
          <div>{{ formatCommitDate(commit.authoredAt) }}</div>
        </div>
        <div class="hash-row">
          <span class="hash">{{ commit.hash }}</span>
          <button
            type="button"
            class="icon-button"
            title="Copy commit hash"
            aria-label="Copy commit hash"
            @click="emit('copyHash', commit)"
          >
            <AppIcon name="copy" :size="14" />
          </button>
        </div>
        <div v-if="commit.parents.length > 0" class="parents">
          <span class="parents-label">Parents</span>
          <button
            v-for="parent in commit.parents"
            :key="parent"
            type="button"
            class="parent"
            @click="session.reveal(parent)"
          >
            {{ shortHash(parent) }}
          </button>
        </div>
      </div>
      <div class="files-title">Files</div>
      <div class="files">
        <div v-if="files.kind === 'loading'" class="files-loading" />
        <div v-else-if="files.kind === 'error'" class="files-note error" :title="files.message">{{ files.message }}</div>
        <div v-else-if="files.files.length === 0" class="files-note">No file changes in this commit</div>
        <template v-else>
          <button
            v-for="file in files.files"
            :key="file.path"
            type="button"
            class="file"
            :title="file.path"
            @click="openFile(commit, file, false)"
            @dblclick="openFile(commit, file, true)"
          >
            <AppIcon :name="fileIcon(file.path)" :size="14" class="file-icon" :class="`git-${file.kind}`" />
            <span class="file-names">
              <span class="file-name"><bdi>{{ nameOf(file.path) }}</bdi></span>
              <span v-if="directoryOf(file.path) !== ''" class="file-directory"><bdi>{{ directoryOf(file.path) }}</bdi></span>
            </span>
            <span class="added">{{ file.additions === null ? '' : `+${file.additions}` }}</span>
            <span class="deleted">{{ file.deletions === null ? '' : `−${file.deletions}` }}</span>
            <span class="letter" :class="`git-${file.kind}`">{{ changeLetter(file.kind) }}</span>
          </button>
        </template>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.graph-details {
  flex: none;
  box-sizing: border-box;
  width: 320px;
  min-width: 256px;
  overflow-y: auto;
  border-left: 1px solid var(--border);
}

.pending {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-bottom: 1px solid var(--border);
  background: rgb(38 38 38);
  font-size: 12px;
  line-height: 16px;
}

.question,
.pending-subject,
.invalid {
  margin: 0;
}

.pending-subject {
  overflow: hidden;
  color: var(--fg-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.invalid {
  color: var(--fg-muted);
}

.branch-name {
  box-sizing: border-box;
  width: 100%;
  height: 36px;
  padding: 4px 12px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  outline: none;
}

.branch-name:focus {
  border-color: var(--ring);
}

.pending-buttons {
  display: flex;
  gap: 8px;
}

.confirm,
.cancel {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.confirm {
  background: var(--accent);
  color: var(--accent-fg);
}

.confirm:disabled {
  opacity: 0.5;
  cursor: default;
}

.cancel {
  background: transparent;
  color: var(--fg);
}

.cancel:hover {
  background: var(--graph-selected);
}

.summary {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
}

.subject {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.outline {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.outline.open-diff {
  padding: 0 6px;
}

.outline:disabled {
  opacity: 0.5;
  cursor: default;
}

.outline:hover:not(:disabled) {
  background: rgb(255 255 255 / 8%);
}

.reason {
  margin: 0;
  padding: 4px 8px;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.body {
  margin: 0;
  font-size: 12px;
  line-height: 16px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.meta {
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.hash-row {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
}

.hash {
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 16px;
  word-break: break-all;
}

.icon-button {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  cursor: pointer;
}

.icon-button:hover {
  background: var(--graph-selected);
}

.parents {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  font-size: 12px;
  line-height: 16px;
}

.parents-label {
  color: var(--fg-muted);
}

.parent {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  font-family: var(--font-mono);
  font-size: 11px;
  cursor: pointer;
}

.parent:hover {
  background: var(--graph-selected);
}

.files-title {
  padding: 8px 16px;
  border-top: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  letter-spacing: 0.55px;
  text-transform: uppercase;
}

.files {
  border-left: 1px solid rgb(255 255 255 / 4%);
  background: rgb(38 38 38 / 20%);
}

.files-loading {
  height: 24px;
}

.files-note {
  padding: 4px 12px 4px 36px;
  color: var(--fg-muted);
  font-size: 11px;
}

.files-note.error {
  color: var(--danger-fg);
}

.file {
  display: flex;
  gap: 4px;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 4px 12px 4px 36px;
  border: 0;
  background: transparent;
  color: var(--fg);
  font-size: 12px;
  line-height: 16px;
  text-align: left;
  cursor: pointer;
}

.file:hover {
  background: rgb(64 64 64 / 40%);
}

.file-icon {
  flex: none;
}

.file-names {
  display: flex;
  flex: 1;
  gap: 6px;
  align-items: baseline;
  min-width: 0;
}

.file-name,
.file-directory {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
}

.file-directory {
  flex: 1;
  color: var(--fg-muted);
  font-size: 11px;
}

.added,
.deleted {
  flex: none;
  font-family: var(--font-mono);
  font-size: 11px;
}

.added {
  color: var(--git-added);
}

.deleted {
  color: var(--git-deleted);
}

.letter {
  flex: none;
  width: 16px;
  font-size: 10px;
  font-weight: 700;
  text-align: center;
}
</style>
