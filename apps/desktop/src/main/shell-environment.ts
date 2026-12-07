import { spawn } from 'node:child_process';

const MARK = '__MIPA_SHELL_ENVIRONMENT__';
const TIMEOUT_MS = 10_000;
const SKIPPED = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);

export const parseEnvironment = (output: string): Record<string, string> | null => {
  const start = output.indexOf(MARK);
  const end = output.lastIndexOf(MARK);
  if (start === -1 || end <= start) {
    return null;
  }
  const entries = output
    .slice(start + MARK.length, end)
    .split('\0')
    .flatMap((entry) => {
      const equals = entry.indexOf('=');
      const name = equals <= 0 ? '' : entry.slice(0, equals);
      return name === '' || SKIPPED.has(name) ? [] : [[name, entry.slice(equals + 1)] as const];
    });
  return Object.fromEntries(entries);
};

export const shellEnvironment = (shell: string, timeoutMs = TIMEOUT_MS): Promise<Record<string, string> | null> =>
  new Promise((resolve) => {
    const child = spawn(shell, ['-i', '-l', '-c', `printf '%s' '${MARK}'; env -0; printf '%s' '${MARK}'`], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: process.env,
    });
    let output = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(parseEnvironment(output));
    });
  });
