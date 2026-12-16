import { type FileEntry, type FileKind, type FileMatch, joinRelativePath, type RelativePath } from '@mipa/protocol';

export interface TreeRow {
  readonly path: RelativePath;
  readonly name: string;
  readonly depth: number;
  readonly kind: FileKind;
  readonly ignored: boolean;
  readonly expanded: boolean;
}

export type Listings = ReadonlyMap<RelativePath, readonly FileEntry[]>;

export const ROOT: RelativePath = '';

export const ancestorsOf = (path: RelativePath): RelativePath[] => {
  const segments = path.split('/');
  return segments.slice(0, -1).map((_, position) => segments.slice(0, position + 1).join('/'));
};

export const treeRows = (listings: Listings, expanded: ReadonlySet<RelativePath>): TreeRow[] => {
  const rows: TreeRow[] = [];
  const visit = (directory: RelativePath, depth: number): void => {
    for (const entry of listings.get(directory) ?? []) {
      const path = joinRelativePath(directory, entry.name);
      const open = entry.kind === 'directory' && expanded.has(path);
      rows.push({ path, name: entry.name, depth, kind: entry.kind, ignored: entry.ignored, expanded: open });
      if (open) {
        visit(path, depth + 1);
      }
    }
  };
  visit(ROOT, 0);
  return rows;
};

interface SearchNode {
  readonly directories: Map<string, SearchNode>;
  readonly files: string[];
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const byName = (left: string, right: string): number => collator.compare(left, right) || left.localeCompare(right);

export const searchRows = (matches: readonly FileMatch[]): TreeRow[] => {
  const root: SearchNode = { directories: new Map(), files: [] };
  for (const { path, kind } of matches) {
    const segments = path.split('/');
    const name = kind === 'file' ? segments.pop() : segments.at(-1);
    if (name === undefined || name === '') {
      continue;
    }
    let node = root;
    for (const segment of segments) {
      let child = node.directories.get(segment);
      if (child === undefined) {
        child = { directories: new Map(), files: [] };
        node.directories.set(segment, child);
      }
      node = child;
    }
    if (kind === 'file') {
      node.files.push(name);
    }
  }
  const rows: TreeRow[] = [];
  const visit = (node: SearchNode, directory: RelativePath, depth: number): void => {
    for (const name of [...node.directories.keys()].sort(byName)) {
      const path = joinRelativePath(directory, name);
      const child = node.directories.get(name);
      const open = child !== undefined && (child.directories.size > 0 || child.files.length > 0);
      rows.push({ path, name, depth, kind: 'directory', ignored: false, expanded: open });
      if (child !== undefined) {
        visit(child, path, depth + 1);
      }
    }
    for (const name of [...node.files].sort(byName)) {
      rows.push({
        path: joinRelativePath(directory, name),
        name,
        depth,
        kind: 'file',
        ignored: false,
        expanded: false,
      });
    }
  };
  visit(root, ROOT, 0);
  return rows;
};

export type TreeKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End' | 'Enter';

export type TreeAction =
  | { readonly kind: 'select'; readonly path: RelativePath }
  | { readonly kind: 'expand'; readonly path: RelativePath }
  | { readonly kind: 'collapse'; readonly path: RelativePath }
  | { readonly kind: 'open'; readonly path: RelativePath };

const select = (row: TreeRow | undefined): TreeAction | null =>
  row === undefined ? null : { kind: 'select', path: row.path };

export const treeKeyAction = (
  rows: readonly TreeRow[],
  selected: RelativePath | null,
  key: TreeKey,
): TreeAction | null => {
  const position = selected === null ? -1 : rows.findIndex((row) => row.path === selected);
  const current = rows[position];
  if (current === undefined) {
    return key === 'End' ? select(rows.at(-1)) : select(rows[0]);
  }
  switch (key) {
    case 'ArrowUp':
      return select(rows[Math.max(0, position - 1)]);
    case 'ArrowDown':
      return select(rows[Math.min(rows.length - 1, position + 1)]);
    case 'Home':
      return select(rows[0]);
    case 'End':
      return select(rows.at(-1));
    case 'ArrowRight':
      if (current.kind !== 'directory') {
        return null;
      }
      if (!current.expanded) {
        return { kind: 'expand', path: current.path };
      }
      return rows[position + 1]?.depth === current.depth + 1 ? select(rows[position + 1]) : null;
    case 'ArrowLeft': {
      if (current.kind === 'directory' && current.expanded) {
        return { kind: 'collapse', path: current.path };
      }
      const parent = ancestorsOf(current.path).at(-1);
      return parent === undefined ? null : select(rows.find((row) => row.path === parent));
    }
    case 'Enter':
      return current.kind === 'directory'
        ? { kind: current.expanded ? 'collapse' : 'expand', path: current.path }
        : { kind: 'open', path: current.path };
  }
};

export const entryKind = (
  listings: Listings,
  matches: readonly FileMatch[] | null,
  path: RelativePath,
): FileKind | null => {
  const found = matches?.find((match) => match.path === path);
  if (found !== undefined) {
    return found.kind;
  }
  const slash = path.lastIndexOf('/');
  const parent = slash === -1 ? ROOT : path.slice(0, slash);
  return listings.get(parent)?.find((entry) => entry.name === path.slice(slash + 1))?.kind ?? null;
};
