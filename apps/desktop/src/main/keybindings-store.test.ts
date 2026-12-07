import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KeybindingsStore, keybindingsPath } from './keybindings-store';

let directory: string;
let filePath: string;
const now = () => new Date('2026-12-04T10:00:00Z');

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-keybindings-'));
  filePath = path.join(directory, 'mipa', 'keybindings.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('keybindings store', () => {
  it('lives in the XDG config directory', () => {
    expect(keybindingsPath({ XDG_CONFIG_HOME: '/cfg' })).toBe('/cfg/mipa/keybindings.json');
    expect(keybindingsPath({ XDG_CONFIG_HOME: '/cfg', MIPA_PROFILE: 'dev' })).toBe('/cfg/mipa-dev/keybindings.json');
    expect(keybindingsPath({})).toBe(path.join(os.homedir(), '.config', 'mipa', 'keybindings.json'));
  });

  it('starts with no overrides when the file is missing', async () => {
    expect(await new KeybindingsStore(filePath).load()).toEqual({ overrides: {}, problem: null });
  });

  it('saves overrides and reads them back', async () => {
    const store = new KeybindingsStore(filePath);
    await store.save({ 'pane.close': ['Alt+q'], palette: [] });
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
      format: 'mipa-keybindings',
      version: 1,
      bindings: { 'pane.close': ['Alt+q'], palette: [] },
    });
    expect(await new KeybindingsStore(filePath).load()).toEqual({
      overrides: { 'pane.close': ['Alt+q'], palette: [] },
      problem: null,
    });
  });

  it('refuses to save something that is not a set of overrides', async () => {
    await expect(new KeybindingsStore(filePath).save({ 'pane.close': 'Alt+q' })).rejects.toThrow();
  });

  it('moves an invalid file aside and starts from the defaults', async () => {
    const store = new KeybindingsStore(filePath, now);
    await store.save({});
    await writeFile(filePath, '{"format":"mipa-keybindings","version":1,"bindings":{"x":"Alt+q"}}');
    const loaded = await store.load();
    expect(loaded.overrides).toEqual({});
    expect(loaded.problem).toContain('was invalid');
    expect(await readdir(path.dirname(filePath))).toEqual(['keybindings.json.corrupt-2026-12-04T10-00-00.000Z']);
  });

  it('leaves a file from a newer mipa untouched and does not overwrite it', async () => {
    const store = new KeybindingsStore(filePath);
    await store.save({});
    const newer = '{"format":"mipa-keybindings","version":2,"bindings":{}}';
    await writeFile(filePath, newer);
    const loaded = await store.load();
    expect(loaded).toMatchObject({ overrides: {} });
    expect(loaded.problem).toContain('newer mipa');
    await expect(store.save({ palette: ['Alt+o'] })).rejects.toThrow('newer mipa');
    expect(await readFile(filePath, 'utf8')).toBe(newer);
  });
});
