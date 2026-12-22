import type { Project, ProjectId, RelativePath } from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, readonly, ref } from 'vue';
import type { FilesBridge } from '../../../shared/bridge';

export interface Clipboard {
  writeText(text: string): Promise<void>;
}

export interface FileActions {
  readonly notice: Readonly<Ref<string | null>>;
  edit(project: Project, path: RelativePath): Promise<void>;
  editAbsolute(projectId: ProjectId, path: string): Promise<string | null>;
  open(rootPath: string, path: RelativePath): Promise<void>;
  showInFolder(rootPath: string, path: RelativePath): void;
  copyAbsolutePath(rootPath: string, path: RelativePath): Promise<void>;
  copyRelativePath(path: RelativePath): Promise<void>;
  dismissNotice(): void;
}

export const absolutePath = (rootPath: string, path: RelativePath): string =>
  path === '' ? rootPath : `${rootPath.replace(/\/+$/, '')}/${path}`;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export type Editor = (projectId: ProjectId, absolutePath: string) => Promise<void>;

export const createFileActions = (files: FilesBridge, clipboard: Clipboard, editor: Editor): FileActions => {
  const notice = ref<string | null>(null);
  const copy = async (text: string): Promise<void> => {
    try {
      await clipboard.writeText(text);
      notice.value = null;
    } catch (error) {
      notice.value = `Could not copy the path: ${messageOf(error)}`;
    }
  };
  return {
    notice: readonly(notice),
    edit: async (project, path) => {
      try {
        await editor(project.id, absolutePath(project.rootPath, path));
        notice.value = null;
      } catch (error) {
        notice.value = `Could not open ${path}: ${messageOf(error)}`;
      }
    },
    editAbsolute: async (projectId, path) => {
      try {
        await editor(projectId, path);
        return null;
      } catch (error) {
        return messageOf(error);
      }
    },
    open: async (rootPath, path) => {
      let failure: string | null;
      try {
        failure = await files.open(absolutePath(rootPath, path));
      } catch (error) {
        failure = messageOf(error);
      }
      notice.value = failure === null ? null : `Could not open ${path}: ${failure}`;
    },
    showInFolder: (rootPath, path) => {
      notice.value = null;
      files.showInFolder(absolutePath(rootPath, path));
    },
    copyAbsolutePath: (rootPath, path) => copy(absolutePath(rootPath, path)),
    copyRelativePath: (path) => copy(path),
    dismissNotice: () => {
      notice.value = null;
    },
  };
};

export const FileActionsKey: InjectionKey<FileActions> = Symbol('FileActions');

export const useFileActions = (): FileActions => {
  const actions = inject(FileActionsKey);
  if (actions === undefined) {
    throw new Error('the file actions are not provided');
  }
  return actions;
};
