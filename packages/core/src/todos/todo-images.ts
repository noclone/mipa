import type { Dirent } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type ImageMediaType,
  MAX_TODO_IMAGES,
  type ProjectId,
  type TodoId,
  type TodoImage,
  TodoImageId,
  type TodoImageUpload,
  type TodoItem,
  type WorkspaceState,
} from '@mipa/protocol';
import { requireTodo, requireTodoOwner } from '../commands';
import { CommandError } from '../errors';
import type { Workspace } from '../workspace';

const EXTENSIONS: Record<ImageMediaType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const SEGMENT = /^[A-Za-z0-9_-]+$/;

export interface StoredTodoImages {
  readonly projects: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
  readonly strays: readonly string[];
}

export const todoImageFileName = (image: TodoImage): string => `${image.id}.${EXTENSIONS[image.mediaType]}`;

export const orphanedTodoImagePaths = (state: WorkspaceState, stored: StoredTodoImages): string[] => {
  const orphans = [...stored.strays];
  for (const [projectId, items] of stored.projects) {
    const project = state.projects.find((candidate) => candidate.id === projectId && candidate.worktree === null);
    if (project === undefined) {
      orphans.push(projectId);
      continue;
    }
    for (const [todoId, files] of items) {
      const item = project.todos.find((candidate) => candidate.id === todoId);
      if (item === undefined) {
        orphans.push(path.join(projectId, todoId));
        continue;
      }
      const kept = new Set(item.images.map(todoImageFileName));
      orphans.push(...files.filter((file) => !kept.has(file)).map((file) => path.join(projectId, todoId, file)));
    }
  }
  return orphans;
};

export interface TodoImageStoreOptions {
  readonly workspace: Workspace;
  newId(): string;
  now(): number;
  log(message: string): void;
}

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';

const entries = async (directory: string): Promise<Dirent[]> => {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) {
      return [];
    }
    throw error;
  }
};

export class TodoImageStore {
  readonly #root: string;
  readonly #options: TodoImageStoreOptions;
  #unsubscribe: (() => void) | null = null;

  constructor(root: string, options: TodoImageStoreOptions) {
    this.#root = root;
    this.#options = options;
  }

  async open(): Promise<void> {
    await mkdir(this.#root, { recursive: true, mode: 0o700 });
    await chmod(this.#root, 0o700);
    await this.sweep();
    this.#unsubscribe = this.#options.workspace.subscribe(({ event }) => {
      if (event.type === 'todo.removed') {
        this.#discard(event.projectId, event.todoId);
      } else if (event.type === 'project.removed') {
        this.#discard(event.projectId);
      }
    });
  }

