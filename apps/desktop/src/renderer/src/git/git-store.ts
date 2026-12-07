import type {
  ConflictKind,
  ConflictResolution,
  GitSection,
  GitStatus,
  ProjectId,
  RelativePath,
  RemoteAction,
  SequencerAction,
  SequencerOperation,
  SequencerOutcome,
} from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, ref, type ShallowRef, shallowRef, watch } from 'vue';
import type { CoreConnection } from '../core/connection';
import { followRebaseMark, markAfterRebase, type RebaseMark } from './branch-compare';
import { AUTOSTASH_CONFLICT, type CommitActionKind, rebaseFailureText, remoteFailureText } from './commit-actions';
import { CompareTracker } from './compare-tracker';
import { type ConflictTracking, NO_TRACKING, nextTracking, trackConflict } from './conflicts';
import type { SequencerToast } from './operation-row';
import {
  afterContinue,
  afterInspection,
  afterInspectionError,
  canContinue,
  changedIndex,
  continueErrorToast,
  continueToast,
  NO_REBASE,
  type RebaseState,
  shouldInspect,
} from './rebase-step';

export interface ActionFeedback {
  readonly kind: 'error' | 'warning';
  readonly text: string;
}

export type GitLoad = { readonly kind: 'loading' } | { readonly kind: 'ready'; readonly status: GitStatus | null };

export type SequencerResult =
  | { readonly kind: 'finished'; readonly outcome: SequencerOutcome }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'skipped' };

export interface ProjectGit {
  readonly projectId: ProjectId;
  readonly load: Readonly<ShallowRef<GitLoad>>;
  readonly message: Ref<string>;
  readonly busy: Readonly<Ref<boolean>>;
  readonly failure: Readonly<Ref<string | null>>;
  readonly sequencing: Readonly<Ref<SequencerAction | null>>;
  readonly conflictTracking: Readonly<ShallowRef<ConflictTracking>>;
  readonly rebase: Readonly<ShallowRef<RebaseState>>;
  readonly running: Readonly<Ref<CommitActionKind | null>>;
  readonly remoteFailure: Readonly<Ref<string | null>>;
  readonly compare: CompareTracker;
  readonly rebaseMark: Readonly<ShallowRef<RebaseMark | null>>;
  refresh(): void;
  perform(kind: CommitActionKind, baseRef: string | null): Promise<ActionFeedback | null>;
  retryRebaseInspect(): void;
  continueRebase(): Promise<SequencerToast | null>;
  trackConflict(path: RelativePath, kind: ConflictKind): void;
  resolveConflict(path: RelativePath, kind: ConflictKind, resolution: ConflictResolution): Promise<string | null>;
  stage(paths: readonly RelativePath[]): Promise<void>;
  unstage(paths: readonly RelativePath[]): Promise<void>;
  discard(section: GitSection, paths: readonly RelativePath[]): Promise<void>;
  commit(): Promise<boolean>;
  sequencer(operation: SequencerOperation, action: SequencerAction, identity: string | null): Promise<SequencerResult>;
  dismissFailure(): void;
}

export interface GitStore {
  readonly current: Readonly<ShallowRef<ProjectGit | null>>;
  follow(projectId: ProjectId | null): void;
  project(projectId: ProjectId): ProjectGit;
  onChanged(listener: (projectId: ProjectId) => void): () => void;
  dispose(): void;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

class ProjectGitState implements ProjectGit {
  readonly projectId: ProjectId;
  readonly load = shallowRef<GitLoad>({ kind: 'loading' });
  readonly message = ref('');
  readonly busy = ref(false);
  readonly failure = ref<string | null>(null);
  readonly sequencing = ref<SequencerAction | null>(null);
  readonly conflictTracking = shallowRef<ConflictTracking>(NO_TRACKING);
  readonly rebase = shallowRef<RebaseState>(NO_REBASE);
  readonly running = ref<CommitActionKind | null>(null);
  readonly remoteFailure = ref<string | null>(null);
  readonly compare: CompareTracker;
  readonly rebaseMark = shallowRef<RebaseMark | null>(null);
  readonly #core: CoreConnection;
  readonly #changed: () => void;
  #serial = 0;
  #inspection = 0;

  constructor(projectId: ProjectId, core: CoreConnection, changed: () => void) {
    this.projectId = projectId;
    this.#core = core;
    this.#changed = changed;
    this.compare = new CompareTracker(core, projectId);
  }

  refresh(): void {
    const serial = ++this.#serial;
    this.#core.requestQuietly('git.status', { projectId: this.projectId }).then(
      ({ status }) => {
        if (serial === this.#serial) {
          this.load.value = { kind: 'ready', status };
          this.conflictTracking.value = nextTracking(this.conflictTracking.value, status);
          this.rebaseMark.value = status === null ? null : followRebaseMark(this.rebaseMark.value, status);
          this.#followRebase(status);
          this.#changed();
        }
      },
      () => undefined,
    );
  }

