import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { emptyWorkspace, type PaneId, type TerminalId } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { integratedEnvironment, USER_ZDOTDIR_VARIABLE, writeShellIntegration, zshDirectory } from './shell-integration';
import { TerminalManager } from './terminals';
import { Workspace } from './workspace';

const findZsh = (): string | null => {
  try {
    return execFileSync('sh', ['-c', 'command -v zsh'], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
};

const zsh = findZsh();

let directory: string;
let home: string;
let integration: string;
let workspace: Workspace;
let manager: TerminalManager | null = null;
let firstPane: PaneId;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async <T>(read: () => T | undefined, timeoutMs = 10_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await sleep(20);
  }
};

const startZsh = async (env: Record<string, string>): Promise<TerminalId> => {
  if (zsh === null) {
    throw new Error('zsh is missing');
  }
  manager = new TerminalManager(workspace, {
    shell: { file: zsh, args: ['-l'] },
    env: { PATH: process.env.PATH, HOME: home, ...env },
    homeDirectory: home,
    log: () => undefined,
    shellIntegrationDirectory: integration,
  });
  manager.start();
  return (await workspace.execute('pane.openTerminal', { paneId: firstPane })).terminalId;
};

const runCommand = async (terminalId: TerminalId, line: string, count: number) => {
  const current = manager?.commands(terminalId, 50).commands.length ?? 0;
  manager?.input(terminalId, `${line}\r`);
  return waitFor(() => {
    const { commands } = manager?.commands(terminalId, 50) ?? { commands: [] };
    const last = commands.at(-1);
    return commands.length >= Math.min(current + count, 50) && last !== undefined && !last.running
      ? commands.slice(-count)
      : undefined;
  });
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-shell-integration-test-'));
  home = path.join(directory, 'home');
  integration = path.join(directory, 'integration');
  await mkdir(home);
  await writeShellIntegration(integration);
  workspace = new Workspace(emptyWorkspace());
  const { projectId } = await workspace.execute('project.add', { rootPath: home });
  const pane = workspace.state.projects.find((project) => project.id === projectId)?.tabs[0]?.panesByRecency[0];
  if (pane === undefined) {
    throw new Error('the new project has no pane');
  }
  firstPane = pane;
});

afterEach(async () => {
  manager?.dispose();
  manager = null;
  await rm(directory, { recursive: true, force: true });
});

describe('integrated environment', () => {
  it('points zsh at the integration files and remembers where the user files are', () => {
    const env = { HOME: '/home/me', PATH: '/usr/bin' };
    expect(integratedEnvironment({ file: '/usr/bin/zsh', args: ['-l'] }, env, '/run/mipa')).toEqual({
      ...env,
      ZDOTDIR: zshDirectory('/run/mipa'),
      [USER_ZDOTDIR_VARIABLE]: '/home/me',
    });
    expect(
      integratedEnvironment({ file: 'zsh', args: [] }, { ...env, ZDOTDIR: '/home/me/.config/zsh' }, '/run/mipa'),
    ).toMatchObject({ [USER_ZDOTDIR_VARIABLE]: '/home/me/.config/zsh' });
  });

  it('leaves other shells as they are', () => {
    const env = { HOME: '/home/me' };
    expect(integratedEnvironment({ file: '/bin/bash', args: ['-l'] }, env, '/run/mipa')).toEqual(env);
  });
});

describe.skipIf(zsh === null)('zsh integration', () => {
  it('runs the user startup files and reports each command with its output and exit code', async () => {
    await writeFile(path.join(home, '.zshenv'), 'export FROM_ZSHENV=env\n');
    await writeFile(path.join(home, '.zprofile'), 'export FROM_ZPROFILE=profile\n');
    await writeFile(
      path.join(home, '.zshrc'),
      "PROMPT='%% '\nalias greet='echo hello-from-rc'\nlate_hook() { true }\nprecmd_functions+=(late_hook)\n",
    );
    const terminalId = await startZsh({});
    const [greet] = await runCommand(terminalId, 'greet', 1);
    expect(greet).toEqual({ command: 'greet', output: 'hello-from-rc', exitCode: 0, running: false, truncated: false });
    const [failed] = await runCommand(terminalId, 'echo "a;b" && (exit 3)', 1);
    expect(failed).toMatchObject({ command: 'echo "a;b" && (exit 3)', output: 'a;b', exitCode: 3 });
    const [variables] = await runCommand(
      terminalId,
      'echo "$FROM_ZSHENV $FROM_ZPROFILE zdotdir=${ZDOTDIR-unset} user=${MIPA_USER_ZDOTDIR-unset}"',
      1,
    );
    expect(variables?.output).toBe('env profile zdotdir=unset user=unset');
  });

  it('keeps a ZDOTDIR of the user, from the environment or from their .zshenv', async () => {
    const own = path.join(home, '.config', 'zsh');
    await mkdir(own, { recursive: true });
    await writeFile(path.join(home, '.zshenv'), `export ZDOTDIR=${own}\n`);
    await writeFile(path.join(own, '.zshrc'), "PROMPT='%% '\nalias where='echo rc-in-zdotdir'\n");
    const terminalId = await startZsh({});
    const [where] = await runCommand(terminalId, 'where; echo "zdotdir=$ZDOTDIR"', 1);
    expect(where?.output).toBe(`rc-in-zdotdir\nzdotdir=${own}`);
  });
});
