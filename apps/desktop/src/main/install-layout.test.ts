import { chmod, mkdir, mkdtemp, readlink, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { availableUpdate, type InstallLayout, installLayout, readLatest, switchCurrent } from './install-layout';

let directory: string;
let layout: InstallLayout;

const install = async (version: string): Promise<void> => {
  await mkdir(path.join(layout.versions, version), { recursive: true });
  const executable = path.join(layout.versions, version, 'mipa');
  await writeFile(executable, '#!/bin/sh\n');
  await chmod(executable, 0o755);
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-install-'));
  layout = installLayout({ XDG_DATA_HOME: directory });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('install layout', () => {
  it('lives under the data home', () => {
    expect(layout.root).toBe(path.join(directory, 'mipa'));
  });

  it('offers the latest version only when it is installed and differs from the running one', async () => {
    const running = '20261206-1800-abc1234';
    const next = '20261206-1900-def5678-dirty';
    await install(running);
    expect(await availableUpdate(layout, running)).toBeNull();
    await writeFile(layout.latest, `${next}\n`);
    expect(await readLatest(layout)).toBeNull();
    await install(next);
    expect(await availableUpdate(layout, running)).toBe(next);
    expect(await availableUpdate(layout, next)).toBeNull();
    expect(await availableUpdate(layout, null)).toBeNull();
    await writeFile(layout.latest, '../../etc\n');
    expect(await readLatest(layout)).toBeNull();
  });

  it('points current at a version, replacing the previous link', async () => {
    await install('20261206-1800-abc1234');
    await install('20261206-1900-def5678');
    await switchCurrent(layout, '20261206-1800-abc1234');
    await switchCurrent(layout, '20261206-1900-def5678');
    expect(await readlink(layout.current)).toBe(path.join('versions', '20261206-1900-def5678'));
    await expect(switchCurrent(layout, '20261206-2000-0000000')).rejects.toThrow(/not installed/);
  });
});
