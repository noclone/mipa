import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  emptyWorkspace,
  FILE_SEARCH_LIMIT,
  type FileVersion,
  MAX_FILE_TEXT_BYTES,
  type ProjectId,
  type RelativePath,
} from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandError } from './errors';
import type { FileIndex } from './file-index';
import { gitFileIndex } from './file-index';
import { FileManager, type FilesClient } from './files';
import { Workspace } from './workspace';

let directory: string;
let workspace: Workspace;
let manager: FileManager;
let projectId: ProjectId;
let indexed: RelativePath[];

const fakeIndex: FileIndex = {
  ignored: async (_root, paths) => new Set(paths.filter((file) => file === 'dist' || file.startsWith('dist/'))),
  files: async () => indexed,
};

const recorder = (): FilesClient & { readonly changes: string[]; readonly contents: string[] } => {
  const changes: string[] = [];
  const contents: string[] = [];
  return {
    changes,
    contents,
    changed: (project, changed) => changes.push(`${project}:${changed}`),
    contentChanged: (project, changed) => contents.push(`${project}:${changed}`),
  };
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-files-'));
  workspace = new Workspace(emptyWorkspace());
  ({ projectId } = await workspace.execute('project.add', { rootPath: directory }));
  manager = new FileManager(workspace, { index: fakeIndex, debounceMs: 20 });
  indexed = [];
});

afterEach(async () => {
  manager.dispose();
  await rm(directory, { recursive: true, force: true });
});

describe('FileManager.list', () => {
  it('lists folders first in natural order, hides .git and marks ignored entries', async () => {
    for (const name of ['src', 'dist', '.git', 'docs']) {
      await mkdir(path.join(directory, name));
    }
    for (const name of ['b.ts', 'A.md', 'file10.txt', 'file9.txt']) {
      await writeFile(path.join(directory, name), '');
    }
    await symlink(path.join(directory, 'src'), path.join(directory, 'linked'));
    await symlink(path.join(directory, 'missing'), path.join(directory, 'broken'));

    const entries = await manager.list(projectId, '');

    expect(entries.map((entry) => `${entry.kind === 'directory' ? 'd' : 'f'} ${entry.name}`)).toEqual([
      'd dist',
      'd docs',
      'd linked',
      'd src',
      'f A.md',
      'f b.ts',
      'f broken',
      'f file9.txt',
      'f file10.txt',
    ]);
    expect(entries.filter((entry) => entry.ignored).map((entry) => entry.name)).toEqual(['dist']);
  });

  it('lists a subdirectory with paths relative to the project', async () => {
    await mkdir(path.join(directory, 'dist', 'assets'), { recursive: true });
    await writeFile(path.join(directory, 'dist', 'index.js'), '');
    expect(await manager.list(projectId, 'dist')).toEqual([
      { name: 'assets', kind: 'directory', ignored: true },
      { name: 'index.js', kind: 'file', ignored: true },
    ]);
  });

  it('reports a missing directory or project as not found', async () => {
    await expect(manager.list(projectId, 'nope')).rejects.toMatchObject({ code: 'not_found' });
    await expect(manager.list('other' as ProjectId, '')).rejects.toBeInstanceOf(CommandError);
  });
});

describe('FileManager.find', () => {
  it('matches file and folder names case-insensitively, sorted by path', async () => {
    indexed = ['src/Main.ts', 'docs/main.md', 'src/main/other.ts', 'README.md', 'domain/x.ts'];
    expect(await manager.find(projectId, ' MAIN ')).toEqual({
      matches: [
        { path: 'docs/main.md', kind: 'file' },
        { path: 'domain', kind: 'directory' },
        { path: 'src/main', kind: 'directory' },
        { path: 'src/Main.ts', kind: 'file' },
      ],
      truncated: false,
    });
  });

  it('lists a matching folder once, whatever it holds', async () => {
    indexed = ['a/tests/one.ts', 'a/tests/two.ts', 'b/tests/deep/three.ts'];
    expect((await manager.find(projectId, 'tests')).matches).toEqual([
      { path: 'a/tests', kind: 'directory' },
      { path: 'b/tests', kind: 'directory' },
    ]);
  });

  it('caps the results', async () => {
    indexed = Array.from({ length: FILE_SEARCH_LIMIT + 3 }, (_, position) => `file${position}.ts`);
    const found = await manager.find(projectId, 'file');
    expect(found.matches).toHaveLength(FILE_SEARCH_LIMIT);
    expect(found.truncated).toBe(true);
  });
});

