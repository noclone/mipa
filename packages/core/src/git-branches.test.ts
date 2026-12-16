import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GitStatus } from '@mipa/protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listLocalBranches, type SwitchContext, searchRemoteBranches, switchBranch } from './git-branches';
import { runGit } from './git-command';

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
let local: string;

const git = async (cwd: string, ...args: string[]): Promise<string> => {
  const result = await runGit(cwd, args, { readOnly: false });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  }
  return result.stdout;
};

const commitFile = async (file: string, content: string, message: string, date: string): Promise<void> => {
  await writeFile(path.join(local, file), content);
  await git(local, 'add', '--', file);
  process.env.GIT_COMMITTER_DATE = date;
  try {
    await git(local, 'commit', '-q', '-m', message, `--date=${date}`);
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
};

const branch = async (): Promise<string> => (await git(local, 'symbolic-ref', '--short', 'HEAD')).trim();

const cleanStatus = (current: string | null): GitStatus => ({
  branch: current,
  head: null,
  changes: [],
  staged: [],
  conflicts: [],
  submodules: [],
  operation: null,
  upstream: null,
  remoteElsewhere: false,
});

const context = async (overrides: Partial<GitStatus> = {}): Promise<SwitchContext> => ({
  root: local,
  gitDirectory: path.join(local, '.git'),
  hasHead: true,
  status: { ...cleanStatus(await branch()), ...overrides },
});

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
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-branches-'));
  const remote = path.join(directory, 'remote.git');
  local = path.join(directory, 'local');
  await git(directory, 'init', '-q', '--bare', '-b', 'main', remote);
  await git(directory, 'clone', '-q', remote, local);
  await git(local, 'checkout', '-q', '-b', 'main');
  await commitFile('a.txt', 'a\n', 'First', '2026-01-01T00:00:00Z');
  await git(local, 'push', '-q', '-u', 'origin', 'main');
  await git(local, 'checkout', '-q', '-b', 'feature');
  await commitFile('b.txt', 'b\n', 'Feature', '2026-03-01T00:00:00Z');
  await git(local, 'push', '-q', 'origin', 'feature');
  await git(local, 'push', '-q', 'origin', 'feature:shared/topic');
  await git(local, 'checkout', '-q', 'main');
  await git(local, 'branch', '-q', '-D', 'feature');
  await git(local, 'checkout', '-q', '-b', 'old');
  await commitFile('o.txt', 'o\n', 'Old', '2025-06-01T00:00:00Z');
  await git(local, 'checkout', '-q', 'main');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('branch lists', () => {
  it('lists local branches with their commit time, newest first', async () => {
    const branches = await listLocalBranches(local);
    expect(branches.map((entry) => entry.name)).toEqual(['main', 'old']);
    expect(branches.map((entry) => entry.committedAt)).toEqual([
      Date.parse('2026-01-01T00:00:00Z'),
      Date.parse('2025-06-01T00:00:00Z'),
    ]);
  });

  it('searches remote branches, skipping symbolic refs and naming their local branch', async () => {
    await git(local, 'remote', 'set-head', 'origin', 'main');
    expect(await searchRemoteBranches(local, '', 10)).toEqual([
      { id: 'refs/remotes/origin/feature', name: 'origin/feature', localName: 'feature' },
      { id: 'refs/remotes/origin/main', name: 'origin/main', localName: 'main' },
      { id: 'refs/remotes/origin/shared/topic', name: 'origin/shared/topic', localName: 'shared/topic' },
    ]);
    expect((await searchRemoteBranches(local, 'TOP', 10)).map((entry) => entry.localName)).toEqual(['shared/topic']);
    expect(await searchRemoteBranches(local, '', 1)).toHaveLength(1);
  });
});

describe('switchBranch', () => {
  it('switches to a local branch, and does nothing for the current one', async () => {
    expect(await switchBranch(await context(), { kind: 'local', name: 'old' })).toEqual({
      kind: 'switched',
      branch: 'old',
      warning: null,
    });
    expect(await branch()).toBe('old');
    expect(await switchBranch(await context(), { kind: 'local', name: 'old' })).toMatchObject({ kind: 'switched' });
  });

  it('checks out a remote branch as a tracking branch, then reuses it', async () => {
    const target = { kind: 'remote' as const, ref: 'refs/remotes/origin/feature' };
    expect(await switchBranch(await context(), target)).toMatchObject({ kind: 'switched', branch: 'feature' });
    expect((await git(local, 'rev-parse', '--abbrev-ref', 'feature@{u}')).trim()).toBe('origin/feature');
    await git(local, 'checkout', '-q', 'main');
    expect(await switchBranch(await context(), target)).toMatchObject({ kind: 'switched', branch: 'feature' });
  });

  it('reports a local branch with the same name that tracks something else', async () => {
    await git(local, 'branch', '-q', '--no-track', 'feature', 'main');
    expect(await switchBranch(await context(), { kind: 'remote', ref: 'refs/remotes/origin/feature' })).toEqual({
      kind: 'localExists',
      branch: 'feature',
    });
  });

  it('creates a branch from HEAD even with local changes, without tracking', async () => {
    const dirty = await context({
      changes: [{ path: 'a.txt', originalPath: null, kind: 'modified', additions: 1, deletions: 0 }],
    });
    await writeFile(path.join(local, 'a.txt'), 'changed\n');
    expect(await switchBranch(dirty, { kind: 'new', name: 'topic' })).toMatchObject({ branch: 'topic' });
    expect(await branch()).toBe('topic');
    expect((await runGit(local, ['rev-parse', '--abbrev-ref', 'topic@{u}'])).code).not.toBe(0);
    await expect(switchBranch(dirty, { kind: 'new', name: 'bad..name' })).rejects.toThrow(
      'This branch name is invalid. Choose a different name.',
    );
    expect(await switchBranch(dirty, { kind: 'new', name: 'old' })).toEqual({ kind: 'localExists', branch: 'old' });
  });

  it('refuses to switch with local changes, during an operation or on an unborn HEAD', async () => {
    const change = { originalPath: null, kind: 'modified' as const, additions: 1, deletions: 0 };
    await expect(
      switchBranch(await context({ changes: [{ ...change, path: 'a.txt' }] }), { kind: 'local', name: 'old' }),
    ).rejects.toThrow('Commit or discard 1 changed file (a.txt) before switching branches.');
    await expect(
      switchBranch(
        await context({
          changes: [
            { ...change, path: 'a.txt' },
            { ...change, path: 'b.txt' },
          ],
        }),
        {
          kind: 'local',
          name: 'old',
        },
      ),
    ).rejects.toThrow('Commit or discard 2 changed files before switching branches.');
    await expect(
      switchBranch(await context({ operation: { kind: 'cherryPick', identity: null, index: null } }), {
        kind: 'local',
        name: 'old',
      }),
    ).rejects.toThrow('Finish or abort the cherry-pick in progress before switching branches.');
    await expect(
      switchBranch({ ...(await context()), hasHead: false }, { kind: 'local', name: 'old' }),
    ).rejects.toThrow('Make a first commit on this branch before switching branches.');
  });

  it('refuses to leave a detached commit that no ref reaches', async () => {
    await git(local, 'checkout', '-q', '--detach');
    await commitFile('c.txt', 'c\n', 'Loose', '2026-04-01T00:00:00Z');
    const detached: SwitchContext = {
      root: local,
      gitDirectory: path.join(local, '.git'),
      hasHead: true,
      status: cleanStatus(null),
    };
    await expect(switchBranch(detached, { kind: 'local', name: 'old' })).rejects.toThrow(
      'This checkout is on a detached commit.',
    );
  });
});
