import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { coreLogPath, coreSocketPath, defaultDaemonPaths } from '@mipa/core/paths';

const START_TIMEOUT_MS = 10_000;
const ALREADY_RUNNING_EXIT_CODE = 2;

const canConnect = (socketPath: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const startCore = async (socketPath: string, stateDir: string): Promise<void> => {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const logPath = coreLogPath(stateDir);
  const log = openSync(logPath, 'a', 0o600);
  let exitCode: number | null = null;
  try {
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'core.js')], {
      detached: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    child.once('exit', (code) => {
      exitCode = code ?? -1;
    });
    child.unref();
  } finally {
    closeSync(log);
  }
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await canConnect(socketPath)) {
      return;
    }
    if (exitCode !== null && exitCode !== ALREADY_RUNNING_EXIT_CODE) {
      throw new Error(`the mipa core exited with code ${exitCode}, see ${logPath}`);
    }
    await sleep(50);
  }
  throw new Error(`the mipa core did not start within ${START_TIMEOUT_MS} ms, see ${logPath}`);
};

let starting: Promise<string> | null = null;

export const ensureCore = (): Promise<string> => {
  starting ??= (async () => {
    const paths = defaultDaemonPaths();
    const socketPath = coreSocketPath(paths.runtimeDir);
    if (!(await canConnect(socketPath))) {
      await startCore(socketPath, paths.stateDir);
    }
    return socketPath;
  })().finally(() => {
    starting = null;
  });
  return starting;
};
