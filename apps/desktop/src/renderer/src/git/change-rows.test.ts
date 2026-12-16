import type { GitChange, GitChangeKind, GitStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { changeOf, diffTitle, explorerDecorations, fileIcon, lineTotals, listRows, treeRows } from './change-rows';

const change = (path: string, kind: GitChangeKind = 'modified', additions = 1, deletions = 0): GitChange => ({
  path,
  originalPath: null,
  kind,
  additions,
  deletions,
});

const CHANGES = [change('src/legacy.ts', 'deleted'), change('README.md'), change('docs/new.md', 'untracked')];

const describeRow = (row: ReturnType<typeof treeRows>[number]): string =>
  row.kind === 'folder'
    ? `${'  '.repeat(row.depth)}${row.expanded ? 'v' : '>'} ${row.name} (${row.count})`
    : `${'  '.repeat(row.depth)}${row.name}`;

describe('listRows', () => {
  it('sorts by path ignoring case and splits name and folder', () => {
    expect(listRows(CHANGES).map((row) => (row.kind === 'file' ? [row.name, row.directory] : null))).toEqual([
      ['new.md', 'docs'],
      ['README.md', ''],
      ['legacy.ts', 'src'],
    ]);
  });
});

describe('treeRows', () => {
  it('lists folders first with the number of files they hold', () => {
    const rows = treeRows([...CHANGES, change('src/deep/a.ts'), change('src/b.ts')], new Set());
    expect(rows.map(describeRow)).toEqual([
      'v docs (1)',
      '  new.md',
      'v src (3)',
      '  v deep (1)',
      '    a.ts',
      '  b.ts',
      '  legacy.ts',
      'README.md',
    ]);
  });

  it('shows the changes of a submodule from its own folder, keeping their full paths', () => {
    const rows = treeRows([change('lib/src/a.ts'), change('lib/b.ts')], new Set(['lib/src']), undefined, 'lib/');
    expect(rows.map(describeRow)).toEqual(['> src (1)', 'b.ts']);
    expect(rows.map((row) => (row.kind === 'folder' ? row.path : row.change.path))).toEqual(['lib/src', 'lib/b.ts']);
    expect(
      listRows([change('lib/src/a.ts')], undefined, 'lib/').map((row) => row.kind === 'file' && row.directory),
    ).toEqual(['src']);
  });

  it('hides what a collapsed folder holds', () => {
    expect(treeRows(CHANGES, new Set(['src'])).map(describeRow)).toEqual([
      'v docs (1)',
      '  new.md',
      '> src (1)',
      'README.md',
    ]);
  });
});

describe('explorerDecorations', () => {
  it('marks files and their folders, keeping the strongest kind', () => {
    const status: GitStatus = {
      branch: 'main',
      head: null,
      changes: CHANGES,
      staged: [change('src/main.ts'), change('src/util.ts', 'added')],
      conflicts: [],
      submodules: [],
      operation: null,
      remoteElsewhere: false,
      upstream: null,
    };
    expect(Object.fromEntries(explorerDecorations(status))).toEqual({
      'src/legacy.ts': 'deleted',
      src: 'modified',
      'README.md': 'modified',
      'docs/new.md': 'untracked',
      docs: 'untracked',
      'src/main.ts': 'modified',
      'src/util.ts': 'added',
    });
    expect(explorerDecorations(null).size).toBe(0);
  });
});

describe('lineTotals, diffTitle and changeOf', () => {
  it('adds the counts, ignoring unknown ones', () => {
    expect(lineTotals([change('a', 'modified', 2, 1), { ...change('b'), additions: null, deletions: null }])).toEqual({
      additions: 2,
      deletions: 1,
    });
  });

  it('names a diff like Orca', () => {
    expect(diffTitle({ kind: 'file', path: 'src/main.ts', section: 'staged' })).toBe('main.ts (staged diff)');
    expect(diffTitle({ kind: 'file', path: 'README.md', section: 'changes' })).toBe('README.md (diff)');
    expect(diffTitle({ kind: 'section', section: 'changes' })).toBe('Changes');
    expect(diffTitle({ kind: 'submoduleFile', submodule: 'lib', path: 'lib/src/a.ts' })).toBe('a.ts (diff)');
    expect(diffTitle({ kind: 'submodule', submodule: 'lib' })).toBe('Changes (lib)');
  });

  it('finds the change a file diff shows', () => {
    const status: GitStatus = {
      branch: null,
      head: null,
      changes: CHANGES,
      staged: [],
      conflicts: [],
      submodules: [],
      operation: null,
      remoteElsewhere: false,
      upstream: null,
    };
    expect(changeOf(status, { kind: 'file', path: 'README.md', section: 'changes' })?.kind).toBe('modified');
    expect(changeOf(status, { kind: 'file', path: 'README.md', section: 'staged' })).toBeNull();
    const withSubmodule = { ...status, submodules: [{ path: 'lib', changes: [change('lib/a.ts', 'added')] }] };
    expect(changeOf(withSubmodule, { kind: 'submoduleFile', submodule: 'lib', path: 'lib/a.ts' })?.kind).toBe('added');
    expect(changeOf(withSubmodule, { kind: 'submoduleFile', submodule: 'lib', path: 'lib/b.ts' })).toBeNull();
  });
});

describe('fileIcon', () => {
  it('shows prose files as text and the rest as code', () => {
    expect(['README.md', 'docs/NOTES.TXT', 'LICENSE', '.gitignore', 'src/main.ts'].map(fileIcon)).toEqual([
      'fileText',
      'fileText',
      'fileText',
      'fileText',
      'fileCode',
    ]);
  });
});
