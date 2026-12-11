import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  emptyWorkspace,
  layoutPanes,
  type Project,
  type ProjectId,
  type Settings,
  type TerminalId,
  type WorktreeSettings,
} from '@mipa/protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runGit } from '../git-command';
import { Workspace } from '../workspace';
import { setupCommand, setupRunner, WorktreeService } from './service';
import { pathExists } from './worktree-git';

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
let home: string;
let remote: string;
let repo: string;
let workspace: Workspace;
let service: WorktreeService;
let parentId: ProjectId;
let inputs: { terminalId: TerminalId; data: string }[];

const git = async (cwd: string, ...args: string[]): Promise<string> => {
  const result = await runGit(cwd, args, { readOnly: false });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  }
  return result.stdout.trim();
};

const commit = async (cwd: string, file: string, content: string, message: string): Promise<void> => {
  await writeFile(path.join(cwd, file), content);
  await git(cwd, 'add', '--', file);
  await git(cwd, 'commit', '-q', '-m', message);
};

const project = (projectId: ProjectId): Project => {
  const found = workspace.state.projects.find((candidate) => candidate.id === projectId);
  if (found === undefined) {
    throw new Error(`no project ${projectId}`);
  }
  return found;
};

const updateSettings = async (change: (settings: Settings) => Settings): Promise<void> => {
  await workspace.execute('settings.update', { settings: change(workspace.state.settings) });
};

const setWorktreeSettings = async (change: Partial<WorktreeSettings>): Promise<void> => {
  await service.setSettings(parentId, { ...project(parentId).worktreeSettings, ...change });
};

const create = (
  overrides: Partial<Parameters<WorktreeService['create']>[0]> = {},
  options: Parameters<WorktreeService['create']>[1] = { background: false },
) =>
  service.create(
    {
      parentId,
      name: null,
      base: null,
      branch: { kind: 'new', name: null },
      note: '',
      runSetup: false,
      ...overrides,
    },
    options,
  );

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
  directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mipa-worktrees-')));
  home = path.join(directory, 'home');
  remote = path.join(directory, 'remote.git');
  repo = path.join(directory, 'app');
  await git(directory, 'init', '-q', '--bare', '-b', 'main', remote);
  await git(directory, 'clone', '-q', remote, repo);
  await git(repo, 'checkout', '-q', '-b', 'main');
  await commit(repo, 'a.txt', 'a\n', 'First');
  await git(repo, 'push', '-q', '-u', 'origin', 'main');
  await git(repo, 'remote', 'set-head', 'origin', 'main');
  workspace = new Workspace(emptyWorkspace());
  parentId = (await workspace.execute('project.add', { rootPath: repo })).projectId;
  inputs = [];
  let counter = 0;
  service = new WorktreeService({
    workspace,
    input: (terminalId, data) => inputs.push({ terminalId, data }),
    isBusy: () => false,
    newId: () => `id-${++counter}-${randomUUID()}`,
    homeDirectory: home,
    random: () => 0,
    log: () => undefined,
  });
});

afterEach(async () => {
  service.dispose();
  await rm(directory, { recursive: true, force: true });
});

