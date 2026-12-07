import {
  type CommitHash,
  DEFAULT_HISTORY_PAGE,
  type GitCommit,
  type GitHistory,
  type GitHistoryScope,
  type GitRef,
  MAX_HISTORY_PAGE,
  type ProjectId,
} from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, ref, type ShallowRef, shallowRef } from 'vue';
import type { CoreConnection } from '../core/connection';
import type { Toasts } from '../ui/toasts';
import {
  type ActionResult,
  fromApplyOutcome,
  type GraphAction,
  isMerge,
  landedCommit,
  MERGE_REASON,
  resultToast,
} from './graph-actions';
import { DEFAULT_GRAPH_WIDTH } from './graph-lanes';

export interface PendingAction {
  readonly action: GraphAction;
  readonly commit: GitCommit;
  readonly branch: GitRef | null;
  readonly name: string;
}

export interface GraphSession {
  readonly projectId: ProjectId;
  readonly scope: Readonly<Ref<GitHistoryScope>>;
  readonly history: Readonly<ShallowRef<GitHistory | null>>;
  readonly loading: Readonly<Ref<boolean>>;
  readonly error: Readonly<Ref<string | null>>;
  readonly selected: Readonly<Ref<CommitHash | null>>;
  readonly revealing: Readonly<Ref<CommitHash | null>>;
  readonly pending: Readonly<ShallowRef<PendingAction | null>>;
  readonly running: Readonly<Ref<boolean>>;
  readonly graphWidth: Ref<number>;
  scrollTop: number;
  load(): void;
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  setScope(scope: GitHistoryScope): void;
  select(hash: CommitHash): void;
  reveal(hash: CommitHash): Promise<void>;
  revealed(): void;
  request(action: GraphAction, commit: GitCommit, branch?: GitRef | null): void;
  setBranchName(name: string): void;
  cancel(): void;
  confirm(): Promise<void>;
}

export interface GraphStore {
  session(projectId: ProjectId): GraphSession;
  dispose(): void;
}

const MAX_REVEAL_PAGES = 20;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const sameScope = (left: GitHistoryScope, right: GitHistoryScope): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

class Session implements GraphSession {
  readonly projectId: ProjectId;
  readonly scope = ref<GitHistoryScope>('all');
  readonly history = shallowRef<GitHistory | null>(null);
  readonly loading = ref(false);
  readonly error = ref<string | null>(null);
  readonly selected = ref<CommitHash | null>(null);
  readonly revealing = ref<CommitHash | null>(null);
  readonly pending = shallowRef<PendingAction | null>(null);
  readonly running = ref(false);
  readonly graphWidth = ref(DEFAULT_GRAPH_WIDTH);
  scrollTop = 0;
  readonly #core: CoreConnection;
  readonly #toasts: Toasts;
  #serial = 0;

  constructor(projectId: ProjectId, core: CoreConnection, toasts: Toasts) {
    this.projectId = projectId;
    this.#core = core;
    this.#toasts = toasts;
  }

  load(): void {
    if (this.history.value === null && !this.loading.value) {
      void this.refresh();
    }
  }

  async refresh(): Promise<void> {
    const wanted = Math.max(DEFAULT_HISTORY_PAGE, this.history.value?.commits.length ?? 0);
    await this.#fetch(wanted);
  }

  async loadMore(): Promise<void> {
    const current = this.history.value;
    if (current === null || !current.hasMore || this.loading.value) {
      return;
    }
    await this.#fetch(current.commits.length + DEFAULT_HISTORY_PAGE);
  }

  setScope(scope: GitHistoryScope): void {
    if (sameScope(scope, this.scope.value)) {
      return;
    }
    this.scope.value = scope;
    this.history.value = null;
    this.scrollTop = 0;
    void this.#fetch(DEFAULT_HISTORY_PAGE);
  }

  select(hash: CommitHash): void {
    this.selected.value = hash;
  }

  async reveal(hash: CommitHash): Promise<void> {
    for (let page = 0; page < MAX_REVEAL_PAGES; page += 1) {
      const history = this.history.value;
      if (history?.commits.some((commit) => commit.hash === hash) === true) {
        this.selected.value = hash;
        this.revealing.value = hash;
        return;
      }
      if (history === null || !history.hasMore) {
        return;
      }
      await this.loadMore();
    }
  }

  revealed(): void {
    this.revealing.value = null;
  }

  request(action: GraphAction, commit: GitCommit, branch: GitRef | null = null): void {
    if (this.running.value) {
      return;
    }
    this.selected.value = commit.hash;
    this.pending.value = { action, commit, branch, name: '' };
  }

  setBranchName(name: string): void {
    const pending = this.pending.value;
    if (pending?.action === 'createBranch') {
      this.pending.value = { ...pending, name };
    }
  }

  cancel(): void {
    this.pending.value = null;
  }

