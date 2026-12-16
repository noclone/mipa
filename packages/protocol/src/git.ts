import { z } from 'zod';
import { RelativePath } from './files';

export const GitChangeKind = z.enum([
  'modified',
  'added',
  'deleted',
  'renamed',
  'copied',
  'typeChanged',
  'untracked',
  'conflicted',
]);
export type GitChangeKind = z.infer<typeof GitChangeKind>;

export const GitChange = z.object({
  path: RelativePath,
  originalPath: RelativePath.nullable(),
  kind: GitChangeKind,
  additions: z.number().int().nonnegative().nullable(),
  deletions: z.number().int().nonnegative().nullable(),
});
export type GitChange = z.infer<typeof GitChange>;

export const GitOperationKind = z.enum(['merge', 'rebase', 'cherryPick', 'revert']);
export type GitOperationKind = z.infer<typeof GitOperationKind>;

export const GitOperation = z.object({
  kind: GitOperationKind,
  identity: z.string().min(1).nullable(),
  index: z.string().min(1).nullable(),
});
export type GitOperation = z.infer<typeof GitOperation>;

export const ConflictKind = z.enum([
  'bothModified',
  'bothAdded',
  'bothDeleted',
  'addedByUs',
  'addedByThem',
  'deletedByUs',
  'deletedByThem',
]);
export type ConflictKind = z.infer<typeof ConflictKind>;

export const GitConflict = z.object({
  path: RelativePath,
  kind: ConflictKind,
  deleted: z.boolean(),
});
export type GitConflict = z.infer<typeof GitConflict>;

export const ConflictResolution = z.enum(['markResolved', 'keepFile', 'keepDeletion', 'acceptYours', 'acceptTheirs']);
export type ConflictResolution = z.infer<typeof ConflictResolution>;

export const conflictResolutions = (conflict: Pick<GitConflict, 'kind' | 'deleted'>): ConflictResolution[] => {
  if (conflict.deleted) {
    return ['keepDeletion'];
  }
  if (conflict.kind === 'deletedByUs' || conflict.kind === 'deletedByThem') {
    return ['keepFile', 'keepDeletion'];
  }
  return conflict.kind === 'bothModified' || conflict.kind === 'bothAdded'
    ? ['markResolved', 'acceptYours', 'acceptTheirs']
    : ['markResolved'];
};

export const GitUpstream = z.object({
  name: z.string().min(1),
  revision: z.string().min(1),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  olderCopies: z.boolean(),
});
export type GitUpstream = z.infer<typeof GitUpstream>;

export const GitSubmodule = z.object({
  path: RelativePath,
  changes: z.array(GitChange),
});
export type GitSubmodule = z.infer<typeof GitSubmodule>;

export const GitStatus = z.object({
  branch: z.string().min(1).nullable(),
  head: z.string().min(1).nullable(),
  changes: z.array(GitChange),
  staged: z.array(GitChange),
  conflicts: z.array(GitConflict),
  submodules: z.array(GitSubmodule),
  operation: GitOperation.nullable(),
  upstream: GitUpstream.nullable(),
  remoteElsewhere: z.boolean(),
});
export type GitStatus = z.infer<typeof GitStatus>;

export const GitSection = z.enum(['changes', 'staged']);
export type GitSection = z.infer<typeof GitSection>;

export const DiffSide = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({ kind: z.literal('missing') }),
  z.object({ kind: z.literal('binary') }),
  z.object({ kind: z.literal('tooLarge') }),
]);
export type DiffSide = z.infer<typeof DiffSide>;

export const MAX_DIFF_SIDE_BYTES = 2 * 1024 * 1024;

export const CommitHash = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export type CommitHash = z.infer<typeof CommitHash>;

export const MAX_SUBMODULE_COMMITS = 50;

export const SubmoduleCommit = z.object({
  hash: CommitHash,
  subject: z.string(),
});
export type SubmoduleCommit = z.infer<typeof SubmoduleCommit>;

export const SubmoduleCommits = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('listed'),
    added: z.array(SubmoduleCommit),
    removed: z.array(SubmoduleCommit),
    more: z.boolean(),
  }),
  z.object({ kind: z.literal('unavailable') }),
]);
export type SubmoduleCommits = z.infer<typeof SubmoduleCommits>;

export const SubmoduleMove = z.object({
  from: CommitHash.nullable(),
  to: CommitHash.nullable(),
  commits: SubmoduleCommits.nullable(),
});
export type SubmoduleMove = z.infer<typeof SubmoduleMove>;

export const FileDiff = z.object({
  path: RelativePath,
  originalPath: RelativePath.nullable(),
  kind: GitChangeKind,
  original: DiffSide,
  modified: DiffSide,
  submodule: SubmoduleMove.nullable(),
});
export type FileDiff = z.infer<typeof FileDiff>;