  dispose(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  path(projectId: ProjectId, todoId: TodoId, image: TodoImage): string {
    return path.join(this.#directory(projectId, todoId), todoImageFileName(image));
  }

  async attach(projectId: ProjectId, todoId: TodoId, uploads: readonly TodoImageUpload[]): Promise<TodoImageId[]> {
    const { workspace } = this.#options;
    const owner = requireTodoOwner(workspace.state, projectId);
    const item = requireTodo(owner, todoId);
    this.#checkRoom(item, uploads.length);
    const images = uploads.map((upload) => {
      const data = Buffer.from(upload.data, 'base64');
      const image: TodoImage = {
        id: TodoImageId.parse(this.#options.newId()),
        mediaType: upload.mediaType,
        bytes: data.length,
      };
      return { image, data, file: this.path(owner.id, todoId, image) };
    });
    const written: string[] = [];
    try {
      await mkdir(this.#directory(owner.id, todoId), { recursive: true, mode: 0o700 });
      for (const { data, file } of images) {
        await writeFile(file, data, { mode: 0o600, flag: 'wx' });
        written.push(file);
      }
      await workspace.update((state) => {
        const current = this.#item(state, projectId, todoId);
        this.#checkRoom(current, images.length);
        return [
          {
            type: 'todo.updated',
            projectId: owner.id,
            item: {
              ...current,
              images: [...current.images, ...images.map(({ image }) => image)],
              updatedAt: this.#options.now(),
            },
          },
        ];
      });
    } catch (error) {
      await Promise.all(written.map((file) => rm(file, { force: true })));
      throw error;
    }
    return images.map(({ image }) => image.id);
  }

  async remove(projectId: ProjectId, todoId: TodoId, imageId: TodoImageId): Promise<void> {
    const removed: { image?: TodoImage; ownerId?: ProjectId } = {};
    await this.#options.workspace.update((state) => {
      const ownerId = requireTodoOwner(state, projectId).id;
      const current = this.#item(state, projectId, todoId);
      removed.image = this.#image(current, imageId);
      removed.ownerId = ownerId;
      return [
        {
          type: 'todo.updated',
          projectId: ownerId,
          item: {
            ...current,
            images: current.images.filter((candidate) => candidate.id !== imageId),
            updatedAt: this.#options.now(),
          },
        },
      ];
    });
    if (removed.image !== undefined && removed.ownerId !== undefined) {
      await rm(this.path(removed.ownerId, todoId, removed.image), { force: true });
      await rmdir(this.#directory(removed.ownerId, todoId)).catch(() => undefined);
    }
  }

  async read(
    projectId: ProjectId,
    todoId: TodoId,
    imageId: TodoImageId,
  ): Promise<{ mediaType: ImageMediaType; data: string }> {
    const state = this.#options.workspace.state;
    const owner = requireTodoOwner(state, projectId);
    const image = this.#image(requireTodo(owner, todoId), imageId);
    try {
      const data = await readFile(this.path(owner.id, todoId, image));
      return { mediaType: image.mediaType, data: data.toString('base64') };
    } catch (error) {
      if (isMissing(error)) {
        throw new CommandError('not_found', 'This image is no longer available.');
      }
      throw error;
    }
  }

  async sweep(): Promise<void> {
    const stored = await this.#stored();
    const orphans = orphanedTodoImagePaths(this.#options.workspace.state, stored);
    await Promise.all(orphans.map((relative) => rm(path.join(this.#root, relative), { recursive: true, force: true })));
  }

  async #stored(): Promise<StoredTodoImages> {
    const projects = new Map<string, Map<string, string[]>>();
    const strays: string[] = [];
    for (const projectEntry of await entries(this.#root)) {
      if (!projectEntry.isDirectory()) {
        strays.push(projectEntry.name);
        continue;
      }
      const items = new Map<string, string[]>();
      projects.set(projectEntry.name, items);
      for (const itemEntry of await entries(path.join(this.#root, projectEntry.name))) {
        if (!itemEntry.isDirectory()) {
          strays.push(path.join(projectEntry.name, itemEntry.name));
          continue;
        }
        const files = await entries(path.join(this.#root, projectEntry.name, itemEntry.name));
        items.set(
          itemEntry.name,
          files.map((file) => file.name),
        );
      }
    }
    return { projects, strays };
  }

  #item(state: WorkspaceState, projectId: ProjectId, todoId: TodoId): TodoItem {
    return requireTodo(requireTodoOwner(state, projectId), todoId);
  }

  #image(item: TodoItem, imageId: TodoImageId): TodoImage {
    const image = item.images.find((candidate) => candidate.id === imageId);
    if (image === undefined) {
      throw new CommandError('not_found', `image ${imageId} does not exist`);
    }
    return image;
  }

  #checkRoom(item: TodoItem, adding: number): void {
    if (item.images.length + adding > MAX_TODO_IMAGES) {
      throw new CommandError('invalid_params', `An item holds at most ${MAX_TODO_IMAGES} images.`);
    }
  }

  #directory(...segments: string[]): string {
    for (const segment of segments) {
      if (!SEGMENT.test(segment)) {
        throw new Error(`${segment} cannot name a TODO image folder`);
      }
    }
    return path.join(this.#root, ...segments);
  }

  #discard(...segments: string[]): void {
    const removal = (async () => {
      await rm(this.#directory(...segments), { recursive: true, force: true });
    })();
    removal.catch((error: unknown) =>
      this.#options.log(`removing the TODO images of ${segments.join('/')} failed: ${error}`),
    );
  }
}
