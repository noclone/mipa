import { type FSWatcher, watch as watchDirectory } from 'node:fs';
import { rm, stat, writeFile } from 'node:fs/promises';
import path, { isAbsolute, relative, resolve } from 'node:path';
import {
  type BranchCommits,
  type BranchCompare,
  type BranchTarget,
  type CommitApplyAction,
  type CommitApplyOutcome,
  type CommitHash,
  type ConflictResolution,
  conflictResolutions,
  type DefaultBaseRef,
  type DiffSide,
  type DiffTarget,
  type FileDiff,
  type GitChange,
  type GitHead,
  type GitHistory,
  type GitHistoryScope,
  type GitOperation,
  type GitOperationKind,
  type GitRef,
  type GitSection,
  type GitStatus,
  isValidBranchName,
  type LineTotals,
  type LocalBranch,
  MAX_HISTORY_REFS,
  type MergeSides,
  type ProjectId,
  type RebaseContinueResult,
  type RebaseInspection,
  type RebaseOntoBaseOutcome,
  type RebaseStop,
  type RefName,
  type RelativePath,
  type RemoteAction,
  type RemoteBranch,
  type RemoteOutcome,
  type SequencerAction,
  type SequencerOperation,
  type SequencerOutcome,
  type SwitchOutcome,
} from '@mipa/protocol';
import { CommandError } from './errors';
import { listLocalBranches, searchRemoteBranches, switchBranch } from './git-branches';
import { nulSeparated, runGit } from './git-command';
import { compareRange, defaultBaseRef, historyRange, rebaseOntoBase, searchBaseRefs, totalsSince } from './git-compare';
import {
  directRevision,
  HISTORY_FORMAT,
  isCommitHash,
  needsPeeling,
  parseHistory,
  parseNameStatus,
  parseRefRecords,
  REF_FORMAT,
  type RefRecord,
  refOf,
} from './git-history';
import { continueRebase, indexObservation, inspectRebase, type RebaseContext, rebaseIdentity } from './git-rebase';
import { runRemoteAction, upstreamStatus } from './git-remote';
import { blobSide, workingSide } from './git-sides';
import {
  type ConflictRecord,
  conflictOf,
  countLines,
  parseNumstat,
  parsePorcelainStatus,
  statusOf,
  withCounts,
} from './git-status';
import {
  type Gitlink,
  GitlinkLookup,
  gitlinkSide,
  listSubmodules,
  submoduleFileDiff,
  submoduleMove,
} from './git-submodules';
import type { Workspace } from './workspace';

export interface GitClient {
  changed(projectId: ProjectId): void;
}

export interface GitService {
  status(projectId: ProjectId): Promise<GitStatus | null>;
  diff(projectId: ProjectId, target: DiffTarget): Promise<FileDiff[]>;
  stage(projectId: ProjectId, paths: readonly RelativePath[]): Promise<void>;
  unstage(projectId: ProjectId, paths: readonly RelativePath[]): Promise<void>;
  resolveConflict(projectId: ProjectId, path: RelativePath, resolution: ConflictResolution): Promise<void>;
  discard(projectId: ProjectId, section: GitSection, paths: readonly RelativePath[]): Promise<void>;
  commit(projectId: ProjectId, message: string): Promise<void>;
  log(projectId: ProjectId, scope: GitHistoryScope, skip: number, limit: number): Promise<GitHistory>;
  refs(projectId: ProjectId, query: string): Promise<GitRef[]>;
  commitFiles(projectId: ProjectId, commit: CommitHash): Promise<GitChange[]>;
  checkout(projectId: ProjectId, commit: CommitHash): Promise<void>;
  checkoutBranch(projectId: ProjectId, ref: RefName): Promise<GitHead>;
  createBranch(projectId: ProjectId, commit: CommitHash, name: string): Promise<void>;
  applyCommit(projectId: ProjectId, commit: CommitHash, action: CommitApplyAction): Promise<CommitApplyOutcome>;
  sequencer(
    projectId: ProjectId,
    operation: SequencerOperation,
    action: SequencerAction,
    identity: string | null,
  ): Promise<SequencerOutcome>;
  rebaseStep(projectId: ProjectId): Promise<RebaseInspection>;
  mergeSides(projectId: ProjectId, path: RelativePath): Promise<MergeSides>;
  applyMerge(projectId: ProjectId, path: RelativePath, text: string, stage: boolean): Promise<void>;
  rebaseContinue(projectId: ProjectId, expected: RebaseStop): Promise<RebaseContinueResult>;
  remote(projectId: ProjectId, action: RemoteAction): Promise<RemoteOutcome>;
  localBranches(projectId: ProjectId): Promise<LocalBranch[]>;
  remoteBranches(projectId: ProjectId, query: string, limit: number): Promise<RemoteBranch[]>;
  switchBranch(projectId: ProjectId, target: BranchTarget): Promise<SwitchOutcome>;
  defaultBaseRef(projectId: ProjectId): Promise<DefaultBaseRef>;
  branchCompare(projectId: ProjectId, baseRef: string): Promise<BranchCompare>;
  lineTotals(projectId: ProjectId, mergeBase: CommitHash): Promise<LineTotals>;
  branchFiles(projectId: ProjectId, mergeBase: CommitHash, head: CommitHash): Promise<GitChange[]>;
  searchBaseRefs(projectId: ProjectId, query: string, limit: number): Promise<string[]>;
  branchCommits(projectId: ProjectId, baseRef: string | null, limit: number): Promise<BranchCommits>;
  rebaseOntoBase(projectId: ProjectId, baseRef: string): Promise<RebaseOntoBaseOutcome>;
  watch(client: GitClient, projectId: ProjectId | null): void;
  unwatchAll(client: GitClient): void;
  dispose(): void;
}

export interface GitServiceOptions {
  readonly pollMs?: number;
  readonly debounceMs?: number;
}

interface Location {
  readonly root: string;
  readonly gitDirectory: string;
  readonly commonDirectory: string;
  readonly prefix: string;
}

interface Repository extends Location {
  readonly hasHead: boolean;
  readonly status: GitStatus;
}

type Operation = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

const OPERATION_KIND: Record<Operation, GitOperationKind> = {
  merge: 'merge',
  rebase: 'rebase',
  'cherry-pick': 'cherryPick',
  revert: 'revert',
};

const INCOMING_HEAD: Record<Operation, string> = {
  merge: 'MERGE_HEAD',
  rebase: 'REBASE_HEAD',
  'cherry-pick': 'CHERRY_PICK_HEAD',
  revert: 'REVERT_HEAD',
};

const SEQUENCER_HEAD: Record<'cherry-pick' | 'revert', string> = {
  'cherry-pick': 'CHERRY_PICK_HEAD',
  revert: 'REVERT_HEAD',
};

const APPLY_COMMAND: Record<CommitApplyAction, 'cherry-pick' | 'revert'> = {
  cherryPick: 'cherry-pick',
  revert: 'revert',
};

