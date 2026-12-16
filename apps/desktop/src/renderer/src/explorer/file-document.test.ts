import type { FileContent, FileVersion, FileWriteOutcome } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileDocument, type EditorPort, type FileDocument } from './file-document';

const DELAY = 100;

interface FakeDisk {
  text: string;
  version: number;
  readonly writes: { text: string; version: FileVersion | null }[];
  failWrites: boolean;
}

interface FakeEditor extends EditorPort {
  type(text: string): void;
  current: string;
}

const versionOf = (disk: FakeDisk): FileVersion => `v${disk.version}` as FileVersion;

const fakeDisk = (text: string): FakeDisk => ({ text, version: 1, writes: [], failWrites: false });

const store = (disk: FakeDisk) => ({
  read: async (): Promise<FileContent> => ({ kind: 'text', text: disk.text, version: versionOf(disk) }),
  write: async (text: string, version: FileVersion | null): Promise<FileWriteOutcome> => {
    disk.writes.push({ text, version });
    if (disk.failWrites) {
      throw new Error('disk full');
    }
    if (version !== null && version !== versionOf(disk)) {
      return { kind: 'changedOnDisk' };
    }
    disk.text = text;
    disk.version += 1;
    return { kind: 'saved', version: versionOf(disk) };
  },
});

const fakeEditor = (initial: string): FakeEditor => {
  let revision = 1;
  const editor: FakeEditor = {
    current: initial,
    text: () => editor.current,
    revision: () => revision,
    replace: (text) => {
      editor.current = text;
      revision += 1;
    },
    type: (text) => {
      editor.current = text;
      revision += 1;
    },
  };
  return editor;
};

const changeOnDisk = (disk: FakeDisk, text: string): void => {
  disk.text = text;
  disk.version += 1;
};

let disk: FakeDisk;
let document: FileDocument;
let editor: FakeEditor;

const openEditor = async (): Promise<void> => {
  await document.open();
  const load = document.load.value;
  if (load.kind !== 'ready' || load.content.kind !== 'text') {
    throw new Error('the file did not load as text');
  }
  editor = fakeEditor(load.content.text);
  document.attach(editor);
};

const type = (text: string): void => {
  editor.type(text);
  document.edited();
};

beforeEach(() => {
  vi.useFakeTimers();
  disk = fakeDisk('one');
  document = createFileDocument(store(disk), DELAY);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createFileDocument', () => {
  it('loads the file, then saves the edits a moment after the typing stops', async () => {
    await openEditor();
    expect(document.save.value.kind).toBe('saved');

    type('two');
    expect(document.save.value.kind).toBe('modified');
    await vi.advanceTimersByTimeAsync(DELAY / 2);
    type('three');
    await vi.advanceTimersByTimeAsync(DELAY / 2);
    expect(disk.writes).toEqual([]);

    await vi.advanceTimersByTimeAsync(DELAY);
    expect(disk.writes).toEqual([{ text: 'three', version: 'v1' }]);
    expect(disk.text).toBe('three');
    expect(document.save.value.kind).toBe('saved');
  });

  it('saves at once when flushed, and not at all when the edits were undone', async () => {
    await openEditor();
    type('two');
    await document.flush();
    expect(disk.text).toBe('two');

    const saved = editor.revision();
    type('three');
    editor.revision = () => saved;
    document.edited();
    expect(document.save.value.kind).toBe('saved');
    await vi.advanceTimersByTimeAsync(DELAY * 2);
    expect(disk.writes).toHaveLength(1);
  });

  it('takes a change made on disk while there are no unsaved edits', async () => {
    await openEditor();
    changeOnDisk(disk, 'from an agent');
    await document.diskChanged();
    expect(editor.current).toBe('from an agent');
    expect(document.save.value.kind).toBe('saved');

    type('mine');
    await document.flush();
    expect(disk.writes.at(-1)).toEqual({ text: 'mine', version: 'v2' });
  });

  it('ignores the change notice of its own save', async () => {
    await openEditor();
    type('two');
    await document.flush();
    const revision = editor.revision();
    await document.diskChanged();
    expect(editor.revision()).toBe(revision);
  });

  it('stops saving when the file changed on disk under unsaved edits, until the user chooses', async () => {
    await openEditor();
    type('mine');
    changeOnDisk(disk, 'theirs');
    await document.diskChanged();
    expect(document.save.value.kind).toBe('changedOnDisk');
    await vi.advanceTimersByTimeAsync(DELAY * 2);
    expect(disk.writes).toEqual([]);

    await document.overwriteDisk();
    expect(disk.text).toBe('mine');
    expect(document.save.value.kind).toBe('saved');
  });

  it('reloads the disk version when the user drops their edits', async () => {
    await openEditor();
    type('mine');
    changeOnDisk(disk, 'theirs');
    await vi.advanceTimersByTimeAsync(DELAY * 2);
    expect(document.save.value.kind).toBe('changedOnDisk');

    await document.reloadFromDisk();
    expect(editor.current).toBe('theirs');
    expect(document.save.value.kind).toBe('saved');
    type('theirs and mine');
    await document.flush();
    expect(disk.text).toBe('theirs and mine');
  });

  it('reports a failed save and tries again after the next edit', async () => {
    await openEditor();
    disk.failWrites = true;
    type('two');
    await document.flush();
    expect(document.save.value).toEqual({ kind: 'failed', message: 'disk full' });

    disk.failWrites = false;
    type('three');
    expect(document.save.value.kind).toBe('failed');
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(disk.text).toBe('three');
    expect(document.save.value.kind).toBe('saved');
  });

  it('saves the pending edits when closed, with the text taken before the editor goes away', async () => {
    await openEditor();
    type('last words');
    const closing = document.close();
    editor.current = 'disposed';
    expect(await closing).toBe('saved');
    expect(disk.text).toBe('last words');
  });

  it('says the edits are lost when closed while the file changed on disk', async () => {
    await openEditor();
    expect(await createFileDocument(store(disk), DELAY).close()).toBe('clean');
    type('mine');
    changeOnDisk(disk, 'theirs');
    await document.diskChanged();
    expect(await document.close()).toBe('lost');
    expect(disk.text).toBe('theirs');
  });

  it('reports a file that cannot be read', async () => {
    const failing = createFileDocument(
      {
        read: async () => {
          throw new Error('gone');
        },
        write: async () => ({ kind: 'changedOnDisk' }),
      },
      DELAY,
    );
    await failing.open();
    expect(failing.load.value).toEqual({ kind: 'failed', message: 'gone' });
  });
});