  retryRebaseInspect(): void {
    const state = this.rebase.value;
    this.rebase.value = {
      ...state,
      retrying: true,
      step: state.step?.blocked === 'empty' ? state.step : null,
      failure: null,
    };
    this.#followRebase(this.#status());
  }

  async continueRebase(): Promise<SequencerToast | null> {
    const expected = canContinue(this.rebase.value);
    if (expected === null) {
      return null;
    }
    this.rebase.value = { ...this.rebase.value, continuing: true };
    try {
      const { result } = await this.#core.requestQuietly('git.rebaseContinue', { projectId: this.projectId, expected });
      this.rebase.value = afterContinue(this.rebase.value, result);
      return continueToast(result);
    } catch (error) {
      this.rebase.value = { ...this.rebase.value, step: null };
      return continueErrorToast(messageOf(error));
    } finally {
      this.rebase.value = { ...this.rebase.value, continuing: false };
      this.refresh();
    }
  }

  #status(): GitStatus | null {
    const load = this.load.value;
    return load.kind === 'ready' ? load.status : null;
  }

  #followRebase(status: GitStatus | null): void {
    if (status?.operation?.kind !== 'rebase') {
      this.#inspection += 1;
      this.rebase.value = NO_REBASE;
      return;
    }
    if (!shouldInspect(this.rebase.value, status)) {
      this.rebase.value = { ...this.rebase.value, retrying: false };
      return;
    }
    const serial = ++this.#inspection;
    const head = status.head;
    const reinspected = changedIndex(this.rebase.value, status);
    this.#core.requestQuietly('git.rebaseStep', { projectId: this.projectId }).then(
      ({ inspection }) => {
        if (serial === this.#inspection) {
          this.rebase.value = { ...afterInspection(this.rebase.value, head, reinspected, inspection), retrying: false };
        }
      },
      (error: unknown) => {
        if (serial === this.#inspection) {
          this.rebase.value = {
            ...afterInspectionError(
              this.rebase.value,
              head,
              error instanceof Error && error.message ? error.message : null,
            ),
            retrying: false,
          };
        }
      },
    );
  }

  trackConflict(path: RelativePath, kind: ConflictKind): void {
    this.conflictTracking.value = trackConflict(this.conflictTracking.value, path, kind);
  }

  async resolveConflict(
    path: RelativePath,
    kind: ConflictKind,
    resolution: ConflictResolution,
  ): Promise<string | null> {
    this.trackConflict(path, kind);
    try {
      await this.#core.requestQuietly('git.resolveConflict', { projectId: this.projectId, path, resolution });
      return null;
    } catch (error) {
      return messageOf(error);
    } finally {
      this.refresh();
    }
  }

  async stage(paths: readonly RelativePath[]): Promise<void> {
    await this.#run(() => this.#core.requestQuietly('git.stage', { projectId: this.projectId, paths: [...paths] }));
  }

  async unstage(paths: readonly RelativePath[]): Promise<void> {
    await this.#run(() => this.#core.requestQuietly('git.unstage', { projectId: this.projectId, paths: [...paths] }));
  }

  async discard(section: GitSection, paths: readonly RelativePath[]): Promise<void> {
    await this.#run(() =>
      this.#core.requestQuietly('git.discard', { projectId: this.projectId, section, paths: [...paths] }),
    );
  }

  async commit(): Promise<boolean> {
    const message = this.message.value.trim();
    if (message === '') {
      return false;
    }
    const committed = await this.#run(() =>
      this.#core.requestQuietly('git.commit', { projectId: this.projectId, message }),
    );
    if (committed) {
      this.message.value = '';
    }
    return committed;
  }

  async perform(kind: CommitActionKind, baseRef: string | null): Promise<ActionFeedback | null> {
    if (this.running.value !== null || this.busy.value) {
      return null;
    }
    this.running.value = kind;
    this.remoteFailure.value = null;
    if (kind !== 'fetch' && kind !== 'commit' && kind !== 'stageAll') {
      this.rebaseMark.value = null;
    }
    try {
      switch (kind) {
        case 'commit':
          await this.commit();
          return null;
        case 'stageAll':
          await this.stage((this.#status()?.changes ?? []).map((change) => change.path));
          return null;
        case 'rebase':
          return baseRef === null ? null : await this.#rebase(baseRef);
        case 'commitPush':
        case 'commitSync': {
          const follow: RemoteAction =
            kind === 'commitSync' ? 'sync' : this.#status()?.upstream?.olderCopies === true ? 'forcePush' : 'push';
          return (await this.commit()) ? await this.#remote(follow) : null;
        }
        default:
          return await this.#remote(kind);
      }
    } finally {
      this.running.value = null;
    }
  }

  async #rebase(baseRef: string): Promise<ActionFeedback | null> {
    const branch = this.#status()?.branch ?? null;
    try {
      const { outcome } = await this.#core.requestQuietly('git.rebaseOntoBase', { projectId: this.projectId, baseRef });
      if (outcome.kind === 'done') {
        this.rebaseMark.value = markAfterRebase(branch, outcome.integratedUpstream);
        return outcome.autostashConflict ? { kind: 'warning', text: AUTOSTASH_CONFLICT } : null;
      }
      this.remoteFailure.value = rebaseFailureText(outcome);
      return { kind: 'error', text: this.remoteFailure.value };
    } catch (error) {
      this.remoteFailure.value = messageOf(error) || 'Rebase failed.';
      return { kind: 'error', text: this.remoteFailure.value };
    } finally {
      this.refresh();
    }
  }

  async #remote(action: RemoteAction): Promise<ActionFeedback | null> {
    try {
      const { outcome } = await this.#core.requestQuietly('git.remote', { projectId: this.projectId, action });
      if (outcome.kind === 'done') {
        return null;
      }
      if (outcome.reason === 'rejected' && (action === 'push' || action === 'publish')) {
        void this.#core
          .requestQuietly('git.remote', { projectId: this.projectId, action: 'fetch' })
          .catch(() => undefined)
          .finally(() => this.refresh());
      }
      this.remoteFailure.value = remoteFailureText(action, outcome);
      return { kind: 'error', text: this.remoteFailure.value };
    } catch (error) {
      this.remoteFailure.value = messageOf(error) || 'Remote operation failed';
      return { kind: 'error', text: this.remoteFailure.value };
    } finally {
      this.refresh();
    }
  }

  async sequencer(
    operation: SequencerOperation,
    action: SequencerAction,
    identity: string | null,
  ): Promise<SequencerResult> {
    if (this.sequencing.value !== null || this.busy.value) {
      return { kind: 'skipped' };
    }
    this.sequencing.value = action;
    try {
      const { outcome } = await this.#core.requestQuietly('git.sequencer', {
        projectId: this.projectId,
        operation,
        action,
        identity,
      });
      return { kind: 'finished', outcome };
    } catch (error) {
      return { kind: 'failed', message: messageOf(error) };
    } finally {
      this.sequencing.value = null;
      this.refresh();
    }
  }

  dismissFailure(): void {
    this.failure.value = null;
  }

  async #run(action: () => Promise<unknown>): Promise<boolean> {
    this.busy.value = true;
    this.failure.value = null;
    try {
      await action();
      return true;
    } catch (error) {
      this.failure.value = messageOf(error);
      return false;
    } finally {
      this.busy.value = false;
      this.refresh();
    }
  }
}

