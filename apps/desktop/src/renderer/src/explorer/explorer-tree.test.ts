import type { FileEntry, RelativePath } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { ancestorsOf, entryKind, searchRows, type TreeRow, treeKeyAction, treeRows } from './explorer-tree';

const directory = (name: string, ignored = false): FileEntry => ({ name, kind: 'directory', ignored });
const file = (name: string, ignored = false): FileEntry => ({ name, kind: 'file', ignored });

const listings = new Map<RelativePath, FileEntry[]>([
  ['', [directory('apps'), directory('node_modules', true), file('package.json')]],
  ['apps', [directory('desktop'), file('README.md')]],
  ['apps/desktop', [file('main.ts')]],
]);

const outline = (rows: readonly TreeRow[]): string[] =>
  rows.map(
    (row) => `${'  '.repeat(row.depth)}${row.kind === 'directory' ? (row.expanded ? 'v ' : '> ') : ''}${row.name}`,
  );

describe('treeRows', () => {
  it('shows the children of expanded directories that are loaded', () => {
    expect(outline(treeRows(listings, new Set(['apps'])))).toEqual([
      'v apps',
      '  > desktop',
      '  README.md',
      '> node_modules',
      'package.json',
    ]);
    expect(outline(treeRows(listings, new Set(['apps', 'apps/desktop', 'node_modules'])))).toEqual([
      'v apps',
      '  v desktop',
      '    main.ts',
      '  README.md',
      'v node_modules',
      'package.json',
    ]);
  });

  it('keeps the ignored flag and builds paths from the root', () => {
    const rows = treeRows(listings, new Set(['apps', 'apps/desktop']));
    expect(rows.find((row) => row.name === 'main.ts')?.path).toBe('apps/desktop/main.ts');
    expect(rows.find((row) => row.name === 'node_modules')?.ignored).toBe(true);
  });

  it('is empty before the root is loaded', () => {
    expect(treeRows(new Map(), new Set())).toEqual([]);
  });
});

describe('searchRows', () => {
  const files = (...paths: string[]) => paths.map((path) => ({ path, kind: 'file' as const }));

  it('groups matching files under their expanded folders, folders first', () => {
    expect(outline(searchRows(files('src/b.ts', 'README.md', 'src/a/z.ts', 'docs/main.md', 'src/a.ts')))).toEqual([
      'v docs',
      '  main.md',
      'v src',
      '  v a',
      '    z.ts',
      '  a.ts',
      '  b.ts',
      'README.md',
    ]);
  });

  it('shows a matching folder closed when nothing inside it matches', () => {
    expect(
      outline(
        searchRows([
          { path: 'src/tests', kind: 'directory' },
          { path: 'tests', kind: 'directory' },
          { path: 'tests/tests.ts', kind: 'file' },
        ]),
      ),
    ).toEqual(['v src', '  > tests', 'v tests', '  tests.ts']);
  });
});

describe('ancestorsOf', () => {
  it('lists the folders above a path, outermost first', () => {
    expect(ancestorsOf('a/b/c.ts')).toEqual(['a', 'a/b']);
    expect(ancestorsOf('c.ts')).toEqual([]);
  });
});

describe('treeKeyAction', () => {
  const rows = treeRows(listings, new Set(['apps']));

  it('moves the selection up, down and to the ends, starting at the top', () => {
    expect(treeKeyAction(rows, null, 'ArrowDown')).toEqual({ kind: 'select', path: 'apps' });
    expect(treeKeyAction(rows, null, 'End')).toEqual({ kind: 'select', path: 'package.json' });
    expect(treeKeyAction(rows, 'apps', 'ArrowDown')).toEqual({ kind: 'select', path: 'apps/desktop' });
    expect(treeKeyAction(rows, 'apps', 'ArrowUp')).toEqual({ kind: 'select', path: 'apps' });
    expect(treeKeyAction(rows, 'package.json', 'ArrowDown')).toEqual({ kind: 'select', path: 'package.json' });
    expect(treeKeyAction(rows, 'package.json', 'Home')).toEqual({ kind: 'select', path: 'apps' });
  });

  it('expands, enters, collapses and climbs with the side arrows', () => {
    expect(treeKeyAction(rows, 'apps/desktop', 'ArrowRight')).toEqual({ kind: 'expand', path: 'apps/desktop' });
    expect(treeKeyAction(rows, 'apps', 'ArrowRight')).toEqual({ kind: 'select', path: 'apps/desktop' });
    expect(treeKeyAction(rows, 'apps', 'ArrowLeft')).toEqual({ kind: 'collapse', path: 'apps' });
    expect(treeKeyAction(rows, 'apps/README.md', 'ArrowLeft')).toEqual({ kind: 'select', path: 'apps' });
    expect(treeKeyAction(rows, 'package.json', 'ArrowLeft')).toBeNull();
    expect(treeKeyAction(rows, 'package.json', 'ArrowRight')).toBeNull();
  });

  it('opens a file and toggles a folder on Enter', () => {
    expect(treeKeyAction(rows, 'package.json', 'Enter')).toEqual({ kind: 'open', path: 'package.json' });
    expect(treeKeyAction(rows, 'apps', 'Enter')).toEqual({ kind: 'collapse', path: 'apps' });
    expect(treeKeyAction(rows, 'node_modules', 'Enter')).toEqual({ kind: 'expand', path: 'node_modules' });
  });

  it('does nothing in an empty tree', () => {
    expect(treeKeyAction([], null, 'ArrowDown')).toBeNull();
  });
});

describe('entryKind', () => {
  it('tells a file from a folder through the listings or the search matches', () => {
    expect(entryKind(listings, null, 'apps/desktop')).toBe('directory');
    expect(entryKind(listings, null, 'apps/README.md')).toBe('file');
    expect(entryKind(listings, null, 'package.json')).toBe('file');
    expect(entryKind(listings, null, 'apps/missing.ts')).toBeNull();
    expect(entryKind(new Map(), [{ path: 'src/main.ts', kind: 'file' }], 'src/main.ts')).toBe('file');
  });
});
