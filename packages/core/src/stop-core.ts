import { readFile } from 'node:fs/promises';

const STOP_TIMEOUT_MS = 5000;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const readPid = async (pidPath: string): Promise<number | null> => {
  try {
    const pid = Number.parseInt(await readFile(pidPath, 'utf8'), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};

const isMipaCore = async (pid: number): Promise<boolean> => {
  try {
    const commandLine = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0');
    return commandLine.some((argument) => argument.endsWith('/core.js'));
  } catch {
    return false;
  }
};

export type StopOutcome =
  | { readonly kind: 'notRunning' }
  | { readonly kind: 'stopped'; readonly pid: number }
  | { readonly kind: 'notCore'; readonly pid: number }
  | { readonly kind: 'stillRunning'; readonly pid: number };

export const stopCore = async (pidPath: string, timeoutMs = STOP_TIMEOUT_MS): Promise<StopOutcome> => {
  const pid = await readPid(pidPath);
  if (pid === null || !isAlive(pid)) {
    return { kind: 'notRunning' };
  }
  if (!(await isMipaCore(pid))) {
    return { kind: 'notCore', pid };
  }
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return isAlive(pid) ? { kind: 'stillRunning', pid } : { kind: 'stopped', pid };
};
