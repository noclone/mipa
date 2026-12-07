import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ClipboardEntry, ConversationId } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClipboardLog, KEPT_COPIES } from './clipboard-log';

let directory: string;
let log: ClipboardLog;
const errors: unknown[] = [];
const received: [string, ClipboardEntry][] = [];
const conversation = 'conv-1' as ConversationId;

const drop = async (name: string, text: string): Promise<void> => {
  await writeFile(path.join(log.inbox, name), text);
};

const waitFor = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 3000;
  while (!check() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-clipboard-'));
  errors.length = 0;
  received.length = 0;
  log = new ClipboardLog(path.join(directory, 'clipboard'), { onError: (error) => errors.push(error) });
  await log.open();
  log.subscribe((conversationId, entry) => received.push([conversationId, entry]));
});

afterEach(async () => {
  log.close();
  await rm(directory, { recursive: true, force: true });
});

describe('ClipboardLog', () => {
  it('files what a conversation copied and tells its listeners', async () => {
    await drop('conv-1.1796000000123456789.42.copy', '  npm run build\n');
    await waitFor(() => received.length === 1);
    expect(received).toEqual([
      ['conv-1', { id: '1796000000123456789-42', at: 1796000000123, preview: 'npm run build', length: 16 }],
    ]);
    expect(await log.text(conversation, '1796000000123456789-42')).toBe('  npm run build\n');
    expect(await readdir(log.inbox)).toEqual([]);
    expect((await stat(path.join(directory, 'clipboard', 'conv-1'))).mode & 0o777).toBe(0o700);
  });

  it('lists the newest copies first and keeps only the last ones', async () => {
    for (let index = 0; index < KEPT_COPIES + 2; index += 1) {
      await drop(`conv-1.${1796000000000000000n + BigInt(index) * 1000n}.7.copy`, `copy ${index}`);
      await waitFor(() => received.length === index + 1);
    }
    const entries = await log.entries(conversation);
    expect(entries).toHaveLength(KEPT_COPIES);
    expect(entries[0]?.preview).toBe(`copy ${KEPT_COPIES + 1}`);
    expect(entries.at(-1)?.preview).toBe('copy 2');
  });

  it('ignores partial files and names it does not know, and forgets a conversation', async () => {
    await drop('.conv-1.1796000000000000000.1.partial', 'half');
    await drop('not a conversation.1.2.copy', 'nope');
    await drop('conv-1.1796000000000000001.1.copy', 'kept');
    await waitFor(() => received.length === 1);
    expect((await log.entries(conversation)).map((entry) => entry.preview)).toEqual(['kept']);
    expect(await log.text(conversation, '../../x')).toBeNull();
    await log.forget(conversation);
    expect(await log.entries(conversation)).toEqual([]);
  });

  it('picks up copies made while mipa was not running', async () => {
    log.close();
    await drop('conv-2.1796000000000000005.3.copy', 'offline');
    const reopened = new ClipboardLog(path.join(directory, 'clipboard'), { onError: (error) => errors.push(error) });
    await reopened.open();
    expect((await reopened.entries('conv-2' as ConversationId)).map((entry) => entry.preview)).toEqual(['offline']);
    reopened.close();
  });

  it('shortens long previews', async () => {
    await drop('conv-1.1796000000000000009.1.copy', 'x'.repeat(500));
    await waitFor(() => received.length === 1);
    expect(received[0]?.[1].preview).toHaveLength(200);
    expect(received[0]?.[1].preview.endsWith('…')).toBe(true);
  });
});
