import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QueuedMessageStore } from './queued-messages';

let directory: string;
let file: string;
const errors: unknown[] = [];

const open = async (): Promise<QueuedMessageStore> => {
  const store = new QueuedMessageStore(file, { onError: (error) => errors.push(error) });
  await store.open();
  return store;
};

const message = (id: string) => ({ id, text: `text ${id}`, attachments: [], at: 1 });

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-queued-'));
  file = path.join(directory, 'queued-messages.json');
  errors.length = 0;
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('QueuedMessageStore', () => {
  it('saves the queues and reads them back, leaving out empty ones', async () => {
    const store = await open();
    store.set('c1', [message('a'), message('b')]);
    store.set('c2', [message('c')]);
    store.set('c2', []);
    await store.close();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      format: 'mipa-queued-messages',
      version: 1,
      conversations: { c1: [message('a'), message('b')] },
    });
    const reopened = await open();
    expect(reopened.conversations()).toEqual(['c1']);
    expect(reopened.messages('c1')).toEqual([message('a'), message('b')]);
    expect(reopened.messages('c2')).toEqual([]);
  });

  it('forgets the queues of conversations that are gone', async () => {
    const store = await open();
    store.set('c1', [message('a')]);
    store.set('c2', [message('b')]);
    store.forget((conversationId) => conversationId === 'c2');
    await store.close();
    expect((await open()).conversations()).toEqual(['c2']);
  });

  it('starts empty and reports an unreadable file', async () => {
    await writeFile(file, '{"format":"mipa-queued-messages","version":9}');
    const store = await open();
    expect(store.conversations()).toEqual([]);
    expect(String(errors[0])).toContain('ignoring an unreadable queued messages file');
  });
});
