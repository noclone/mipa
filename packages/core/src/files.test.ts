import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { emptyWorkspace, FILE_SEARCH_LIMIT, type ProjectId, type RelativePath } from '@mipa/protocol';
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

const recorder = (): FilesClient & { readonly changes: string[] } => {
  const changes: string[] = [];
  return { changes, changed: (project, changed) => changes.push(`${project}:${changed}`) };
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
