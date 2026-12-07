import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TerminalId } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type SavedScreen, TerminalHistoryStore } from './terminal-history';

let directory: string;
let historyDirectory: string;
const logs: string[] = [];

const store = (): TerminalHistoryStore =>
  new TerminalHistoryStore(historyDirectory, { log: (message) => logs.push(message) });

const screen = (content: string): SavedScreen => ({ cols: 120, rows: 40, content });

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-terminal-history-test-'));
  historyDirectory = path.join(directory, 'terminals');
  logs.length = 0;
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('terminal history store', () => {
  it('finds nothing when nothing was saved', async () => {
    expect(await store().take()).toEqual(new Map());
    expect(logs).toEqual([]);
  });

  it('gives back the saved screens once, one file per terminal', async () => {
    const screens = new Map([
      ['a' as TerminalId, screen('\u001b[31mfirst\u001b[0m\r\n')],
      ['../b/c' as TerminalId, screen('second')],
    ]);
    await store().save(screens);
    expect(await readdir(historyDirectory)).toHaveLength(2);

    expect(await store().take()).toEqual(screens);
    expect(await readdir(historyDirectory)).toEqual([]);
    expect(await store().take()).toEqual(new Map());
  });

  it('removes the files of terminals that are no longer saved', async () => {
    await store().save(new Map([['closed' as TerminalId, screen('old')]]));
    await store().save(new Map([['open' as TerminalId, screen('new')]]));
    expect(await store().take()).toEqual(new Map([['open' as TerminalId, screen('new')]]));
  });

  it('skips and removes an invalid file', async () => {
    await mkdir(historyDirectory, { recursive: true });
    await writeFile(path.join(historyDirectory, 'broken.json'), 'garbage');
    await store().save(new Map());
    await writeFile(path.join(historyDirectory, 'broken.json'), '{"format":"other"}');
    expect(await store().take()).toEqual(new Map());
    expect(logs).toEqual([expect.stringContaining('ignoring the saved terminal')]);
    expect(await readdir(historyDirectory)).toEqual([]);
  });
});
