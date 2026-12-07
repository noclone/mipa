import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  MAX_TODO_IMAGES,
  ProjectId,
  type TodoId,
  TodoImageId,
} from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Workspace } from '../workspace';
import { orphanedTodoImagePaths, TodoImageStore } from './todo-images';

let directory: string;
let root: string;
const stores: TodoImageStore[] = [];

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-todo-images-'));
  root = path.join(directory, 'todo-images');
});

afterEach(async () => {
  for (const store of stores.splice(0)) {
    store.dispose();
  }
  await rm(directory, { recursive: true, force: true });
});

const png = (text: string): { mediaType: 'image/png'; data: string } => ({
  mediaType: 'image/png',
  data: Buffer.from(text).toString('base64'),
});

const setup = async (workspace?: Workspace) => {
  let counter = 0;
  const shared =
    workspace ??
    new Workspace(emptyWorkspace(), {
      newId: () => `id-${++counter}`,
      isDirectory: async () => true,
      now: () => 1000,
    });
  if (workspace === undefined) {
    await shared.execute('project.add', { rootPath: '/work/app' });
  }
  const store = new TodoImageStore(root, {
    workspace: shared,
    newId: () => `img-${++counter}`,
    now: () => 2000,
    log: () => undefined,
  });
  stores.push(store);
  await store.open();
  const projectId = shared.state.projects[0]?.id ?? ProjectId.parse('missing');
  const add = async (text: string): Promise<TodoId> => (await shared.execute('todo.add', { projectId, text })).todoId;
  const item = (todoId: TodoId) =>
    shared.state.projects.find((project) => project.id === projectId)?.todos.find((todo) => todo.id === todoId);
  return { workspace: shared, store, projectId, add, item };
};

const settled = async (check: () => Promise<unknown>): Promise<void> => {
  await expect.poll(check).toBe(true);
};

const exists = async (file: string): Promise<boolean> =>
  stat(file).then(
    () => true,
    () => false,
  );

