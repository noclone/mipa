import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { credentialsPath, readAccessToken } from './claude-login';
import { verdictOf } from './sdk-bridge-client';
import { FileSequenceStore } from './sequence-store';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-remote-control-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('readAccessToken', () => {
  const write = (content: unknown): Promise<void> => writeFile(credentialsPath(directory), JSON.stringify(content));

  it('reads the claude.ai access token while it is valid', async () => {
    await write({ claudeAiOauth: { accessToken: 'token-1', expiresAt: 2000 } });
    await expect(readAccessToken(directory, () => 1000)).resolves.toBe('token-1');
  });

  it('refuses an expired token', async () => {
    await write({ claudeAiOauth: { accessToken: 'token-1', expiresAt: 1000 } });
    await expect(readAccessToken(directory, () => 1000)).resolves.toBeNull();
  });

  it('returns nothing when there is no claude.ai login', async () => {
    await expect(readAccessToken(directory)).resolves.toBeNull();
    await write({ mcpOAuth: {} });
    await expect(readAccessToken(directory)).resolves.toBeNull();
    await writeFile(credentialsPath(directory), 'not json');
    await expect(readAccessToken(directory)).resolves.toBeNull();
  });
});

describe('FileSequenceStore', () => {
  it('keeps the stream positions across restarts', async () => {
    const file = path.join(directory, 'remote-control.json');
    const store = await FileSequenceStore.open(file);
    store.set('a', 3);
    store.set('b', 5);
    store.forget('b');
    await store.flush();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, sequences: { a: 3 } });
    const reopened = await FileSequenceStore.open(file);
    expect(reopened.get('a')).toBe(3);
    expect(reopened.get('b')).toBeNull();
  });

  it('starts empty from a missing or unreadable file', async () => {
    const file = path.join(directory, 'remote-control.json');
    expect((await FileSequenceStore.open(file)).get('a')).toBeNull();
    await writeFile(file, '{"version":2}');
    expect((await FileSequenceStore.open(file)).get('a')).toBeNull();
  });
});

describe('verdictOf', () => {
  it('reads an approval, with or without an always-allow rule', () => {
    expect(
      verdictOf({
        subtype: 'success',
        request_id: 'r',
        response: { behavior: 'allow', updatedInput: { a: 1 }, updatedPermissions: [{ type: 'addRules' }] },
      }),
    ).toEqual({ behavior: 'allow', updatedInput: { a: 1 }, alwaysAllow: true });
    expect(verdictOf({ subtype: 'success', request_id: 'r', response: { behavior: 'allow' } })).toEqual({
      behavior: 'allow',
      updatedInput: null,
      alwaysAllow: false,
    });
  });

  it('reads a refusal or an error as a denial', () => {
    expect(verdictOf({ subtype: 'success', request_id: 'r', response: { behavior: 'deny' } })).toEqual({
      behavior: 'deny',
    });
    expect(verdictOf({ subtype: 'error', request_id: 'r', error: 'x' })).toEqual({ behavior: 'deny' });
  });

  it('rejects malformed answers', () => {
    expect(verdictOf(null)).toBeNull();
    expect(verdictOf({ subtype: 'success', request_id: 'r' })).toBeNull();
    expect(verdictOf({ subtype: 'success', request_id: 'r', response: { behavior: 'maybe' } })).toBeNull();
  });
});