describe('creating a worktree', () => {
  it('creates a generated worktree from the remote default branch, nested under the repository folder', async () => {
    const { projectId, notices } = await create({ note: 'try things' });
    const created = project(projectId);
    const worktreePath = path.join(home, 'mipa', 'workspaces', 'app', 'abalone');
    expect(created).toMatchObject({
      name: 'Abalone',
      rootPath: worktreePath,
      baseRef: 'origin/main',
      worktree: { parentId, note: 'try things', preserveBranch: false },
    });
    expect(notices).toEqual([]);
    expect(workspace.state.activeProjectId).toBe(projectId);
    expect(workspace.state.ungroupedProjectIds).toEqual([parentId]);
    expect(await git(worktreePath, 'symbolic-ref', '--short', 'HEAD')).toBe('abalone');
    expect(await git(worktreePath, 'config', '--get', 'branch.abalone.base')).toBe('refs/remotes/origin/main');
    expect(await git(worktreePath, 'config', '--get', 'push.autoSetupRemote')).toBe('true');
    expect(project(parentId).worktreeSettings.usedNames).toEqual(['abalone']);
    expect(service.creations).toEqual([]);
  });

  it('tells the folder of the worktrees of a repository, when they are nested', async () => {
    expect(await service.worktreesFolder(parentId)).toBe(path.join(home, 'mipa', 'workspaces', 'app'));
    const { projectId } = await create();
    expect(await service.worktreesFolder(projectId)).toBeNull();
    await workspace.execute('settings.update', {
      settings: { ...workspace.state.settings, workspaces: { ...workspace.state.settings.workspaces, nest: false } },
    });
    expect(await service.worktreesFolder(parentId)).toBeNull();
  });

  it('skips taken folders and branches, and prefixes branches with the git username', async () => {
    await git(repo, 'config', 'user.username', 'ada');
    await git(repo, 'branch', 'ada/abalone');
    const { projectId } = await create();
    expect(project(projectId).name).toBe('Abalone-2');
    expect(await git(project(projectId).rootPath, 'symbolic-ref', '--short', 'HEAD')).toBe('ada/abalone-2');
  });

  it('checks out an existing branch and keeps it on delete', async () => {
    await git(repo, 'branch', 'topic');
    const { projectId } = await create({ branch: { kind: 'existing', name: 'topic' } });
    expect(project(projectId).worktree?.preserveBranch).toBe(true);
    expect((await runGit(repo, ['config', '--get', 'branch.topic.base'])).code).not.toBe(0);
    await expect(create({ branch: { kind: 'existing', name: 'topic' } })).rejects.toThrow(/already checked out/);
    expect(service.creations).toHaveLength(1);
    expect(service.creations[0]?.error).toMatch(/already checked out/);
    const outcome = await service.delete(projectId, false);
    expect(outcome).toMatchObject({ kind: 'deleted', branch: 'preserved', branchName: 'topic' });
    expect(await git(repo, 'branch', '--list', 'topic')).toContain('topic');
  });

  it('opens a Setup terminal that runs the setup script with the worktree variables', async () => {
    await setWorktreeSettings({ setupScript: 'echo "$MIPA_WORKSPACE_NAME" > setup-ran' });
    const { projectId } = await create({ name: 'fix login', runSetup: true });
    const created = project(projectId);
    const setup = created.tabs.find((tab) => tab.name === 'Setup');
    expect(created.activeTabId).toBe(setup?.id);
    const pane = setup === undefined ? undefined : layoutPanes(setup.root)[0];
    expect(pane?.content).toMatchObject({ kind: 'terminal', cwd: created.rootPath });
    expect(inputs).toHaveLength(1);
    const runner = /^'(.+)' && exit\r$/.exec(inputs[0]?.data ?? '')?.[1] ?? '';
    expect(runner).toContain(path.join('.git', 'worktrees'));
    expect(spawnSync(runner, { encoding: 'utf8' }).status).toBe(0);
    expect(await readFile(path.join(created.rootPath, 'setup-ran'), 'utf8')).toBe('fix login\n');
  });

  it('runs the setup script in the background when an agent creates the worktree', async () => {
    await setWorktreeSettings({ setupScript: 'true' });
    const { projectId } = await create({ name: 'agent work', runSetup: true }, { background: true });
    const created = project(projectId);
    expect(created.tabs.map((tab) => tab.name)).toEqual([null, 'Setup']);
    expect(created.activeTabId).toBe(created.tabs[0]?.id);
    expect(workspace.state.activeProjectId).toBe(parentId);
    expect(inputs).toHaveLength(1);
  });

  it.each([
    { outcome: 'success', script: 'true', stays: false },
    { outcome: 'an error', script: 'exit 3', stays: true },
    { outcome: 'a signal', script: 'kill -INT $$', stays: true },
  ])('leaves the Setup shell after $outcome only when the script exits with 0', async ({ script, stays }) => {
    const runner = path.join(directory, 'runner.sh');
    await writeFile(runner, setupRunner(script, { MIPA_WORKTREE_PATH: directory }), { mode: 0o755 });
    const command = setupCommand(runner);
    expect(command.endsWith('\r')).toBe(true);
    const shell = spawnSync('bash', ['-c', `${command.slice(0, -1)}\necho still-open`], { encoding: 'utf8' });
    expect(shell.stdout.includes('still-open')).toBe(stays);
  });

  it('fast-forwards the local main when asked, and otherwise says how far behind it is', async () => {
    const other = path.join(directory, 'other');
    await git(directory, 'clone', '-q', remote, other);
    await commit(other, 'b.txt', 'b\n', 'Second');
    await git(other, 'push', '-q', 'origin', 'main');
    const behind = await create();
    expect(behind.notices).toEqual([{ kind: 'mainBehind', branch: 'main', behind: 1 }]);
    await updateSettings((settings) => ({
      ...settings,
      workspaces: { ...settings.workspaces, keepMainUpToDate: true },
    }));
    const updated = await create();
    expect(updated.notices).toEqual([{ kind: 'mainUpdated', branch: 'main' }]);
    expect(await git(repo, 'rev-parse', 'main')).toBe(await git(other, 'rev-parse', 'main'));
  });
});

