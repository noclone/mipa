import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_GROUP_AGENT, emptyWorkspace, type PaneId, type TerminalId, type TerminalStatus } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandError } from './errors';
import {
  foregroundProcessGroup,
  RESTART_SEPARATOR,
  type TerminalClient,
  TerminalManager,
  terminalEnvironment,
  workspaceTerminals,
} from './terminals';
import { Workspace } from './workspace';

let directory: string;
let workspace: Workspace;
let manager: TerminalManager;
let firstPane: PaneId;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (condition: () => boolean, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await sleep(10);
  }
};

class RecordingClient implements TerminalClient {
  output = '';
  accepting = true;
  #release: (() => void) | null = null;

  send(_terminalId: TerminalId, data: string): boolean {
    this.output += data;
    return this.accepting;
  }

  drained(): Promise<void> {
    return new Promise((resolve) => {
      this.#release = resolve;
    });
  }

  drain(): void {
    this.accepting = true;
    this.#release?.();
  }
}

const startManager = (options: ConstructorParameters<typeof TerminalManager>[1] = {}): TerminalManager => {
  manager = new TerminalManager(workspace, {
    shell: { file: '/bin/sh', args: [] },
    env: { PATH: process.env.PATH, HOME: directory },
    homeDirectory: directory,
    log: () => undefined,
    ...options,
  });
  manager.start();
  return manager;
};

const openTerminal = async (paneId: PaneId = firstPane): Promise<TerminalId> =>
  (await workspace.execute('pane.openTerminal', { paneId })).terminalId;

const shellPid = async (terminalId: TerminalId, client: RecordingClient): Promise<number> => {
  manager.input(terminalId, 'echo "pid=$$="\n');
  await waitFor(() => /pid=\d+=/.test(client.output));
  return Number(/pid=(\d+)=/.exec(client.output)?.[1]);
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-terminals-test-'));
  workspace = new Workspace(emptyWorkspace());
  const { projectId } = await workspace.execute('project.add', { rootPath: directory });
  const pane = workspace.state.projects.find((project) => project.id === projectId)?.tabs[0]?.panesByRecency[0];
  if (pane === undefined) {
    throw new Error('the new project has no pane');
  }
  firstPane = pane;
});

afterEach(async () => {
  manager?.dispose();
  await rm(directory, { recursive: true, force: true });
});

describe('pane.openTerminal', () => {
  it('turns a launcher into a terminal started in the project root', async () => {
    const terminalId = await openTerminal();
    expect(workspaceTerminals(workspace.state).get(terminalId)).toMatchObject({ paneId: firstPane, cwd: directory });
  });

  it('refuses a pane that already shows a terminal', async () => {
    await openTerminal();
    await expect(openTerminal()).rejects.toMatchObject({ code: 'conflict' });
  });
});

