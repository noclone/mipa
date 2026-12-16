import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { emptyWorkspace, type GitChange, type ProjectId } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitManager } from './git';
import { runGit } from './git-command';
import { Workspace } from './workspace';

let directory: string;
let workspace: Workspace;
let manager: GitManager;

const git = async (cwd: string, ...args: string[]): Promise<string> => {
  const result = await runGit(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    readOnly: false,
  });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  }
  return result.stdout;
};

const write = async (file: string, content: string): Promise<void> => {
  await mkdir(path.dirname(path.join(directory, file)), { recursive: true });
  await writeFile(path.join(directory, file), content);
};

const addProject = async (rootPath: string): Promise<ProjectId> =>
  (await workspace.execute('project.add', { rootPath })).projectId;

const summary = (changes: readonly GitChange[]): string[] =>
  changes.map(
    (entry) =>
      `${entry.kind} ${entry.originalPath === null ? '' : `${entry.originalPath} -> `}${entry.path} +${entry.additions} -${entry.deletions}`,
  );

const initialCommit = async (): Promise<void> => {
  await git(directory, 'init', '-q', '-b', 'main');
  await write('src/main.ts', 'one\ntwo\n');
  await write('src/legacy.ts', 'old\n');
  await write('README.md', '# Demo\n');
  await git(directory, 'add', '-A');
  await git(directory, 'commit', '-q', '-m', 'Initial commit');
};

const demoChanges = async (): Promise<void> => {
  await initialCommit();
  await write('src/main.ts', 'one\nTWO\nthree\n');
  await write('src/util.ts', 'util\n');
  await git(directory, 'add', 'src/main.ts', 'src/util.ts');
  await write('README.md', '# Demo\nMore\n');
  await rm(path.join(directory, 'src/legacy.ts'));
  await write('docs/new.md', 'a\nb\n');
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-git-'));
  workspace = new Workspace(emptyWorkspace());
  manager = new GitManager(workspace, { pollMs: 30, debounceMs: 5 });
});

afterEach(async () => {
  manager.dispose();
  await rm(directory, { recursive: true, force: true });
});

