import { constants } from 'node:fs';
import { access, readFile, rename, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const VERSION = /^\d{8}-\d{4}-[0-9a-f]{7,40}(?:-dirty)?$/;
export const EXECUTABLE = 'mipa';

export interface InstallLayout {
  readonly root: string;
  readonly versions: string;
  readonly current: string;
  readonly latest: string;
}

export const installLayout = (env: NodeJS.ProcessEnv = process.env): InstallLayout => {
  const root = path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'mipa');
  return {
    root,
    versions: path.join(root, 'versions'),
    current: path.join(root, 'current'),
    latest: path.join(root, 'latest'),
  };
};

export const versionExecutable = (layout: InstallLayout, version: string): string =>
  path.join(layout.versions, version, EXECUTABLE);

const isExecutable = async (file: string): Promise<boolean> => {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export const readLatest = async (layout: InstallLayout): Promise<string | null> => {
  let version: string;
  try {
    version = (await readFile(layout.latest, 'utf8')).trim();
  } catch {
    return null;
  }
  return VERSION.test(version) && (await isExecutable(versionExecutable(layout, version))) ? version : null;
};

export const availableUpdate = async (layout: InstallLayout, running: string | null): Promise<string | null> => {
  if (running === null) {
    return null;
  }
  const latest = await readLatest(layout);
  return latest !== null && latest !== running ? latest : null;
};

export const switchCurrent = async (layout: InstallLayout, version: string): Promise<void> => {
  if (!VERSION.test(version) || !(await isExecutable(versionExecutable(layout, version)))) {
    throw new Error(`version ${version} is not installed`);
  }
  const temporary = `${layout.current}.${process.pid}.tmp`;
  await rm(temporary, { force: true });
  await symlink(path.join('versions', version), temporary);
  await rename(temporary, layout.current);
};
