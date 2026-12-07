import { describe, expect, it } from 'vitest';
import {
  directRevision,
  needsPeeling,
  parseDecorations,
  parseHistory,
  parseNameStatus,
  parseRefRecords,
  refOf,
} from './git-history';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

const record = (fields: string[], body: string): string => `${fields.join('\n')}\n${body}`;

describe('parseHistory', () => {
  it('reads each commit with its parents, author, date, refs and message', () => {
    const output = [
      record(
        [A, 'alice', 'alice@example.com', '1794128400', `${B} ${C}`, 'HEAD -> refs/heads/main, tag: refs/tags/v1.0'],
        "Merge branch 'x'\n\nDetails here\n",
      ),
      `\n${record([B, 'bob', 'bob@example.com', '1794042000', '', ''], 'Initial commit\n')}`,
      '',
    ].join('\0');
    expect(parseHistory(output)).toEqual([
      {
        hash: A,
        parents: [B, C],
        subject: "Merge branch 'x'",
        message: "Merge branch 'x'\n\nDetails here",
        authorName: 'alice',
        authorEmail: 'alice@example.com',
        authoredAt: 1794128400000,
        refs: [
          { id: 'refs/heads/main', name: 'main', kind: 'branch', revision: A },
          { id: 'refs/tags/v1.0', name: 'v1.0', kind: 'tag', revision: A },
        ],
      },
      {
        hash: B,
        parents: [],
        subject: 'Initial commit',
        message: 'Initial commit',
        authorName: 'bob',
        authorEmail: 'bob@example.com',
        authoredAt: 1794042000000,
        refs: [],
      },
    ]);
  });

  it('names a commit without a message and skips records that are not commits', () => {
    const output = [record([A, 'a', 'a@x', '1', '', ''], ''), 'garbage\nlines'].join('\0');
    const [commit, ...rest] = parseHistory(output);
    expect(commit?.subject).toBe('(no commit message)');
    expect(rest).toEqual([]);
  });
});

describe('parseDecorations', () => {
  it('keeps branches, remote branches and tags, sorted by kind then name, and drops HEAD markers', () => {
    expect(
      parseDecorations(
        'HEAD, refs/remotes/origin/HEAD, tag: refs/tags/v2, refs/remotes/origin/main, refs/heads/zeta, refs/heads/alpha',
        A,
      ).map((ref) => `${ref.kind}:${ref.name}`),
    ).toEqual(['branch:alpha', 'branch:zeta', 'remote:origin/main', 'tag:v2']);
  });
});

describe('refOf', () => {
  it('ignores refs outside branches, remotes and tags', () => {
    expect(refOf('refs/stash', A)).toBeNull();
  });
});

describe('parseRefRecords', () => {
  const line = (fields: string[]): string => fields.join('\0');
  const output = [
    line([A, 'commit', '', '', '', 'refs/heads/main']),
    line([B, 'tag', C, 'commit', '', 'refs/tags/v1.0']),
    line([B, 'tag', B, 'tag', '', 'refs/tags/nested']),
    line([A, 'commit', '', '', 'refs/remotes/origin/main', 'refs/remotes/origin/HEAD']),
    '',
  ].join('\n');

  it('skips symbolic refs and resolves direct and annotated tag revisions', () => {
    const records = parseRefRecords(output, '');
    expect(records.map((entry) => entry.refName)).toEqual(['refs/heads/main', 'refs/tags/v1.0', 'refs/tags/nested']);
    expect(records.map(directRevision)).toEqual([A, C, null]);
    expect(records.map(needsPeeling)).toEqual([false, false, true]);
  });

  it('filters on the full ref name, ignoring case', () => {
    expect(parseRefRecords(output, 'TAGS/v').map((entry) => entry.refName)).toEqual(['refs/tags/v1.0']);
  });
});

describe('parseNameStatus', () => {
  it('reads modified, added, deleted and renamed files', () => {
    const output = ['M', 'src/a.ts', 'A', 'b.ts', 'D', 'c.ts', 'R087', 'old.ts', 'new.ts', ''].join('\0');
    expect(parseNameStatus(output).map((entry) => [entry.kind, entry.originalPath, entry.path])).toEqual([
      ['modified', null, 'src/a.ts'],
      ['added', null, 'b.ts'],
      ['deleted', null, 'c.ts'],
      ['renamed', 'old.ts', 'new.ts'],
    ]);
  });
});