export const DiffTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), path: RelativePath, section: GitSection }),
  z.object({ kind: z.literal('section'), section: GitSection }),
  z.object({ kind: z.literal('commitFile'), commit: CommitHash, path: RelativePath, change: GitChangeKind }),
  z.object({ kind: z.literal('commit'), commit: CommitHash, subject: z.string() }),
  z.object({
    kind: z.literal('branchFile'),
    baseRef: z.string().min(1),
    mergeBase: CommitHash,
    head: CommitHash,
    path: RelativePath,
    change: GitChangeKind,
  }),
  z.object({ kind: z.literal('branch'), baseRef: z.string().min(1), mergeBase: CommitHash, head: CommitHash }),
  z.object({ kind: z.literal('submoduleFile'), submodule: RelativePath, path: RelativePath }),
  z.object({ kind: z.literal('submodule'), submodule: RelativePath }),
]);
export type DiffTarget = z.infer<typeof DiffTarget>;

export const GIT_CHANGE_LETTERS: Record<GitChangeKind, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typeChanged: 'T',
  untracked: 'U',
  conflicted: '!',
};

export const GitRefKind = z.enum(['branch', 'remote', 'tag']);
export type GitRefKind = z.infer<typeof GitRefKind>;

export const MAX_REF_NAME_LENGTH = 1024;

export const RefName = z
  .string()
  .max(MAX_REF_NAME_LENGTH)
  .regex(/^refs\/(?:heads|remotes|tags)\/[^\s~^:?*[\\]+$/);
export type RefName = z.infer<typeof RefName>;

export const GitRef = z.object({
  id: RefName,
  name: z.string().min(1),
  kind: GitRefKind,
  revision: CommitHash,
});
export type GitRef = z.infer<typeof GitRef>;

export const GitCommit = z.object({
  hash: CommitHash,
  parents: z.array(CommitHash),
  subject: z.string(),
  message: z.string(),
  authorName: z.string(),
  authorEmail: z.string(),
  authoredAt: z.number().int(),
  refs: z.array(GitRef),
});
export type GitCommit = z.infer<typeof GitCommit>;

export const MAX_HISTORY_REFS = 1000;

export const GitHistoryScope = z.union([
  z.literal('all'),
  z.literal('head'),
  z.array(RefName).min(1).max(MAX_HISTORY_REFS),
]);
export type GitHistoryScope = z.infer<typeof GitHistoryScope>;

export const GitHead = z.object({
  revision: CommitHash,
  branch: z.string().min(1).nullable(),
});
export type GitHead = z.infer<typeof GitHead>;

export const GitHistory = z.object({
  commits: z.array(GitCommit),
  hasMore: z.boolean(),
  head: GitHead.nullable(),
  upstream: GitRef.nullable(),
});
export type GitHistory = z.infer<typeof GitHistory>;

export const DEFAULT_HISTORY_PAGE = 50;
export const MAX_HISTORY_PAGE = 200;

export const CommitApplyAction = z.enum(['cherryPick', 'revert']);
export type CommitApplyAction = z.infer<typeof CommitApplyAction>;

export const CommitApplyOutcome = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('landed'),
    commit: CommitHash,
    branch: z.string().nullable(),
    warning: z.string().nullable(),
  }),
  z.object({ kind: z.literal('empty') }),
  z.object({ kind: z.literal('conflicted') }),
]);
export type CommitApplyOutcome = z.infer<typeof CommitApplyOutcome>;

export const SequencerOperation = z.enum(['merge', 'rebase', 'cherryPick', 'revert']);
export type SequencerOperation = z.infer<typeof SequencerOperation>;

export const SequencerAction = z.enum(['continue', 'abort']);
export type SequencerAction = z.infer<typeof SequencerAction>;

export const SequencerOutcome = z.enum(['done', 'empty', 'changed']);
export type SequencerOutcome = z.infer<typeof SequencerOutcome>;

const FORBIDDEN_BRANCH_CHARACTER = /[\s~^:?*[\\]/;

export const isValidBranchName = (name: string): boolean =>
  name.length > 0 &&
  name !== '@' &&
  !name.startsWith('-') &&
  !name.startsWith('/') &&
  !name.endsWith('/') &&
  !name.endsWith('.') &&
  !FORBIDDEN_BRANCH_CHARACTER.test(name) &&
  !Array.from(name).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  }) &&
  !name.includes('..') &&
  !name.includes('@{') &&
  !name.split('/').some((part) => part === '' || part.startsWith('.') || part.endsWith('.lock'));

export const RebaseStop = z.object({
  head: z.string().min(1).nullable(),
  step: z.string().min(1).nullable(),
  incarnation: z.string().min(1).nullable(),
});
export type RebaseStop = z.infer<typeof RebaseStop>;

export const RebaseInspection = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('notRebasing') }),
  z.object({ outcome: z.literal('failed'), message: z.string() }),
  z.object({
    outcome: z.literal('inspected'),
    stop: RebaseStop,
    branch: z.string().min(1).nullable(),
    index: z.string().min(1),
    staged: z.boolean(),
  }),
]);
export type RebaseInspection = z.infer<typeof RebaseInspection>;

