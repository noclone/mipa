import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { MAX_IMAGE_BYTES } from '@mipa/protocol';
import type { PickedFile, PickedImageType } from '../shared/bridge';

const IMAGE_TYPES: Readonly<Record<string, PickedImageType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const readPicked = async (filePath: string): Promise<PickedFile> => {
  const name = path.basename(filePath);
  const mediaType = IMAGE_TYPES[path.extname(filePath).toLowerCase()];
  if (mediaType === undefined || (await stat(filePath)).size > MAX_IMAGE_BYTES) {
    return { path: filePath, name, image: null };
  }
  return { path: filePath, name, image: { mediaType, data: (await readFile(filePath)).toString('base64') } };
};

export const readPickedFiles = (paths: readonly string[]): Promise<PickedFile[]> => Promise.all(paths.map(readPicked));
