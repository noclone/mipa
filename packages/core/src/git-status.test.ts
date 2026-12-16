import { describe, expect, it } from 'vitest';
import {
  conflictOf,
  countLines,
  isBinary,
  parseNumstat,
  parsePorcelainStatus,
  projectPath,
  withCounts,
} from './git-status';

const record = (...parts: string[]): string => `${parts.join('\0')}\0`;

const STATUS = record(
  '# branch.oid 9fcc0c4',
  '# branch.head main',
  '1 .M N... 100644 100644 100644 aaa bbb README.md',
  '1 D. N... 100644 000000 000000 aaa 000 src/gone.ts',
  '1 MM N... 100644 100644 100644 aaa bbb src/both.ts',
  '2 R. N... 100644 100644 100644 aaa bbb R100 src/new name.ts',
  'src/old name.ts',
  'u UU N... 100644 100644 100644 100644 a b c src/conflict.ts',
  '? docs/new.md',
);

describe('parsePorcelainStatus', () => {
  it('splits staged and unstaged changes and reads the branch', () => {
    const parsed = parsePorcelainStatus(STATUS, '');
    expect(parsed.branch).toBe('main');
    expect(parsed.hasHead).toBe(true);
    expect(parsed.head).toBe('9fcc0c4');
    expect(parsed.staged.map((entry) => [entry.kind, entry.path, entry.originalPath])).toEqual([
      ['deleted', 'src/gone.ts', null],
      ['modified', 'src/both.ts', null],
      ['renamed', 'src/new name.ts', 'src/old name.ts'],
    ]);
    expect(parsed.changes.map((entry) => [entry.kind, entry.path])).toEqual([
      ['modified', 'README.md'],
      ['modified', 'src/both.ts'],
      ['conflicted', 'src/conflict.ts'],
      ['untracked', 'docs/new.md'],
    ]);
    expect(parsed.conflicts).toEqual([{ path: 'src/conflict.ts', kind: 'bothModified', deleted: false }]);
  });

  it('names each kind of conflict and tells when the file is gone from the working tree', () => {
    const line = (code: string, worktreeMode: string): string =>
      `u ${code} N... 100644 100644 100644 ${worktreeMode} a b c e.ts`;
    expect(conflictOf(line('UD', '100644'))).toEqual({
      path: 'e.ts',
      kind: 'deletedByThem',
      deleted: false,
      missing: false,
    });
    expect(conflictOf(line('UD', '000000'))).toEqual({
      path: 'e.ts',
      kind: 'deletedByThem',
      deleted: true,
      missing: true,
    });
    expect(conflictOf(line('DU', '100644'))?.kind).toBe('deletedByUs');
    expect(conflictOf(line('AA', '000000'))).toEqual({
      path: 'e.ts',
      kind: 'bothAdded',
      deleted: false,
      missing: true,
    });
    expect(conflictOf(line('DD', '100644'))).toEqual({
      path: 'e.ts',
      kind: 'bothDeleted',
      deleted: true,
      missing: false,
    });
    expect(conflictOf(line('AU', '100644'))?.kind).toBe('addedByUs');
    expect(conflictOf(line('UA', '100644'))?.kind).toBe('addedByThem');
    expect(conflictOf('u UU N... 160000 160000 160000 160000 a b c sub')).toBeNull();
  });

  it('keeps the changes inside a project that is a folder of the repository, relative to it', () => {
    const parsed = parsePorcelainStatus(STATUS, 'src/');
    expect(parsed.changes.map((entry) => entry.path)).toEqual(['both.ts', 'conflict.ts']);
    expect(parsed.staged.map((entry) => [entry.path, entry.originalPath])).toEqual([
      ['gone.ts', null],
      ['both.ts', null],
      ['new name.ts', 'old name.ts'],
    ]);
  });

  it('reports a detached head and a repository without commits', () => {
    const parsed = parsePorcelainStatus(record('# branch.oid (initial)', '# branch.head (detached)'), '');
    expect(parsed).toEqual({
      branch: null,
      head: null,
      hasHead: false,
      changes: [],
      staged: [],
      conflicts: [],
      dirtySubmodules: [],
    });
  });
});

describe('parsePorcelainStatus submodules', () => {
  it('lists the submodules whose checkout has modified or untracked files, not those whose commit only moved', () => {
    const parsed = parsePorcelainStatus(
      record(
        '1 .M S.M. 160000 160000 160000 aaa aaa lib/dirty',
        '1 .M S..U 160000 160000 160000 aaa aaa lib/untracked',
        '1 .M SC.. 160000 160000 160000 aaa bbb lib/moved',
        '1 M. N... 100644 100644 100644 aaa bbb lib/file.ts',
        '1 .M S.M. 160000 160000 160000 aaa aaa outside/dirty',
      ),
      'lib/',
    );
    expect(parsed.dirtySubmodules).toEqual(['dirty', 'untracked']);
    expect(parsed.changes.map((entry) => entry.path)).toEqual(['dirty', 'untracked', 'moved']);
  });
});

describe('projectPath', () => {
  it('drops paths outside the project folder', () => {
    expect(projectPath('docs/a.md', 'src/')).toBeNull();
    expect(projectPath('src/a.ts', 'src/')).toBe('a.ts');
  });
});

describe('parseNumstat', () => {
  it('reads line counts, binary files and renames', () => {
    const counts = parseNumstat(record('2\t1\tsrc/main.ts', '-\t-\tlogo.png', '3\t0\t', 'old.ts', 'new.ts'));
    expect(Object.fromEntries(counts)).toEqual({
      'src/main.ts': { additions: 2, deletions: 1 },
      'logo.png': { additions: null, deletions: null },
      'new.ts': { additions: 3, deletions: 0 },
    });
  });

  it('attaches the counts to the matching changes', () => {
    const [changed, other] = withCounts(
      [
        { path: 'a.ts', originalPath: null, kind: 'modified', additions: null, deletions: null },
        { path: 'b.ts', originalPath: null, kind: 'modified', additions: null, deletions: null },
      ],
      new Map([['a.ts', { additions: 1, deletions: 2 }]]),
    );
    expect([changed?.additions, changed?.deletions, other?.additions]).toEqual([1, 2, null]);
  });
});

describe('countLines and isBinary', () => {
  it('counts lines with or without a final newline', () => {
    expect([countLines(''), countLines('a'), countLines('a\n'), countLines('a\nb')]).toEqual([0, 1, 1, 2]);
  });

  it('detects a null byte near the start', () => {
    expect(isBinary(new Uint8Array([104, 0, 105]))).toBe(true);
    expect(isBinary(new TextEncoder().encode('plain'))).toBe(false);
  });
});