describe('FileManager.watch', () => {
  it('tells the watching clients once when a watched directory gains or loses entries', async () => {
    await mkdir(path.join(directory, 'src'));
    const first = recorder();
    const second = recorder();
    manager.watch(first, projectId, ['', 'src']);
    manager.watch(second, projectId, ['src']);

    await writeFile(path.join(directory, 'src', 'a.ts'), '');
    await writeFile(path.join(directory, 'src', 'b.ts'), '');
    await expect.poll(() => [first.changes, second.changes]).toEqual([[`${projectId}:src`], [`${projectId}:src`]]);

    await writeFile(path.join(directory, 'top.ts'), '');
    await expect.poll(() => first.changes).toEqual([`${projectId}:src`, `${projectId}:`]);
    expect(second.changes).toEqual([`${projectId}:src`]);
  });

  it('ignores content changes but refreshes every watched directory when .gitignore changes', async () => {
    await mkdir(path.join(directory, 'src'));
    await writeFile(path.join(directory, 'src', 'a.ts'), '');
    await writeFile(path.join(directory, '.gitignore'), '');
    const client = recorder();
    manager.watch(client, projectId, ['', 'src']);

    await writeFile(path.join(directory, 'src', 'a.ts'), 'changed');
    await sleep(80);
    expect(client.changes).toEqual([]);

    await writeFile(path.join(directory, '.gitignore'), 'dist/\n');
    await expect.poll(() => [...client.changes].sort()).toEqual([`${projectId}:`, `${projectId}:src`]);
  });

  it('stops telling a client once it watches something else or nothing', async () => {
    await mkdir(path.join(directory, 'src'));
    const client = recorder();
    manager.watch(client, projectId, ['src']);
    manager.watch(client, projectId, ['']);
    await writeFile(path.join(directory, 'src', 'a.ts'), '');
    await sleep(80);
    expect(client.changes).toEqual([]);

    manager.unwatchAll(client);
    await writeFile(path.join(directory, 'b.ts'), '');
    await sleep(80);
    expect(client.changes).toEqual([]);
  });

  it('refuses a project that does not exist', () => {
    expect(() => manager.watch(recorder(), 'other' as ProjectId, [''])).toThrow(CommandError);
  });

  it('tells the clients watching a file when its content changes, even when it is replaced', async () => {
    await mkdir(path.join(directory, 'src'));
    await writeFile(path.join(directory, 'src', 'a.ts'), 'one');
    await writeFile(path.join(directory, 'src', 'b.ts'), 'one');
    const client = recorder();
    manager.watch(client, projectId, [], ['src/a.ts']);

    await writeFile(path.join(directory, 'src', 'b.ts'), 'two');
    await sleep(80);
    expect(client.contents).toEqual([]);

    await writeFile(path.join(directory, 'src', 'a.ts'), 'two');
    await expect.poll(() => client.contents).toEqual([`${projectId}:src/a.ts`]);

    await writeFile(path.join(directory, 'src', 'a.ts.tmp'), 'three');
    await rename(path.join(directory, 'src', 'a.ts.tmp'), path.join(directory, 'src', 'a.ts'));
    await expect.poll(() => client.contents.length).toBe(2);
    expect(client.changes).toEqual([]);

    manager.watch(client, projectId, [], []);
    await writeFile(path.join(directory, 'src', 'a.ts'), 'four');
    await sleep(80);
    expect(client.contents).toHaveLength(2);
  });
});

