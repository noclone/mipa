import { spawn } from 'node:child_process';
import { type FSWatcher, watch } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type CleanupReport,
  type CreateWorktreeRequest,
  DEFAULT_TODO_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  PaneId,
  type Project,
  ProjectId,
  TerminalId,
  type WorkspaceEvent,
  type WorkspaceState,
  type WorktreeContext,
  type WorktreeCreation,
  WorktreeCreationId,
  type WorktreeCreationStep,
  type WorktreeDeleteOutcome,
  type WorktreeLoss,
  type WorktreeNotice,
  type WorktreeSettings,
} from '@mipa/protocol';
import { CommandError } from '../errors';
import { runGit } from '../git-command';
import { newTab, requireProject } from '../tabs';
import type { Workspace } from '../workspace';
import { type CleanupCandidate, cleanupVerdict } from './cleanup';
import {
  branchNameFor,
  folderName,
  generatedName,
  InvalidWorktreeNameError,
  MAX_NAME_ATTEMPTS,
  prefixOf,
  withAttempt,
} from './names';
import {
  addExistingBranchWorktree,
  addNewBranchWorktree,
  chooseBase,
  commitsBeyond,
  commitsSinceCreation,
  currentBranchOf,
  deleteBranch,
  deleteFailureOf,
  fastForwardLocalBase,
  forceDeleteBranch,
  gitPath,
  gitUsername,
  isBranchMerged,
  listWorktrees,
  localBaseState,
  localBranchExists,
  mainWorktreePath,
  pathExists,
  projectPrefix,
  qualifyBase,
  refreshBase,
  remoteBranchExists,
  removeWorktree,
  repositoryDefaultBase,
  shortRef,
  unpushedCommits,
  worktreeLoss,
} from './worktree-git';

export const DEFAULT_WORKSPACE_DIRECTORY = path.join('mipa', 'workspaces');
export const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const MISSING_CHECK_DELAY_MS = 300;
const ARCHIVE_TIMEOUT_MS = 5 * 60 * 1000;
const OUTPUT_TAIL = 4000;

export interface WorktreeServiceOptions {
  readonly workspace: Workspace;
  readonly input: (terminalId: TerminalId, data: string) => void;
  readonly isBusy: (projectId: ProjectId) => boolean;
  readonly newId: () => string;
  readonly now?: () => number;
  readonly homeDirectory?: string;
  readonly random?: () => number;
  readonly log?: (message: string) => void;
}

export interface CreateOptions {
  readonly background: boolean;
}

export type CreationsListener = (creations: readonly WorktreeCreation[]) => void;

export type ForgottenListener = (names: readonly string[]) => void;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

export const scriptEnvironment = (rootPath: string, worktreePath: string, name: string): Record<string, string> => ({
  MIPA_ROOT_PATH: rootPath,
  MIPA_WORKTREE_PATH: worktreePath,
  MIPA_WORKSPACE_NAME: name,
});

export const setupRunner = (script: string, environment: Record<string, string>): string =>
  [
    '#!/usr/bin/env bash',
    ...Object.entries(environment).map(([key, value]) => `export ${key}=${quote(value)}`),
    'cd "$MIPA_WORKTREE_PATH" || exit 1',
    script,
    '',
  ].join('\n');

export const setupCommand = (runner: string): string => `${quote(runner)} && exit\r`;

const runScript = (
  script: string,
  cwd: string,
  environment: Record<string, string>,
): Promise<{ code: number | null; output: string }> =>
  new Promise((resolve) => {
    const child = spawn('bash', ['-c', script], {
      cwd,
      env: { ...process.env, ...environment },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: ARCHIVE_TIMEOUT_MS,
    });
    let output = '';
    const collect = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) => resolve({ code: null, output: error.message }));
    child.on('close', (code) => resolve({ code, output }));
  });

export class WorktreeService {
  readonly #options: WorktreeServiceOptions;
  readonly #workspace: Workspace;
  readonly #creations = new Map<WorktreeCreationId, WorktreeCreation>();
  readonly #listeners = new Set<CreationsListener>();
  readonly #forgottenListeners = new Set<ForgottenListener>();
  readonly #deleting = new Set<ProjectId>();
  readonly #watchers = new Map<string, FSWatcher>();
  #watchedWorktrees: string | null = null;
  #missingCheck: Promise<string[]> = Promise.resolve([]);
  #missingTimer: NodeJS.Timeout | null = null;
  #disposed = false;
  readonly #repositoryLocks = new Map<string, Promise<unknown>>();
  #cleanupTimer: NodeJS.Timeout | null = null;
  #cleaning: Promise<CleanupReport> | null = null;
  #unsubscribe: (() => void) | null = null;