export const RebaseContinueOutcome = z.enum([
  'completed',
  'completedAutostashConflict',
  'conflicted',
  'empty',
  'stopped',
  'stale',
  'notRebasing',
  'failed',
]);
export type RebaseContinueOutcome = z.infer<typeof RebaseContinueOutcome>;

export const RebaseContinueResult = z.object({
  outcome: RebaseContinueOutcome,
  message: z.string().nullable(),
  stop: RebaseStop.nullable(),
  branch: z.string().min(1).nullable(),
  index: z.string().min(1).nullable(),
});
export type RebaseContinueResult = z.infer<typeof RebaseContinueResult>;

export const MergeSides = z.object({
  kind: ConflictKind,
  base: DiffSide,
  ours: DiffSide,
  theirs: DiffSide,
  oursLabel: z.string().min(1),
  theirsLabel: z.string().min(1),
});
export type MergeSides = z.infer<typeof MergeSides>;

export const RemoteAction = z.enum(['push', 'forcePush', 'publish', 'pull', 'fastForward', 'fetch', 'sync']);
export type RemoteAction = z.infer<typeof RemoteAction>;

export const RemoteFailureReason = z.enum([
  'rejected',
  'staleLease',
  'authentication',
  'network',
  'noUpstream',
  'divergent',
  'localChanges',
  'untrackedFiles',
  'conflicts',
  'unmerged',
  'other',
]);
export type RemoteFailureReason = z.infer<typeof RemoteFailureReason>;

export const RemoteOutcome = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('done') }),
  z.object({
    kind: z.literal('failed'),
    reason: RemoteFailureReason,
    detail: z.string().nullable(),
    pushStage: z.boolean(),
  }),
]);
export type RemoteOutcome = z.infer<typeof RemoteOutcome>;

export const LocalBranch = z.object({
  name: z.string().min(1),
  committedAt: z.number().int(),
  checkedOutIn: z.string().min(1).nullable(),
});
export type LocalBranch = z.infer<typeof LocalBranch>;

export const RemoteBranch = z.object({
  id: RefName,
  name: z.string().min(1),
  localName: z.string().min(1),
});
export type RemoteBranch = z.infer<typeof RemoteBranch>;

export const MAX_REMOTE_BRANCH_RESULTS = 100;

export const BranchTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), name: z.string().min(1) }),
  z.object({ kind: z.literal('remote'), ref: RefName }),
  z.object({ kind: z.literal('new'), name: z.string().min(1) }),
]);
export type BranchTarget = z.infer<typeof BranchTarget>;

export const SwitchOutcome = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('switched'), branch: z.string().min(1), warning: z.string().nullable() }),
  z.object({ kind: z.literal('localExists'), branch: z.string().min(1) }),
]);
export type SwitchOutcome = z.infer<typeof SwitchOutcome>;

export const BaseRefName = z.string().trim().min(1).max(MAX_REF_NAME_LENGTH);

export const DefaultBaseRef = z.object({
  ref: z.string().min(1).nullable(),
  remoteCount: z.number().int().nonnegative(),
  autoStash: z.boolean(),
});
export type DefaultBaseRef = z.infer<typeof DefaultBaseRef>;

export const BranchCompare = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ready'),
    baseRef: z.string().min(1),
    base: CommitHash,
    head: CommitHash,
    mergeBase: CommitHash,
    ahead: z.number().int().nonnegative(),
    behind: z.number().int().nonnegative(),
    changes: z.array(GitChange),
  }),
  z.object({
    status: z.enum(['unbornHead', 'invalidBase', 'noMergeBase', 'error']),
    baseRef: z.string().min(1),
    message: z.string(),
  }),
]);
export type BranchCompare = z.infer<typeof BranchCompare>;

export const LineCount = z.object({
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type LineCount = z.infer<typeof LineCount>;

export const LineTotals = z.object({
  total: LineCount,
  tests: LineCount,
  generated: LineCount,
});
export type LineTotals = z.infer<typeof LineTotals>;

export const RebaseOntoBaseOutcome = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('done'),
    autostashConflict: z.boolean(),
    integratedUpstream: z.string().min(1).nullable(),
  }),
  z.object({
    kind: z.literal('failed'),
    reason: z.enum(['notRemote', 'localChanges', 'untrackedFiles', 'conflicts', 'unmerged', 'other']),
    detail: z.string().nullable(),
  }),
]);
export type RebaseOntoBaseOutcome = z.infer<typeof RebaseOntoBaseOutcome>;

export const MAX_BASE_REF_RESULTS = 25;
export const MAX_BRANCH_COMMITS = 200;

export const BranchCommits = z.object({
  mode: z.enum(['branch', 'recent']),
  commits: z.array(GitCommit),
  hasMore: z.boolean(),
});
export type BranchCommits = z.infer<typeof BranchCommits>;