export const createGitStore = (core: CoreConnection): GitStore => {
  const current = shallowRef<ProjectGitState | null>(null);
  const projects = new Map<ProjectId, ProjectGitState>();
  const listeners = new Set<(projectId: ProjectId) => void>();
  let watching: ProjectId | null | undefined;

  const notify = (projectId: ProjectId): void => {
    for (const listener of listeners) {
      listener(projectId);
    }
  };

  const project = (projectId: ProjectId): ProjectGitState => {
    let state = projects.get(projectId);
    if (state === undefined) {
      state = new ProjectGitState(projectId, core, () => notify(projectId));
      projects.set(projectId, state);
      state.refresh();
    }
    return state;
  };

  const syncWatch = (): void => {
    const projectId = current.value?.projectId ?? null;
    if (watching === projectId) {
      return;
    }
    watching = projectId;
    core.requestQuietly('git.watch', { projectId }).catch(() => {
      watching = undefined;
    });
  };

  const follow = (projectId: ProjectId | null): void => {
    const next = projectId === null ? null : project(projectId);
    if (next !== null && current.value !== next) {
      next.refresh();
    }
    current.value = next;
    syncWatch();
  };

  const stopChanges = core.onGitChanged((projectId) => {
    projects.get(projectId)?.refresh();
  });

  const stopGeneration = watch(core.generation, () => {
    watching = undefined;
    current.value?.refresh();
    syncWatch();
  });

  const stopProjects = watch(core.workspace, (workspace) => {
    if (workspace === null) {
      return;
    }
    for (const projectId of projects.keys()) {
      if (!workspace.projects.some((candidate) => candidate.id === projectId)) {
        projects.delete(projectId);
      }
    }
  });

  return {
    current,
    follow,
    project,
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () => {
      stopChanges();
      stopGeneration();
      stopProjects();
      listeners.clear();
      projects.clear();
    },
  };
};

export const GitStoreKey: InjectionKey<GitStore> = Symbol('GitStore');

export const useGitStore = (): GitStore => {
  const store = inject(GitStoreKey);
  if (store === undefined) {
    throw new Error('the git store is not provided');
  }
  return store;
};
