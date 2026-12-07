import os from 'node:os';
import path from 'node:path';

export interface DaemonPaths {
  readonly runtimeDir: string;
  readonly stateDir: string;
}

const PROFILE = /^[a-z0-9][a-z0-9-]*$/;

export const profileName = (env: NodeJS.ProcessEnv = process.env): string => {
  const profile = env.MIPA_PROFILE;
  if (profile === undefined || profile === '') {
    return 'mipa';
  }
  if (!PROFILE.test(profile)) {
    throw new Error(`MIPA_PROFILE must be lowercase letters, digits and dashes, got ${profile}`);
  }
  return `mipa-${profile}`;
};

export const configDirectory = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), profileName(env));

export const defaultDaemonPaths = (env: NodeJS.ProcessEnv = process.env): DaemonPaths => {
  const runtimeBase = env.XDG_RUNTIME_DIR;
  if (runtimeBase === undefined || runtimeBase === '') {
    throw new Error('XDG_RUNTIME_DIR is not set');
  }
  const stateBase = env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  const profile = profileName(env);
  return { runtimeDir: path.join(runtimeBase, profile), stateDir: path.join(stateBase, profile) };
};

export const coreSocketPath = (runtimeDir: string): string => path.join(runtimeDir, 'core.sock');

export const coreLogPath = (stateDir: string): string => path.join(stateDir, 'core.log');

export const corePidPath = (runtimeDir: string): string => path.join(runtimeDir, 'core.pid');
