import { type Project, RelativePath } from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, readonly, ref } from 'vue';
import type { FilesBridge } from '../../../shared/bridge';
import type { FilesTabOpener } from './files-tab';
import type { NvimOpener } from './nvim';

export interface Clipboard {
  writeText(text: string): Promise<void>;
}

export interface FileActions {
  readonly notice: Readonly<Ref<string | null>>;
  edit(project: Project, path: RelativePath): Promise<void>;
  editInNvim(project: Project, path: RelativePath): Promise<void>;
  editAbsolute(project: Project, path: string): Promise<string | null>;
  open(rootPath: string, path: RelativePath): Promise<void>;
  showInFolder(rootPath: string, path: RelativePath): void;
  copyAbsolutePath(rootPath: string, path: RelativePath): Promise<void>;
  copyRelativePath(path: RelativePath): Promise<void>;
  dismissNotice(): void;
}

export const absolutePath = (rootPath: string, path: RelativePath): string =>
  path === '' ? rootPath : `${rootPath.replace(/\/+$/, '')}/${path}`;

export const pathInProject = (rootPath: string, path: string): RelativePath | null => {
  const root = `${rootPath.replace(/\/+$/, '')}/`;
  const parsed = RelativePath.safeParse(path.startsWith(root) ? path.slice(root.length) : '');
  return parsed.success && parsed.data !== '' ? parsed.data : null;
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface FileEditors {
  readonly filesTab: FilesTabOpener;
  readonly nvim: NvimOpener;
}

export const createFileActions = (files: FilesBridge, clipboard: Clipboard, editors: FileEditors): FileActions => {
  const notice = ref<string | null>(null);
  const copy = async (text: string): Promise<void> => {
    try {
      await clipboard.writeText(text);
      notice.value = null;
    } catch (error) {
      notice.value = `Could not copy the path: ${messageOf(error)}`;
    }
  };
  const reportOpening = async (path: RelativePath, opening: Promise<void>): Promise<void> => {
    try {
      await opening;
      notice.value = null;
    } catch (error) {
      notice.value = `Could not open ${path}: ${messageOf(error)}`;
    }
  };
  return {
    notice: readonly(notice),
    edit: (project, path) => reportOpening(path, editors.filesTab(project.id, path)),
    editInNvim: (project, path) => reportOpening(path, editors.nvim(project.id, absolutePath(project.rootPath, path))),
    editAbsolute: async (project, path) => {
      const inside = pathInProject(project.rootPath, path);
      try {
        await (inside === null ? editors.nvim(project.id, path) : editors.filesTab(project.id, inside));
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
