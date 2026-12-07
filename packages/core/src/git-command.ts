import { spawn } from 'node:child_process';

export interface GitOutput<T> {
  readonly code: number | null;
  readonly stdout: T;
  readonly stderr: string;
}

export interface GitRunOptions {
  readonly input?: string;
  readonly readOnly?: boolean;
  readonly skipEditor?: boolean;
  readonly batchSsh?: boolean;
}

const gitEnvironment = (options: GitRunOptions): NodeJS.ProcessEnv => ({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  ...((options.readOnly ?? true) ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
  ...(options.skipEditor === true ? { GIT_EDITOR: 'true' } : {}),
  ...(options.batchSsh === true ? { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } : {}),
});

const run = (cwd: string, args: readonly string[], options: GitRunOptions): Promise<GitOutput<Buffer>> =>
  new Promise((resolve) => {
    const child = spawn('git', args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: gitEnvironment(options),
    });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => resolve({ code: null, stdout: Buffer.alloc(0), stderr: error.message }));
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(chunks), stderr }));
    child.stdin.end(options.input ?? '');
  });

export const runGit = async (
  cwd: string,
  args: readonly string[],
  options: GitRunOptions = {},
): Promise<GitOutput<string>> => {
  const output = await run(cwd, args, options);
  return { ...output, stdout: output.stdout.toString('utf8') };
};

export const runGitBytes = (cwd: string, args: readonly string[]): Promise<GitOutput<Buffer>> =>
  run(cwd, args, { readOnly: true });

export const nulSeparated = (output: string): string[] => output.split('\0').filter((value) => value !== '');