describe('deleting a worktree', () => {
  it('removes a clean worktree with its merged branch, and goes back to its project', async () => {
    const { projectId } = await create();
    const worktreePath = project(projectId).rootPath;
    const outcome = await service.delete(projectId, false);
    expect(outcome).toEqual({ kind: 'deleted', name: 'Abalone', branch: 'deleted', branchName: 'abalone' });
    expect(await pathExists(worktreePath)).toBe(false);
    expect(workspace.state.projects.map((candidate) => candidate.id)).toEqual([parentId]);
    expect(workspace.state.activeProjectId).toBe(parentId);
  });

  it('refuses to lose changes unless forced, and reports them first', async () => {
    const { projectId } = await create();
    const worktreePath = project(projectId).rootPath;
    await writeFile(path.join(worktreePath, 'a.txt'), 'changed\n');
    await writeFile(path.join(worktreePath, 'notes.txt'), 'local\n');
    expect(await service.loss(projectId)).toEqual({
      changes: 1,
      localOnly: ['notes.txt'],
      localOnlyCount: 1,
      conflict: false,
    });
    expect(await service.delete(projectId, false)).toMatchObject({ kind: 'failed', reason: 'changes' });
    expect(await service.delete(projectId, true)).toMatchObject({ kind: 'deleted', branch: 'deleted' });
  });

  it('keeps an unmerged branch, deletes a squash-merged one', async () => {
    const kept = await create();
    await commit(project(kept.projectId).rootPath, 'k.txt', 'k\n', 'Kept work');
    expect(await service.delete(kept.projectId, false)).toMatchObject({ branch: 'kept', branchName: 'abalone' });
    await service.deleteBranch(parentId, 'abalone');
    expect(await git(repo, 'branch', '--list', 'abalone')).toBe('');

    const squashed = await create();
    const squashedPath = project(squashed.projectId).rootPath;
    await commit(squashedPath, 's.txt', 's\n', 'Work');
    await commit(squashedPath, 's.txt', 's2\n', 'More work');
    await writeFile(path.join(repo, 's.txt'), 's2\n');
    await git(repo, 'add', 's.txt');
    await git(repo, 'commit', '-q', '-m', 'Squashed');
    await git(repo, 'push', '-q', 'origin', 'main');
    expect(await service.delete(squashed.projectId, false)).toMatchObject({ branch: 'deleted' });
  });

  it('refuses to delete the project itself, and removing the project forgets its worktrees', async () => {
    await expect(service.delete(parentId, false)).rejects.toThrow(/main worktree/);
    const { projectId } = await create();
    await expect(workspace.execute('project.remove', { projectId })).rejects.toThrow(/Delete a worktree/);
    await workspace.execute('project.remove', { projectId: parentId });
    expect(workspace.state.projects).toEqual([]);
  });
});

