import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { joinRelativePath, type RelativePath } from '@mipa/protocol';
import { nulSeparated, runGit } from './git-command';

export interface FileIndex {
  ignored(root: string, paths: readonly RelativePath[]): Promise<ReadonlySet<RelativePath>>;
  files(root: string): Promise<readonly RelativePath[]>;
}

const MAX_WALKED_ENTRIES = 50_000;

const walk = async (root: string): Promise<RelativePath[]> => {
  const files: RelativePath[] = [];
  const pending: RelativePath[] = [''];
  let visited = 0;
  for (let directory = pending.shift(); directory !== undefined; directory = pending.shift()) {
    let entries: Dirent[];
    try {
      entries = await readdir(path.join(root, directory), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_WALKED_ENTRIES) {
        return files;
      }
      if (entry.name === '.git') {
        continue;
      }
      const relative = joinRelativePath(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(relative);
      } else {
        files.push(relative);
      }
    }
  }
  return files;
};

export const gitFileIndex: FileIndex = {
  ignored: async (root, paths) => {
    if (paths.length === 0) {
      return new Set();
    }
    const { code, stdout } = await runGit(root, ['check-ignore', '-z', '--stdin'], { input: `${paths.join('\0')}\0` });
    return code === 0 ? new Set(nulSeparated(stdout)) : new Set();
  },
  files: async (root) => {
    const listed = await runGit(root, [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--deduplicate',
    ]);
    if (listed.code !== 0) {
      return walk(root);
    }
    const deleted = await runGit(root, ['ls-files', '-z', '--deleted']);
    const gone = new Set(deleted.code === 0 ? nulSeparated(deleted.stdout) : []);
    return nulSeparated(listed.stdout).filter((file) => !gone.has(file));
  },
};