interface WatchedProject {
  readonly projectId: ProjectId;
  readonly clients: Set<GitClient>;
  poller: ReturnType<typeof setInterval> | null;
  debounce: ReturnType<typeof setTimeout> | null;
  watcher: FSWatcher | null;
  watchedDirectory: string | null;
  lastKey: string | null;
  checking: boolean;
  checkAgain: boolean;
}

const MAX_SECTION_TEXT = 8 * 1024 * 1024;

const WATCHED_GIT_FILES = new Set([
  'index',
  'HEAD',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'ORIG_HEAD',
  'FETCH_HEAD',
  'packed-refs',
]);

const INVALID_BRANCH_NAME = 'This branch name is invalid. Choose a different name.';

const REMOTE_BUSY = 'Another git action is still running in this checkout. Try again when it finishes.';

const DIRTY_CHECKOUT = /would be overwritten|local changes.*would|commit your changes or stash/i;

const STATUS_ARGS = ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--', '.'];

const literal = (args: readonly string[]): string[] => ['--literal-pathspecs', ...args];

const failure = (action: string, stderr: string): CommandError =>
  new CommandError('conflict', stderr.trim() === '' ? `git could not ${action}` : stderr.trim());

export class GitManager implements GitService {
  readonly #workspace: Workspace;
  readonly #pollMs: number;
  readonly #debounceMs: number;
  readonly #watched = new Map<ProjectId, WatchedProject>();
  readonly #subscriptions = new Map<GitClient, ProjectId>();
  readonly #remoteBusy = new Map<string, ProjectId>();

  constructor(workspace: Workspace, options: GitServiceOptions = {}) {
    this.#workspace = workspace;
    this.#pollMs = options.pollMs ?? 2000;
    this.#debounceMs = options.debounceMs ?? 100;
  }

  async status(projectId: ProjectId): Promise<GitStatus | null> {
    const repository = await this.#repository(projectId);
    if (repository === null) {
      return null;
    }
    const owner = this.#remoteBusy.get(repository.commonDirectory);
    return { ...repository.status, remoteElsewhere: owner !== undefined && owner !== projectId };
  }

  async diff(projectId: ProjectId, target: DiffTarget): Promise<FileDiff[]> {
    if (target.kind === 'submodule' || target.kind === 'submoduleFile') {
      const repository = await this.#requireRepository(projectId);
      const submodule = repository.status.submodules.find((entry) => entry.path === target.submodule);
      if (submodule === undefined) {
        return [];
      }
      const picked =
        target.kind === 'submoduleFile'
          ? submodule.changes.filter((entry) => entry.path === target.path)
          : submodule.changes;
      const links = new GitlinkLookup(path.join(repository.root, submodule.path));
      return withinBudget(
        picked,
        target.kind === 'submodule',
        async (entry) => await submoduleFileDiff(repository.root, submodule, entry, links),
      );
    }
    if (target.kind === 'branch' || target.kind === 'branchFile') {
      const location = await this.#requireLocation(projectId);
      const files = await this.#changedFiles(location, target.head, target.mergeBase);
      const picked = target.kind === 'branchFile' ? files.filter((entry) => entry.path === target.path) : files;
      const links = new GitlinkLookup(location.root);
      return withinBudget(
        picked,
        target.kind === 'branch',
        async (entry) => await this.#commitFileDiff(location, target.head, target.mergeBase, entry, links),
      );
    }
    if (target.kind === 'commit' || target.kind === 'commitFile') {
      const location = await this.#requireLocation(projectId);
      const parent = await this.#firstParent(location, target.commit);
      const files = await this.#changedFiles(location, target.commit, parent);
      const picked = target.kind === 'commitFile' ? files.filter((entry) => entry.path === target.path) : files;
      const links = new GitlinkLookup(location.root);
      return withinBudget(
        picked,
        target.kind === 'commit',
        async (entry) => await this.#commitFileDiff(location, target.commit, parent, entry, links),
      );
    }
    const repository = await this.#requireRepository(projectId);
    const listed = target.section === 'staged' ? repository.status.staged : repository.status.changes;
    const changes = target.kind === 'file' ? listed.filter((entry) => entry.path === target.path) : listed;
    const links = new GitlinkLookup(repository.root);
    return withinBudget(
      changes,
      target.kind === 'section',
      async (entry) => await this.#fileDiff(repository, target.section, entry, links),
    );
  }

  async stage(projectId: ProjectId, paths: readonly RelativePath[]): Promise<void> {
    const repository = await this.#requireRepository(projectId);
    const changes = this.#pick(repository.status.changes, paths);
    if (changes.some((entry) => entry.kind === 'conflicted')) {
      await this.#git(repository, 'stage the files', ['add', '--', ...changes.map((entry) => entry.path)]);
    } else {
      await this.#git(repository, 'stage the files', ['add', '-A', '--', ...changes.map((entry) => entry.path)]);
    }
    this.#changed(projectId);
  }

  async resolveConflict(projectId: ProjectId, path: RelativePath, resolution: ConflictResolution): Promise<void> {
    const location = await this.#requireLocation(projectId);
    const conflict = await this.#requireConflict(location, path);
    if (!conflictResolutions(conflict).includes(resolution) || (resolution !== 'keepDeletion' && conflict.missing)) {
      throw new CommandError(
        'conflict',
        `${path} has changed since this list loaded. Refresh to see its current state.`,
      );
    }
    if (resolution === 'acceptYours' || resolution === 'acceptTheirs') {
      const side = resolution === 'acceptYours' ? '--ours' : '--theirs';
      const taken = await runGit(location.root, literal(['checkout', side, '--', path]), { readOnly: false });
      if (taken.code !== 0) {
        this.#changed(projectId);
        throw failure('take that side of the conflict', taken.stderr);
      }
    }
    const args = resolution === 'keepDeletion' ? ['rm', '--force', '--quiet', '--', path] : ['add', '--', path];
    const result = await runGit(location.root, literal(args), { readOnly: false });
    this.#changed(projectId);
    if (result.code !== 0) {
      throw failure('resolve the conflict', result.stderr);
    }
  }

  async mergeSides(projectId: ProjectId, path: RelativePath): Promise<MergeSides> {
    const location = await this.#requireLocation(projectId);
    const conflict = await this.#requireConflict(location, path);
    const [base, ours, theirs, branch, operation] = await Promise.all([
      blobSide(location.root, `:1:./${path}`),
      blobSide(location.root, `:2:./${path}`),
      blobSide(location.root, `:3:./${path}`),
      runGit(location.root, ['branch', '--show-current']),
      operationInProgress(location.gitDirectory),
    ]);
    const incoming = operation === null ? null : INCOMING_HEAD[operation];
    const mergedBranch =
      operation === 'merge'
        ? await runGit(location.root, [
            'name-rev',
            '--name-only',
            '--no-undefined',
            '--refs=refs/heads/*',
            'MERGE_HEAD',
          ])
        : null;
    const described =
      mergedBranch !== null && mergedBranch.code === 0 && mergedBranch.stdout.trim() !== ''
        ? mergedBranch
        : incoming === null
          ? null
          : await runGit(location.root, ['log', '-1', '--format=%h %s', incoming, '--']);
    return {
      kind: conflict.kind,
      base,
      ours,
      theirs,
      oursLabel: branch.stdout.trim() || 'HEAD',
      theirsLabel: described !== null && described.code === 0 ? described.stdout.trim() || 'Theirs' : 'Theirs',
    };
  }

