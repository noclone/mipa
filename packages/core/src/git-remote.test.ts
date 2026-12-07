import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runGit } from './git-command';
import { classifyRemoteFailure, runRemoteAction, upstreamStatus } from './git-remote';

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

const head = async (cwd: string, ref = 'HEAD'): Promise<string> => (await git(cwd, 'rev-parse', ref)).trim();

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
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-remote-'));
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

describe('upstreamStatus', () => {
  it('counts commits ahead of and behind the upstream from local refs', async () => {
    expect(await upstreamStatus(local, 'main')).toEqual({
      name: 'origin/main',
      revision: await head(remote, 'main'),
      ahead: 0,
      behind: 0,
      olderCopies: false,
    });
    await commitFile(local, 'b.txt', 'b\n', 'Local');
    await commitFile(other, 'c.txt', 'c\n', 'Remote');
    await git(other, 'push', '-q');
    expect(await upstreamStatus(local, 'main')).toMatchObject({ ahead: 1, behind: 0 });
    await git(local, 'fetch', '-q');
    expect(await upstreamStatus(local, 'main')).toEqual({
      name: 'origin/main',
      revision: await head(other),
      ahead: 1,
      behind: 1,
      olderCopies: false,
    });
  });

  it('has no upstream for an unpublished branch or a detached HEAD', async () => {
    await git(local, 'checkout', '-q', '--no-track', '-b', 'feature');
    expect(await upstreamStatus(local, 'feature')).toBeNull();
    expect(await upstreamStatus(local, null)).toBeNull();
  });

  it('falls back to the same-named branch on origin when none is configured', async () => {
    await git(local, 'branch', '--unset-upstream');
    expect(await upstreamStatus(local, 'main')).toMatchObject({ name: 'origin/main', ahead: 0, behind: 0 });
  });

  it('flags a remote that only holds older copies of local commits', async () => {
    await commitFile(local, 'b.txt', 'b\n', 'Feature');
    await git(local, 'push', '-q');
    await git(local, 'commit', '-q', '--amend', '-m', 'Feature, reworded');
    expect(await upstreamStatus(local, 'main')).toMatchObject({
      name: 'origin/main',
      ahead: 1,
      behind: 1,
      olderCopies: true,
    });
  });
});

describe('runRemoteAction', () => {
  it('publishes a new branch and sets its upstream', async () => {
    await git(local, 'checkout', '-q', '--no-track', '-b', 'feature');
    await commitFile(local, 'b.txt', 'b\n', 'Feature');
    expect(await runRemoteAction(local, 'publish')).toEqual({ kind: 'done' });
    expect(await head(remote, 'feature')).toBe(await head(local));
    expect(await upstreamStatus(local, 'feature')).toMatchObject({ name: 'origin/feature', ahead: 0, behind: 0 });
  });

  it('reports a rejected push, then syncs by merging and pushing', async () => {
    await commitFile(local, 'b.txt', 'b\n', 'Local');
    await commitFile(other, 'c.txt', 'c\n', 'Remote');
    await git(other, 'push', '-q');
    expect(await runRemoteAction(local, 'push')).toMatchObject({
      kind: 'failed',
      reason: 'rejected',
      pushStage: false,
    });
    expect(await runRemoteAction(local, 'sync')).toEqual({ kind: 'done' });
    expect(await upstreamStatus(local, 'main')).toMatchObject({ ahead: 0, behind: 0 });
    expect(await head(remote, 'main')).toBe(await head(local));
  });

  it('pulls divergent branches with a merge when no pull policy is set', async () => {
    await commitFile(local, 'b.txt', 'b\n', 'Local');
    await commitFile(other, 'c.txt', 'c\n', 'Remote');
    await git(other, 'push', '-q');
    await git(local, 'fetch', '-q');
    expect(await runRemoteAction(local, 'fastForward')).toMatchObject({ kind: 'failed' });
    expect(await runRemoteAction(local, 'pull')).toEqual({ kind: 'done' });
    expect(await upstreamStatus(local, 'main')).toMatchObject({ ahead: 2, behind: 0 });
  });

  it('fast-forwards and fetches', async () => {
    await commitFile(other, 'c.txt', 'c\n', 'Remote');
    await git(other, 'push', '-q');
    expect(await runRemoteAction(local, 'fetch')).toEqual({ kind: 'done' });
    expect(await upstreamStatus(local, 'main')).toMatchObject({ ahead: 0, behind: 1 });
    expect(await runRemoteAction(local, 'fastForward')).toEqual({ kind: 'done' });
    expect(await head(local)).toBe(await head(other));
  });

  it('reports pull conflicts', async () => {
    await commitFile(local, 'a.txt', 'local\n', 'Local');
    await commitFile(other, 'a.txt', 'remote\n', 'Remote');
    await git(other, 'push', '-q');
    expect(await runRemoteAction(local, 'pull')).toMatchObject({ kind: 'failed', reason: 'conflicts' });
  });

  it('force pushes with lease, and refuses when the remote moved since the last fetch', async () => {
    await commitFile(local, 'b.txt', 'b\n', 'Feature');
    await git(local, 'push', '-q');
    await git(local, 'commit', '-q', '--amend', '-m', 'Feature, reworded');
    expect(await runRemoteAction(local, 'sync')).toEqual({ kind: 'done' });
    expect(await head(remote, 'main')).toBe(await head(local));

    await git(other, 'pull', '-q', '--no-rebase');
    await commitFile(other, 'c.txt', 'c\n', 'Remote');
    await git(other, 'push', '-q');
    await git(local, 'commit', '-q', '--amend', '-m', 'Feature, again');
    expect(await runRemoteAction(local, 'forcePush')).toMatchObject({ kind: 'failed', reason: 'staleLease' });
  });

  it('refuses branch actions on a detached HEAD', async () => {
    await git(local, 'checkout', '-q', '--detach');
    expect(await runRemoteAction(local, 'push')).toMatchObject({ kind: 'failed' });
  });
});

describe('classifyRemoteFailure', () => {
  it('recognises the failures the UI explains, and strips credentials from the detail', () => {
    expect(classifyRemoteFailure('fatal: could not read Username for https://github.com')).toMatchObject({
      reason: 'authentication',
    });
    expect(classifyRemoteFailure('ssh: Could not resolve host: example.com')).toMatchObject({ reason: 'network' });
    expect(
      classifyRemoteFailure('error: Your local changes to the following files would be overwritten by merge'),
    ).toMatchObject({ reason: 'localChanges' });
    expect(classifyRemoteFailure('error: untracked working tree files would be overwritten by merge')).toMatchObject({
      reason: 'untrackedFiles',
    });
    expect(
      classifyRemoteFailure('remote: denied\nfatal: unable to access https://user:token@example.com/repo.git/'),
    ).toEqual({ reason: 'other', detail: 'fatal: unable to access https://example.com/repo.git/' });
  });
});
