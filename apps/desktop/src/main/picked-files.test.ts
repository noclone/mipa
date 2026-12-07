import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_IMAGE_BYTES } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readPickedFiles } from './picked-files';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'mipa-picked-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('readPickedFiles', () => {
  it('reads the images that Claude can take inline and keeps the other files as paths', async () => {
    const shot = path.join(directory, 'Shot.PNG');
    const notes = path.join(directory, 'notes.md');
    const huge = path.join(directory, 'huge.jpg');
    await writeFile(shot, 'hello');
    await writeFile(notes, '# notes');
    await writeFile(huge, Buffer.alloc(MAX_IMAGE_BYTES + 1));
    expect(await readPickedFiles([shot, notes, huge])).toEqual([
      { path: shot, name: 'Shot.PNG', image: { mediaType: 'image/png', data: 'aGVsbG8=' } },
      { path: notes, name: 'notes.md', image: null },
      { path: huge, name: 'huge.jpg', image: null },
    ]);
  });
});
