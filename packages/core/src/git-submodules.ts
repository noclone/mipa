import { realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  type CommitHash,
  type DiffSide,
  type FileDiff,
  type GitChange,
  type GitSubmodule,
  MAX_SUBMODULE_COMMITS,
  type RelativePath,
  type SubmoduleCommit,
  type SubmoduleCommits,
  type SubmoduleMove,
} from '@mipa/protocol';
import { nulSeparated, runGit } from './git-command';
import { isCommitHash, parseNameStatus } from './git-history';
import { blobSide, workingSide } from './git-sides';
import { countLines, parseNumstat, parsePorcelainStatus, withCounts } from './git-status';

export type GitlinkSource = 'index' | CommitHash | 'HEAD';

export interface Gitlink {
  readonly commit: CommitHash;
  readonly dirty: boolean;
}

const GITLINK_MODE = '160000';

const parseGitlinks = (output: string, hashField: number): Map<RelativePath, CommitHash> => {
  const links = new Map<RelativePath, CommitHash>();
  for (const record of nulSeparated(output)) {
    const tab = record.indexOf('\t');
    const fields = record.slice(0, tab).split(' ');
    const hash = fields[hashField] ?? '';
    if (tab !== -1 && fields[0] === GITLINK_MODE && isCommitHash(hash)) {
      links.set(record.slice(tab + 1), hash);
    }
  }
  return links;
};

const readGitlinks = async (root: string, source: GitlinkSource): Promise<Map<RelativePath, CommitHash>> => {
  if (source === 'index') {
    const listed = await runGit(root, ['ls-files', '--stage', '-z', '--', '.']);
    return listed.code === 0 ? parseGitlinks(listed.stdout, 1) : new Map();
  }
  const listed = await runGit(root, ['ls-tree', '-r', '-z', source, '--', '.']);
  return listed.code === 0 ? parseGitlinks(listed.stdout, 2) : new Map();
};

export class GitlinkLookup {
  readonly #root: string;
  readonly #sources = new Map<GitlinkSource, Promise<Map<RelativePath, CommitHash>>>();

  constructor(root: string) {
    this.#root = root;
  }