  async confirm(): Promise<void> {
    const pending = this.pending.value;
    if (pending === null || this.running.value) {
      return;
    }
    this.pending.value = null;
    this.running.value = true;
    let result: ActionResult;
    try {
      result = await this.#perform(pending);
    } catch (error) {
      result = { kind: 'refused', message: messageOf(error) };
    }
    await this.refresh();
    this.running.value = false;
    const landed = landedCommit(result);
    const shown = landed !== null && this.#hasCommit(landed);
    if (shown) {
      this.selected.value = landed;
    }
    const text = resultToast(pending.action, result);
    this.#toasts.show({
      ...text,
      action:
        landed !== null && !shown && this.scope.value !== 'all'
          ? { label: 'Show all branches', run: () => void this.#showAll(pending.action, result, landed) }
          : null,
    });
  }

  #hasCommit(hash: string): boolean {
    return this.history.value?.commits.some((commit) => commit.hash === hash) === true;
  }

  #hasMore(): boolean {
    return this.history.value?.hasMore === true;
  }

  async #showAll(action: GraphAction, result: ActionResult, landed: CommitHash): Promise<void> {
    this.scope.value = 'all';
    this.history.value = null;
    await this.#fetch(DEFAULT_HISTORY_PAGE);
    if (!this.#hasCommit(landed) && this.#hasMore()) {
      await this.loadMore();
    }
    if (this.#hasCommit(landed)) {
      this.selected.value = landed;
      this.revealing.value = landed;
    } else {
      this.#toasts.show({ title: resultToast(action, result).title });
    }
  }

  async #perform(pending: PendingAction): Promise<ActionResult> {
    const { projectId } = this;
    const commit = pending.commit.hash;
    switch (pending.action) {
      case 'checkout':
        await this.#core.requestQuietly('git.checkout', { projectId, commit });
        return { kind: 'landed', commit, branch: null };
      case 'createBranch':
        await this.#core.requestQuietly('git.createBranch', { projectId, commit, name: pending.name });
        return { kind: 'landed', commit, branch: pending.name };
      case 'checkoutBranch': {
        if (pending.branch === null) {
          return { kind: 'refused', message: 'There is no branch to check out.' };
        }
        const { head } = await this.#core.requestQuietly('git.checkoutBranch', { projectId, ref: pending.branch.id });
        return { kind: 'landed', commit: head.revision, branch: head.branch };
      }
      case 'cherryPick':
      case 'revert': {
        if (isMerge(pending.commit)) {
          return { kind: 'refused', message: MERGE_REASON };
        }
        const { outcome } = await this.#core.requestQuietly('git.applyCommit', {
          projectId,
          commit,
          action: pending.action,
        });
        return fromApplyOutcome(outcome);
      }
    }
  }

  async #fetch(count: number): Promise<void> {
    const serial = ++this.#serial;
    const scope = this.scope.value;
    this.loading.value = true;
    try {
      let history: GitHistory | null = null;
      while (history === null || (history.hasMore && history.commits.length < count)) {
        const skip: number = history?.commits.length ?? 0;
        const page: { readonly history: GitHistory } = await this.#core.requestQuietly('git.log', {
          projectId: this.projectId,
          scope,
          skip,
          limit: Math.min(MAX_HISTORY_PAGE, count - skip),
        });
        if (serial !== this.#serial) {
          return;
        }
        history =
          history === null ? page.history : { ...page.history, commits: [...history.commits, ...page.history.commits] };
      }
      this.history.value = history;
      this.error.value = null;
      const selected = this.selected.value;
      if (selected === null || !history.commits.some((commit) => commit.hash === selected)) {
        const head = history.head?.revision;
        this.selected.value =
          history.commits.find((commit) => commit.hash === head)?.hash ?? history.commits[0]?.hash ?? null;
      }
    } catch (error) {
      if (serial === this.#serial) {
        this.error.value = `Failed to load Git history: ${messageOf(error)}`;
      }
    } finally {
      if (serial === this.#serial) {
        this.loading.value = false;
      }
    }
  }
}

export const createGraphStore = (core: CoreConnection, toasts: Toasts): GraphStore => {
  const sessions = new Map<ProjectId, Session>();
  const stopChanges = core.onGitChanged((projectId) => {
    const session = sessions.get(projectId);
    if (session !== undefined && session.history.value !== null) {
      void session.refresh();
    }
  });
  return {
    session: (projectId) => {
      let session = sessions.get(projectId);
      if (session === undefined) {
        session = new Session(projectId, core, toasts);
        sessions.set(projectId, session);
      }
      return session;
    },
    dispose: () => {
      stopChanges();
      sessions.clear();
    },
  };
};

export const GraphStoreKey: InjectionKey<GraphStore> = Symbol('graph-store');

export const useGraphStore = (): GraphStore => {
  const store = inject(GraphStoreKey);
  if (store === undefined) {
    throw new Error('the graph store is not provided');
  }
  return store;
};
