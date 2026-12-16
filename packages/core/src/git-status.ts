import type {
  ConflictKind,
  GitChange,
  GitChangeKind,
  GitConflict,
  GitOperation,
  GitStatus,
  GitSubmodule,
  GitUpstream,
  RelativePath,
} from '@mipa/protocol';

export interface LineCounts {
  readonly additions: number | null;
  readonly deletions: number | null;
}

export interface ParsedStatus {
  readonly branch: string | null;
  readonly head: string | null;
  readonly hasHead: boolean;
  readonly changes: GitChange[];
  readonly staged: GitChange[];
  readonly conflicts: GitConflict[];
  readonly dirtySubmodules: RelativePath[];
}

const CONFLICT_BY_CODE: Record<string, ConflictKind> = {
  UU: 'bothModified',
  AA: 'bothAdded',
  DD: 'bothDeleted',
  AU: 'addedByUs',
  UA: 'addedByThem',
  DU: 'deletedByUs',
  UD: 'deletedByThem',
};

const MISSING_MODE = '000000';

export interface ConflictRecord {
  readonly path: string;
  readonly kind: ConflictKind;
  readonly deleted: boolean;
  readonly missing: boolean;
}

export const conflictOf = (record: string): ConflictRecord | null => {
  const { fields, rest } = fieldsAfter(record, 10);
  const kind = CONFLICT_BY_CODE[fields[1] ?? ''];
  if (kind === undefined || [fields[3], fields[4], fields[5]].includes('160000')) {
    return null;
  }
  const deleted =
    kind === 'bothDeleted' || (kind !== 'bothModified' && kind !== 'bothAdded' && fields[6] === MISSING_MODE);
  return { path: rest, kind, deleted, missing: fields[6] === MISSING_MODE };
};

const KIND_BY_LETTER: Record<string, GitChangeKind> = {
  M: 'modified',
  T: 'typeChanged',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
};

const NO_COUNTS: LineCounts = { additions: null, deletions: null };

export const projectPath = (repositoryPath: string, prefix: string): RelativePath | null => {
  if (prefix === '') {
    return repositoryPath;
  }
  return repositoryPath.startsWith(prefix) && repositoryPath.length > prefix.length
    ? repositoryPath.slice(prefix.length)
    : null;
};

const change = (path: RelativePath, kind: GitChangeKind, originalPath: RelativePath | null = null): GitChange => ({
  path,
  originalPath,
  kind,
  ...NO_COUNTS,
});

const fieldsAfter = (record: string, count: number): { fields: string[]; rest: string } => {
  const fields: string[] = [];
  let position = 0;
  for (let index = 0; index < count; index += 1) {
    const space = record.indexOf(' ', position);
    fields.push(record.slice(position, space));
    position = space + 1;
  }
  return { fields, rest: record.slice(position) };
};

const isDirtySubmodule = (field: string): boolean =>
  field.length === 4 && field[0] === 'S' && (field[2] === 'M' || field[3] === 'U');

export const parsePorcelainStatus = (output: string, prefix: string): ParsedStatus => {
  const records = output.split('\0');
  let branch: string | null = null;
  let hasHead = true;
  let head: string | null = null;
  const changes: GitChange[] = [];
  const staged: GitChange[] = [];
  const conflicts: GitConflict[] = [];
  const dirtySubmodules: RelativePath[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? '';
    if (record.startsWith('# branch.head ')) {
      const head = record.slice('# branch.head '.length);
      branch = head === '(detached)' ? null : head;
    } else if (record.startsWith('# branch.oid ')) {
      const oid = record.slice('# branch.oid '.length);
      hasHead = oid !== '(initial)';
      head = hasHead ? oid : null;
    } else if (record.startsWith('1 ') || record.startsWith('2 ')) {
      const renamed = record.startsWith('2 ');
      const { fields, rest } = fieldsAfter(record, renamed ? 9 : 8);
      const xy = fields[1] ?? '..';
      const path = projectPath(rest, prefix);
      const originalRepositoryPath = renamed ? (records[index + 1] ?? '') : null;
      if (renamed) {
        index += 1;
      }
      if (path === null) {
        continue;
      }
      if (isDirtySubmodule(fields[2] ?? '')) {
        dirtySubmodules.push(path);
      }
      const original = originalRepositoryPath === null ? null : projectPath(originalRepositoryPath, prefix);
      const stagedKind = KIND_BY_LETTER[xy[0] ?? '.'];
      const changedKind = KIND_BY_LETTER[xy[1] ?? '.'];
      if (stagedKind !== undefined) {
        staged.push(change(path, stagedKind, stagedKind === 'renamed' || stagedKind === 'copied' ? original : null));
      }
      if (changedKind !== undefined) {
        changes.push(change(path, changedKind));
      }
    } else if (record.startsWith('u ')) {
      const { rest } = fieldsAfter(record, 10);
      const path = projectPath(rest, prefix);
      if (path !== null) {
        changes.push(change(path, 'conflicted'));
        const conflict = conflictOf(record);
        if (conflict !== null) {
          conflicts.push({ path, kind: conflict.kind, deleted: conflict.deleted });
        }
      }
    } else if (record.startsWith('? ')) {
      const path = projectPath(record.slice(2), prefix);
      if (path !== null) {
        changes.push(change(path, 'untracked'));
      }
    }
  }
  return { branch, head, hasHead, changes, staged, conflicts, dirtySubmodules };
};

const count = (value: string | undefined): number | null =>
  value === undefined || value === '-' ? null : Number.parseInt(value, 10);

export const parseNumstat = (output: string): Map<RelativePath, LineCounts> => {
  const counts = new Map<RelativePath, LineCounts>();
  const records = output.split('\0');
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? '';
    if (record === '') {
      continue;
    }
    const [additions, deletions, path] = record.split('\t');
    const lineCounts = { additions: count(additions), deletions: count(deletions) };
    if (path === '') {
      const renamedTo = records[index + 2];
      index += 2;
      if (renamedTo !== undefined) {
        counts.set(renamedTo, lineCounts);
      }
    } else if (path !== undefined) {
      counts.set(path, lineCounts);
    }
  }
  return counts;
};

export const countLines = (text: string): number => {
  if (text === '') {
    return 0;
  }
  let lines = 0;
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    lines += 1;
  }
  return text.endsWith('\n') ? lines : lines + 1;
};

export const withCounts = (changes: readonly GitChange[], counts: ReadonlyMap<RelativePath, LineCounts>): GitChange[] =>
  changes.map((entry) => ({ ...entry, ...(counts.get(entry.path) ?? NO_COUNTS) }));

export const isBinary = (bytes: Uint8Array): boolean => bytes.subarray(0, 8000).includes(0);

export const statusOf = (
  parsed: ParsedStatus,
  operation: GitOperation | null,
  upstream: GitUpstream | null,
  submodules: GitSubmodule[],
): GitStatus => ({
  branch: parsed.branch,
  head: parsed.head,
  changes: parsed.changes,
  staged: parsed.staged,
  conflicts: parsed.conflicts,
  submodules,
  operation,
  upstream,
  remoteElsewhere: false,
});