describe('terminal manager', () => {
  it('runs a shell in the pane directory and streams its output to attached clients', async () => {
    startManager();
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    manager.input(terminalId, 'echo "cwd=$(pwd)="\n');
    await waitFor(() => client.output.includes(`cwd=${directory}=`));
  });

  it('sets the variables of the project group in its shells, over the inherited ones and under the terminal ones', async () => {
    const projectId = workspace.state.projects[0]?.id;
    if (projectId === undefined) {
      throw new Error('no project');
    }
    const { groupId } = await workspace.execute('group.create', { name: 'perso' });
    await workspace.execute('project.move', { projectId, groupId });
    await workspace.execute('group.setAgent', {
      groupId,
      agent: { ...DEFAULT_GROUP_AGENT, env: { APP_MODE: 'review', HOME: '/elsewhere', TERM_PROGRAM: 'other' } },
    });
    startManager();
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    manager.input(terminalId, 'echo "mode=$APP_MODE= home=$HOME= term=$TERM_PROGRAM="\n');
    await waitFor(() => client.output.includes('mode=review= home=/elsewhere= term=mipa='));
  });

  it('tells a shell which terminal it runs in', async () => {
    startManager();
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    manager.input(terminalId, 'echo "terminal=$MIPA_TERMINAL_ID="\n');
    await waitFor(() => client.output.includes(`terminal=${terminalId}=`));
  });

  it('gives a late client the screen so far, then only what follows', async () => {
    startManager();
    const terminalId = await openTerminal();
    const early = new RecordingClient();
    manager.attach(terminalId, early);
    manager.input(terminalId, 'echo first-$((20+1))\n');
    await waitFor(() => early.output.includes('first-21'));

    const late = new RecordingClient();
    const { snapshot, cols, rows } = manager.attach(terminalId, late);
    expect(snapshot).toContain('first-21');
    expect([cols, rows]).toEqual([80, 24]);

    manager.input(terminalId, 'echo second-$((40+2))\n');
    await waitFor(() => late.output.includes('second-42'));
    expect(late.output).not.toContain('first-21');
  });

  it('stops sending to a detached client', async () => {
    startManager();
    const terminalId = await openTerminal();
    const watcher = new RecordingClient();
    const leaver = new RecordingClient();
    manager.attach(terminalId, watcher);
    manager.attach(terminalId, leaver);
    manager.detach(terminalId, leaver);
    manager.input(terminalId, 'echo after-$((1+1))\n');
    await waitFor(() => watcher.output.includes('after-2'));
    expect(leaver.output).toBe('');
  });

  it('reads the end of the screen as plain text', async () => {
    startManager();
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    manager.input(terminalId, "printf '\\033[31mred\\033[0m\\nline two\\n'\n");
    await waitFor(() => manager.screenText(terminalId, 100).includes('line two\n'));
    const text = manager.screenText(terminalId, 100);
    expect(text).toContain('red\nline two');
    expect(text).not.toContain('\u001b');
    expect(manager.screenText(terminalId, 1).split('\n')).toHaveLength(1);
    expect(() => manager.screenText('ghost' as TerminalId, 10)).toThrow(CommandError);
  });

  it('resizes the pty and the screen', async () => {
    startManager();
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    manager.resize(terminalId, 100, 30);
    manager.input(terminalId, 'stty size\n');
    await waitFor(() => client.output.includes('30 100'));
    expect(manager.attach(terminalId, new RecordingClient())).toMatchObject({ cols: 100, rows: 30 });
  });

  it('closes the pane when the shell exits', async () => {
    startManager();
    const { paneId: second } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    const terminalId = await openTerminal(second);
    manager.input(terminalId, 'exit\n');
    await waitFor(() => !workspaceTerminals(workspace.state).has(terminalId));
    expect(workspace.state.projects[0]?.tabs[0]?.panesByRecency).toEqual([firstPane]);
    expect(manager.terminalIds).toEqual([]);
  });

  it('kills the shell of a pane that goes away', async () => {
    startManager();
    const { paneId: second } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    const terminalId = await openTerminal(second);
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    const pid = await shellPid(terminalId, client);
    await workspace.execute('pane.close', { paneId: second });
    expect(manager.terminalIds).toEqual([]);
    await waitFor(() => !isAlive(pid));
    expect(() => manager.input(terminalId, 'x')).toThrow(CommandError);
  });

  it('starts the terminals already in the workspace and keeps them when a pane moves', async () => {
    const { paneId: second } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    const terminalId = await openTerminal(second);
    startManager();
    expect(manager.terminalIds).toEqual([terminalId]);
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    const pid = await shellPid(terminalId, client);
    await workspace.execute('pane.sendToTab', { paneId: second, tabId: null });
    expect(manager.terminalIds).toEqual([terminalId]);
    expect(isAlive(pid)).toBe(true);
  });

  it('kills the shells without closing their panes when disposed', async () => {
    startManager();
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    const pid = await shellPid(terminalId, client);
    manager.dispose();
    await waitFor(() => !isAlive(pid));
    await sleep(50);
    expect(workspaceTerminals(workspace.state).has(terminalId)).toBe(true);
  });

  it('saves each screen with its scrollback, and shows it above the new shell after a restart', async () => {
    const terminalId = await openTerminal();
    startManager();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    manager.resize(terminalId, 100, 10);
    manager.input(
      terminalId,
      "i=1; while [ $i -le 30 ]; do echo old-line-$i; i=$((i+1)); done; printf '\\033[32mgreen\\033[0m\\n'\n",
    );
    await waitFor(() => manager.screenText(terminalId, 100).includes('green'));
    const saved = manager.saveScreens();
    expect([...saved.keys()]).toEqual([terminalId]);
    expect(saved.get(terminalId)).toMatchObject({ cols: 100, rows: 10 });
    manager.dispose();

    startManager({ restoredScreens: saved });
    const restored = new RecordingClient();
    const { snapshot, cols, rows } = manager.attach(terminalId, restored);
    expect([cols, rows]).toEqual([100, 10]);
    await waitFor(() => `${snapshot}${restored.output}`.includes(RESTART_SEPARATOR));
    expect(`${snapshot}${restored.output}`).toContain('\u001b[32mgreen');
    manager.input(terminalId, 'echo new-$((2+3))\n');
    await waitFor(() => manager.screenText(terminalId, 1000).includes('new-5'));
    const text = manager.screenText(terminalId, 1000);
    expect(text).toContain('old-line-1\n');
    expect(text.indexOf('old-line-30')).toBeLessThan(text.indexOf(RESTART_SEPARATOR));
    expect(text.indexOf(RESTART_SEPARATOR)).toBeLessThan(text.indexOf('new-5'));
  });

  it('puts the separator below the last line of the old screen, not over it', async () => {
    const terminalId = await openTerminal();
    startManager();
    manager.input(terminalId, 'clear; printf "%s\\n%s\\n%s\\033[1;1H" to""p mid""dle bot""tom\n');
    await waitFor(() => manager.screenText(terminalId, 100).includes('bottom'));
    await sleep(100);
    const saved = manager.saveScreens();
    manager.dispose();

    startManager({ restoredScreens: saved });
    await waitFor(() => manager.screenText(terminalId, 100).includes(RESTART_SEPARATOR));
    const lines = manager.screenText(terminalId, 100).split('\n');
    expect(lines).toContain('middle');
    expect(lines).toContain('bottom');
    expect(lines.indexOf(RESTART_SEPARATOR)).toBeGreaterThan(lines.indexOf('bottom'));
  });

  it('restores the normal screen without a full-screen program left open', async () => {
    const terminalId = await openTerminal();
    startManager();
    manager.input(terminalId, 'echo before-$((1+1)); printf "\\033[?1049hfullscreen-$((3+4))"\n');
    await waitFor(() => manager.screenText(terminalId, 100).includes('fullscreen-7'));
    const saved = manager.saveScreens();
    manager.dispose();

    startManager({ restoredScreens: saved });
    await waitFor(() => manager.screenText(terminalId, 100).includes(RESTART_SEPARATOR));
    const text = manager.screenText(terminalId, 100);
    expect(text).toContain('before-2');
    expect(text).not.toContain('fullscreen-7');
  });

  it('only restores a saved screen once, and ignores those of unknown terminals', async () => {
    const terminalId = await openTerminal();
    const saved = new Map([
      [terminalId, { cols: 80, rows: 24, content: 'kept-once' }],
      ['ghost' as TerminalId, { cols: 80, rows: 24, content: 'never-shown' }],
    ]);
    startManager({ restoredScreens: saved });
    expect(manager.terminalIds).toEqual([terminalId]);
    await waitFor(() => manager.screenText(terminalId, 100).includes(RESTART_SEPARATOR));
    expect(manager.screenText(terminalId, 100)).toContain('kept-once');
  });

  it('starts in the home directory when the pane directory is gone', async () => {
    const terminalId = await openTerminal();
    const home = await mkdtemp(path.join(os.tmpdir(), 'mipa-terminals-home-'));
    try {
      await rm(directory, { recursive: true });
      startManager({ homeDirectory: home });
      const client = new RecordingClient();
      manager.attach(terminalId, client);
      manager.input(terminalId, 'echo "cwd=$(pwd)="\n');
      await waitFor(() => client.output.includes(`cwd=${home}=`));
      expect(client.output).toContain(`${directory} does not exist, starting in ${home}`);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('names the process running in the foreground, if any', async () => {
    startManager();
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    await shellPid(terminalId, client);
    expect(await manager.inspect(terminalId)).toEqual({ foregroundProcess: null });
    manager.input(terminalId, 'sleep 30\n');
    const deadline = Date.now() + 5000;
    let inspection = await manager.inspect(terminalId);
    while (inspection.foregroundProcess !== 'sleep' && Date.now() < deadline) {
      await sleep(20);
      inspection = await manager.inspect(terminalId);
    }
    expect(inspection).toEqual({ foregroundProcess: 'sleep' });
    manager.input(terminalId, '\x03');
    await waitFor(() => client.output.includes('^C'));
  });

  it('reports the live directory and foreground process of each terminal', async () => {
    startManager({ statusIntervalMs: 20 });
    const seen: { terminalId: TerminalId; status: TerminalStatus | null }[] = [];
    manager.subscribeStatus((terminalId, status) => seen.push({ terminalId, status }));
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    await shellPid(terminalId, client);
    const root = await realpath(directory);
    expect(manager.statuses().get(terminalId)?.foregroundProcess).toBeNull();

    await mkdir(path.join(directory, 'sub'));
    manager.input(terminalId, 'cd sub\n');
    await waitFor(() => manager.statuses().get(terminalId)?.cwd === path.join(root, 'sub'));

    manager.input(terminalId, 'sleep 30\n');
    await waitFor(() => manager.statuses().get(terminalId)?.foregroundProcess === 'sleep');
    manager.input(terminalId, '\x03');
    await waitFor(() => manager.statuses().get(terminalId)?.foregroundProcess === null);
    expect(seen.every((entry) => entry.terminalId === terminalId)).toBe(true);

    await workspace.execute('pane.close', { paneId: firstPane });
    await waitFor(() => seen.at(-1)?.status === null);
    expect(manager.statuses().has(terminalId)).toBe(false);
  });

  it('pauses the shell while a client is congested', async () => {
    startManager();
    const terminalId = await openTerminal();
    const client = new RecordingClient();
    manager.attach(terminalId, client);
    client.accepting = false;
    manager.input(terminalId, 'seq 1 300000; echo done-$((3*3))\n');
    await sleep(500);
    const whileCongested = client.output.length;
    await sleep(500);
    expect(client.output.length).toBe(whileCongested);
    expect(client.output).not.toContain('done-9');
    client.drain();
    await waitFor(() => client.output.includes('done-9'), 15000);
  });
});

describe('terminal environment', () => {
  it('drops launcher variables and advertises the terminal', () => {
    const env = terminalEnvironment({
      HOME: '/home/me',
      PATH: '/repo/node_modules/.bin:/usr/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin:/usr/bin',
      ELECTRON_RUN_AS_NODE: '1',
      npm_lifecycle_event: 'dev',
      INIT_CWD: '/repo',
      TERM: 'dumb',
      UNSET: undefined,
    });
    expect(env).toEqual({
      HOME: '/home/me',
      PATH: '/usr/bin',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'mipa',
    });
  });
});

describe('foreground process group', () => {
  it('reads the terminal foreground group, even when the command name has spaces and parentheses', () => {
    expect(foregroundProcessGroup('4242 (my (odd) cmd) S 1 4242 4242 34816 5150 4194560 0')).toBe(5150);
    expect(foregroundProcessGroup('4242 (sh) S 1 4242 4242 0 -1 4194560 0')).toBeNull();
  });
});
