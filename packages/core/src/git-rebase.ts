import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RebaseContinueResult, RebaseInspection, RebaseStop } from '@mipa/protocol';
import { runGit } from './git-command';

const REBASE_DIRECTORIES = ['rebase-merge', 'rebase-apply'] as const;

const NANOSECONDS_PER_SECOND = 1_000_000_000n;

const AUTOSTASH_CONFLICT =
  /Applying autostash resulted in conflicts|local changes are stashed, however applying them\s+resulted in conflicts|could not apply autostash/i;

const NOTHING_TO_COMMIT = /No changes - did you forget to use 'git add'|nothing to commit/i;

export interface RebaseContext {
  readonly root: string;
  readonly gitDirectory: string;
  isRebasing(): Promise<boolean>;
}

const rebaseDirectory = async (gitDirectory: string) => {
  for (const directory of REBASE_DIRECTORIES) {
    try {
      return { directory, found: await stat(path.join(gitDirectory, directory), { bigint: true }) };
    } catch {}
  }
  return null;
};

const directoryKey = async (gitDirectory: string): Promise<string | null> => {
  const located = await rebaseDirectory(gitDirectory);
  return located === null ? null : `${located.directory}:${located.found.ino}:${located.found.birthtimeNs}`;
};

export const rebaseIdentity = async (gitDirectory: string): Promise<string | null> => {
  const located = await rebaseDirectory(gitDirectory);
  if (located === null) {
    return null;
  }
  const { directory, found } = located;
  if (found.birthtimeNs > 0n) {
    return `${directory}:${found.ino}:${found.birthtimeNs}`;
  }
  try {
    const folder = path.join(gitDirectory, directory);
    const headName = await stat(path.join(folder, 'head-name'), { bigint: true });
    const wholeSeconds = [headName.ctimeNs, headName.mtimeNs].every((value) => value % NANOSECONDS_PER_SECOND === 0n);
    if (wholeSeconds || (await stat(folder, { bigint: true })).ino !== found.ino) {
      return null;
    }
    return `${directory}:${found.ino}:head-name:${headName.ino}:${headName.ctimeNs}:${headName.mtimeNs}`;
  } catch {
    return null;
  }
};

const rebaseFile = async (gitDirectory: string, name: string): Promise<string | null> => {
  for (const directory of REBASE_DIRECTORIES) {
    try {
      return (await readFile(path.join(gitDirectory, directory, name), 'utf8')).trim();
    } catch {}
  }
  return null;
};

export const indexObservation = async (root: string): Promise<string | null> => {
  const located = await runGit(root, ['rev-parse', '--git-path', 'index']);
  const relative = located.stdout.replace(/\r?\n$/, '');
  if (located.code !== 0 || relative === '' || /[\r\n]/.test(relative)) {
    return null;
  }
  try {
    return createHash('sha256')
      .update(await readFile(path.resolve(root, relative)))
      .digest('hex');
  } catch {
    return null;
  }
};

const headRevision = async (root: string): Promise<string | null> => {
  const result = await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  return result.code === 0 ? result.stdout.trim() || null : null;
};

const readStop = async (context: RebaseContext): Promise<RebaseStop> => {
  const step = (await rebaseFile(context.gitDirectory, 'msgnum')) ?? (await rebaseFile(context.gitDirectory, 'next'));
  const onto = await rebaseFile(context.gitDirectory, 'onto');
  const origHead = await rebaseFile(context.gitDirectory, 'orig-head');
  const key = await directoryKey(context.gitDirectory);
  return {
    head: await headRevision(context.root),
    step: step || null,
    incarnation: onto && origHead && key ? `${key}:${onto}:${origHead}` : null,
  };
};

const rebasedBranch = async (gitDirectory: string): Promise<string | null> => {
  const name = await rebaseFile(gitDirectory, 'head-name');
  return name?.startsWith('refs/heads/') === true ? name.slice('refs/heads/'.length) || null : null;
};

const hasUnmerged = async (root: string): Promise<boolean> => {
  const result = await runGit(root, ['diff', '--name-only', '--diff-filter=U']);
  return result.code === 0 && result.stdout.trim() !== '';
};

const hasStagedChanges = async (root: string): Promise<boolean> => {
  const result = await runGit(root, ['diff', '--quiet', '--cached', 'HEAD', '--']);
  if (result.code === 1) {
    return true;
  }
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'git could not compare the index');
  }
  return false;
};

export const sameStop = (expected: RebaseStop, current: RebaseStop): boolean =>
  expected.head !== null &&
  expected.step !== null &&
  expected.incarnation !== null &&
  expected.head === current.head &&
  expected.step === current.step &&
  expected.incarnation === current.incarnation;

export const inspectRebase = async (context: RebaseContext): Promise<RebaseInspection> => {
  if (!(await context.isRebasing())) {
    return { outcome: 'notRebasing' };
  }
  const before = await readStop(context);
  const indexBefore = await indexObservation(context.root);
  const staged = await hasStagedChanges(context.root);
  const indexAfter = await indexObservation(context.root);
  const after = await readStop(context);
  if (indexBefore === null || indexBefore !== indexAfter || !sameStop(before, after)) {
    return { outcome: 'failed', message: 'Rebase state changed while checking.' };
  }
  return {
    outcome: 'inspected',
    stop: after,
    branch: await rebasedBranch(context.gitDirectory),
    index: indexAfter,
    staged,
  };
};

const combined = (stdout: string, stderr: string): string =>
  [stdout, stderr]
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join('\n');

export const continueRebase = async (context: RebaseContext, expected: RebaseStop): Promise<RebaseContinueResult> => {
  const result = (
    fields: Partial<RebaseContinueResult> & Pick<RebaseContinueResult, 'outcome'>,
  ): RebaseContinueResult => ({
    message: null,
    stop: null,
    branch: null,
    index: null,
    ...fields,
  });
  if (!(await context.isRebasing())) {
    return result({ outcome: 'notRebasing' });
  }
  const branch = await rebasedBranch(context.gitDirectory);
  const before = await readStop(context);
  if (!sameStop(expected, before)) {
    return result({ outcome: 'stale', stop: before, branch });
  }
  const run = await runGit(context.root, ['rebase', '--continue'], { readOnly: false, skipEditor: true });
  const message = combined(run.stdout, run.stderr);
  const succeeded = run.code === 0;
  if (!(await context.isRebasing())) {
    if (!succeeded) {
      return result({ outcome: 'failed', message, branch });
    }
    return AUTOSTASH_CONFLICT.test(message)
      ? result({ outcome: 'completedAutostashConflict', message, branch })
      : result({ outcome: 'completed', branch });
  }
  const after = await readStop(context);
  if (succeeded) {
    return result({ outcome: 'stopped', message, stop: after, branch });
  }
  const moved = after.head !== before.head || after.step !== before.step;
  if (moved && (await hasUnmerged(context.root))) {
    return result({ outcome: 'conflicted', message, stop: after, branch });
  }
  if (!moved && NOTHING_TO_COMMIT.test(message) && !(await hasUnmerged(context.root))) {
    const indexBefore = await indexObservation(context.root);
    const staged = await hasStagedChanges(context.root);
    const indexAfter = await indexObservation(context.root);
    if (indexBefore !== null && indexBefore === indexAfter && !staged) {
      return result({ outcome: 'empty', message, stop: after, branch, index: indexAfter });
    }
  }
  return result({ outcome: 'failed', message, stop: after, branch });
};
