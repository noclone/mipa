import type { FileContent, FileVersion, FileWriteOutcome } from '@mipa/protocol';
import { type ShallowRef, shallowRef } from 'vue';

export const AUTOSAVE_DELAY_MS = 600;

export interface FileStore {
  read(): Promise<FileContent>;
  write(text: string, version: FileVersion | null): Promise<FileWriteOutcome>;
}

export interface EditorPort {
  text(): string;
  revision(): number;
  replace(text: string): void;
}

export type DocumentLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly content: FileContent };

export type SaveState =
  | { readonly kind: 'saved' }
  | { readonly kind: 'modified' }
  | { readonly kind: 'saving' }
  | { readonly kind: 'changedOnDisk' }
  | { readonly kind: 'failed'; readonly message: string };

export interface FileDocument {
  readonly load: Readonly<ShallowRef<DocumentLoad>>;
  readonly save: Readonly<ShallowRef<SaveState>>;
  open(): Promise<void>;
  attach(port: EditorPort): void;
  edited(): void;
  flush(): Promise<void>;
  diskChanged(): Promise<void>;
  reloadFromDisk(): Promise<void>;
  overwriteDisk(): Promise<void>;
  close(): Promise<'clean' | 'saved' | 'lost'>;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const createFileDocument = (store: FileStore, delayMs = AUTOSAVE_DELAY_MS): FileDocument => {
  const load = shallowRef<DocumentLoad>({ kind: 'loading' });
  const save = shallowRef<SaveState>({ kind: 'saved' });
  let port: EditorPort | null = null;
  let version: FileVersion | null = null;
  let savedRevision = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let closed = false;

  const isDirty = (): boolean => port !== null && port.revision() !== savedRevision;

  const cancelTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const settle = (): void => {
    const state = save.value.kind;
    if (state === 'changedOnDisk' || state === 'saving') {
      return;
    }
    if (state === 'failed' && isDirty()) {
      return;
    }
    save.value = isDirty() ? { kind: 'modified' } : { kind: 'saved' };
  };

  interface Snapshot {
    readonly text: string;
    readonly revision: number;
  }

  const snapshot = (): Snapshot | null => (port === null ? null : { text: port.text(), revision: port.revision() });

  const write = async (force: boolean, taken: Snapshot | null = null): Promise<void> => {
    const current = taken ?? snapshot();
    if (current === null || (!force && version === null)) {
      return;
    }
    const { text, revision } = current;
    save.value = { kind: 'saving' };
    try {
      const outcome = await store.write(text, force ? null : version);
      if (outcome.kind === 'changedOnDisk') {
        save.value = { kind: 'changedOnDisk' };
        return;
      }
      version = outcome.version;
      savedRevision = revision;
      save.value = { kind: 'saved' };
      settle();
      if (isDirty() && !closed) {
        schedule();
      }
    } catch (error) {
      save.value = { kind: 'failed', message: messageOf(error) };
    }
  };

  const run = (force: boolean, taken: Snapshot | null = null): Promise<void> => {
    const previous = running ?? Promise.resolve();
    const next = previous.then(() => write(force, taken));
    running = next.finally(() => {
      if (running === next) {
        running = null;
      }
    });
    return next;
  };

  const flush = async (): Promise<void> => {
    cancelTimer();
    await running;
    if (isDirty() && save.value.kind !== 'changedOnDisk') {
      await run(false);
    }
  };

  function schedule(): void {
    cancelTimer();
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, delayMs);
  }

  const takeDisk = (content: FileContent): void => {
    if (content.kind !== 'text' || port === null) {
      port = null;
      load.value = { kind: 'ready', content };
      version = content.kind === 'text' ? content.version : null;
      return;
    }
    port.replace(content.text);
    version = content.version;
    savedRevision = port.revision();
    save.value = { kind: 'saved' };
  };

  return {
    load,
    save,
    open: async () => {
      try {
        const content = await store.read();
        version = content.kind === 'text' ? content.version : null;
        load.value = { kind: 'ready', content };
      } catch (error) {
        load.value = { kind: 'failed', message: messageOf(error) };
      }
    },
    attach: (editor) => {
      port = editor;
      savedRevision = editor.revision();
      save.value = { kind: 'saved' };
    },
    edited: () => {
      if (save.value.kind === 'changedOnDisk') {
        return;
      }
      settle();
      if (isDirty()) {
        schedule();
      } else {
        cancelTimer();
      }
    },
    flush,
    diskChanged: async () => {
      if (closed || load.value.kind === 'loading') {
        return;
      }
      await running;
      let content: FileContent;
      try {
        content = await store.read();
      } catch {
        return;
      }
      if (content.kind === 'text' && content.version === version) {
        return;
      }
      if (isDirty() || save.value.kind === 'saving') {
        cancelTimer();
        save.value = { kind: 'changedOnDisk' };
        return;
      }
      takeDisk(content);
    },
    reloadFromDisk: async () => {
      cancelTimer();
      await running;
      try {
        const content = await store.read();
        save.value = { kind: 'saved' };
        takeDisk(content);
      } catch (error) {
        save.value = { kind: 'failed', message: messageOf(error) };
      }
    },
    overwriteDisk: async () => {
      cancelTimer();
      await running;
      await run(true);
    },
    close: async () => {
      closed = true;
      cancelTimer();
      const dirty = isDirty();
      const taken = dirty ? snapshot() : null;
      port = null;
      if (taken === null) {
        return 'clean';
      }
      await running;
      if (save.value.kind === 'changedOnDisk') {
        return 'lost';
      }
      await run(false, taken);
      return save.value.kind === 'saved' ? 'saved' : 'lost';
    },
  };
};
