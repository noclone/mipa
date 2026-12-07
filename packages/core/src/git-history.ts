import type { CommitHash, GitChange, GitChangeKind, GitCommit, GitRef, GitRefKind, RelativePath } from '@mipa/protocol';

export const HISTORY_FORMAT = '%H%n%aN%n%aE%n%at%n%P%n%D%n%B';

export const REF_FORMAT = '%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)%00%(refname)';

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const HEADER_LINES = 6;

const REF_ORDER: Record<GitRefKind, number> = { branch: 1, remote: 2, tag: 3 };

export const isCommitHash = (value: string): value is CommitHash => HASH.test(value);

export const shortHash = (hash: string): string => hash.slice(0, 7);

export const refOf = (id: string, revision: CommitHash): GitRef | null => {
  if (id.startsWith('refs/heads/')) {
    return { id, name: id.slice('refs/heads/'.length), kind: 'branch', revision };
  }
  if (id.startsWith('refs/remotes/')) {
    return { id, name: id.slice('refs/remotes/'.length), kind: 'remote', revision };
  }
  if (id.startsWith('refs/tags/')) {
    return { id, name: id.slice('refs/tags/'.length), kind: 'tag', revision };
  }
  return null;
};

const compareRefs = (left: GitRef, right: GitRef): number =>
  REF_ORDER[left.kind] - REF_ORDER[right.kind] || left.name.localeCompare(right.name);

const isRemoteHead = (decoration: string): boolean => /^refs\/remotes\/[^/]+\/HEAD$/.test(decoration);

export const parseDecorations = (decorations: string, revision: CommitHash): GitRef[] => {
  const refs: GitRef[] = [];
  for (const raw of decorations.split(', ')) {
    const decoration = raw.trim();
    if (decoration === '' || decoration === 'HEAD' || isRemoteHead(decoration)) {
      continue;
    }
    const id = decoration.startsWith('HEAD -> ')
      ? decoration.slice('HEAD -> '.length)
      : decoration.startsWith('tag: ')
        ? decoration.slice('tag: '.length)
        : decoration;
    const ref = refOf(id, revision);
    if (ref !== null) {
      refs.push(ref);
    }
  }
  return refs.sort(compareRefs);
};

const subjectOf = (message: string): string => message.split(/\r?\n/, 1)[0]?.trim() || '(no commit message)';

export const parseHistory = (output: string): GitCommit[] => {
  const commits: GitCommit[] = [];
  for (const record of output.split('\0')) {
    const text = record.replace(/^\n+/, '');
    if (text.trim() === '') {
      continue;
    }
    const lines: string[] = [];
    let position = 0;
    for (let index = 0; index < HEADER_LINES; index += 1) {
      const end = text.indexOf('\n', position);
      if (end === -1) {
        lines.push(text.slice(position));
        position = text.length;
        break;
      }
      lines.push(text.slice(position, end));
      position = end + 1;
    }
    const [hash = '', authorName = '', authorEmail = '', authoredAt = '', parents = '', decorations = ''] = lines;
    if (!isCommitHash(hash)) {
      continue;
    }
    const message = text.slice(position).replace(/\n$/, '');
    const seconds = Number.parseInt(authoredAt, 10);
    commits.push({
      hash,
      parents: parents.trim() === '' ? [] : parents.trim().split(' ').filter(isCommitHash),
      subject: subjectOf(message),
      message,
      authorName,
      authorEmail,
      authoredAt: Number.isFinite(seconds) ? seconds * 1000 : 0,
      refs: parseDecorations(decorations, hash),
    });
  }
  return commits;
};

export interface RefRecord {
  readonly refName: string;
  readonly objectName: string;
  readonly objectType: string;
  readonly peeledName: string;
  readonly peeledType: string;
}

export const parseRefRecords = (output: string, query: string): RefRecord[] => {
  const needle = query.trim().toLowerCase();
  const records: RefRecord[] = [];
  for (const line of output.split('\n')) {
    if (line === '') {
      continue;
    }
    const [objectName = '', objectType = '', peeledName = '', peeledType = '', symref = '', refName = ''] =
      line.split('\0');
    if (symref !== '' || refName === '' || (needle !== '' && !refName.toLowerCase().includes(needle))) {
      continue;
    }
    records.push({ refName, objectName, objectType, peeledName, peeledType });
  }
  return records;
};

export const directRevision = (record: RefRecord): CommitHash | null => {
  if (record.objectType === 'commit' && isCommitHash(record.objectName)) {
    return record.objectName;
  }
  if (record.peeledType === 'commit' && isCommitHash(record.peeledName)) {
    return record.peeledName;
  }
  return null;
};

export const needsPeeling = (record: RefRecord): boolean =>
  directRevision(record) === null && record.objectType === 'tag';

const KIND_BY_LETTER: Record<string, GitChangeKind> = {
  M: 'modified',
  T: 'typeChanged',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
};

export const parseNameStatus = (output: string): GitChange[] => {
  const records = output.split('\0');
  const changes: GitChange[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const status = records[index] ?? '';
    if (status === '') {
      continue;
    }
    const kind = KIND_BY_LETTER[status[0] ?? ''];
    if (kind === 'renamed' || kind === 'copied') {
      const originalPath: RelativePath | undefined = records[index + 1];
      const path: RelativePath | undefined = records[index + 2];
      index += 2;
      if (originalPath !== undefined && path !== undefined) {
        changes.push({ path, originalPath, kind, additions: null, deletions: null });
      }
      continue;
    }
    const path: RelativePath | undefined = records[index + 1];
    index += 1;
    if (kind !== undefined && path !== undefined && path !== '') {
      changes.push({ path, originalPath: null, kind, additions: null, deletions: null });
    }
  }
  return changes;
};
