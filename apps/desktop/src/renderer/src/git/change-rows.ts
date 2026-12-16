import {
  type DiffTarget,
  GIT_CHANGE_LETTERS,
  type GitChange,
  type GitChangeKind,
  type GitStatus,
  type RelativePath,
} from '@mipa/protocol';
import { shortHash } from './graph-actions';

export type ChangeRow =
  | {
      readonly kind: 'file';
      readonly key: string;
      readonly change: GitChange;
      readonly name: string;
      readonly directory: string;
      readonly depth: number;
    }
  | {
      readonly kind: 'folder';
      readonly key: string;
      readonly path: RelativePath;
      readonly name: string;
      readonly count: number;
      readonly expanded: boolean;
      readonly depth: number;
    };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const compareText = (left: string, right: string): number => collator.compare(left, right) || left.localeCompare(right);

const baseName = (path: RelativePath): string => path.slice(path.lastIndexOf('/') + 1);

const directoryOf = (path: RelativePath): string => {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
};

export const sortChanges = <T extends { readonly path: string }>(changes: readonly T[]): T[] =>
  [...changes].sort((left, right) => compareText(left.path, right.path));

export type ChangeRank = (change: GitChange) => number;

const NO_RANK: ChangeRank = () => 0;

const orderChanges = (changes: readonly GitChange[], rank: ChangeRank): GitChange[] =>
  [...changes].sort((left, right) => rank(left) - rank(right) || compareText(left.path, right.path));

export const listRows = (changes: readonly GitChange[], rank: ChangeRank = NO_RANK, root = ''): ChangeRow[] =>
  orderChanges(changes, rank).map((change) => ({
    kind: 'file',
    key: change.path,
    change,
    name: baseName(change.path),
    directory: directoryOf(change.path.slice(root.length)),
    depth: 0,
  }));

interface Folder {
  readonly folders: Map<string, Folder>;
  readonly files: GitChange[];
}

const emptyFolder = (): Folder => ({ folders: new Map(), files: [] });

const countFiles = (folder: Folder): number =>
  folder.files.length + [...folder.folders.values()].reduce((total, child) => total + countFiles(child), 0);

export const treeRows = (
  changes: readonly GitChange[],
  collapsed: ReadonlySet<RelativePath>,
  rank: ChangeRank = NO_RANK,
  root = '',
): ChangeRow[] => {
  const top = emptyFolder();
  for (const change of changes) {
    const segments = change.path.slice(root.length).split('/');
    let folder = top;
    for (const segment of segments.slice(0, -1)) {
      let child = folder.folders.get(segment);
      if (child === undefined) {
        child = emptyFolder();
        folder.folders.set(segment, child);
      }
      folder = child;
    }
    folder.files.push(change);
  }
  const rows: ChangeRow[] = [];
  const walk = (folder: Folder, prefix: string, depth: number): void => {
    for (const name of [...folder.folders.keys()].sort(compareText)) {
      const child = folder.folders.get(name) ?? emptyFolder();
      const path = `${prefix}${name}`;
      const expanded = !collapsed.has(path);
      rows.push({ kind: 'folder', key: `${path}/`, path, name, count: countFiles(child), expanded, depth });
      if (expanded) {
        walk(child, `${path}/`, depth + 1);
      }
    }
    for (const change of orderChanges(folder.files, rank)) {
      rows.push({
        kind: 'file',
        key: change.path,
        change,
        name: baseName(change.path),
        directory: directoryOf(change.path.slice(root.length)),
        depth,
      });
    }
  };
  walk(top, root, 0);
  return rows;
};

const PRIORITY: readonly GitChangeKind[] = [
  'conflicted',
  'modified',
  'typeChanged',
  'renamed',
  'copied',
  'deleted',
  'added',
  'untracked',
];

const stronger = (left: GitChangeKind, right: GitChangeKind): GitChangeKind =>
  PRIORITY.indexOf(left) <= PRIORITY.indexOf(right) ? left : right;

export const explorerDecorations = (status: GitStatus | null): ReadonlyMap<RelativePath, GitChangeKind> => {
  const decorations = new Map<RelativePath, GitChangeKind>();
  if (status === null) {
    return decorations;
  }
  const mark = (path: RelativePath, kind: GitChangeKind): void => {
    const previous = decorations.get(path);
    decorations.set(path, previous === undefined ? kind : stronger(previous, kind));
  };
  for (const change of [...status.changes, ...status.staged]) {
    mark(change.path, change.kind);
    const segments = change.path.split('/');
    for (let length = 1; length < segments.length; length += 1) {
      mark(segments.slice(0, length).join('/'), change.kind);
    }
  }
  return decorations;
};

export interface LineTotals {
  readonly additions: number;
  readonly deletions: number;
}

export const lineTotals = (changes: readonly GitChange[]): LineTotals =>
  changes.reduce(
    (totals, change) => ({
      additions: totals.additions + (change.additions ?? 0),
      deletions: totals.deletions + (change.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  );

export const changeLetter = (kind: GitChangeKind): string => GIT_CHANGE_LETTERS[kind];

export const diffTitle = (target: DiffTarget): string => {
  switch (target.kind) {
    case 'section':
      return target.section === 'staged' ? 'Staged Changes' : 'Changes';
    case 'file':
      return `${baseName(target.path)} (${target.section === 'staged' ? 'staged diff' : 'diff'})`;
    case 'commit':
      return `Commit ${shortHash(target.commit)}: ${target.subject}`;
    case 'commitFile':
      return `${baseName(target.path)} (commit diff)`;
    case 'branchFile':
      return `${baseName(target.path)} (branch diff)`;
    case 'branch':
      return `Branch Changes (${target.baseRef})`;
    case 'submoduleFile':
      return `${baseName(target.path)} (diff)`;
    case 'submodule':
      return `Changes (${target.submodule})`;
  }
};

export const changeOf = (status: GitStatus | null, target: DiffTarget): GitChange | null => {
  if (status === null) {
    return null;
  }
  if (target.kind === 'submoduleFile') {
    const submodule = status.submodules.find((entry) => entry.path === target.submodule);
    return submodule?.changes.find((change) => change.path === target.path) ?? null;
  }
  if (target.kind !== 'file') {
    return null;
  }
  const listed = target.section === 'staged' ? status.staged : status.changes;
  return listed.find((change) => change.path === target.path) ?? null;
};

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(['md', 'mdx', 'markdown', 'txt', 'rst', 'adoc', 'log', 'csv']);

export const fileIcon = (path: RelativePath): 'fileText' | 'fileCode' => {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  const extension = dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
  return extension === '' || TEXT_EXTENSIONS.has(extension) ? 'fileText' : 'fileCode';
};
