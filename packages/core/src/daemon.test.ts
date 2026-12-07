import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CoreClient } from '@mipa/client';
import { connectUnixSocket } from '@mipa/client/unix-socket';
import { DEFAULT_GROUP_AGENT } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AlreadyRunningError, startDaemon } from './daemon';
import { corePidPath, coreSocketPath, type DaemonPaths, defaultDaemonPaths } from './paths';

let directory: string;
let paths: DaemonPaths;
const logs: string[] = [];
const log = (message: string): void => {
  logs.push(message);
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-daemon-test-'));
  paths = { runtimeDir: path.join(directory, 'run'), stateDir: path.join(directory, 'state') };
  logs.length = 0;
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const connect = async (socketPath: string): Promise<CoreClient> =>
  CoreClient.connect(await connectUnixSocket(socketPath));

describe('startDaemon', () => {
  it('keeps the workspace across a restart', async () => {
    const first = await startDaemon(paths, log);
    const client = await connect(first.socketPath);
    const { groupId } = await client.request('group.create', { name: 'work' });
    await client.request('project.add', { rootPath: directory, groupId });
    client.close();
    await first.stop();

    const second = await startDaemon(paths, log);
    try {
      expect(second.loaded.status).toBe('loaded');
      const reconnected = await connect(second.socketPath);
      expect(reconnected.workspace.groups).toEqual([
        { id: groupId, name: 'work', parentId: null, projectIds: [expect.any(String)], agent: DEFAULT_GROUP_AGENT },
      ]);
      expect(reconnected.workspace.projects[0]?.rootPath).toBe(directory);
      reconnected.close();
    } finally {
      await second.stop();
    }
  });

  it('refuses to start twice for the same runtime directory', async () => {
    const running = await startDaemon(paths, log);
    try {
      await expect(startDaemon(paths, log)).rejects.toBeInstanceOf(AlreadyRunningError);
      const client = await connect(running.socketPath);
      client.close();
    } finally {
      await running.stop();
    }
  });

  it('replaces a socket file left by a crashed core', async () => {
    await mkdir(paths.runtimeDir, { recursive: true, mode: 0o700 });
    await writeFile(coreSocketPath(paths.runtimeDir), '');
    const daemon = await startDaemon(paths, log);
    try {
      (await connect(daemon.socketPath)).close();
    } finally {
      await daemon.stop();
    }
  });

  it('makes its directories private, publishes its pid, and cleans up on stop', async () => {
    await mkdir(paths.runtimeDir, { recursive: true, mode: 0o755 });
    const daemon = await startDaemon(paths, log);
    expect((await stat(paths.runtimeDir)).mode & 0o777).toBe(0o700);
    expect((await stat(paths.stateDir)).mode & 0o777).toBe(0o700);
    expect(await readFile(corePidPath(paths.runtimeDir), 'utf8')).toBe(`${process.pid}\n`);
    await daemon.stop();
    await expect(stat(daemon.socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(corePidPath(paths.runtimeDir))).rejects.toMatchObject({ code: 'ENOENT' });
    await startDaemon(paths, log).then((again) => again.stop());
  });

  it('refuses a socket path longer than Unix sockets allow', async () => {
    const runtimeDir = path.join(directory, 'x'.repeat(120));
    await expect(startDaemon({ ...paths, runtimeDir }, log)).rejects.toThrow('107-byte limit');
  });

  it('logs a recovered workspace file', async () => {
    await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(paths.stateDir, 'workspace.json'), 'garbage');
    const daemon = await startDaemon(paths, log);
    await daemon.stop();
    expect(daemon.loaded.status).toBe('recovered');
    expect(logs).toEqual([expect.stringContaining('moved to')]);
  });
});

describe('defaultDaemonPaths', () => {
  it('follows the XDG directories', () => {
    expect(defaultDaemonPaths({ XDG_RUNTIME_DIR: '/run/user/1', XDG_STATE_HOME: '/s' })).toEqual({
      runtimeDir: '/run/user/1/mipa',
      stateDir: '/s/mipa',
    });
    expect(defaultDaemonPaths({ XDG_RUNTIME_DIR: '/run/user/1' }).stateDir).toBe(
      path.join(os.homedir(), '.local', 'state', 'mipa'),
    );
  });

  it('requires a runtime directory', () => {
    expect(() => defaultDaemonPaths({})).toThrow('XDG_RUNTIME_DIR');
  });
});
