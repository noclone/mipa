import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runGit } from './git-command';
import {
  compareRange,
  defaultBaseRef,
  historyRange,
  matchesBaseQuery,
  rebaseOntoBase,
  searchBaseRefs,
  totalsSince,
} from './git-compare';

const ISOLATED_ENVIRONMENT: Record<string, string> = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

const saved = new Map<string, string | undefined>();
let directory: string;
let remote: string;
let local: string;
let other: string;

const git = async (cwd: string, ...args: string[]): Promise<string> => {
  const result = await runGit(cwd, args, { readOnly: false });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  }
  return result.stdout;
};

const commitFile = async (cwd: string, file: string, content: string, message: string): Promise<void> => {
  await writeFile(path.join(cwd, file), content);
  await git(cwd, 'add', '--', file);
  await git(cwd, 'commit', '-q', '-m', message);
};

const rev = async (cwd: string, ref: string): Promise<string> => (await git(cwd, 'rev-parse', ref)).trim();

beforeAll(() => {
  for (const [key, value] of Object.entries(ISOLATED_ENVIRONMENT)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
});

afterAll(() => {
  for (const [key, value] of saved) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-compare-'));
  remote = path.join(directory, 'remote.git');
  local = path.join(directory, 'local');
  other = path.join(directory, 'other');
  await git(directory, 'init', '-q', '--bare', '-b', 'main', remote);
  await git(directory, 'clone', '-q', remote, local);
  await git(local, 'checkout', '-q', '-b', 'main');
  await commitFile(local, 'a.txt', 'one\n', 'First');
  await git(local, 'push', '-q', '-u', 'origin', 'main');
  await git(directory, 'clone', '-q', remote, other);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('defaultBaseRef', () => {
  it("follows origin's HEAD, then origin/main, then a local main", async () => {
    expect(await defaultBaseRef(local)).toEqual({ ref: 'origin/main', remoteCount: 1, autoStash: false });
    await git(local, 'remote', 'set-head', 'origin', 'main');
    expect(await defaultBaseRef(local)).toEqual({ ref: 'origin/main', remoteCount: 1, autoStash: false });
    await git(local, 'remote', 'remove', 'origin');
    expect(await defaultBaseRef(local)).toEqual({ ref: 'main', remoteCount: 0, autoStash: false });
  });
});

describe('compareRange', () => {
  it('counts the commits of the branch and of the base since their merge base', async () => {
    await git(local, 'checkout', '-q', '-b', 'feature');
    await commitFile(local, 'b.txt', 'b\n', 'Feature one');
    await commitFile(local, 'c.txt', 'c\n', 'Feature two');
    await commitFile(other, 'd.txt', 'd\n', 'Main moved');
    await git(other, 'push', '-q');
    await git(local, 'fetch', '-q');
    const range = await compareRange(local, 'origin/main');
    expect(range).toMatchObject({ status: 'ready', ahead: 2, behind: 1 });
    expect(range.status === 'ready' && range.mergeBase).toBe(await rev(local, 'main'));
  });

  it('explains why there is nothing to compare', async () => {
    expect(await compareRange(local, 'origin/nope')).toEqual({ status: 'invalidBase' });
    await git(local, 'checkout', '-q', '--orphan', 'lonely');
    expect(await compareRange(local, 'origin/main')).toEqual({ status: 'unbornHead' });
    await commitFile(local, 'z.txt', 'z\n', 'Unrelated');
    expect(await compareRange(local, 'origin/main')).toEqual({ status: 'noMergeBase' });
  });
});

describe('totalsSince', () => {
  it('counts committed, uncommitted and untracked lines since the merge base', async () => {
    const base = await rev(local, 'HEAD');
    await commitFile(local, 'b.txt', 'b\nb\n', 'Two lines');
    await writeFile(path.join(local, 'a.txt'), 'changed\n');
    await writeFile(path.join(local, 'new.txt'), 'x\ny\nz\n');
    await writeFile(path.join(local, 'a.test.ts'), 'it\n');
    await writeFile(path.join(local, 'yarn.lock'), 'lock\nlock\n');
    expect(await totalsSince(local, base)).toEqual({
      total: { additions: 9, deletions: 1 },
      tests: { additions: 1, deletions: 0 },
      generated: { additions: 2, deletions: 0 },
    });
  });
});

describe('rebaseOntoBase', () => {
  it('fetches the base and replays the branch onto it', async () => {
    await git(local, 'checkout', '-q', '-b', 'feature');
    await commitFile(local, 'b.txt', 'b\n', 'Feature');
    await commitFile(other, 'd.txt', 'd\n', 'Main moved');
    await git(other, 'push', '-q');
    expect(await rebaseOntoBase(local, 'refs/remotes/origin/main')).toEqual({
      kind: 'done',
      autostashConflict: false,
      integratedUpstream: null,
    });
    expect(await rev(local, 'HEAD~1')).toBe(await rev(other, 'HEAD'));
    expect(await rev(local, 'origin/main')).toBe(await rev(other, 'HEAD'));
    expect((await git(local, 'for-each-ref', 'refs/mipa')).trim()).toBe('');
  });

  it('refuses a base that is not a remote branch, and reports conflicts', async () => {
    expect(await rebaseOntoBase(local, 'main')).toMatchObject({ kind: 'failed', reason: 'notRemote' });
    await git(local, 'checkout', '-q', '-b', 'feature');
    await commitFile(local, 'a.txt', 'mine\n', 'Mine');
    await commitFile(other, 'a.txt', 'theirs\n', 'Theirs');
    await git(other, 'push', '-q');
    expect(await rebaseOntoBase(local, 'origin/main')).toMatchObject({ kind: 'failed', reason: 'conflicts' });
  });

  it('is blocked by local changes', async () => {
    await git(local, 'checkout', '-q', '-b', 'feature');
    await commitFile(local, 'b.txt', 'b\n', 'Feature');
    await commitFile(other, 'd.txt', 'd\n', 'Main moved');
    await git(other, 'push', '-q');
    await writeFile(path.join(local, 'a.txt'), 'dirty\n');
    expect(await rebaseOntoBase(local, 'origin/main')).toMatchObject({ kind: 'failed', reason: 'localChanges' });
  });
});

describe('base ref search', () => {
  it('lists local and remote branches newest first, matching by name or by segments', async () => {
    await git(local, 'branch', 'topic');
    await git(local, 'remote', 'set-head', 'origin', 'main');
    expect(await searchBaseRefs(local, '', 10)).toEqual([
      'refs/heads/main',
      'refs/heads/topic',
      'refs/remotes/origin/main',
    ]);
    expect(await searchBaseRefs(local, 'ori*gin/ma', 10)).toEqual(['refs/remotes/origin/main']);
    expect(await searchBaseRefs(local, 'TOP', 10)).toEqual(['refs/heads/topic']);
    expect(await searchBaseRefs(local, '', 1)).toHaveLength(1);
  });

  it('matches queries segment by segment', () => {
    expect(matchesBaseQuery('upstream/main', 'upstream/ma')).toBe(true);
    expect(matchesBaseQuery('upstream/release/main', 'up/main')).toBe(false);
    expect(matchesBaseQuery('upstream/release/main', 'rel/ma/')).toBe(true);
    expect(matchesBaseQuery('origin/main', 'feature')).toBe(false);
  });
});

describe('historyRange', () => {
  it("lists the branch's own commits against another base, and recent commits otherwise", async () => {
    expect(await historyRange(local, 'origin/main')).toEqual({ mode: 'recent' });
    await git(local, 'checkout', '-q', '-b', 'feature');
    expect(await historyRange(local, 'origin/main')).toEqual({ mode: 'branch', base: await rev(local, 'origin/main') });
    expect(await historyRange(local, null)).toEqual({ mode: 'recent' });
    expect(await historyRange(local, 'origin/nope')).toEqual({ mode: 'recent' });
  });
});
