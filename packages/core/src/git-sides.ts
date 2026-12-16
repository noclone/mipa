import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { type DiffSide, MAX_DIFF_SIDE_BYTES, type RelativePath } from '@mipa/protocol';
import { runGitBytes } from './git-command';
import { isBinary } from './git-status';

const textSide = (bytes: Buffer): DiffSide => {
  if (bytes.length > MAX_DIFF_SIDE_BYTES) {
    return { kind: 'tooLarge' };
  }
  return isBinary(bytes) ? { kind: 'binary' } : { kind: 'text', text: bytes.toString('utf8') };
};

export const blobSide = async (root: string, revision: string): Promise<DiffSide> => {
  if (revision === '') {
    return { kind: 'missing' };
  }
  const result = await runGitBytes(root, ['cat-file', 'blob', revision]);
  return result.code === 0 ? textSide(result.stdout) : { kind: 'missing' };
};

export const workingSide = async (root: string, file: RelativePath): Promise<DiffSide> => {
  const absolute = path.join(root, file);
  try {
    const info = await stat(absolute);
    if (!info.isFile()) {
      return { kind: 'missing' };
    }
    if (info.size > MAX_DIFF_SIDE_BYTES) {
      return { kind: 'tooLarge' };
    }
    return textSide(await readFile(absolute));
  } catch {
    return { kind: 'missing' };
  }
};
