import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INHIBITOR_ARGS, systemdInhibitor } from './systemd-inhibitor';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'mipa-inhibitor-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const waitForFile = async (file: string, expected: string): Promise<string> => {
  const deadline = Date.now() + 5000;
  for (;;) {
    const content = await readFile(file, 'utf8').catch(() => '');
    if (content.includes(expected) || Date.now() > deadline) {
      return content;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const fakeInhibit = async (body: string): Promise<string> => {
  const file = path.join(dir, 'systemd-inhibit');
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
};

describe('systemdInhibitor', () => {
  it('runs systemd-inhibit until the hold is released', async () => {
    const record = path.join(dir, 'record');
    const executable = await fakeInhibit(`printf '%s\\n' "$@" > "${record}"; cat; echo released >> "${record}"`);
    const hold = systemdInhibitor({ executable: () => executable, log: () => undefined }).hold();
    const started = await waitForFile(record, 'cat');
    expect(started.trim().split('\n')).toEqual(INHIBITOR_ARGS);
    hold.release();
    expect(await waitForFile(record, 'released')).toContain('released');
  });

  it('logs once when systemd-inhibit is missing, and holds nothing', () => {
    const messages: string[] = [];
    const inhibitor = systemdInhibitor({ executable: () => null, log: (message) => messages.push(message) });
    inhibitor.hold().release();
    inhibitor.hold().release();
    expect(messages).toEqual(['systemd-inhibit was not found: the computer may sleep while agents work']);
  });

  it('logs when systemd-inhibit stops on its own', async () => {
    const executable = await fakeInhibit(`echo "Failed to inhibit: Access denied" >&2; exit 1`);
    const messages: string[] = [];
    systemdInhibitor({ executable: () => executable, log: (message) => messages.push(message) }).hold();
    const deadline = Date.now() + 5000;
    while (messages.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(messages).toEqual(['the sleep inhibitor stopped (1): Failed to inhibit: Access denied']);
  });
});
