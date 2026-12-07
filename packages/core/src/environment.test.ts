import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { childEnvironment, findExecutable } from './environment';

describe('child environments', () => {
  it('drops the variables a running Claude Code session injects', () => {
    const env = childEnvironment({
      HOME: '/home/me',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'abc',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
    });
    expect(env).toEqual({ HOME: '/home/me', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000' });
  });

  it('keeps the API key, so Claude Code picks its authentication as it does in a terminal', () => {
    expect(childEnvironment({ HOME: '/home/me', ANTHROPIC_API_KEY: 'sk-x' })).toEqual({
      HOME: '/home/me',
      ANTHROPIC_API_KEY: 'sk-x',
    });
  });
});

describe('findExecutable', () => {
  let root: string | null = null;

  afterEach(async () => {
    if (root !== null) {
      await rm(root, { recursive: true, force: true });
      root = null;
    }
  });

  it('returns the first executable file named on the search path', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mipa-path-'));
    const [plain, directory, first, second] = ['plain', 'directory', 'first', 'second'].map((name) =>
      path.join(root as string, name),
    ) as [string, string, string, string];
    await mkdir(plain);
    await writeFile(path.join(plain, 'claude'), '');
    await mkdir(path.join(directory, 'claude'), { recursive: true });
    for (const bin of [first, second]) {
      await mkdir(bin);
      await writeFile(path.join(bin, 'claude'), '#!/bin/sh\n');
      await chmod(path.join(bin, 'claude'), 0o755);
    }
    expect(findExecutable('claude', ['relative', plain, directory, first, second].join(':'))).toBe(
      path.join(first, 'claude'),
    );
  });

  it('returns null when nothing matches', () => {
    expect(findExecutable('claude', undefined)).toBeNull();
    expect(findExecutable('claude', '/nonexistent')).toBeNull();
  });
});
