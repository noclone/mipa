import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { shimEnvironment, writeShims } from './clipboard-shims';

let directory: string;
let shims: string;
let real: string;
let inbox: string;

const fakeTool = (name: string): string =>
  `#!/bin/sh\nprintf '%s\\n' "$*" > "${'$'}{FAKE_LOG}/${name}.args"\ncat > "${'$'}{FAKE_LOG}/${name}.stdin"\nexit 3\n`;

const run = (command: string, args: string[], input: string) =>
  spawnSync(path.join(shims, command), args, {
    input,
    env: {
      ...shimEnvironment({ PATH: `${real}:/usr/bin:/bin` }, shims, inbox, 'conv-1'),
      FAKE_LOG: directory,
    },
    encoding: 'utf8',
  });

const recorded = async (): Promise<string[]> => {
  const names = (await readdir(inbox)).filter((name) => name.endsWith('.copy')).sort();
  return Promise.all(names.map((name) => readFile(path.join(inbox, name), 'utf8')));
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-shims-'));
  shims = path.join(directory, 'bin');
  real = path.join(directory, 'real');
  inbox = path.join(directory, 'inbox');
  await mkdir(real);
  await mkdir(inbox);
  for (const name of ['xclip', 'wl-copy', 'pbcopy']) {
    await writeFile(path.join(real, name), fakeTool(name), { mode: 0o755 });
  }
  await writeShims(shims);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('clipboard shims', () => {
  it('records what xclip copies to the clipboard and still hands it to the real xclip', async () => {
    const result = run('xclip', ['-selection', 'clipboard'], 'npm run build\n');
    expect(result.status).toBe(3);
    expect(await readFile(path.join(directory, 'xclip.stdin'), 'utf8')).toBe('npm run build\n');
    expect(await readFile(path.join(directory, 'xclip.args'), 'utf8')).toBe('-selection clipboard\n');
    expect(await recorded()).toEqual(['npm run build\n']);
    expect((await readdir(inbox)).every((name) => name.startsWith('conv-1.'))).toBe(true);
  });

  it('leaves reads, the primary selection and file arguments alone', async () => {
    run('xclip', ['-selection', 'clipboard', '-o'], '');
    run('xclip', ['-i'], 'primary text');
    run('xclip', ['-sel', 'clip', 'notes.txt'], '');
    expect(await recorded()).toEqual([]);
    run('xclip', ['-sel', 'c'], 'short form');
    expect(await recorded()).toEqual(['short form']);
  });

  it('records wl-copy from stdin or from its arguments, but not when clearing or using the primary selection', async () => {
    run('wl-copy', [], 'from stdin');
    run('wl-copy', ['--type', 'text/plain', 'hello', 'world'], '');
    run('wl-copy', ['--clear'], '');
    run('wl-copy', ['--primary'], 'primary');
    expect((await recorded()).sort()).toEqual(['from stdin', 'hello world']);
  });

  it('records pbcopy', async () => {
    run('pbcopy', [], 'mac text');
    expect(await recorded()).toEqual(['mac text']);
  });

  it('runs the real command untouched when no conversation is set', async () => {
    const result = spawnSync(path.join(shims, 'xclip'), ['-selection', 'clipboard'], {
      input: 'outside',
      env: { MIPA_ORIGINAL_PATH: `${real}:/usr/bin:/bin`, PATH: `${shims}:/usr/bin:/bin`, FAKE_LOG: directory },
      encoding: 'utf8',
    });
    expect(result.status).toBe(3);
    expect(await readFile(path.join(directory, 'xclip.stdin'), 'utf8')).toBe('outside');
    expect(await recorded()).toEqual([]);
  });

  it('skips the shims of another mipa found on the original PATH, so nested mipas never loop', async () => {
    const outer = path.join(directory, 'outer-bin');
    await writeShims(outer);
    const result = spawnSync(path.join(shims, 'xclip'), ['-selection', 'clipboard'], {
      input: 'nested',
      env: {
        ...shimEnvironment({ PATH: `${outer}:${real}:/usr/bin:/bin` }, shims, inbox, 'conv-1'),
        FAKE_LOG: directory,
      },
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(result.status).toBe(3);
    expect(await readFile(path.join(directory, 'xclip.stdin'), 'utf8')).toBe('nested');
    expect(await recorded()).toEqual(['nested']);
  });

  it('says the command is missing when it is not installed', async () => {
    await rm(path.join(real, 'pbcopy'));
    const result = run('pbcopy', [], 'text');
    expect(result.status).toBe(127);
    expect(result.stderr).toBe('pbcopy: command not found\n');
  });
});