describe('cleanup', () => {
  it('deletes unchanged worktrees only when the rule is on, and spares edited ones', async () => {
    const unchanged = await create();
    const edited = await create();
    await writeFile(path.join(project(edited.projectId).rootPath, 'draft.txt'), 'draft\n');
    expect(await service.runCleanup()).toEqual({ deleted: [], failed: [], keptBranches: [] });
    await updateSettings((settings) => ({
      ...settings,
      workspaces: {
        ...settings.workspaces,
        cleanup: { deleteMerged: false, deleteUnchanged: true, inactiveDays: null },
      },
    }));
    expect(await service.runCleanup()).toEqual({ deleted: ['Abalone'], failed: [], keptBranches: [] });
    expect(workspace.state.projects.map((candidate) => candidate.id)).toEqual([parentId, edited.projectId]);
    expect(unchanged.projectId).not.toBe(edited.projectId);
  });

  it('deletes a merged worktree once its commits are pushed to its base, and keeps an unmerged one', async () => {
    const merged = await create();
    const mergedPath = project(merged.projectId).rootPath;
    await commit(mergedPath, 'b.txt', 'b\n', 'Second');
    const unmerged = await create();
    await commit(project(unmerged.projectId).rootPath, 'c.txt', 'c\n', 'Third');
    await git(repo, 'merge', '-q', '--ff-only', await git(mergedPath, 'symbolic-ref', '--short', 'HEAD'));
    await git(repo, 'push', '-q', 'origin', 'main');
    await updateSettings((settings) => ({
      ...settings,
      workspaces: {
        ...settings.workspaces,
        cleanup: { deleteMerged: true, deleteUnchanged: false, inactiveDays: null },
      },
    }));
    expect(await service.runCleanup()).toEqual({ deleted: ['Abalone'], failed: [], keptBranches: [] });
    expect(workspace.state.projects.map((candidate) => candidate.id)).toEqual([parentId, unmerged.projectId]);
  });
});

describe('worktrees removed outside mipa', () => {
  it('forgets a worktree whose folder is gone, goes back to its project and tells who listens', async () => {
    const gone = await create();
    const kept = await create();
    const forgotten: (readonly string[])[] = [];
    service.subscribeForgotten((names) => forgotten.push(names));
    await workspace.execute('project.activate', { projectId: gone.projectId });
    await git(repo, 'worktree', 'remove', project(gone.projectId).rootPath);
    expect(await service.forgetMissing()).toEqual(['Abalone']);
    expect(workspace.state.projects.map((candidate) => candidate.id)).toEqual([parentId, kept.projectId]);
    expect(workspace.state.activeProjectId).toBe(parentId);
    expect(forgotten).toEqual([['Abalone']]);
    expect(await git(repo, 'branch', '--list', 'abalone')).toContain('abalone');
    expect(await service.forgetMissing()).toEqual([]);
  });

  it('keeps the worktrees while their repository itself is unreachable', async () => {
    const { projectId } = await create();
    await rm(project(projectId).rootPath, { recursive: true, force: true });
    const moved = path.join(directory, 'moved');
    await rename(repo, moved);
    expect(await service.forgetMissing()).toEqual([]);
    await rename(moved, repo);
    expect(await service.forgetMissing()).toEqual(['Abalone']);
  });

  it('notices a worktree folder removed while running, but not one deleted through mipa', async () => {
    const deleted = await create();
    const removed = await create();
    const forgotten: (readonly string[])[] = [];
    service.subscribeForgotten((names) => forgotten.push(names));
    service.start();
    await vi.waitFor(() => expect(service.forgetMissing()).resolves.toEqual([]));
    await service.delete(deleted.projectId, false);
    const { name, rootPath } = project(removed.projectId);
    await git(repo, 'worktree', 'remove', rootPath);
    await vi.waitFor(() => expect(forgotten).toEqual([[name]]), { timeout: 3000 });
    expect(workspace.state.projects.map((candidate) => candidate.id)).toEqual([parentId]);
  });
});