  constructor(options: WorktreeServiceOptions) {
    this.#options = options;
    this.#workspace = options.workspace;
  }

  start(): void {
    let rules = JSON.stringify(this.#workspace.state.settings.workspaces.cleanup);
    this.#unsubscribe = this.#workspace.subscribeCommits((state) => {
      const next = JSON.stringify(state.settings.workspaces.cleanup);
      if (next !== rules) {
        rules = next;
        void this.#scheduledCleanup();
      }
      void this.#watchWorktreeFolders(false);
    });
    this.#cleanupTimer = setInterval(() => {
      void this.forgetMissing();
      void this.#scheduledCleanup();
    }, CLEANUP_INTERVAL_MS);
    this.#cleanupTimer.unref();
    void this.forgetMissing();
    void this.#watchWorktreeFolders(false);
    void this.#scheduledCleanup();
  }

  dispose(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    if (this.#cleanupTimer !== null) {
      clearInterval(this.#cleanupTimer);
      this.#cleanupTimer = null;
    }
    if (this.#missingTimer !== null) {
      clearTimeout(this.#missingTimer);
      this.#missingTimer = null;
    }
    this.#disposed = true;
    this.#closeWatchers();
    this.#listeners.clear();
    this.#forgottenListeners.clear();
  }

  get creations(): WorktreeCreation[] {
    return [...this.#creations.values()];
  }

  subscribe(listener: CreationsListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  subscribeForgotten(listener: ForgottenListener): () => void {
    this.#forgottenListeners.add(listener);
    return () => this.#forgottenListeners.delete(listener);
  }

  forgetMissing(): Promise<string[]> {
    const run = this.#missingCheck.then(() => this.#forgetMissing());
    this.#missingCheck = run.catch((error: unknown) => {
      this.#log(`checking the worktree folders failed: ${messageOf(error)}`);
      return [];
    });
    return run;
  }

  dismissCreation(creationId: WorktreeCreationId): void {
    if (this.#creations.delete(creationId)) {
      this.#notify();
    }
  }

  async context(parentId: ProjectId): Promise<WorktreeContext> {
    const parent = this.#parent(parentId);
    const [main, defaultBase, username] = await Promise.all([
      mainWorktreePath(parent.rootPath).catch(() => parent.rootPath),
      repositoryDefaultBase(parent.rootPath),
      gitUsername(parent.rootPath),
    ]);
    return {
      repositoryName: path.basename(main),
      defaultBase: parent.worktreeSettings.baseRef ?? defaultBase,
      username,
      suggestedName: generatedName(this.#usedNames(parent), this.#options.random),
    };
  }

  async worktreesFolder(projectId: ProjectId): Promise<string | null> {
    const project = requireProject(this.#workspace.state, projectId);
    const settings = this.#workspace.state.settings.workspaces;
    if (project.worktree !== null || !settings.nest) {
      return null;
    }
    const main = await mainWorktreePath(project.rootPath).catch(() => null);
    return main === null
      ? null
      : path.join(this.#workspaceDirectory(settings.directory, project.rootPath), path.basename(main));
  }

  async create(
    request: CreateWorktreeRequest,
    options: CreateOptions = { background: false },
  ): Promise<{ projectId: ProjectId; notices: WorktreeNotice[] }> {
    const parent = this.#parent(request.parentId);
    const typed = request.name === null || request.name.trim() === '' ? null : request.name.trim();
    const displayName =
      typed ??
      (request.branch.kind === 'existing'
        ? request.branch.name
        : generatedName(this.#usedNames(parent), this.#options.random));
    const creation: WorktreeCreation = {
      id: WorktreeCreationId.parse(this.#options.newId()),
      parentId: parent.id,
      name: displayName,
      step: 'preparing',
      error: null,
    };
    this.#creations.set(creation.id, creation);
    this.#notify();
    try {
      const created = await this.#create(parent, request, displayName, typed === null, options, (step) =>
        this.#step(creation.id, step),
      );
      this.#creations.delete(creation.id);
      this.#notify();
      return created;
    } catch (error) {
      const message = error instanceof InvalidWorktreeNameError ? error.message : messageOf(error);
      const current = this.#creations.get(creation.id);
      if (current !== undefined) {
        this.#creations.set(creation.id, { ...current, error: message });
        this.#notify();
      }
      throw error instanceof CommandError ? error : new CommandError('conflict', message);
    }
  }

  async loss(projectId: ProjectId): Promise<WorktreeLoss> {
    const project = this.#worktree(projectId);
    return await worktreeLoss(await this.#worktreePath(project));
  }

  async delete(projectId: ProjectId, force: boolean): Promise<WorktreeDeleteOutcome> {
    const project = this.#worktree(projectId);
    this.#deleting.add(project.id);
    try {
      return await this.#delete(project, force);
    } finally {
      this.#deleting.delete(project.id);
    }
  }

  async #delete(project: Project, force: boolean): Promise<WorktreeDeleteOutcome> {
    const parent = this.#parentOf(project);
    const worktreePath = await this.#worktreePath(project);
    const archive = parent.worktreeSettings.archiveScript.trim();
    if (archive !== '' && (await pathExists(worktreePath))) {
      const result = await runScript(
        archive,
        worktreePath,
        scriptEnvironment(await mainWorktreePath(parent.rootPath), worktreePath, project.name),
      );
      if (result.code !== 0 && !force) {
        return {
          kind: 'failed',
          name: project.name,
          reason: 'archiveFailed',
          detail: result.output.trim() || null,
        };
      }
    }
    const branch = (await pathExists(worktreePath)) ? await currentBranchOf(worktreePath) : null;
    const removed = await removeWorktree(parent.rootPath, worktreePath, force);
    if (removed.code !== 0) {
      return {
        kind: 'failed',
        name: project.name,
        reason: deleteFailureOf(removed.stderr),
        detail: removed.stderr.trim() || null,
      };
    }
    await this.#workspace.update((state) => this.#removalEvents(state, project.id, parent.id));
    if (branch === null) {
      return { kind: 'deleted', name: project.name, branch: 'none', branchName: null };
    }
    if (project.worktree?.preserveBranch === true) {
      return { kind: 'deleted', name: project.name, branch: 'preserved', branchName: branch };
    }
    return {
      kind: 'deleted',
      name: project.name,
      branch: await deleteBranch(parent.rootPath, branch),
      branchName: branch,
    };
  }

  async deleteBranch(parentId: ProjectId, branch: string): Promise<void> {
    const parent = this.#parent(parentId);
    try {
      await forceDeleteBranch(parent.rootPath, branch);
    } catch (error) {
      throw new CommandError('conflict', messageOf(error));
    }
  }

  async setNote(projectId: ProjectId, note: string): Promise<void> {
    const project = this.#worktree(projectId);
    const worktree = project.worktree;
    if (worktree === null) {
      return;
    }
    await this.#workspace.update(() => [
      { type: 'project.worktreeChanged', projectId: project.id, worktree: { ...worktree, note } },
    ]);
  }

  async setSettings(projectId: ProjectId, settings: WorktreeSettings): Promise<void> {
    this.#parent(projectId);
    await this.#workspace.update(() => [{ type: 'project.worktreeSettingsChanged', projectId, settings }]);
  }

  runCleanup(): Promise<CleanupReport> {
    if (this.#cleaning !== null) {
      return this.#cleaning;
    }
    const run = this.#cleanup().finally(() => {
      this.#cleaning = null;
    });
    this.#cleaning = run;
    return run;
  }

  async #scheduledCleanup(): Promise<void> {
    const rules = this.#workspace.state.settings.workspaces.cleanup;
    if (!rules.deleteMerged && !rules.deleteUnchanged && rules.inactiveDays === null) {
      return;
    }
    try {
      const report = await this.runCleanup();
      if (report.deleted.length > 0 || report.failed.length > 0) {
        this.#log(
          `worktree cleanup deleted ${report.deleted.join(', ') || 'nothing'}, failed ${report.failed.join(', ') || 'nothing'}`,
        );
      }
    } catch (error) {
      this.#log(`worktree cleanup failed: ${messageOf(error)}`);
    }
  }

  async #cleanup(): Promise<CleanupReport> {
    const report: { deleted: string[]; failed: string[]; keptBranches: string[] } = {
      deleted: [],
      failed: [],
      keptBranches: [],
    };
    const state = this.#workspace.state;
    const rules = state.settings.workspaces.cleanup;
    for (const project of state.projects) {
      if (project.worktree === null || this.#options.isBusy(project.id)) {
        continue;
      }
      const candidate = await this.#candidate(state, project).catch(() => null);
      if (candidate === null || cleanupVerdict(candidate, rules, this.#now()) === null) {
        continue;
      }
      const outcome = await this.delete(project.id, false).catch((error: unknown) => ({
        kind: 'failed' as const,
        name: project.name,
        reason: 'other' as const,
        detail: messageOf(error),
      }));
      if (outcome.kind === 'deleted') {
        report.deleted.push(outcome.name);
        if (outcome.branch === 'kept' && outcome.branchName !== null) {
          report.keptBranches.push(outcome.branchName);
        }
      } else {
        report.failed.push(outcome.name);
      }
    }
    return report;
  }

  async #candidate(state: WorkspaceState, project: Project): Promise<CleanupCandidate | null> {
    const worktreePath = await this.#worktreePath(project);
    if (!(await pathExists(worktreePath))) {
      return null;
    }
    const parent = this.#parentOf(project);
    const branch = await currentBranchOf(worktreePath);
    const status = await runGit(worktreePath, ['status', '--porcelain', '--untracked-files=normal']);
    const configuredBase =
      branch === null ? null : (await runGit(worktreePath, ['config', '--get', `branch.${branch}.base`])).stdout.trim();
    const base = configuredBase || (await repositoryDefaultBase(parent.rootPath));
    const lastActivity = Math.max(
      project.worktree?.createdAt ?? 0,
      ...state.conversations
        .filter((conversation) => conversation.projectId === project.id)
        .map((conversation) => conversation.lastActiveAt),
    );
    return {
      edited: status.code !== 0 || status.stdout.trim() !== '',
      commitsBeyondBase: base === null ? null : await commitsBeyond(worktreePath, base),
      ownCommits: branch === null ? null : await commitsSinceCreation(worktreePath, branch),
      merged: branch === null ? false : await isBranchMerged(parent.rootPath, branch),
      unpushed: await unpushedCommits(worktreePath),
      lastActivity,
    };
  }

  async #create(
    parent: Project,
    request: CreateWorktreeRequest,
    displayName: string,
    generated: boolean,
    options: CreateOptions,
    step: (step: WorktreeCreationStep) => void,
  ): Promise<{ projectId: ProjectId; notices: WorktreeNotice[] }> {
    const root = parent.rootPath;
    const [main, prefix] = await Promise.all([mainWorktreePath(root), projectPrefix(root)]);
    const settings = this.#workspace.state.settings.workspaces;
    const directory = this.#workspaceDirectory(settings.directory, root);
    const container = settings.nest ? path.join(directory, path.basename(main)) : directory;
    const notices: WorktreeNotice[] = [];
    const baseFolder = generated ? folderName(displayName).toLowerCase() : folderName(displayName);

    if (request.branch.kind === 'existing') {
      const branch = request.branch.name;
      if (!(await localBranchExists(root, branch))) {
        throw new CommandError('not_found', `Branch "${branch}" does not exist locally.`);
      }
      const checkout = (await listWorktrees(root)).find((entry) => entry.branch === branch);
      if (checkout !== undefined) {
        throw new CommandError('conflict', `Branch "${branch}" is already checked out in ${checkout.path}.`);
      }
      return await this.#locked(main, async () => {
        const folder = await this.#freeFolder(container, baseFolder, async () => false);
        step('creating');
        const worktreePath = path.join(container, folder.name);
        await mkdir(container, { recursive: true });
        await addExistingBranchWorktree(root, worktreePath, branch);
        return {
          projectId: await this.#finish(parent, request, worktreePath, prefix, displayName, folder.attempt, {
            preserveBranch: true,
            baseRef: null,
            generated: false,
            main,
            background: options.background,
            step,
          }),
          notices,
        };
      });
    }

    const chosen = await chooseBase(root, request.base, parent.worktreeSettings.baseRef);
    if (chosen === null) {
      throw new CommandError(
        'conflict',
        'Could not resolve a default base ref for this repo. Pick a base branch explicitly and try again.',
      );
    }
    const qualified = await qualifyBase(root, chosen);
    if (qualified === null) {
      throw new CommandError('not_found', `Base ref "${chosen}" was not found.`);
    }
    step('fetching');
    const refreshed = await refreshBase(root, qualified).catch((error: unknown) => {
      throw new CommandError('conflict', messageOf(error));
    });
    if (refreshed.kind === 'localFallback') {
      notices.push({ kind: 'localBase', remoteRef: shortRef(refreshed.remoteRef), localRef: shortRef(refreshed.ref) });
    }
    const username = settings.branchPrefix.kind === 'gitUsername' ? await gitUsername(root) : null;
    const branchPrefix = prefixOf(settings.branchPrefix, username);
    const explicitBranch = request.branch.name;
    if (explicitBranch?.startsWith('-')) {
      throw new CommandError('invalid_params', 'Branch name must not start with "-"');
    }
    return await this.#locked(main, async () => {
      const branchTaken = async (candidate: string): Promise<boolean> =>
        (await localBranchExists(root, candidate)) || (await remoteBranchExists(root, candidate));
      const folder = await this.#freeFolder(container, baseFolder, async (name) =>
        explicitBranch === null ? branchTaken(branchNameFor(name, branchPrefix)) : false,
      );
      const branch = explicitBranch ?? branchNameFor(folder.name, branchPrefix);
      if (explicitBranch !== null) {
        if ((await runGit(root, ['check-ref-format', '--branch', branch])).code !== 0) {
          throw new CommandError('invalid_params', `"${branch}" is not a valid branch name.`);
        }
        if (await localBranchExists(root, branch)) {
          throw new CommandError(
            'conflict',
            `Branch "${branch}" already exists locally. Pick a different worktree name.`,
          );
        }
        if (await remoteBranchExists(root, branch)) {
          throw new CommandError(
            'conflict',
            `Branch "${branch}" already exists on a remote. Pick a different worktree name.`,
          );
        }
      }
      step('creating');
      const worktreePath = path.join(container, folder.name);
      await mkdir(container, { recursive: true });
      try {
        await addNewBranchWorktree(root, worktreePath, branch, refreshed.ref);
      } catch (error) {
        throw new CommandError('conflict', messageOf(error));
      }
      if (refreshed.ref.startsWith('refs/remotes/')) {
        const update = settings.keepMainUpToDate
          ? await fastForwardLocalBase(root, refreshed.ref)
          : await localBaseState(root, refreshed.ref);
        if (update.kind === 'updated') {
          notices.push({ kind: 'mainUpdated', branch: update.branch });
        } else if (update.kind === 'skipped') {
          notices.push({ kind: 'mainNotUpdated', branch: update.branch, reason: update.reason });
        } else if (update.kind === 'behind') {
          notices.push({ kind: 'mainBehind', branch: update.branch, behind: update.behind });
        }
      }
      try {
        return {
          projectId: await this.#finish(parent, request, worktreePath, prefix, displayName, folder.attempt, {
            preserveBranch: false,
            baseRef: shortRef(refreshed.ref),
            generated,
            main,
            background: options.background,
            step,
          }),
          notices,
        };
      } catch (error) {
        const cleaned = await removeWorktree(root, worktreePath, true);
        await runGit(root, ['branch', '-D', '--', branch], { readOnly: false });
        throw new CommandError(
          'conflict',
          cleaned.code === 0
            ? messageOf(error)
            : `${messageOf(error)} (cleanup also failed — the partially created worktree at "${worktreePath}" may need manual removal)`,
        );
      }
    });
  }

  async #finish(
    parent: Project,
    request: CreateWorktreeRequest,
    worktreePath: string,
    prefix: string,
    displayName: string,
    attempt: number,
    details: {
      preserveBranch: boolean;
      baseRef: string | null;
      generated: boolean;
      main: string;
      background: boolean;
      step: (step: WorktreeCreationStep) => void;
    },
  ): Promise<ProjectId> {
    const projectId = ProjectId.parse(this.#options.newId());
    const name = withAttempt(displayName, attempt);
    const rootPath = prefix === '' ? worktreePath : path.join(worktreePath, prefix).replace(/\/$/, '');
    const script = parent.worktreeSettings.setupScript.trim();
    const runSetup = request.runSetup && script !== '';
    const terminalId = runSetup ? TerminalId.parse(this.#options.newId()) : null;
    let runner: string | null = null;
    if (runSetup) {
      details.step('settingUp');
      runner = await gitPath(worktreePath, 'mipa/setup-runner.sh');
      await mkdir(path.dirname(runner), { recursive: true });
      await writeFile(runner, setupRunner(script, scriptEnvironment(details.main, worktreePath, name)), {
        mode: 0o755,
      });
      await chmod(runner, 0o755);
    }
    const tab = newTab({ newId: this.#options.newId }, null);
    const setupTab =
      terminalId === null
        ? null
        : newTab({ newId: this.#options.newId }, 'Setup', {
            kind: 'pane',
            id: PaneId.parse(this.#options.newId()),
            content: { kind: 'terminal', terminalId, cwd: worktreePath },
          });
    await this.#workspace.update((state) => {
      const current = requireProject(state, parent.id);
      const used = details.generated
        ? [...current.worktreeSettings.usedNames, withAttempt(displayName, attempt).toLowerCase()]
        : current.worktreeSettings.usedNames;
      const events: WorkspaceEvent[] = [
        {
          type: 'project.worktreeAdded',
          project: {
            id: projectId,
            name,
            rootPath,
            tabs: setupTab === null ? [tab] : [tab, setupTab],
            activeTabId: details.background ? tab.id : (setupTab?.id ?? tab.id),
            baseRef: details.baseRef,
            worktree: {
              parentId: parent.id,
              note: request.note.trim(),
              preserveBranch: details.preserveBranch,
              createdAt: this.#now(),
            },
            worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
            todos: [],
            todoSettings: DEFAULT_TODO_SETTINGS,
          },
        },
      ];
      if (!details.background) {
        events.push({ type: 'project.activated', projectId });
      }
      if (details.generated) {
        events.push({
          type: 'project.worktreeSettingsChanged',
          projectId: parent.id,
          settings: { ...current.worktreeSettings, usedNames: used },
        });
      }
      return events;
    });
    if (terminalId !== null && runner !== null) {
      this.#options.input(terminalId, setupCommand(runner));
    }
    return projectId;
  }

  async #freeFolder(
    container: string,
    base: string,
    branchTaken: (name: string) => Promise<boolean>,
  ): Promise<{ name: string; attempt: number }> {
    const projects = this.#workspace.state.projects;
    for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt++) {
      const name = withAttempt(base, attempt);
      const target = path.join(container, name);
      if (
        !(await pathExists(target)) &&
        !projects.some((project) => project.rootPath === target || project.rootPath.startsWith(`${target}/`)) &&
        !(await branchTaken(name))
      ) {
        return { name, attempt };
      }
    }
    throw new CommandError(
      'conflict',
      `Could not find an available worktree name for "${base}". Pick a different worktree name.`,
    );
  }

  async #locked<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.#repositoryLocks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(run);
    const settled = next.catch(() => undefined);
    this.#repositoryLocks.set(key, settled);
    try {
      return await next;
    } finally {
      if (this.#repositoryLocks.get(key) === settled) {
        this.#repositoryLocks.delete(key);
      }
    }
  }

  async #forgetMissing(): Promise<string[]> {
    const missing: Project[] = [];
    for (const project of this.#workspace.state.projects) {
      if (project.worktree === null || this.#deleting.has(project.id)) {
        continue;
      }
      const parent = this.#parentOf(project);
      if ((await pathExists(parent.rootPath)) && !(await pathExists(await this.#worktreePath(project)))) {
        missing.push(project);
      }
    }
    if (missing.length === 0) {
      return [];
    }
    const forgotten: string[] = [];
    await this.#workspace.update((state) =>
      missing.flatMap((project) => {
        const parentId = project.worktree?.parentId;
        if (parentId === undefined || this.#deleting.has(project.id)) {
          return [];
        }
        const events = this.#removalEvents(state, project.id, parentId);
        if (events.length > 0) {
          forgotten.push(project.name);
        }
        return events;
      }),
    );
    if (forgotten.length > 0) {
      this.#log(`worktree folders removed outside mipa, forgot ${forgotten.join(', ')}`);
      for (const listener of this.#forgottenListeners) {
        listener(forgotten);
      }
    }
    return forgotten;
  }

  #scheduleMissingCheck(): void {
    if (this.#disposed) {
      return;
    }
    if (this.#missingTimer !== null) {
      clearTimeout(this.#missingTimer);
    }
    this.#missingTimer = setTimeout(() => {
      this.#missingTimer = null;
      void this.forgetMissing().then(() => this.#watchWorktreeFolders(true));
    }, MISSING_CHECK_DELAY_MS);
    this.#missingTimer.unref();
  }

  async #watchWorktreeFolders(rewatch: boolean): Promise<void> {
    const worktrees = this.#workspace.state.projects.filter((project) => project.worktree !== null);
    const key = JSON.stringify(worktrees.map((project) => [project.id, project.rootPath]));
    if (!rewatch && key === this.#watchedWorktrees) {
      return;
    }
    this.#watchedWorktrees = key;
    const folders = new Set(
      await Promise.all(worktrees.map(async (project) => path.dirname(await this.#worktreePath(project)))),
    );
    if (this.#disposed || key !== this.#watchedWorktrees) {
      return;
    }
    this.#closeWatchers();
    for (const folder of folders) {
      try {
        const watcher = watch(folder, { persistent: false }, () => this.#scheduleMissingCheck());
        watcher.on('error', () => {
          watcher.close();
          this.#scheduleMissingCheck();
        });
        this.#watchers.set(folder, watcher);
      } catch {}
    }
  }

  #closeWatchers(): void {
    for (const watcher of this.#watchers.values()) {
      watcher.close();
    }
    this.#watchers.clear();
  }

  #removalEvents(state: WorkspaceState, projectId: ProjectId, parentId: ProjectId): WorkspaceEvent[] {
    if (!state.projects.some((project) => project.id === projectId)) {
      return [];
    }
    const events: WorkspaceEvent[] = [{ type: 'project.removed', projectId }];
    if (state.activeProjectId === projectId) {
      events.push({ type: 'project.activated', projectId: parentId });
    }
    return events;
  }

  #workspaceDirectory(configured: string | null, projectRoot: string): string {
    const home = this.#options.homeDirectory ?? os.homedir();
    if (configured === null) {
      return path.join(home, DEFAULT_WORKSPACE_DIRECTORY);
    }
    const expanded =
      configured === '~' ? home : configured.startsWith('~/') ? path.join(home, configured.slice(2)) : configured;
    return path.resolve(projectRoot, expanded);
  }

  async #worktreePath(project: Project): Promise<string> {
    const parent = this.#parentOf(project);
    const prefix = await projectPrefix(parent.rootPath).catch(() => '');
    const trimmed = prefix.replace(/\/$/, '');
    return trimmed !== '' && project.rootPath.endsWith(`/${trimmed}`)
      ? project.rootPath.slice(0, -(trimmed.length + 1))
      : project.rootPath;
  }

  #usedNames(parent: Project): string[] {
    const siblings = this.#workspace.state.projects
      .filter((project) => project.worktree?.parentId === parent.id)
      .map((project) => project.name);
    return [...parent.worktreeSettings.usedNames, ...siblings];
  }

  #parent(projectId: ProjectId): Project {
    const project = requireProject(this.#workspace.state, projectId);
    if (project.worktree !== null) {
      throw new CommandError('invalid_params', 'Worktrees are created from their project, not from another worktree.');
    }
    return project;
  }

  #worktree(projectId: ProjectId): Project {
    const project = requireProject(this.#workspace.state, projectId);
    if (project.worktree === null) {
      throw new CommandError('invalid_params', 'Git does not allow removing the main worktree.');
    }
    return project;
  }

  #parentOf(project: Project): Project {
    const parentId = project.worktree?.parentId;
    if (parentId === undefined) {
      throw new CommandError('invalid_params', `project ${project.id} is not a worktree`);
    }
    return requireProject(this.#workspace.state, parentId);
  }

  #step(creationId: WorktreeCreationId, step: WorktreeCreationStep): void {
    const current = this.#creations.get(creationId);
    if (current !== undefined && current.step !== step) {
      this.#creations.set(creationId, { ...current, step });
      this.#notify();
    }
  }

  #notify(): void {
    const creations = this.creations;
    for (const listener of this.#listeners) {
      listener(creations);
    }
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #log(message: string): void {
    (this.#options.log ?? ((text) => console.error(text)))(message);
  }
}