describe('FileManager.read', () => {
  it('reads a UTF-8 file as text with a version that follows its content', async () => {
    await writeFile(path.join(directory, 'a.md'), '\uFEFFhéllo\n');
    const first = await manager.read(projectId, 'a.md');
    expect(first).toMatchObject({ kind: 'text', text: '\uFEFFhéllo\n' });
    expect(await manager.read(projectId, 'a.md')).toEqual(first);
    await writeFile(path.join(directory, 'a.md'), 'changed');
    const second = await manager.read(projectId, 'a.md');
    expect(second.kind === 'text' && first.kind === 'text' && second.version !== first.version).toBe(true);
  });

  it('reads images as base64 and refuses to show binary, non UTF-8 or too large files as text', async () => {
    await writeFile(path.join(directory, 'logo.PNG'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
    await writeFile(path.join(directory, 'data.bin'), Buffer.from([1, 0, 2]));
    await writeFile(path.join(directory, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    await writeFile(path.join(directory, 'big.txt'), Buffer.alloc(MAX_FILE_TEXT_BYTES + 1, 'a'));

    expect(await manager.read(projectId, 'logo.PNG')).toEqual({
      kind: 'image',
      mediaType: 'image/png',
      data: 'iVBORwA=',
    });
    expect(await manager.read(projectId, 'data.bin')).toEqual({ kind: 'binary' });
    expect(await manager.read(projectId, 'latin1.txt')).toEqual({ kind: 'binary' });
    expect(await manager.read(projectId, 'big.txt')).toEqual({ kind: 'tooLarge', size: MAX_FILE_TEXT_BYTES + 1 });
  });

  it('refuses a folder or a missing file', async () => {
    await mkdir(path.join(directory, 'src'));
    await expect(manager.read(projectId, 'src')).rejects.toThrow(CommandError);
    await expect(manager.read(projectId, 'missing.txt')).rejects.toThrow(CommandError);
  });
});

describe('FileManager.write', () => {
  const versionOf = async (file: RelativePath): Promise<FileVersion> => {
    const content = await manager.read(projectId, file);
    if (content.kind !== 'text') {
      throw new Error(`${file} is not text`);
    }
    return content.version;
  };

  it('saves over the version it was read at and returns the new version', async () => {
    await writeFile(path.join(directory, 'a.ts'), 'one');
    const version = await versionOf('a.ts');

    const outcome = await manager.write(projectId, 'a.ts', 'two', version);

    expect(await readFile(path.join(directory, 'a.ts'), 'utf8')).toBe('two');
    expect(outcome).toEqual({ kind: 'saved', version: await versionOf('a.ts') });
  });

  it('does not save over a file changed or deleted since it was read, unless told to', async () => {
    await writeFile(path.join(directory, 'a.ts'), 'one');
    const version = await versionOf('a.ts');
    await writeFile(path.join(directory, 'a.ts'), 'changed elsewhere');

    expect(await manager.write(projectId, 'a.ts', 'mine', version)).toEqual({ kind: 'changedOnDisk' });
    expect(await readFile(path.join(directory, 'a.ts'), 'utf8')).toBe('changed elsewhere');

    expect((await manager.write(projectId, 'a.ts', 'mine', null)).kind).toBe('saved');
    expect(await readFile(path.join(directory, 'a.ts'), 'utf8')).toBe('mine');

    await rm(path.join(directory, 'a.ts'));
    expect(await manager.write(projectId, 'a.ts', 'again', version)).toEqual({ kind: 'changedOnDisk' });
  });
});

describe('gitFileIndex', () => {
  const repository = path.resolve(import.meta.dirname, '..', '..', '..');

  it('reads ignored paths and listed files from git', async () => {
    const ignored = await gitFileIndex.ignored(repository, ['package.json', 'build.tsbuildinfo']);
    expect([...ignored]).toEqual(['build.tsbuildinfo']);
    expect(await gitFileIndex.files(repository)).toContain('packages/core/src/files.ts');
  });

  it('treats a directory outside git as having nothing ignored, and walks it for files', async () => {
    await mkdir(path.join(directory, 'src'));
    await writeFile(path.join(directory, 'src', 'a.ts'), '');
    expect([...(await gitFileIndex.ignored(directory, ['src']))]).toEqual([]);
    expect(await gitFileIndex.files(directory)).toEqual(['src/a.ts']);
  });
});