  async applyMerge(projectId: ProjectId, path: RelativePath, text: string, stage: boolean): Promise<void> {
    const location = await this.#requireLocation(projectId);
    await this.#requireConflict(location, path);
    const target = resolve(location.root, path);
    const relativeTarget = relative(location.root, target);
    if (relativeTarget === '' || relativeTarget.startsWith('..') || isAbsolute(relativeTarget)) {
      throw new CommandError('invalid_params', `${path} is outside the project`);
    }
    await writeFile(target, text);
    if (!stage) {
      this.#changed(projectId);
      return;
    }
    const result = await runGit(location.root, literal(['add', '--', path]), { readOnly: false });
    this.#changed(projectId);
    if (result.code !== 0) {
      throw failure('mark the merge as resolved', result.stderr);
    }
  }

  async #requireConflict(location: Location, path: RelativePath): Promise<ConflictRecord> {
    const listed = await runGit(
      location.root,
      literal(['status', '--porcelain=v2', '-z', '--untracked-files=no', '--', path]),
    );
    const conflict = listed.stdout
      .split('\0')
      .filter((record) => record.startsWith('u '))
      .map(conflictOf)
      .find((record) => record !== null && record.path === `${location.prefix}${path}`);
    if (conflict === undefined || conflict === null) {
      throw new CommandError('conflict', `${path} is no longer in conflict. Refresh to see its current state.`);
    }
    return conflict;
  }

  async unstage(projectId: ProjectId, paths: readonly RelativePath[]): Promise<void> {
    const repository = await this.#requireRepository(projectId);
    const targets = this.#pick(repository.status.staged, paths).flatMap((entry) =>
      entry.originalPath === null ? [entry.path] : [entry.path, entry.originalPath],
    );
    if (repository.hasHead) {
      await this.#git(repository, 'unstage the files', ['restore', '--staged', '--', ...targets]);
    } else {
      await this.#git(repository, 'unstage the files', ['rm', '--cached', '-q', '-r', '--', ...targets]);
    }
    this.#changed(projectId);
  }

  async discard(projectId: ProjectId, section: GitSection, paths: readonly RelativePath[]): Promise<void> {
    const repository = await this.#requireRepository(projectId);
    if (section === 'changes') {
      await this.#discardChanges(repository, this.#pick(repository.status.changes, paths));
    } else {
      await this.#discardStaged(repository, this.#pick(repository.status.staged, paths));
    }
    this.#changed(projectId);
  }

  async commit(projectId: ProjectId, message: string): Promise<void> {
    const repository = await this.#requireRepository(projectId);
    if (repository.status.staged.length === 0) {
      throw new CommandError('conflict', 'there are no staged changes to commit');
    }
    const result = await runGit(repository.root, ['commit', '-q', '-F', '-'], { input: message, readOnly: false });
    if (result.code !== 0) {
      throw failure('commit', result.stderr);
    }
    this.#changed(projectId);
  }

  async log(projectId: ProjectId, scope: GitHistoryScope, skip: number, limit: number): Promise<GitHistory> {
    const location = await this.#requireLocation(projectId);
    const head = await this.#head(location);
    const upstream = head === null || head.branch === null ? null : await this.#upstream(location, head.branch);
    const revisions = await this.#revisions(location, scope, head);
    if (revisions.length === 0) {
      return { commits: [], hasMore: false, head, upstream };
    }
    const result = await runGit(
      location.root,
      [
        'log',
        '--no-show-signature',
        '--no-color',
        `--format=${HISTORY_FORMAT}`,
        '-z',
        '--topo-order',
        '--decorate=full',
        ...(skip > 0 ? [`--skip=${skip}`] : []),
        `-n${limit + 1}`,
        '--stdin',
      ],
      { input: `${revisions.join('\n')}\n` },
    );
    if (result.code !== 0) {
      throw failure('read the history', result.stderr);
    }
    const commits = parseHistory(result.stdout);
    return { commits: commits.slice(0, limit), hasMore: commits.length > limit, head, upstream };
  }

  async refs(projectId: ProjectId, query: string): Promise<GitRef[]> {
    return (await this.#listRefs(await this.#requireLocation(projectId), query)).slice(0, MAX_HISTORY_REFS);
  }

  async commitFiles(projectId: ProjectId, commit: CommitHash): Promise<GitChange[]> {
    const location = await this.#requireLocation(projectId);
    return await this.#changedFiles(location, commit, await this.#firstParent(location, commit));
  }

  async checkout(projectId: ProjectId, commit: CommitHash): Promise<void> {
    const location = await this.#requireLocation(projectId);
    await this.#requireCommit(location, commit);
    const result = await runGit(location.root, ['checkout', '--detach', `${commit}^{commit}`, '--'], {
      readOnly: false,
    });
    this.#changed(projectId);
    if (result.code !== 0) {
      throw new CommandError('conflict', checkoutFailure(result.stderr));
    }
  }

  async checkoutBranch(projectId: ProjectId, ref: RefName): Promise<GitHead> {
    const location = await this.#requireLocation(projectId);
    const target = (await this.#listRefs(location, '')).find((candidate) => candidate.id === ref);
    if (target === undefined || target.kind === 'tag') {
      throw new CommandError('not_found', `${ref} is not a branch`);
    }
    const args =
      target.kind === 'branch'
        ? ['checkout', target.name, '--']
        : await this.#trackingCheckout(location, target.id, await this.#remoteBranchName(location, target.name));
    const result = await runGit(location.root, args, { readOnly: false });
    this.#changed(projectId);
    if (result.code !== 0) {
      throw new CommandError('conflict', checkoutFailure(result.stderr));
    }
    const head = await this.#head(location);
    if (head === null) {
      throw new CommandError('internal', 'HEAD is missing after the checkout');
    }
    return head;
  }

  async createBranch(projectId: ProjectId, commit: CommitHash, name: string): Promise<void> {
    const location = await this.#requireLocation(projectId);
    await this.#requireCommit(location, commit);
    if (!isValidBranchName(name)) {
      throw new CommandError('invalid_params', INVALID_BRANCH_NAME);
    }
    const checked = await runGit(location.root, ['check-ref-format', '--branch', name]);
    if (checked.code !== 0) {
      throw new CommandError('invalid_params', INVALID_BRANCH_NAME);
    }
    const result = await runGit(location.root, ['branch', '--no-track', '--', name, `${commit}^{commit}`], {
      readOnly: false,
    });
    this.#changed(projectId);
    if (result.code !== 0) {
      throw new CommandError(
        'conflict',
        /already exists/.test(result.stderr)
          ? `A local branch named ${name} already exists. Switch to that branch instead.`
          : "mipa couldn't create the branch. Check this repository in a terminal, then try again.",
      );
    }
  }

  async applyCommit(projectId: ProjectId, commit: CommitHash, action: CommitApplyAction): Promise<CommitApplyOutcome> {
    const location = await this.#requireLocation(projectId);
    const command = APPLY_COMMAND[action];
    const running = await operationInProgress(location.gitDirectory);
    if (running !== null) {
      throw new CommandError('conflict', `Finish or abort the ${running} in progress before trying again.`);
    }
    await this.#requireCommit(location, commit);
    if ((await this.#parents(location, commit)).length > 1) {
      throw new CommandError('conflict', `Can't ${command} a merge commit from here`);
    }
    const before = await this.#headRevision(location);
    const result = await runGit(location.root, [command, '--no-edit', commit], { readOnly: false });
    this.#changed(projectId);
    const after = await this.#headRevision(location);
    if (after !== null && after !== before) {
      const branch = await runGit(location.root, ['branch', '--show-current']);
      return {
        kind: 'landed',
        commit: after,
        branch: branch.stdout.trim() === '' ? null : branch.stdout.trim(),
        warning: result.code === 0 ? null : result.stderr.trim() || 'Git reported an error after creating the commit.',
      };
    }
    if (result.code === 0) {
      throw new CommandError('conflict', 'Git did not create a commit. Check the checkout and try again.');
    }
    if (await this.#skipEmpty(location, command, false)) {
      return { kind: 'empty' };
    }
    const unmerged = await runGit(location.root, ['diff', '--name-only', '--diff-filter=U']);
    if (unmerged.stdout.trim() !== '' && (await operationInProgress(location.gitDirectory)) === command) {
      return { kind: 'conflicted' };
    }
    throw new CommandError(
      'conflict',
      DIRTY_CHECKOUT.test(result.stderr)
        ? 'Commit or stash your changes, then try again.'
        : 'Git did not create a commit. Check the checkout and try again.',
    );
  }

  async sequencer(
    projectId: ProjectId,
    operation: SequencerOperation,
    action: SequencerAction,
    identity: string | null,
  ): Promise<SequencerOutcome> {
    const location = await this.#requireLocation(projectId);
    const running = await operationOf(location.root, location.gitDirectory);
    if (operation === 'merge') {
      return this.#mergeStep(projectId, location, running, action, identity);
    }
    if (operation === 'rebase') {
      return this.#abortRebase(projectId, location, running, action, identity);
    }
    const command = APPLY_COMMAND[operation];
    if (running?.kind !== operation) {
      throw new CommandError('conflict', `There is no ${command} in progress. Refresh Source Control and try again.`);
    }
    if (action === 'abort' && identity !== null && running.identity !== identity) {
      return 'changed';
    }
    const result = await runGit(location.root, [command, `--${action}`], {
      readOnly: false,
      skipEditor: action === 'continue',
    });
    this.#changed(projectId);
    if (result.code === 0) {
      return 'done';
    }
    if (action === 'continue' && (await this.#skipEmpty(location, command, true))) {
      this.#changed(projectId);
      return 'empty';
    }
    throw new CommandError(
      'conflict',
      result.stderr.trim() || 'Could not finish the operation. Refresh Source Control and try again.',
    );
  }

  async #abortRebase(
    projectId: ProjectId,
    location: Location,
    running: GitOperation | null,
    action: SequencerAction,
    identity: string | null,
  ): Promise<SequencerOutcome> {
    if (action !== 'abort') {
      throw new CommandError('invalid_params', 'continue a rebase with git.rebaseContinue');
    }
    if (running?.kind !== 'rebase') {
      throw new CommandError('conflict', 'No rebase is in progress');
    }
    if (identity !== null && running.identity !== identity) {
      return 'changed';
    }
    const result = await runGit(location.root, ['rebase', '--abort'], { readOnly: false });
    this.#changed(projectId);
    if (result.code === 0) {
      return 'done';
    }
    throw new CommandError('conflict', result.stderr.trim() || result.stdout.trim() || 'Failed to abort rebase');
  }

  async rebaseStep(projectId: ProjectId): Promise<RebaseInspection> {
    try {
      return await inspectRebase(this.#rebaseContext(await this.#requireLocation(projectId)));
    } catch (error) {
      if (error instanceof CommandError) {
        throw error;
      }
      throw new CommandError('conflict', error instanceof Error ? error.message : String(error));
    }
  }

  async rebaseContinue(projectId: ProjectId, expected: RebaseStop): Promise<RebaseContinueResult> {
    const location = await this.#requireLocation(projectId);
    try {
      return await continueRebase(this.#rebaseContext(location), expected);
    } finally {
      this.#changed(projectId);
    }
  }

  #rebaseContext(location: Location): RebaseContext {
    return {
      root: location.root,
      gitDirectory: location.gitDirectory,
      isRebasing: async () => (await operationInProgress(location.gitDirectory)) === 'rebase',
    };
  }

  async #mergeStep(
    projectId: ProjectId,
    location: Location,
    running: GitOperation | null,
    action: SequencerAction,
    identity: string | null,
  ): Promise<SequencerOutcome> {
    if (running?.kind !== 'merge') {
      throw new CommandError('conflict', 'There is no merge in progress.');
    }
    if (action === 'abort' && identity !== null && running.identity !== identity) {
      return 'changed';
    }
    const result = await runGit(
      location.root,
      action === 'continue' ? ['commit', '--no-edit', '--cleanup=strip'] : ['merge', '--abort'],
      { readOnly: false },
    );
    this.#changed(projectId);
    if (result.code === 0) {
      return 'done';
    }
    throw new CommandError(
      'conflict',
      result.stderr.trim() ||
        result.stdout.trim() ||
        (action === 'continue' ? 'Commit failed' : 'Failed to abort merge'),
    );
  }

  async remote(projectId: ProjectId, action: RemoteAction): Promise<RemoteOutcome> {
    const location = await this.#requireLocation(projectId);
    return await this.#exclusive(projectId, location, () => runRemoteAction(location.root, action));
  }

  async localBranches(projectId: ProjectId): Promise<LocalBranch[]> {
    return await listLocalBranches((await this.#requireLocation(projectId)).root);
  }

  async remoteBranches(projectId: ProjectId, query: string, limit: number): Promise<RemoteBranch[]> {
    return await searchRemoteBranches((await this.#requireLocation(projectId)).root, query, limit);
  }

  async switchBranch(projectId: ProjectId, target: BranchTarget): Promise<SwitchOutcome> {
    const repository = await this.#repository(projectId);
    if (repository === null) {
      throw new CommandError('conflict', "mipa couldn't read this checkout's changes, so it didn't switch branches.");
    }
    try {
      return await switchBranch(repository, target);
    } finally {
      this.#changed(projectId);
    }
  }

  async defaultBaseRef(projectId: ProjectId): Promise<DefaultBaseRef> {
    return await defaultBaseRef((await this.#requireLocation(projectId)).root);
  }

  async branchCompare(projectId: ProjectId, baseRef: string): Promise<BranchCompare> {
    const location = await this.#requireLocation(projectId);
    const range = await compareRange(location.root, baseRef);
    switch (range.status) {
      case 'ready':
        return {
          ...range,
          baseRef,
          changes:
            range.mergeBase === range.head ? [] : await this.#changedFiles(location, range.head, range.mergeBase),
        };
      case 'unbornHead':
        return {
          status: range.status,
          baseRef,
          message: 'This branch does not have a committed HEAD yet, so compare-to-base is unavailable.',
        };
      case 'invalidBase':
        return {
          status: range.status,
          baseRef,
          message: `Base ref ${baseRef} could not be resolved in this repository.`,
        };
      case 'noMergeBase':
        return {
          status: range.status,
          baseRef,
          message: `This branch and ${baseRef} do not share a merge base, so compare-to-base is unavailable.`,
        };
      case 'error':
        return { status: range.status, baseRef, message: range.message };
    }
  }

  async branchFiles(projectId: ProjectId, mergeBase: CommitHash, head: CommitHash): Promise<GitChange[]> {
    const location = await this.#requireLocation(projectId);
    await this.#requireCommit(location, mergeBase);
    await this.#requireCommit(location, head);
    return await this.#changedFiles(location, head, mergeBase);
  }

  async searchBaseRefs(projectId: ProjectId, query: string, limit: number): Promise<string[]> {
    return await searchBaseRefs((await this.#requireLocation(projectId)).root, query, limit);
  }

  async branchCommits(projectId: ProjectId, baseRef: string | null, limit: number): Promise<BranchCommits> {
    const location = await this.#requireLocation(projectId);
    const range = await historyRange(location.root, baseRef);
    if ((await this.#headRevision(location)) === null) {
      return { mode: range.mode, commits: [], hasMore: false };
    }
    const result = await runGit(location.root, [
      'log',
      '--no-show-signature',
      '--no-color',
      `--format=${HISTORY_FORMAT}`,
      '-z',
      '--topo-order',
      '--decorate=full',
      `-n${limit + 1}`,
      'HEAD',
      ...(range.mode === 'branch' ? [`^${range.base}`] : []),
      '--',
    ]);
    if (result.code !== 0) {
      throw failure('read the commits', result.stderr);
    }
    const commits = parseHistory(result.stdout);
    return { mode: range.mode, commits: commits.slice(0, limit), hasMore: commits.length > limit };
  }

  async lineTotals(projectId: ProjectId, mergeBase: CommitHash): Promise<LineTotals> {
    return await totalsSince((await this.#requireLocation(projectId)).root, mergeBase);
  }

  async rebaseOntoBase(projectId: ProjectId, baseRef: string): Promise<RebaseOntoBaseOutcome> {
    const location = await this.#requireLocation(projectId);
    return await this.#exclusive(projectId, location, () => rebaseOntoBase(location.root, baseRef));
  }

  async #exclusive<T>(projectId: ProjectId, location: Location, run: () => Promise<T>): Promise<T> {
    if (this.#remoteBusy.has(location.commonDirectory)) {
      throw new CommandError('conflict', REMOTE_BUSY);
    }
    this.#remoteBusy.set(location.commonDirectory, projectId);
    this.#changedFamily(projectId);
    try {
      return await run();
    } finally {
      this.#remoteBusy.delete(location.commonDirectory);
      this.#changedFamily(projectId);
    }
  }

  #changedFamily(projectId: ProjectId): void {
    const projects = this.#workspace.state.projects;
    const familyRoot = projects.find((project) => project.id === projectId)?.worktree?.parentId ?? projectId;
    for (const project of projects) {
      if (project.id === familyRoot || project.worktree?.parentId === familyRoot) {
        this.#changed(project.id);
      }
    }
  }

  watch(client: GitClient, projectId: ProjectId | null): void {
    if (projectId !== null) {
      this.#root(projectId);
    }
    const previous = this.#subscriptions.get(client);
    if (previous !== undefined && previous !== projectId) {
      this.#release(previous, client);
    }
    if (projectId === null) {
      this.#subscriptions.delete(client);
      return;
    }
    this.#subscriptions.set(client, projectId);
    let watched = this.#watched.get(projectId);
    if (watched === undefined) {
      watched = {
        projectId,
        clients: new Set(),
        poller: null,
        debounce: null,
        watcher: null,
        watchedDirectory: null,
        lastKey: null,
        checking: false,
        checkAgain: false,
      };
      this.#watched.set(projectId, watched);
    }
    watched.clients.add(client);
    if (watched.poller === null) {
      const started = watched;
      started.poller = setInterval(() => void this.#check(started), this.#pollMs);
      void this.#check(started);
    }
  }

  unwatchAll(client: GitClient): void {
    this.watch(client, null);
  }

  dispose(): void {
    for (const watched of this.#watched.values()) {
      this.#stop(watched);
    }
    this.#watched.clear();
    this.#subscriptions.clear();
  }

  #root(projectId: ProjectId): string {
    const project = this.#workspace.state.projects.find((candidate) => candidate.id === projectId);
    if (project === undefined) {
      throw new CommandError('not_found', `project ${projectId} does not exist`);
    }
    return project.rootPath;
  }

  async #location(projectId: ProjectId): Promise<Location | null> {
    const root = this.#root(projectId);
    const located = await runGit(root, [
      'rev-parse',
      '--absolute-git-dir',
      '--path-format=absolute',
      '--git-common-dir',
      '--show-prefix',
    ]);
    if (located.code !== 0) {
      return null;
    }
    const [gitDirectory = '', commonDirectory = '', prefix = ''] = located.stdout.split('\n');
    return { root, gitDirectory, commonDirectory, prefix };
  }

  async #requireLocation(projectId: ProjectId): Promise<Location> {
    const location = await this.#location(projectId);
    if (location === null) {
      throw new CommandError('not_found', 'the project is not in a git repository');
    }
    return location;
  }

  async #repository(projectId: ProjectId): Promise<Repository | null> {
    const location = await this.#location(projectId);
    if (location === null) {
      return null;
    }
    const { root, prefix } = location;
    const [porcelain, unstagedCounts, stagedCounts, operation] = await Promise.all([
      runGit(root, STATUS_ARGS),
      runGit(root, ['diff', '--numstat', '-z', '--relative', '--', '.']),
      runGit(root, ['diff', '--cached', '--numstat', '-z', '--relative', '--', '.']),
      operationOf(root, location.gitDirectory),
    ]);
    if (porcelain.code !== 0) {
      return null;
    }
    const parsed = parsePorcelainStatus(porcelain.stdout, prefix);
    const changes = await Promise.all(
      withCounts(parsed.changes, parseNumstat(unstagedCounts.stdout)).map((entry) =>
        entry.kind === 'untracked' ? this.#untrackedCounts(root, entry) : entry,
      ),
    );
    const staged = withCounts(parsed.staged, parseNumstat(stagedCounts.stdout));
    const [upstream, submodules] = await Promise.all([
      parsed.hasHead ? upstreamStatus(root, parsed.branch) : null,
      listSubmodules(root, parsed.dirtySubmodules),
    ]);
    return {
      ...location,
      hasHead: parsed.hasHead,
      status: statusOf({ ...parsed, changes, staged }, operation, upstream, submodules),
    };
  }

  async #headRevision(location: Location): Promise<CommitHash | null> {
    const result = await runGit(location.root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    const revision = result.stdout.trim();
    return result.code === 0 && isCommitHash(revision) ? revision : null;
  }

  async #head(location: Location): Promise<GitHead | null> {
    const revision = await this.#headRevision(location);
    if (revision === null) {
      return null;
    }
    const branch = await runGit(location.root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    return { revision, branch: branch.code === 0 && branch.stdout.trim() !== '' ? branch.stdout.trim() : null };
  }

  async #upstream(location: Location, branch: string): Promise<GitRef | null> {
    const listed = await runGit(location.root, ['for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`]);
    const id = listed.stdout.trim();
    if (listed.code !== 0 || id === '') {
      return null;
    }
    const resolved = await runGit(location.root, ['rev-parse', '--verify', '--quiet', `${id}^{commit}`]);
    const revision = resolved.stdout.trim();
    return resolved.code === 0 && isCommitHash(revision) ? refOf(id, revision) : null;
  }

  async #listRefs(location: Location, query: string): Promise<GitRef[]> {
    const listed = await runGit(location.root, [
      'for-each-ref',
      `--format=${REF_FORMAT}`,
      'refs/heads',
      'refs/remotes',
      'refs/tags',
    ]);
    if (listed.code !== 0) {
      throw failure('list the branches', listed.stderr);
    }
    const records = parseRefRecords(listed.stdout, query);
    const peeled = await this.#peel(location, records.filter(needsPeeling));
    return records.flatMap((record) => {
      const revision = directRevision(record) ?? peeled.get(record.refName) ?? null;
      const ref = revision === null ? null : refOf(record.refName, revision);
      return ref === null ? [] : [ref];
    });
  }

  async #peel(location: Location, records: readonly RefRecord[]): Promise<Map<string, CommitHash>> {
    const peeled = new Map<string, CommitHash>();
    if (records.length === 0) {
      return peeled;
    }
    const result = await runGit(location.root, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
      input: records.map((record) => `${record.objectName}^{commit}\n`).join(''),
    });
    result.stdout
      .trimEnd()
      .split('\n')
      .forEach((line, index) => {
        const [name = '', type = ''] = line.split(' ');
        const record = records[index];
        if (record !== undefined && type === 'commit' && isCommitHash(name)) {
          peeled.set(record.refName, name);
        }
      });
    return peeled;
  }

  async #revisions(location: Location, scope: GitHistoryScope, head: GitHead | null): Promise<string[]> {
    if (scope === 'head') {
      return head === null ? [] : [head.revision];
    }
    const refs = await this.#listRefs(location, '');
    const chosen = scope === 'all' ? refs : refs.filter((ref) => scope.includes(ref.id));
    const fromHead = scope === 'all' && head !== null ? [head.revision] : [];
    return [...new Set([...fromHead, ...chosen.map((ref) => ref.revision)])];
  }

  async #remoteBranchName(location: Location, remoteName: string): Promise<string> {
    const listed = await runGit(location.root, ['remote']);
    const remote = listed.stdout
      .split('\n')
      .filter((name) => name !== '' && remoteName.startsWith(`${name}/`))
      .sort((left, right) => right.length - left.length)[0];
    const branch = remote === undefined ? '' : remoteName.slice(remote.length + 1);
    if (!isValidBranchName(branch)) {
      throw new CommandError('conflict', `mipa could not find the remote of ${remoteName}`);
    }
    return branch;
  }

  async #trackingCheckout(location: Location, remoteRef: string, branch: string): Promise<string[]> {
    const local = await runGit(location.root, ['for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`]);
    if (local.stdout === '') {
      return ['checkout', '--track', '-b', branch, remoteRef, '--'];
    }
    if (local.stdout.trim() === remoteRef) {
      return ['checkout', branch, '--'];
    }
    throw new CommandError('conflict', `A local branch named ${branch} already exists. Switch to that branch instead.`);
  }

  async #requireCommit(location: Location, commit: CommitHash): Promise<void> {
    const result = await runGit(location.root, ['cat-file', '-e', `${commit}^{commit}`]);
    if (result.code !== 0) {
      throw new CommandError('not_found', `commit ${commit} does not exist`);
    }
  }

  async #parents(location: Location, commit: CommitHash): Promise<CommitHash[]> {
    await this.#requireCommit(location, commit);
    const result = await runGit(location.root, ['rev-list', '--parents', '-n', '1', commit, '--']);
    if (result.code !== 0) {
      throw failure('read the commit', result.stderr);
    }
    return result.stdout.trim().split(' ').slice(1).filter(isCommitHash);
  }

  async #firstParent(location: Location, commit: CommitHash): Promise<CommitHash | null> {
    return (await this.#parents(location, commit))[0] ?? null;
  }

  async #changedFiles(location: Location, commit: CommitHash, parent: CommitHash | null): Promise<GitChange[]> {
    const trees = parent === null ? ['--root', commit] : [parent, commit];
    const common = ['diff-tree', '-r', '-z', '-M', '--no-commit-id', '--relative'];
    const [names, counts] = await Promise.all([
      runGit(location.root, [...common, '--name-status', ...trees]),
      runGit(location.root, [...common, '--numstat', ...trees]),
    ]);
    if (names.code !== 0) {
      throw failure('read the commit', names.stderr);
    }
    return withCounts(parseNameStatus(names.stdout), parseNumstat(counts.stdout));
  }

  async #commitFileDiff(
    location: Location,
    commit: CommitHash,
    parent: CommitHash | null,
    entry: GitChange,
    links: GitlinkLookup,
  ): Promise<FileDiff> {
    const originalPath = entry.originalPath ?? entry.path;
    const fromLink =
      parent === null || entry.kind === 'added' || entry.kind === 'copied'
        ? null
        : await links.at(parent, originalPath);
    const toLink = entry.kind === 'deleted' ? null : await links.at(commit, entry.path);
    const original: DiffSide =
      parent === null || entry.kind === 'added' || entry.kind === 'copied'
        ? { kind: 'missing' }
        : fromLink !== null
          ? gitlinkSide(fromLink)
          : await blobSide(location.root, `${parent}:./${originalPath}`);
    const modified: DiffSide =
      entry.kind === 'deleted'
        ? { kind: 'missing' }
        : toLink !== null
          ? gitlinkSide(toLink)
          : await blobSide(location.root, `${commit}:./${entry.path}`);
    return {
      path: entry.path,
      originalPath: entry.originalPath,
      kind: entry.kind,
      original,
      modified,
      submodule:
        fromLink === null && toLink === null
          ? null
          : await submoduleMove(path.join(location.root, entry.path), fromLink, toLink),
    };
  }

  async #skipEmpty(location: Location, command: 'cherry-pick' | 'revert', continuing: boolean): Promise<boolean> {
    if ((await operationInProgress(location.gitDirectory)) !== command) {
      return false;
    }
    const unmerged = await runGit(location.root, ['ls-files', '-u']);
    if (unmerged.stdout.trim() !== '') {
      return false;
    }
    const staged = await runGit(location.root, [
      'diff-index',
      '--cached',
      '--quiet',
      '--ignore-submodules=none',
      'HEAD',
      '--',
    ]);
    if (staged.code !== 0) {
      return false;
    }
    if (continuing && !(await this.#pickedPathsClean(location, command))) {
      return false;
    }
    const skipped = await runGit(location.root, [command, '--skip'], { readOnly: false });
    return skipped.code === 0;
  }

  async #pickedPathsClean(location: Location, command: 'cherry-pick' | 'revert'): Promise<boolean> {
    const picked = SEQUENCER_HEAD[command];
    const listed = await runGit(location.root, ['rev-list', '--parents', '-n', '1', picked, '--']);
    if (listed.code !== 0) {
      return false;
    }
    const parents = listed.stdout.trim().split(' ').slice(1);
    let base: string[] = [];
    if (parents.length > 1) {
      const mainline = await runGit(location.root, [
        'config',
        '--file',
        path.join(location.gitDirectory, 'sequencer', 'opts'),
        '--get',
        'options.mainline',
      ]);
      const parent = parents[Number.parseInt(mainline.stdout.trim(), 10) - 1];
      if (mainline.code !== 0 || parent === undefined) {
        return false;
      }
      base = [parent];
    }
    const touched = await runGit(location.root, [
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '-r',
      '-z',
      '--root',
      '-m',
      '--no-renames',
      '--ignore-submodules=none',
      ...base,
      picked,
      '--',
    ]);
    if (touched.code !== 0) {
      return false;
    }
    const paths = nulSeparated(touched.stdout);
    if (paths.length === 0) {
      return true;
    }
    const dirty = await runGit(
      location.root,
      literal(['diff-files', '--quiet', '--ignore-submodules=none', '--', ...paths]),
    );
    return dirty.code === 0;
  }

  async #requireRepository(projectId: ProjectId): Promise<Repository> {
    const repository = await this.#repository(projectId);
    if (repository === null) {
      throw new CommandError('not_found', 'the project is not in a git repository');
    }
    return repository;
  }

  async #untrackedCounts(root: string, entry: GitChange): Promise<GitChange> {
    const side = await workingSide(root, entry.path);
    return side.kind === 'text' ? { ...entry, additions: countLines(side.text), deletions: 0 } : entry;
  }

  #pick(listed: readonly GitChange[], paths: readonly RelativePath[]): GitChange[] {
    return paths.map((wanted) => {
      const found = listed.find((entry) => entry.path === wanted);
      if (found === undefined) {
        throw new CommandError('not_found', `${wanted} has no change there anymore`);
      }
      return found;
    });
  }

  async #git(repository: Repository, action: string, args: readonly string[]): Promise<void> {
    const result = await runGit(repository.root, literal(args), { readOnly: false });
    if (result.code !== 0) {
      throw failure(action, result.stderr);
    }
  }

  async #discardChanges(repository: Repository, changes: readonly GitChange[]): Promise<void> {
    if (changes.some((entry) => entry.kind === 'conflicted')) {
      throw new CommandError('conflict', 'resolve or stage a conflicted file before discarding it');
    }
    const tracked = changes.filter((entry) => entry.kind !== 'untracked').map((entry) => entry.path);
    if (tracked.length > 0) {
      await this.#git(repository, 'discard the changes', ['restore', '--worktree', '--', ...tracked]);
    }
    for (const entry of changes.filter((candidate) => candidate.kind === 'untracked')) {
      await rm(path.join(repository.root, entry.path), { force: true });
    }
  }

  async #discardStaged(repository: Repository, changes: readonly GitChange[]): Promise<void> {
    const created = changes.filter(
      (entry) => !repository.hasHead || entry.kind === 'added' || entry.kind === 'copied' || entry.kind === 'renamed',
    );
    const restored = changes.filter((entry) => !created.includes(entry)).map((entry) => entry.path);
    const originals = created.flatMap((entry) =>
      repository.hasHead && entry.kind === 'renamed' && entry.originalPath !== null ? [entry.originalPath] : [],
    );
    if (created.length > 0) {
      await this.#git(repository, 'discard the changes', [
        'rm',
        '--cached',
        '-q',
        '--',
        ...created.map((entry) => entry.path),
      ]);
      for (const entry of created) {
        await rm(path.join(repository.root, entry.path), { force: true });
      }
    }
    const fromHead = [...restored, ...originals];
    if (fromHead.length > 0) {
      await this.#git(repository, 'discard the changes', [
        'restore',
        '--source=HEAD',
        '--staged',
        '--worktree',
        '--',
        ...fromHead,
      ]);
    }
  }

  async #fileDiff(
    repository: Repository,
    section: GitSection,
    entry: GitChange,
    links: GitlinkLookup,
  ): Promise<FileDiff> {
    const originalPath = entry.originalPath ?? entry.path;
    const missing: DiffSide = { kind: 'missing' };
    let fromLink: Gitlink | null = null;
    let toLink: Gitlink | null | undefined;
    let original: DiffSide;
    let modified: DiffSide;
    if (section === 'staged') {
      if (!(entry.kind === 'added' || entry.kind === 'copied' || !repository.hasHead)) {
        fromLink = await links.at('HEAD', originalPath);
      }
      toLink = entry.kind === 'deleted' ? undefined : ((await links.at('index', entry.path)) ?? undefined);
      original =
        entry.kind === 'added' || entry.kind === 'copied' || !repository.hasHead
          ? missing
          : fromLink !== null
            ? gitlinkSide(fromLink)
            : await blobSide(repository.root, `HEAD:./${originalPath}`);
      modified =
        entry.kind === 'deleted'
          ? missing
          : toLink !== undefined
            ? gitlinkSide(toLink)
            : await blobSide(repository.root, `:./${entry.path}`);
    } else {
      const trackedAt = entry.kind === 'conflicted' ? 'HEAD' : 'index';
      if (entry.kind !== 'untracked' && (entry.kind !== 'conflicted' || repository.hasHead)) {
        fromLink = await links.at(trackedAt, entry.path);
      }
      toLink =
        entry.kind === 'deleted' || entry.kind === 'untracked' ? undefined : await links.working(entry.path, trackedAt);
      original =
        entry.kind === 'untracked'
          ? missing
          : fromLink !== null
            ? gitlinkSide(fromLink)
            : entry.kind === 'conflicted'
              ? await blobSide(repository.root, repository.hasHead ? `HEAD:./${entry.path}` : '')
              : await blobSide(repository.root, `:./${entry.path}`);
      modified =
        entry.kind === 'deleted'
          ? missing
          : toLink !== undefined
            ? gitlinkSide(toLink)
            : await workingSide(repository.root, entry.path);
    }
    return {
      path: entry.path,
      originalPath: entry.originalPath,
      kind: entry.kind,
      original,
      modified,
      submodule:
        fromLink === null && toLink === undefined
          ? null
          : await submoduleMove(path.join(repository.root, entry.path), fromLink, toLink ?? null),
    };
  }

  #changed(projectId: ProjectId): void {
    const watched = this.#watched.get(projectId);
    if (watched !== undefined) {
      this.#schedule(watched);
    }
  }

  #schedule(watched: WatchedProject): void {
    if (watched.debounce !== null) {
      return;
    }
    watched.debounce = setTimeout(() => {
      watched.debounce = null;
      void this.#check(watched);
    }, this.#debounceMs);
  }

  async #check(watched: WatchedProject): Promise<void> {
    if (watched.checking) {
      watched.checkAgain = true;
      return;
    }
    watched.checking = true;
    try {
      const repository = await this.#repository(watched.projectId).catch(() => null);
      const references = repository === null ? null : await referencesKey(repository.root);
      if (this.#watched.get(watched.projectId) !== watched) {
        return;
      }
      this.#follow(watched, repository?.gitDirectory ?? null);
      const key = JSON.stringify([repository?.status ?? null, references]);
      if (watched.lastKey !== null && key !== watched.lastKey) {
        for (const client of watched.clients) {
          client.changed(watched.projectId);
        }
      }
      watched.lastKey = key;
    } finally {
      watched.checking = false;
      if (watched.checkAgain) {
        watched.checkAgain = false;
        void this.#check(watched);
      }
    }
  }

  #follow(watched: WatchedProject, gitDirectory: string | null): void {
    if (watched.watchedDirectory === gitDirectory) {
      return;
    }
    watched.watcher?.close();
    watched.watcher = null;
    watched.watchedDirectory = gitDirectory;
    if (gitDirectory === null) {
      return;
    }
    try {
      const watcher = watchDirectory(gitDirectory, { persistent: false }, (_event, name) => {
        if (name !== null && WATCHED_GIT_FILES.has(name)) {
          this.#schedule(watched);
        }
      });
      watcher.on('error', () => {
        watcher.close();
        if (watched.watcher === watcher) {
          watched.watcher = null;
          watched.watchedDirectory = null;
        }
      });
      watched.watcher = watcher;
    } catch {
      watched.watcher = null;
    }
  }

  #release(projectId: ProjectId, client: GitClient): void {
    const watched = this.#watched.get(projectId);
    if (watched === undefined) {
      return;
    }
    watched.clients.delete(client);
    if (watched.clients.size === 0) {
      this.#stop(watched);
      this.#watched.delete(projectId);
    }
  }

  #stop(watched: WatchedProject): void {
    if (watched.poller !== null) {
      clearInterval(watched.poller);
      watched.poller = null;
    }
    if (watched.debounce !== null) {
      clearTimeout(watched.debounce);
      watched.debounce = null;
    }
    watched.watcher?.close();
    watched.watcher = null;
  }
}