  async at(source: GitlinkSource, file: RelativePath): Promise<Gitlink | null> {
    let links = this.#sources.get(source);
    if (links === undefined) {
      links = readGitlinks(this.#root, source);
      this.#sources.set(source, links);
    }
    const commit = (await links).get(file);
    return commit === undefined ? null : { commit, dirty: false };
  }

  async working(file: RelativePath, trackedAt: GitlinkSource): Promise<Gitlink | null | undefined> {
    if ((await this.at(trackedAt, file)) === null) {
      return undefined;
    }
    return await checkedOut(path.join(this.#root, file));
  }
}

const isRepositoryRoot = async (directory: string): Promise<boolean> => {
  const top = await runGit(directory, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) {
    return false;
  }
  try {
    return (await realpath(top.stdout.trim())) === (await realpath(directory));
  } catch {
    return false;
  }
};

const checkedOut = async (directory: string): Promise<Gitlink | null> => {
  if (!(await isRepositoryRoot(directory))) {
    return null;
  }
  const [head, status] = await Promise.all([
    runGit(directory, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    runGit(directory, ['status', '--porcelain', '-z', '--untracked-files=all']),
  ]);
  const commit = head.stdout.trim();
  if (head.code !== 0 || !isCommitHash(commit)) {
    return null;
  }
  return { commit, dirty: status.code === 0 && status.stdout !== '' };
};

export const gitlinkSide = (link: Gitlink | null): DiffSide =>
  link === null
    ? { kind: 'missing' }
    : { kind: 'text', text: `Subproject commit ${link.commit}${link.dirty ? '-dirty' : ''}\n` };

const parseCommits = (output: string): { added: SubmoduleCommit[]; removed: SubmoduleCommit[]; total: number } => {
  const added: SubmoduleCommit[] = [];
  const removed: SubmoduleCommit[] = [];
  let total = 0;
  for (const record of nulSeparated(output)) {
    const side = record[0];
    const space = record.indexOf(' ');
    const hash = space === -1 ? record.slice(1) : record.slice(1, space);
    if ((side !== '>' && side !== '<') || !isCommitHash(hash)) {
      continue;
    }
    total += 1;
    if (total > MAX_SUBMODULE_COMMITS) {
      continue;
    }
    const commit = { hash, subject: space === -1 ? '' : record.slice(space + 1) };
    (side === '>' ? added : removed).push(commit);
  }
  return { added, removed, total };
};

const commitsBetween = async (directory: string, from: CommitHash, to: CommitHash): Promise<SubmoduleCommits> => {
  if (!(await isRepositoryRoot(directory))) {
    return { kind: 'unavailable' };
  }
  const listed = await runGit(directory, [
    'log',
    '-z',
    '--left-right',
    '--format=%m%H %s',
    `--max-count=${MAX_SUBMODULE_COMMITS + 1}`,
    `${from}...${to}`,
    '--',
  ]);
  if (listed.code !== 0) {
    return { kind: 'unavailable' };
  }
  const { added, removed, total } = parseCommits(listed.stdout);
  return { kind: 'listed', added, removed, more: total > MAX_SUBMODULE_COMMITS };
};

export const submoduleMove = async (
  directory: string,
  from: Gitlink | null,
  to: Gitlink | null,
): Promise<SubmoduleMove> => ({
  from: from?.commit ?? null,
  to: to?.commit ?? null,
  commits:
    from === null || to === null || from.commit === to.commit
      ? null
      : await commitsBetween(directory, from.commit, to.commit),
});

interface SubmoduleListing {
  readonly submodule: GitSubmodule;
  readonly nested: RelativePath[];
}

const emptyTree = async (root: string): Promise<string | null> => {
  const hashed = await runGit(root, ['hash-object', '-t', 'tree', '--stdin'], { input: '' });
  return hashed.code === 0 ? hashed.stdout.trim() : null;
};

const untrackedCounts = async (root: string, entry: GitChange): Promise<GitChange> => {
  const side = await workingSide(root, entry.path);
  return side.kind === 'text' ? { ...entry, additions: countLines(side.text), deletions: 0 } : entry;
};

const prefixed = (prefix: string, entry: GitChange): GitChange => ({
  ...entry,
  path: `${prefix}${entry.path}`,
  originalPath: entry.originalPath === null ? null : `${prefix}${entry.originalPath}`,
});

const listSubmodule = async (projectRoot: string, submodulePath: RelativePath): Promise<SubmoduleListing | null> => {
  const root = path.join(projectRoot, submodulePath);
  if (!(await isRepositoryRoot(root))) {
    return null;
  }
  const porcelain = await runGit(root, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']);
  if (porcelain.code !== 0) {
    return null;
  }
  const parsed = parsePorcelainStatus(porcelain.stdout, '');
  const base = parsed.hasHead ? 'HEAD' : await emptyTree(root);
  if (base === null) {
    return null;
  }
  const [names, counts] = await Promise.all([
    runGit(root, ['diff', '-M', '--name-status', '-z', base, '--']),
    runGit(root, ['diff', '-M', '--numstat', '-z', base, '--']),
  ]);
  if (names.code !== 0) {
    return null;
  }
  const conflicted = parsed.changes.filter((entry) => entry.kind === 'conflicted');
  const conflictedPaths = new Set(conflicted.map((entry) => entry.path));
  const tracked = withCounts(
    parseNameStatus(names.stdout).filter((entry) => !conflictedPaths.has(entry.path)),
    parseNumstat(counts.stdout),
  );
  const untracked = await Promise.all(
    parsed.changes.filter((entry) => entry.kind === 'untracked').map((entry) => untrackedCounts(root, entry)),
  );
  const prefix = `${submodulePath}/`;
  return {
    submodule: {
      path: submodulePath,
      changes: [...conflicted, ...tracked, ...untracked].map((entry) => prefixed(prefix, entry)),
    },
    nested: parsed.dirtySubmodules.map((nested) => `${prefix}${nested}`),
  };
};

export const listSubmodules = async (projectRoot: string, dirty: readonly RelativePath[]): Promise<GitSubmodule[]> => {
  const listings = await Promise.all(dirty.map((submodulePath) => listSubmodule(projectRoot, submodulePath)));
  const found: GitSubmodule[] = [];
  for (const listing of listings) {
    if (listing === null) {
      continue;
    }
    found.push(listing.submodule, ...(await listSubmodules(projectRoot, listing.nested)));
  }
  return found.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
};

export const submoduleFileDiff = async (
  projectRoot: string,
  submodule: GitSubmodule,
  entry: GitChange,
  links: GitlinkLookup,
): Promise<FileDiff> => {
  const root = path.join(projectRoot, submodule.path);
  const prefix = `${submodule.path}/`;
  const inner = entry.path.slice(prefix.length);
  const originalInner = (entry.originalPath ?? entry.path).slice(prefix.length);
  const fromLink =
    entry.kind === 'untracked' || entry.kind === 'added' || entry.kind === 'copied'
      ? null
      : await links.at('HEAD', originalInner);
  const toLink = entry.kind === 'deleted' ? undefined : await links.working(inner, 'index');
  const original: DiffSide =
    entry.kind === 'untracked' || entry.kind === 'added' || entry.kind === 'copied'
      ? { kind: 'missing' }
      : fromLink !== null
        ? gitlinkSide(fromLink)
        : await blobSide(root, `HEAD:./${originalInner}`);
  const modified: DiffSide =
    entry.kind === 'deleted'
      ? { kind: 'missing' }
      : toLink !== undefined
        ? gitlinkSide(toLink)
        : await workingSide(root, inner);
  const pointer = fromLink !== null || toLink !== undefined;
  return {
    path: entry.path,
    originalPath: entry.originalPath,
    kind: entry.kind,
    original,
    modified,
    submodule: pointer ? await submoduleMove(path.join(root, inner), fromLink, toLink ?? null) : null,
  };
};