describe('TodoImageStore', () => {
  it('stores pasted images as private files and lists them on the item', async () => {
    const { store, projectId, add, item } = await setup();
    const todoId = await add('Fix the header');

    const ids = await store.attach(projectId, todoId, [png('first'), { ...png('second'), mediaType: 'image/jpeg' }]);

    expect(item(todoId)?.images).toEqual([
      { id: ids[0], mediaType: 'image/png', bytes: 5 },
      { id: ids[1], mediaType: 'image/jpeg', bytes: 6 },
    ]);
    expect(item(todoId)?.updatedAt).toBe(2000);
    const [first, second] = item(todoId)?.images ?? [];
    if (first === undefined || second === undefined) {
      throw new Error('missing images');
    }
    const firstPath = store.path(projectId, todoId, first);
    expect(firstPath).toBe(path.join(root, projectId, todoId, `${first.id}.png`));
    expect(store.path(projectId, todoId, second).endsWith('.jpg')).toBe(true);
    expect(await readFile(firstPath, 'utf8')).toBe('first');
    expect((await stat(firstPath)).mode & 0o777).toBe(0o600);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
    expect(await store.read(projectId, todoId, first.id)).toEqual(png('first'));
  });

  it('files the images of a worktree item under its project', async () => {
    const { workspace, store, projectId, add, item } = await setup();
    await workspace.update(() => [
      {
        type: 'project.worktreeAdded',
        project: {
          id: ProjectId.parse('wt'),
          name: 'wt',
          rootPath: '/ws/wt',
          tabs: [],
          activeTabId: null,
          baseRef: null,
          worktree: { parentId: projectId, note: '', preserveBranch: false, createdAt: 1 },
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: { whenAgentsFinish: '' },
        },
      },
    ]);
    const todoId = await add('Shared');
    const [imageId] = await store.attach(ProjectId.parse('wt'), todoId, [png('shot')]);
    expect(await readdir(path.join(root, projectId, todoId))).toEqual([`${imageId}.png`]);
    expect(item(todoId)?.images).toHaveLength(1);
  });

  it('refuses unknown items and too many images, leaving no file behind', async () => {
    const { store, projectId, add, item } = await setup();
    const todoId = await add('Busy item');
    await expect(store.attach(projectId, 'nope' as TodoId, [png('x')])).rejects.toMatchObject({ code: 'not_found' });

    await store.attach(
      projectId,
      todoId,
      Array.from({ length: MAX_TODO_IMAGES }, (_, index) => png(`image ${index}`)),
    );
    await expect(store.attach(projectId, todoId, [png('one more')])).rejects.toMatchObject({
      code: 'invalid_params',
    });
    expect(item(todoId)?.images).toHaveLength(MAX_TODO_IMAGES);
    expect(await readdir(path.join(root, projectId, todoId))).toHaveLength(MAX_TODO_IMAGES);
    expect(await readdir(path.join(root, projectId))).toEqual([todoId]);
  });

  it('removes the file of a removed image', async () => {
    const { store, projectId, add, item } = await setup();
    const todoId = await add('Two shots');
    const [kept, removed] = await store.attach(projectId, todoId, [png('kept'), png('removed')]);
    if (kept === undefined || removed === undefined) {
      throw new Error('missing ids');
    }

    await store.remove(projectId, todoId, removed);

    expect(item(todoId)?.images.map((image) => image.id)).toEqual([kept]);
    expect(await readdir(path.join(root, projectId, todoId))).toEqual([`${kept}.png`]);
    await expect(store.remove(projectId, todoId, removed)).rejects.toMatchObject({ code: 'not_found' });
    await expect(store.read(projectId, todoId, removed)).rejects.toMatchObject({ code: 'not_found' });

    await store.remove(projectId, todoId, kept);
    expect(await exists(path.join(root, projectId, todoId))).toBe(false);
  });

  it('says an image is no longer available when its file is gone', async () => {
    const { store, projectId, add, item } = await setup();
    const todoId = await add('Lost');
    const [imageId] = await store.attach(projectId, todoId, [png('lost')]);
    const image = item(todoId)?.images[0];
    if (imageId === undefined || image === undefined) {
      throw new Error('missing image');
    }
    await rm(store.path(projectId, todoId, image));
    await expect(store.read(projectId, todoId, imageId)).rejects.toThrow(/no longer available/);
  });

  it('deletes the images of a removed item and of a removed project', async () => {
    const { workspace, store, projectId, add } = await setup();
    const removedItem = await add('Removed');
    const keptItem = await add('Kept');
    await store.attach(projectId, removedItem, [png('a')]);
    await store.attach(projectId, keptItem, [png('b')]);

    await workspace.execute('todo.remove', { projectId, todoId: removedItem });
    await settled(async () => !(await exists(path.join(root, projectId, removedItem))));
    expect(await exists(path.join(root, projectId, keptItem))).toBe(true);

    await workspace.execute('project.remove', { projectId });
    await settled(async () => !(await exists(path.join(root, projectId))));
  });

  it('deletes what no item references when it opens', async () => {
    const first = await setup();
    const todoId = await first.add('Kept');
    const [keptId] = await first.store.attach(first.projectId, todoId, [png('kept')]);
    first.store.dispose();
    await mkdir(path.join(root, 'gone-project', 'item'), { recursive: true });
    await writeFile(path.join(root, 'gone-project', 'item', 'a.png'), 'x');
    await mkdir(path.join(root, first.projectId, 'gone-item'), { recursive: true });
    await writeFile(path.join(root, first.projectId, todoId, 'unlisted.png'), 'x');
    await writeFile(path.join(root, 'stray.txt'), 'x');

    await setup(first.workspace);

    expect(await readdir(root)).toEqual([first.projectId]);
    expect(await readdir(path.join(root, first.projectId))).toEqual([todoId]);
    expect(await readdir(path.join(root, first.projectId, todoId))).toEqual([`${keptId}.png`]);
  });
});

describe('orphanedTodoImagePaths', () => {
  it('keeps only the files of listed images of existing items of projects that own a list', async () => {
    let counter = 0;
    const workspace = new Workspace(emptyWorkspace(), {
      newId: () => `p${++counter}`,
      isDirectory: async () => true,
      now: () => 0,
    });
    await workspace.execute('project.add', { rootPath: '/work/app' });
    await workspace.update(() => [
      {
        type: 'todo.added',
        projectId: ProjectId.parse('p1'),
        item: {
          id: 't1' as TodoId,
          text: 'item',
          status: 'open',
          note: null,
          conversationId: null,
          images: [{ id: TodoImageId.parse('i1'), mediaType: 'image/webp', bytes: 1 }],
          createdAt: 0,
          updatedAt: 0,
        },
      },
    ]);
    const orphans = orphanedTodoImagePaths(workspace.state, {
      projects: new Map([
        [
          'p1',
          new Map([
            ['t1', ['i1.webp', 'i1.png', 'i2.webp']],
            ['t2', ['i3.png']],
          ]),
        ],
        ['p2', new Map()],
      ]),
      strays: ['loose.txt'],
    });
    expect(orphans.sort()).toEqual(['loose.txt', 'p1/t1/i1.png', 'p1/t1/i2.webp', 'p1/t2', 'p2'].sort());
  });
});