const sideSize = (side: DiffSide): number => (side.kind === 'text' ? side.text.length : 0);

const withinBudget = async (
  changes: readonly GitChange[],
  budgeted: boolean,
  diffOf: (entry: GitChange) => Promise<FileDiff>,
): Promise<FileDiff[]> => {
  const diffs: FileDiff[] = [];
  let budget = MAX_SECTION_TEXT;
  for (const entry of changes) {
    const diff = await diffOf(entry);
    const size = sideSize(diff.original) + sideSize(diff.modified);
    if (budgeted && size > budget) {
      diffs.push({ ...diff, original: { kind: 'tooLarge' }, modified: { kind: 'tooLarge' } });
      continue;
    }
    budget -= size;
    diffs.push(diff);
  }
  return diffs;
};

const OPERATION_MARKERS: readonly (readonly [string, Operation])[] = [
  ['MERGE_HEAD', 'merge'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
];

const NANOSECONDS_PER_SECOND = 1_000_000_000n;

const markerStat = async (file: string) => {
  try {
    return await stat(file, { bigint: true });
  } catch {
    return null;
  }
};

const runIdentity = (
  marker: string,
  found: { ino: bigint; birthtimeNs: bigint; ctimeNs: bigint; mtimeNs: bigint },
): string | null => {
  const wholeSeconds = found.mtimeNs % NANOSECONDS_PER_SECOND === 0n && found.ctimeNs % NANOSECONDS_PER_SECOND === 0n;
  if (found.birthtimeNs === 0n && wholeSeconds) {
    return null;
  }
  return `${marker}:${found.ino}:${found.birthtimeNs}:${found.ctimeNs}:${found.mtimeNs}`;
};

const operationMarker = async (gitDirectory: string) => {
  for (const [marker, operation] of OPERATION_MARKERS) {
    const found = await markerStat(path.join(gitDirectory, marker));
    if (found !== null) {
      return { marker, operation, found };
    }
  }
  return null;
};

const operationInProgress = async (gitDirectory: string): Promise<Operation | null> =>
  (await operationMarker(gitDirectory))?.operation ?? null;

const operationOf = async (root: string, gitDirectory: string): Promise<GitOperation | null> => {
  const located = await operationMarker(gitDirectory);
  if (located === null) {
    return null;
  }
  if (located.operation === 'rebase') {
    return { kind: 'rebase', identity: await rebaseIdentity(gitDirectory), index: await indexObservation(root) };
  }
  return {
    kind: OPERATION_KIND[located.operation],
    identity: runIdentity(located.marker, located.found),
    index: null,
  };
};

const checkoutFailure = (stderr: string): string =>
  DIRTY_CHECKOUT.test(stderr)
    ? 'Commit or stash your changes, then try again.'
    : stderr.trim() || 'git could not check out the commit';

const referencesKey = async (root: string): Promise<string> => {
  const [head, revision, refs] = await Promise.all([
    runGit(root, ['rev-parse', '--symbolic-full-name', 'HEAD']),
    runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    runGit(root, ['for-each-ref', '--format=%(objectname) %(refname)']),
  ]);
  return `${head.stdout}${revision.stdout}${refs.stdout}`;
};