describe('GitManager.status', () => {
  it('lists unstaged and staged changes with their line counts and the branch', async () => {
    await demoChanges();
    const status = await manager.status(await addProject(directory));
    expect(status?.branch).toBe('main');
    expect(summary(status?.changes ?? [])).toEqual([
      'modified README.md +1 -0',
      'deleted src/legacy.ts +0 -1',
      'untracked docs/new.md +2 -0',
    ]);
    expect(summary(status?.staged ?? [])).toEqual(['modified src/main.ts +2 -1', 'added src/util.ts +1 -0']);
  });

  it('shows only the changes inside a project that is a folder of the repository', async () => {
    await demoChanges();
    const status = await manager.status(await addProject(path.join(directory, 'src')));
    expect(summary(status?.changes ?? [])).toEqual(['deleted legacy.ts +0 -1']);
    expect(summary(status?.staged ?? [])).toEqual(['modified main.ts +2 -1', 'added util.ts +1 -0']);
  });

  it('reports a staged rename and a project outside any repository', async () => {
    await initialCommit();
    await git(directory, 'mv', 'src/legacy.ts', 'src/renamed.ts');
    const status = await manager.status(await addProject(directory));
    expect(summary(status?.staged ?? [])).toEqual(['renamed src/legacy.ts -> src/renamed.ts +0 -0']);

    const outside = await mkdtemp(path.join(os.tmpdir(), 'mipa-nogit-'));
    try {
      expect(await manager.status(await addProject(outside))).toBeNull();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('GitManager.diff', () => {
  it('compares HEAD with the index for staged files and the index with the disk otherwise', async () => {
    await demoChanges();
    await write('src/main.ts', 'one\nTWO\nthree\nfour\n');
    const projectId = await addProject(directory);
    const [staged] = await manager.diff(projectId, { kind: 'file', path: 'src/main.ts', section: 'staged' });
    expect([staged?.original, staged?.modified]).toEqual([
      { kind: 'text', text: 'one\ntwo\n' },
      { kind: 'text', text: 'one\nTWO\nthree\n' },
    ]);
    const [unstaged] = await manager.diff(projectId, { kind: 'file', path: 'src/main.ts', section: 'changes' });
    expect(unstaged?.modified).toEqual({ kind: 'text', text: 'one\nTWO\nthree\nfour\n' });
    const section = await manager.diff(projectId, { kind: 'section', section: 'changes' });
    expect(section.map((diff) => [diff.path, diff.original.kind, diff.modified.kind])).toEqual([
      ['README.md', 'text', 'text'],
      ['src/legacy.ts', 'text', 'missing'],
      ['src/main.ts', 'text', 'text'],
      ['docs/new.md', 'missing', 'text'],
    ]);
  });

  it('marks binary files and returns nothing for a file without changes', async () => {
    await initialCommit();
    await writeFile(path.join(directory, 'logo.bin'), Buffer.from([1, 0, 2]));
    const projectId = await addProject(directory);
    const [binary] = await manager.diff(projectId, { kind: 'file', path: 'logo.bin', section: 'changes' });
    expect(binary?.modified).toEqual({ kind: 'binary' });
    expect(await manager.diff(projectId, { kind: 'file', path: 'README.md', section: 'changes' })).toEqual([]);
  });
});

interface Submodules {
  readonly app: string;
  readonly added: string;
  readonly moved: string;
}

const withSubmodules = async (): Promise<Submodules> => {
  const inner = path.join(directory, 'inner');
  const lib = path.join(directory, 'lib');
  const app = path.join(directory, 'app');
  const local = ['-c', 'protocol.file.allow=always'];
  await write('inner/i.txt', 'i\n');
  await git(inner, 'init', '-q', '-b', 'main');
  await git(inner, 'add', '-A');
  await git(inner, 'commit', '-q', '-m', 'Inner');
  await write('lib/l.txt', 'one\n');
  await git(lib, 'init', '-q', '-b', 'main');
  await git(lib, ...local, 'submodule', 'add', '-q', inner, 'inner');
  await git(lib, 'add', '-A');
  await git(lib, 'commit', '-q', '-m', 'Lib');
  await write('app/README.md', '# App\n');
  await git(app, 'init', '-q', '-b', 'main');
  await git(app, ...local, 'submodule', 'add', '-q', lib, 'lib');
  await git(app, ...local, 'submodule', 'update', '-q', '--init', '--recursive');
  await git(app, 'add', '-A');
  await git(app, 'commit', '-q', '-m', 'Add lib');
  const added = (await git(path.join(app, 'lib'), 'rev-parse', 'HEAD')).trim();
  await writeFile(path.join(app, 'lib/l.txt'), 'two\n');
  await git(path.join(app, 'lib'), 'commit', '-q', '-am', 'Lib change');
  const moved = (await git(path.join(app, 'lib'), 'rev-parse', 'HEAD')).trim();
  await writeFile(path.join(app, 'lib/l.txt'), 'three\n');
  await writeFile(path.join(app, 'lib/new.txt'), 'a\nb\n');
  await writeFile(path.join(app, 'lib/inner/i.txt'), 'j\n');
  return { app, added, moved };
};

describe('GitManager submodules', () => {
  it('lists the changes inside every submodule, nested ones included', async () => {
    const { app } = await withSubmodules();
    const projectId = await addProject(app);
    const status = await manager.status(projectId);
    expect(summary(status?.changes ?? [])).toEqual(['modified lib +1 -1']);
    expect(status?.submodules.map((submodule) => [submodule.path, summary(submodule.changes)])).toEqual([
      ['lib', ['modified lib/inner +0 -0', 'modified lib/l.txt +1 -1', 'untracked lib/new.txt +2 -0']],
      ['lib/inner', ['modified lib/inner/i.txt +1 -1']],
    ]);
  });

  it('compares a file of a submodule with its commit, and a submodule file that left the list with nothing', async () => {
    const { app } = await withSubmodules();
    const projectId = await addProject(app);
    const [file] = await manager.diff(projectId, { kind: 'submoduleFile', submodule: 'lib', path: 'lib/l.txt' });
    expect([file?.path, file?.original, file?.modified, file?.submodule]).toEqual([
      'lib/l.txt',
      { kind: 'text', text: 'two\n' },
      { kind: 'text', text: 'three\n' },
      null,
    ]);
    const nested = await manager.diff(projectId, { kind: 'submodule', submodule: 'lib/inner' });
    expect(nested.map((entry) => [entry.path, entry.original, entry.modified])).toEqual([
      ['lib/inner/i.txt', { kind: 'text', text: 'i\n' }, { kind: 'text', text: 'j\n' }],
    ]);
    const all = await manager.diff(projectId, { kind: 'submodule', submodule: 'lib' });
    expect(all.map((entry) => entry.path)).toEqual(['lib/inner', 'lib/l.txt', 'lib/new.txt']);
    expect(all[0]?.modified).toMatchObject({ kind: 'text', text: expect.stringMatching(/-dirty\n$/) });
    expect(await manager.diff(projectId, { kind: 'submodule', submodule: 'gone' })).toEqual([]);
  });

  it('shows a moved submodule as its commits, with the commits between them', async () => {
    const { app, added, moved } = await withSubmodules();
    const projectId = await addProject(app);
    const [pointer] = await manager.diff(projectId, { kind: 'file', path: 'lib', section: 'changes' });
    expect([pointer?.original, pointer?.modified]).toEqual([
      { kind: 'text', text: `Subproject commit ${added}\n` },
      { kind: 'text', text: `Subproject commit ${moved}-dirty\n` },
    ]);
    expect(pointer?.submodule).toEqual({
      from: added,
      to: moved,
      commits: { kind: 'listed', added: [{ hash: moved, subject: 'Lib change' }], removed: [], more: false },
    });
    await git(app, 'add', 'lib');
    const [staged] = await manager.diff(projectId, { kind: 'file', path: 'lib', section: 'staged' });
    expect(staged?.modified).toEqual({ kind: 'text', text: `Subproject commit ${moved}\n` });
    await git(app, 'commit', '-q', '-m', 'Bump lib');
    const bump = (await git(app, 'rev-parse', 'HEAD')).trim();
    const [committed] = await manager.diff(projectId, {
      kind: 'commitFile',
      commit: bump,
      path: 'lib',
      change: 'modified',
    });
    expect(committed?.submodule?.commits).toEqual({
      kind: 'listed',
      added: [{ hash: moved, subject: 'Lib change' }],
      removed: [],
      more: false,
    });
  });

  it('cannot list the commits of a submodule that is not checked out', async () => {
    const { app, added } = await withSubmodules();
    const clone = path.join(directory, 'clone');
    await git(directory, 'clone', '-q', app, clone);
    await git(path.join(app, 'lib'), 'checkout', '-q', '--', '.');
    await git(app, 'add', 'lib');
    await git(app, 'commit', '-q', '-m', 'Bump lib');
    const bump = (await git(app, 'rev-parse', 'HEAD')).trim();
    await git(clone, 'fetch', '-q', 'origin', 'main');
    const projectId = await addProject(clone);
    const [committed] = await manager.diff(projectId, {
      kind: 'commitFile',
      commit: bump,
      path: 'lib',
      change: 'modified',
    });
    expect(committed?.original).toEqual({ kind: 'text', text: `Subproject commit ${added}\n` });
    expect(committed?.submodule?.commits).toEqual({ kind: 'unavailable' });
  });
});

describe('GitManager changes', () => {
  it('stages, unstages and commits', async () => {
    await demoChanges();
    const projectId = await addProject(directory);
    await manager.stage(projectId, ['README.md', 'src/legacy.ts', 'docs/new.md']);
    let status = await manager.status(projectId);
    expect(status?.changes).toEqual([]);
    expect(status?.staged.map((entry) => entry.path)).toEqual([
      'README.md',
      'docs/new.md',
      'src/legacy.ts',
      'src/main.ts',
      'src/util.ts',
    ]);
    await manager.unstage(projectId, ['src/util.ts']);
    status = await manager.status(projectId);
    expect(summary(status?.changes ?? [])).toEqual(['untracked src/util.ts +1 -0']);

    await manager.commit(projectId, 'Second commit');
    status = await manager.status(projectId);
    expect(status?.staged).toEqual([]);
    expect((await git(directory, 'log', '--format=%s')).split('\n')[0]).toBe('Second commit');
    await expect(manager.commit(projectId, 'Nothing')).rejects.toMatchObject({ code: 'conflict' });
  });

  it('discards unstaged changes, deleting untracked files', async () => {
    await demoChanges();
    const projectId = await addProject(directory);
    await manager.discard(projectId, 'changes', ['README.md', 'src/legacy.ts', 'docs/new.md']);
    expect((await manager.status(projectId))?.changes).toEqual([]);
    expect(await readFile(path.join(directory, 'README.md'), 'utf8')).toBe('# Demo\n');
    expect(await readFile(path.join(directory, 'src/legacy.ts'), 'utf8')).toBe('old\n');
  });

  it('discards staged changes back to HEAD, removing added files', async () => {
    await demoChanges();
    const projectId = await addProject(directory);
    await manager.discard(projectId, 'staged', ['src/main.ts', 'src/util.ts']);
    const status = await manager.status(projectId);
    expect(status?.staged).toEqual([]);
    expect(summary(status?.changes ?? []).some((line) => line.includes('src/'))).toBe(true);
    expect(await readFile(path.join(directory, 'src/main.ts'), 'utf8')).toBe('one\ntwo\n');
    await expect(readFile(path.join(directory, 'src/util.ts'))).rejects.toThrow();
  });

  it('unstages in a repository without commits and refuses paths without a change', async () => {
    await git(directory, 'init', '-q', '-b', 'main');
    await write('first.ts', 'x\n');
    const projectId = await addProject(directory);
    await manager.stage(projectId, ['first.ts']);
    expect((await manager.status(projectId))?.staged.map((entry) => entry.kind)).toEqual(['added']);
    await manager.unstage(projectId, ['first.ts']);
    expect((await manager.status(projectId))?.changes.map((entry) => entry.kind)).toEqual(['untracked']);
    await expect(manager.stage(projectId, ['nope.ts'])).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('GitManager.watch', () => {
  it('tells watching clients when the status changes, and stops once they leave', async () => {
    await initialCommit();
    const projectId = await addProject(directory);
    const changes: string[] = [];
    const client = { changed: (changed: ProjectId) => changes.push(changed) };
    manager.watch(client, projectId);
    await new Promise((resolve) => setTimeout(resolve, 80));
    await write('README.md', '# Changed\n');
    await expect.poll(() => changes).toEqual([projectId]);

    manager.unwatchAll(client);
    await write('README.md', '# Again\n');
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(changes).toEqual([projectId]);
  });
});

const commitAt = async (day: number, message: string): Promise<string> => {
  const date = `2026-11-${String(day).padStart(2, '0')}T10:00:00Z`;
  process.env.GIT_COMMITTER_DATE = date;
  try {
    await git(directory, 'commit', '-q', '--allow-empty', '--date', date, '-m', message);
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
  return (await git(directory, 'rev-parse', 'HEAD')).trim();
};

interface BranchyHistory {
  readonly initial: string;
  readonly login: string;
  readonly describe: string;
}

const branchyHistory = async (): Promise<BranchyHistory> => {
  await git(directory, 'init', '-q', '-b', 'main');
  await write('README.md', '# History\n');
  await git(directory, 'add', '-A');
  const initial = await commitAt(1, 'Initial commit');
  await git(directory, 'switch', '-q', '-c', 'feature');
  await write('login.ts', 'export const login = 1;\n');
  await git(directory, 'add', '-A');
  const login = await commitAt(2, 'Add login');
  await git(directory, 'switch', '-q', 'main');
  await write('README.md', '# History\n\nMore.\n');
  await git(directory, 'add', '-A');
  const describe = await commitAt(3, 'Describe the project');
  await git(directory, 'tag', '-a', 'v1.0', '-m', 'Release');
  return { initial, login, describe };
};

describe('GitManager.log', () => {
  it('pages through every branch and tag, newest first, with HEAD and its refs', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    const first = await manager.log(projectId, 'all', 0, 2);
    expect(first.head).toEqual({ revision: commits.describe, branch: 'main' });
    expect(first.upstream).toBeNull();
    expect(first.hasMore).toBe(true);
    expect(first.commits.map((commit) => [commit.subject, commit.refs.map((ref) => ref.name)])).toEqual([
      ['Describe the project', ['main', 'v1.0']],
      ['Add login', ['feature']],
    ]);
    const rest = await manager.log(projectId, 'all', 2, 2);
    expect(rest.hasMore).toBe(false);
    expect(rest.commits.map((commit) => [commit.subject, commit.parents])).toEqual([['Initial commit', []]]);
  });

  it('follows only HEAD, or only the chosen refs', async () => {
    await branchyHistory();
    const projectId = await addProject(directory);
    const head = await manager.log(projectId, 'head', 0, 50);
    expect(head.commits.map((commit) => commit.subject)).toEqual(['Describe the project', 'Initial commit']);
    const chosen = await manager.log(projectId, ['refs/heads/feature'], 0, 50);
    expect(chosen.commits.map((commit) => commit.subject)).toEqual(['Add login', 'Initial commit']);
  });

  it('returns an empty history before the first commit', async () => {
    await git(directory, 'init', '-q', '-b', 'main');
    const history = await manager.log(await addProject(directory), 'all', 0, 50);
    expect(history).toEqual({ commits: [], hasMore: false, head: null, upstream: null });
  });
});

describe('GitManager.refs', () => {
  it('lists branches and tags with their commits, filtered by name', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    expect((await manager.refs(projectId, '')).map((ref) => [ref.kind, ref.name, ref.revision])).toEqual([
      ['branch', 'feature', commits.login],
      ['branch', 'main', commits.describe],
      ['tag', 'v1.0', commits.describe],
    ]);
    expect((await manager.refs(projectId, 'FEAT')).map((ref) => ref.id)).toEqual(['refs/heads/feature']);
  });
});

describe('GitManager commit files and diffs', () => {
  it('lists the files of a commit against its first parent, and of a root commit', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    expect(summary(await manager.commitFiles(projectId, commits.describe))).toEqual(['modified README.md +2 -0']);
    expect(summary(await manager.commitFiles(projectId, commits.initial))).toEqual(['added README.md +1 -0']);
    const [diff] = await manager.diff(projectId, {
      kind: 'commitFile',
      commit: commits.describe,
      path: 'README.md',
      change: 'modified',
    });
    expect([diff?.original, diff?.modified]).toEqual([
      { kind: 'text', text: '# History\n' },
      { kind: 'text', text: '# History\n\nMore.\n' },
    ]);
    const whole = await manager.diff(projectId, { kind: 'commit', commit: commits.initial, subject: 'x' });
    expect(whole.map((entry) => [entry.path, entry.original.kind, entry.modified.kind])).toEqual([
      ['README.md', 'missing', 'text'],
    ]);
  });

  it('refuses a commit that does not exist', async () => {
    await branchyHistory();
    const projectId = await addProject(directory);
    await expect(manager.commitFiles(projectId, 'f'.repeat(40))).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('GitManager commit actions', () => {
  it('checks out a commit, detaching HEAD', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    await manager.checkout(projectId, commits.login);
    expect((await manager.log(projectId, 'head', 0, 1)).head).toEqual({ revision: commits.login, branch: null });
  });

  it('creates a branch at a commit without switching to it, refusing bad or taken names', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    await manager.createBranch(projectId, commits.initial, 'topic/base');
    expect((await git(directory, 'rev-parse', 'topic/base')).trim()).toBe(commits.initial);
    expect((await git(directory, 'branch', '--show-current')).trim()).toBe('main');
    await expect(manager.createBranch(projectId, commits.initial, 'bad..name')).rejects.toMatchObject({
      code: 'invalid_params',
    });
    await expect(manager.createBranch(projectId, commits.initial, 'main')).rejects.toThrow(
      'A local branch named main already exists. Switch to that branch instead.',
    );
  });

  it('cherry-picks and reverts a commit onto the current branch', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    const picked = await manager.applyCommit(projectId, commits.login, 'cherryPick');
    expect(picked).toMatchObject({ kind: 'landed', branch: 'main', warning: null });
    expect(await readFile(path.join(directory, 'login.ts'), 'utf8')).toBe('export const login = 1;\n');
    const reverted = await manager.applyCommit(projectId, commits.describe, 'revert');
    expect(reverted.kind).toBe('landed');
    expect(await readFile(path.join(directory, 'README.md'), 'utf8')).toBe('# History\n');
  });

  it('skips a cherry-pick that changes nothing and reports a conflict', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    await manager.applyCommit(projectId, commits.login, 'cherryPick');
    expect(await manager.applyCommit(projectId, commits.login, 'cherryPick')).toEqual({ kind: 'empty' });
    expect((await manager.status(projectId))?.changes).toEqual([]);

    await write('login.ts', 'export const login = 2;\n');
    await git(directory, 'add', '-A');
    await commitAt(4, 'Change login');
    await git(directory, 'switch', '-q', 'feature');
    await write('login.ts', 'export const login = 3;\n');
    await git(directory, 'add', '-A');
    const clash = await commitAt(5, 'Clash');
    await git(directory, 'switch', '-q', 'main');
    expect(await manager.applyCommit(projectId, clash, 'cherryPick')).toEqual({ kind: 'conflicted' });
    await expect(manager.applyCommit(projectId, commits.login, 'revert')).rejects.toThrow(
      'Finish or abort the cherry-pick in progress before trying again.',
    );
  });

  it('refuses to cherry-pick a merge commit and to overwrite local changes', async () => {
    const commits = await branchyHistory();
    await git(directory, 'merge', '-q', '--no-ff', 'feature', '-m', 'Merge feature');
    const merge = (await git(directory, 'rev-parse', 'HEAD')).trim();
    const projectId = await addProject(directory);
    await expect(manager.applyCommit(projectId, merge, 'revert')).rejects.toThrow(
      "Can't revert a merge commit from here",
    );
    await git(directory, 'reset', '-q', '--hard', commits.describe);
    await write('login.ts', 'local\n');
    await expect(manager.applyCommit(projectId, commits.login, 'cherryPick')).rejects.toThrow(
      'Commit or stash your changes, then try again.',
    );
  });
});

describe('GitManager.sequencer', () => {
  const conflictedPick = async (): Promise<ProjectId> => {
    await branchyHistory();
    const projectId = await addProject(directory);
    await write('login.ts', 'export const login = 2;\n');
    await git(directory, 'add', '-A');
    await commitAt(4, 'Change login');
    await git(directory, 'switch', '-q', 'feature');
    await write('login.ts', 'export const login = 3;\n');
    await git(directory, 'add', '-A');
    const clash = await commitAt(5, 'Clash');
    await git(directory, 'switch', '-q', 'main');
    expect(await manager.applyCommit(projectId, clash, 'cherryPick')).toEqual({ kind: 'conflicted' });
    return projectId;
  };

  it('reports the cherry-pick in progress and continues it once resolved', async () => {
    const projectId = await conflictedPick();
    expect((await manager.status(projectId))?.operation).toEqual({
      kind: 'cherryPick',
      identity: expect.stringMatching(/^CHERRY_PICK_HEAD:/),
      index: null,
    });
    await expect(manager.sequencer(projectId, 'cherryPick', 'continue', null)).rejects.toMatchObject({
      code: 'conflict',
    });
    await write('login.ts', 'export const login = 4;\n');
    await git(directory, 'add', '-A');
    expect(await manager.sequencer(projectId, 'cherryPick', 'continue', null)).toBe('done');
    expect((await manager.status(projectId))?.operation).toBeNull();
    expect((await git(directory, 'log', '-1', '--format=%s')).trim()).toBe('Clash');
  });

  it('skips a continued cherry-pick whose resolution changes nothing', async () => {
    const projectId = await conflictedPick();
    await write('login.ts', 'export const login = 2;\n');
    await git(directory, 'add', '-A');
    expect(await manager.sequencer(projectId, 'cherryPick', 'continue', null)).toBe('empty');
    expect((await manager.status(projectId))?.operation).toBeNull();
    expect((await git(directory, 'log', '-1', '--format=%s')).trim()).toBe('Change login');
  });

  it('aborts only the run that was shown', async () => {
    const projectId = await conflictedPick();
    const identity = (await manager.status(projectId))?.operation?.identity ?? null;
    expect(await manager.sequencer(projectId, 'cherryPick', 'abort', 'CHERRY_PICK_HEAD:0:0:0:1')).toBe('changed');
    expect((await manager.status(projectId))?.operation?.kind).toBe('cherryPick');
    expect(await manager.sequencer(projectId, 'cherryPick', 'abort', identity)).toBe('done');
    expect((await manager.status(projectId))?.operation).toBeNull();
    expect(await readFile(path.join(directory, 'login.ts'), 'utf8')).toBe('export const login = 2;\n');
  });

  const conflictedMerge = async (): Promise<ProjectId> => {
    await branchyHistory();
    const projectId = await addProject(directory);
    await write('login.ts', 'export const login = 2;\n');
    await git(directory, 'add', '-A');
    await commitAt(4, 'Change login');
    await git(directory, 'switch', '-q', 'feature');
    await write('login.ts', 'export const login = 3;\n');
    await git(directory, 'add', '-A');
    await commitAt(5, 'Clash');
    await git(directory, 'switch', '-q', 'main');
    await expect(git(directory, 'merge', '-q', '--no-edit', 'feature')).rejects.toThrow();
    return projectId;
  };

  it('completes a merge once resolved, keeping the prepared message', async () => {
    const projectId = await conflictedMerge();
    expect((await manager.status(projectId))?.operation).toEqual({
      kind: 'merge',
      identity: expect.stringMatching(/^MERGE_HEAD:/),
      index: null,
    });
    await expect(manager.sequencer(projectId, 'merge', 'continue', null)).rejects.toMatchObject({
      code: 'conflict',
    });
    await write('login.ts', 'export const login = 4;\n');
    await git(directory, 'add', '-A');
    expect(await manager.sequencer(projectId, 'merge', 'continue', null)).toBe('done');
    expect((await manager.status(projectId))?.operation).toBeNull();
    expect((await git(directory, 'log', '-1', '--format=%s|%P')).trim()).toMatch(/^Merge branch 'feature'\|\S+ \S+$/);
  });

  it('aborts only the merge that was shown', async () => {
    const projectId = await conflictedMerge();
    const identity = (await manager.status(projectId))?.operation?.identity ?? null;
    expect(await manager.sequencer(projectId, 'merge', 'abort', 'MERGE_HEAD:0:0:0:1')).toBe('changed');
    expect(await manager.sequencer(projectId, 'merge', 'abort', identity)).toBe('done');
    expect((await manager.status(projectId))?.operation).toBeNull();
    expect(await readFile(path.join(directory, 'login.ts'), 'utf8')).toBe('export const login = 2;\n');
    await expect(manager.sequencer(projectId, 'merge', 'continue', null)).rejects.toThrow(
      'There is no merge in progress.',
    );
  });

  it('lists the conflicts and marks one as resolved by staging it', async () => {
    const projectId = await conflictedPick();
    expect((await manager.status(projectId))?.conflicts).toEqual([
      { path: 'login.ts', kind: 'bothModified', deleted: false },
    ]);
    await expect(manager.resolveConflict(projectId, 'login.ts', 'keepFile')).rejects.toThrow(
      'login.ts has changed since this list loaded. Refresh to see its current state.',
    );
    await write('login.ts', 'export const login = 4;\n');
    await manager.resolveConflict(projectId, 'login.ts', 'markResolved');
    const status = await manager.status(projectId);
    expect(status?.conflicts).toEqual([]);
    expect(status?.staged.map((entry) => [entry.path, entry.kind])).toEqual([['login.ts', 'modified']]);
    await expect(manager.resolveConflict(projectId, 'login.ts', 'markResolved')).rejects.toThrow(
      'login.ts is no longer in conflict. Refresh to see its current state.',
    );
  });

  it('keeps the deletion or the file of a modify/delete conflict', async () => {
    await branchyHistory();
    const projectId = await addProject(directory);
    await write('login.ts', 'export const login = 2;\n');
    await git(directory, 'add', '-A');
    await commitAt(4, 'Change login');
    await git(directory, 'switch', '-q', 'feature');
    await git(directory, 'rm', '-q', 'login.ts');
    const removal = await commitAt(5, 'Remove login');
    await git(directory, 'switch', '-q', 'main');
    expect(await manager.applyCommit(projectId, removal, 'cherryPick')).toEqual({ kind: 'conflicted' });
    expect((await manager.status(projectId))?.conflicts).toEqual([
      { path: 'login.ts', kind: 'deletedByThem', deleted: false },
    ]);
    await manager.resolveConflict(projectId, 'login.ts', 'keepDeletion');
    const status = await manager.status(projectId);
    expect(status?.conflicts).toEqual([]);
    expect(status?.staged.map((entry) => [entry.path, entry.kind])).toEqual([['login.ts', 'deleted']]);
  });

  const conflictedRebase = async (...options: string[]): Promise<ProjectId> => {
    await branchyHistory();
    const projectId = await addProject(directory);
    await write('login.ts', 'export const login = 2;\n');
    await git(directory, 'add', '-A');
    await commitAt(4, 'Change login');
    await git(directory, 'switch', '-q', 'feature');
    await write('login.ts', 'export const login = 3;\n');
    await git(directory, 'add', '-A');
    await commitAt(5, 'Clash');
    await expect(git(directory, 'rebase', '-q', ...options, 'main')).rejects.toThrow();
    return projectId;
  };

  it('inspects a paused rebase and continues it only from the step that was shown', async () => {
    const projectId = await conflictedRebase();
    const operation = (await manager.status(projectId))?.operation;
    expect(operation).toMatchObject({ kind: 'rebase', identity: expect.stringMatching(/^rebase-merge:/) });
    expect(operation?.index).toMatch(/^[0-9a-f]{64}$/);
    const inspection = await manager.rebaseStep(projectId);
    if (inspection.outcome !== 'inspected') {
      throw new Error(`unexpected ${inspection.outcome}`);
    }
    expect(inspection).toMatchObject({ branch: 'feature', staged: true });
    expect(inspection.stop.head).toBe((await manager.status(projectId))?.head);
    expect((await manager.rebaseContinue(projectId, inspection.stop)).outcome).toBe('failed');
    await write('login.ts', 'export const login = 4;\n');
    await git(directory, 'add', '-A');
    expect((await manager.rebaseContinue(projectId, { ...inspection.stop, step: '99' })).outcome).toBe('stale');
    const paused = await manager.rebaseContinue(projectId, inspection.stop);
    expect(paused).toMatchObject({ outcome: 'conflicted', branch: 'feature' });
    expect(paused.stop?.step).not.toBe(inspection.stop.step);
    await write('login.ts', 'export const login = 5;\n');
    await git(directory, 'add', '-A');
    const next = await manager.rebaseStep(projectId);
    if (next.outcome !== 'inspected') {
      throw new Error(`unexpected ${next.outcome}`);
    }
    expect(await manager.rebaseContinue(projectId, next.stop)).toMatchObject({
      outcome: 'completed',
      branch: 'feature',
    });
    expect((await manager.status(projectId))?.operation).toBeNull();
    expect((await git(directory, 'log', '-1', '--format=%s')).trim()).toBe('Clash');
    expect((await manager.rebaseStep(projectId)).outcome).toBe('notRebasing');
  });

  it('reports a rebase step that has nothing left to commit', async () => {
    const projectId = await conflictedRebase('--apply');
    const inspection = await manager.rebaseStep(projectId);
    if (inspection.outcome !== 'inspected') {
      throw new Error(`unexpected ${inspection.outcome}`);
    }
    await write('login.ts', 'export const login = 2;\n');
    await git(directory, 'add', '-A');
    const result = await manager.rebaseContinue(projectId, inspection.stop);
    expect(result).toMatchObject({
      outcome: 'empty',
      branch: 'feature',
      index: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect((await manager.status(projectId))?.operation?.kind).toBe('rebase');
  });

  it('aborts only the rebase that was shown', async () => {
    const projectId = await conflictedRebase();
    const identity = (await manager.status(projectId))?.operation?.identity ?? null;
    expect(await manager.sequencer(projectId, 'rebase', 'abort', 'rebase-merge:0:1')).toBe('changed');
    expect(await manager.sequencer(projectId, 'rebase', 'abort', identity)).toBe('done');
    expect((await manager.status(projectId))?.operation).toBeNull();
    expect((await git(directory, 'branch', '--show-current')).trim()).toBe('feature');
    await expect(manager.sequencer(projectId, 'rebase', 'continue', null)).rejects.toMatchObject({
      code: 'invalid_params',
    });
  });

  it('names the merged branch on the incoming side of a merge', async () => {
    const projectId = await conflictedMerge();
    expect(await manager.mergeSides(projectId, 'login.ts')).toMatchObject({
      oursLabel: 'main',
      theirsLabel: 'feature',
    });
  });

  it('resolves a conflict by taking one whole side', async () => {
    const projectId = await conflictedPick();
    await manager.resolveConflict(projectId, 'login.ts', 'acceptTheirs');
    expect(await readFile(path.join(directory, 'login.ts'), 'utf8')).toBe('export const login = 3;\n');
    const status = await manager.status(projectId);
    expect(status?.conflicts).toEqual([]);
    expect(status?.staged.map((entry) => entry.path)).toEqual(['login.ts']);
  });

  it('reads the three sides of a conflicted file and applies a merged result', async () => {
    const projectId = await conflictedPick();
    const sides = await manager.mergeSides(projectId, 'login.ts');
    expect(sides).toMatchObject({
      kind: 'bothModified',
      base: { kind: 'text', text: 'export const login = 1;\n' },
      ours: { kind: 'text', text: 'export const login = 2;\n' },
      theirs: { kind: 'text', text: 'export const login = 3;\n' },
      oursLabel: 'main',
    });
    expect(sides.theirsLabel).toMatch(/^[0-9a-f]{7,} Clash$/);
    await manager.applyMerge(projectId, 'login.ts', 'export const login = 5;\n', false);
    expect(await readFile(path.join(directory, 'login.ts'), 'utf8')).toBe('export const login = 5;\n');
    expect((await manager.status(projectId))?.conflicts.map((conflict) => conflict.path)).toEqual(['login.ts']);
    await manager.applyMerge(projectId, 'login.ts', 'export const login = 4;\n', true);
    expect(await readFile(path.join(directory, 'login.ts'), 'utf8')).toBe('export const login = 4;\n');
    const status = await manager.status(projectId);
    expect(status?.conflicts).toEqual([]);
    expect(status?.staged.map((entry) => entry.path)).toEqual(['login.ts']);
    await expect(manager.mergeSides(projectId, 'login.ts')).rejects.toThrow(
      'login.ts is no longer in conflict. Refresh to see its current state.',
    );
  });

  it('refuses when that operation is not in progress', async () => {
    const projectId = await conflictedPick();
    await expect(manager.sequencer(projectId, 'revert', 'abort', null)).rejects.toThrow(
      'There is no revert in progress. Refresh Source Control and try again.',
    );
    await manager.sequencer(projectId, 'cherryPick', 'abort', null);
    await expect(manager.sequencer(projectId, 'cherryPick', 'continue', null)).rejects.toThrow(
      'There is no cherry-pick in progress. Refresh Source Control and try again.',
    );
  });
});

describe('GitManager.watch history', () => {
  it('tells watching clients when a branch moves without any file change', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    const changes: string[] = [];
    const client = { changed: (changed: ProjectId) => changes.push(changed) };
    manager.watch(client, projectId);
    await new Promise((resolve) => setTimeout(resolve, 80));
    await git(directory, 'branch', 'side', commits.initial);
    await expect.poll(() => changes.length).toBeGreaterThan(0);
  });
});

describe('GitManager.checkoutBranch', () => {
  it('switches to a local branch, and to a remote branch through a new tracking branch', async () => {
    const commits = await branchyHistory();
    const projectId = await addProject(directory);
    expect(await manager.checkoutBranch(projectId, 'refs/heads/feature')).toEqual({
      revision: commits.login,
      branch: 'feature',
    });
    await git(directory, 'update-ref', 'refs/remotes/origin/topic', commits.initial);
    await git(directory, 'remote', 'add', 'origin', 'https://example.com/repo.git');
    expect(await manager.checkoutBranch(projectId, 'refs/remotes/origin/topic')).toEqual({
      revision: commits.initial,
      branch: 'topic',
    });
    expect((await git(directory, 'rev-parse', '--abbrev-ref', 'topic@{upstream}')).trim()).toBe('origin/topic');
    await git(directory, 'update-ref', 'refs/remotes/origin/main', commits.initial);
    await expect(manager.checkoutBranch(projectId, 'refs/remotes/origin/main')).rejects.toThrow(
      'A local branch named main already exists. Switch to that branch instead.',
    );
    await expect(manager.checkoutBranch(projectId, 'refs/tags/v1.0')).rejects.toMatchObject({ code: 'not_found' });
  });
});
