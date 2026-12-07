import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

export const CLAUDE_SESSION_VARIABLES = [
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_AGENT_SDK_VERSION',
  'CLAUDE_CODE_ARTIFACT',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_SESSION_ID',
] as const;

const LAUNCHER_PATH_ENTRY = /\/(node_modules\/\.bin|node-gyp-bin)$/;

const SESSION_VARIABLES = new Set<string>(CLAUDE_SESSION_VARIABLES);

export const childEnvironment = (base: NodeJS.ProcessEnv): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (
      value === undefined ||
      key.startsWith('ELECTRON_') ||
      key.startsWith('npm_') ||
      key === 'INIT_CWD' ||
      SESSION_VARIABLES.has(key)
    ) {
      continue;
    }
    env[key] = value;
  }
  if (env.PATH !== undefined) {
    env.PATH = env.PATH.split(':')
      .filter((entry) => !LAUNCHER_PATH_ENTRY.test(entry))
      .join(':');
  }
  return env;
};

const isExecutableFile = (candidate: string): boolean => {
  try {
    accessSync(candidate, constants.X_OK);
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
};

export const findExecutable = (name: string, searchPath: string | undefined): string | null =>
  (searchPath ?? '')
    .split(':')
    .filter((directory) => path.isAbsolute(directory))
    .map((directory) => path.join(directory, name))
    .find(isExecutableFile) ?? null;
