import { statSync } from 'node:fs';
import { readFile, readlink } from 'node:fs/promises';
import os from 'node:os';
import {
  agentOfProject,
  layoutPanes,
  type PaneId,
  type ProjectId,
  type TerminalCommand,
  type TerminalId,
  type TerminalStatus,
  type WorkspaceState,
} from '@mipa/protocol';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal as HeadlessTerminal } from '@xterm/headless';
import * as pty from 'node-pty';
import { childEnvironment } from './environment';
import { CommandError } from './errors';
import { integratedEnvironment } from './shell-integration';
import { CommandTracker } from './terminal-commands';
import type { SavedScreen } from './terminal-history';
import type { Workspace } from './workspace';

export const INITIAL_COLUMNS = 80;
export const INITIAL_ROWS = 24;
export const SCROLLBACK_LINES = 5000;
const SCREEN_HIGH_WATER = 1024 * 1024;
const SCREEN_LOW_WATER = 256 * 1024;
export const STATUS_INTERVAL_MS = 1000;

export interface TerminalClient {
  send(terminalId: TerminalId, data: string): boolean;
  drained(): Promise<void>;
}

export interface TerminalSnapshot {
  readonly snapshot: string;
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalInspection {
  readonly foregroundProcess: string | null;
}

export interface TerminalCommands {
  readonly reported: boolean;
  readonly commands: TerminalCommand[];
}

export interface TerminalService {
  inspect(terminalId: TerminalId): Promise<TerminalInspection>;
  attach(terminalId: TerminalId, client: TerminalClient): TerminalSnapshot;
  detach(terminalId: TerminalId, client: TerminalClient): void;
  detachAll(client: TerminalClient): void;
  input(terminalId: TerminalId, data: string): void;
  resize(terminalId: TerminalId, cols: number, rows: number): void;
  screenText(terminalId: TerminalId, maxLines: number): string;
  commands(terminalId: TerminalId, limit: number): TerminalCommands;
  statuses(): ReadonlyMap<TerminalId, TerminalStatus>;
  subscribeStatus(listener: TerminalStatusListener): () => void;
}

export type TerminalStatusListener = (terminalId: TerminalId, status: TerminalStatus | null) => void;

export interface ShellCommand {
  readonly file: string;
  readonly args: readonly string[];
}

export interface TerminalManagerOptions {
  readonly shell?: ShellCommand;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDirectory?: string;
  readonly log?: (message: string) => void;
  readonly statusIntervalMs?: number;
  readonly restoredScreens?: ReadonlyMap<TerminalId, SavedScreen>;
  readonly shellIntegrationDirectory?: string;
}

export const defaultShell = (env: NodeJS.ProcessEnv = process.env): ShellCommand => {
  const file = env.SHELL || os.userInfo().shell || '/bin/sh';
  return { file, args: ['-l'] };
};

export const TERMINAL_VARIABLE = 'MIPA_TERMINAL_ID';

export const terminalEnvironment = (base: NodeJS.ProcessEnv): Record<string, string> => {
  const env = childEnvironment(base);
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'mipa';
  return env;
};

const isDirectory = (directory: string): boolean => {
  try {
    return statSync(directory).isDirectory();
  } catch {
    return false;
  }
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const foregroundProcessGroup = (stat: string): number | null => {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const group = Number(fields[5]);
  return Number.isInteger(group) && group > 0 ? group : null;
};

const attempt = async <T>(read: () => Promise<T>): Promise<T | null> => {
  try {
    return await read();
  } catch {
    return null;
  }
};

const readStatus = async (shellPid: number): Promise<TerminalStatus> => {
  const stat = await attempt(() => readFile(`/proc/${shellPid}/stat`, 'utf8'));
  const group = stat === null ? null : foregroundProcessGroup(stat);
  const foreground = group === null || group === shellPid ? null : group;
  const foregroundProcess =
    foreground === null ? null : await attempt(async () => (await readFile(`/proc/${foreground}/comm`, 'utf8')).trim());
  const cwd =
    (foreground === null ? null : await attempt(() => readlink(`/proc/${foreground}/cwd`))) ??
    (await attempt(() => readlink(`/proc/${shellPid}/cwd`)));
  return { cwd, foregroundProcess };
};

const sameStatus = (left: TerminalStatus | undefined, right: TerminalStatus): boolean =>
  left !== undefined && left.cwd === right.cwd && left.foregroundProcess === right.foregroundProcess;

const notice = (text: string): string => `\r\n\x1b[2m[mipa] ${text}\x1b[0m\r\n`;

export const RESTART_SEPARATOR = '──────── mipa restarted ────────';

export interface WorkspaceTerminal {
  readonly paneId: PaneId;
  readonly cwd: string;
  readonly projectId: ProjectId;
}

export const workspaceTerminals = (state: WorkspaceState): Map<TerminalId, WorkspaceTerminal> => {
  const terminals = new Map<TerminalId, WorkspaceTerminal>();
  for (const project of state.projects) {
    for (const tab of project.tabs) {
      for (const pane of layoutPanes(tab.root)) {
        if (pane.content.kind === 'terminal') {
          terminals.set(pane.content.terminalId, { paneId: pane.id, cwd: pane.content.cwd, projectId: project.id });
        }
      }
    }
  }
  return terminals;
};

class TerminalSession {
  readonly id: TerminalId;
  readonly #screen = new HeadlessTerminal({
    cols: INITIAL_COLUMNS,
    rows: INITIAL_ROWS,
    scrollback: SCROLLBACK_LINES,
    allowProposedApi: true,
  });
  readonly #serializer = new SerializeAddon();
  readonly #tracker: CommandTracker;
  readonly #clients = new Set<TerminalClient>();
  readonly #holds = new Set<object>();
  readonly #screenHold = {};
  #process: pty.IPty | null = null;
  #pendingBytes = 0;
  #disposed = false;

  constructor(id: TerminalId) {
    this.id = id;
    this.#screen.loadAddon(this.#serializer);
    this.#tracker = new CommandTracker(this.#screen);
  }

  start(shell: ShellCommand, cwd: string, env: Record<string, string>, onExit: () => void): void {
    try {
      const child = pty.spawn(shell.file, [...shell.args], {
        name: env.TERM ?? 'xterm-256color',
        cols: this.#screen.cols,
        rows: this.#screen.rows,
        cwd,
        env,
      });
      this.#process = child;
      child.onData((data) => this.#output(data));
      child.onExit(() => {
        this.#process = null;
        if (!this.#disposed) {
          onExit();
        }
      });
    } catch (error) {
      this.#output(notice(`cannot start ${shell.file}: ${messageOf(error)}`));
    }
  }

  announce(text: string): void {
    this.#output(notice(text));
  }

  restore(saved: SavedScreen): void {
    this.#screen.resize(saved.cols, saved.rows);
    this.#output(`${saved.content}\x1b[0m\r\n\x1b[2m${RESTART_SEPARATOR}\x1b[0m\r\n`);
  }

  save(): SavedScreen {
    const buffer = this.#screen.buffer.normal;
    const cursorRow = buffer.baseY + buffer.cursorY;
    let lastRow = buffer.length - 1;
    while (lastRow > cursorRow && (buffer.getLine(lastRow)?.translateToString(true) ?? '') === '') {
      lastRow--;
    }
    const content = this.#serializer.serialize({ excludeAltBuffer: true, excludeModes: true });
    const cursorMove = lastRow > cursorRow ? `\x1b[${lastRow - buffer.baseY + 1};1H` : '';
    return { cols: this.#screen.cols, rows: this.#screen.rows, content: `${content}${cursorMove}` };
  }

  attach(client: TerminalClient): TerminalSnapshot {
    this.#clients.add(client);
    return { snapshot: this.#serializer.serialize(), cols: this.#screen.cols, rows: this.#screen.rows };
  }

  detach(client: TerminalClient): void {
    this.#clients.delete(client);
    this.#release(client);
  }

  input(data: string): void {
    this.#process?.write(data);
  }

  screenText(maxLines: number): string {
    const buffer = this.#screen.buffer.active;
    const lines: string[] = [];
    for (let row = Math.max(0, buffer.length - maxLines); row < buffer.length; row++) {
      lines.push(buffer.getLine(row)?.translateToString(true) ?? '');
    }
    while (lines.length > 0 && lines.at(-1) === '') {
      lines.pop();
    }
    return lines.join('\n');
  }

  commands(limit: number): TerminalCommands {
    return { reported: this.#tracker.reported, commands: this.#tracker.commands(limit) };
  }

  async inspect(): Promise<TerminalInspection> {
    const status = await this.readStatus();
    return { foregroundProcess: status?.foregroundProcess ?? null };
  }

  async readStatus(): Promise<TerminalStatus | null> {
    const child = this.#process;
    return child === null ? null : readStatus(child.pid);
  }

  resize(cols: number, rows: number): void {
    if (cols === this.#screen.cols && rows === this.#screen.rows) {
      return;
    }
    this.#screen.resize(cols, rows);
    this.#process?.resize(cols, rows);
  }

  dispose(): void {
    this.#disposed = true;
    this.#clients.clear();
    const child = this.#process;
    this.#process = null;
    child?.kill();
    this.#tracker.dispose();
    this.#screen.dispose();
  }

  #output(data: string): void {
    this.#pendingBytes += data.length;
    if (this.#pendingBytes > SCREEN_HIGH_WATER) {
      this.#hold(this.#screenHold);
    }
    this.#screen.write(data, () => {
      this.#pendingBytes -= data.length;
      if (this.#pendingBytes < SCREEN_LOW_WATER) {
        this.#release(this.#screenHold);
      }
      if (this.#disposed) {
        return;
      }
      for (const client of this.#clients) {
        if (!client.send(this.id, data) && !this.#holds.has(client)) {
          this.#hold(client);
          void client.drained().then(() => this.#release(client));
        }
      }
    });
  }

  #hold(reason: object): void {
    if (this.#holds.size === 0) {
      this.#process?.pause();
    }
    this.#holds.add(reason);
  }

  #release(reason: object): void {
    if (this.#holds.delete(reason) && this.#holds.size === 0) {
      this.#process?.resume();
    }
  }
}

export class TerminalManager implements TerminalService {
  readonly #workspace: Workspace;
  readonly #shell: ShellCommand;
  readonly #baseEnv: NodeJS.ProcessEnv;
  readonly #homeDirectory: string;
  readonly #log: (message: string) => void;
  readonly #sessions = new Map<TerminalId, TerminalSession>();
  readonly #statuses = new Map<TerminalId, TerminalStatus>();
  readonly #statusListeners = new Set<TerminalStatusListener>();
  readonly #statusIntervalMs: number;
  readonly #restoredScreens: Map<TerminalId, SavedScreen>;
  readonly #shellIntegrationDirectory: string | null;
  #statusTimer: NodeJS.Timeout | null = null;
  #refreshing = false;
  #unsubscribe: (() => void) | null = null;

  constructor(workspace: Workspace, options: TerminalManagerOptions = {}) {
    const env = options.env ?? process.env;
    this.#workspace = workspace;
    this.#shell = options.shell ?? defaultShell(env);
    this.#baseEnv = env;
    this.#homeDirectory = options.homeDirectory ?? os.homedir();
    this.#log = options.log ?? ((message) => console.error(message));
    this.#statusIntervalMs = options.statusIntervalMs ?? STATUS_INTERVAL_MS;
    this.#restoredScreens = new Map(options.restoredScreens);
    this.#shellIntegrationDirectory = options.shellIntegrationDirectory ?? null;
  }

  start(): void {
    this.#reconcile(this.#workspace.state);
    this.#restoredScreens.clear();
    this.#unsubscribe = this.#workspace.subscribeCommits((state) => this.#reconcile(state));
    this.#statusTimer = setInterval(() => void this.refreshStatuses(), this.#statusIntervalMs);
    this.#statusTimer.unref();
  }

  dispose(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    if (this.#statusTimer !== null) {
      clearInterval(this.#statusTimer);
      this.#statusTimer = null;
    }
    this.#statusListeners.clear();
    this.#statuses.clear();
    for (const session of this.#sessions.values()) {
      session.dispose();
    }
    this.#sessions.clear();
  }

  saveScreens(): Map<TerminalId, SavedScreen> {
    return new Map([...this.#sessions].map(([terminalId, session]) => [terminalId, session.save()]));
  }

  get terminalIds(): TerminalId[] {
    return [...this.#sessions.keys()];
  }

  inspect(terminalId: TerminalId): Promise<TerminalInspection> {
    return this.#session(terminalId).inspect();
  }

  attach(terminalId: TerminalId, client: TerminalClient): TerminalSnapshot {
    return this.#session(terminalId).attach(client);
  }

  detach(terminalId: TerminalId, client: TerminalClient): void {
    this.#sessions.get(terminalId)?.detach(client);
  }

  detachAll(client: TerminalClient): void {
    for (const session of this.#sessions.values()) {
      session.detach(client);
    }
  }

  input(terminalId: TerminalId, data: string): void {
    this.#session(terminalId).input(data);
  }

  resize(terminalId: TerminalId, cols: number, rows: number): void {
    this.#session(terminalId).resize(cols, rows);
  }

  screenText(terminalId: TerminalId, maxLines: number): string {
    return this.#session(terminalId).screenText(maxLines);
  }

  commands(terminalId: TerminalId, limit: number): TerminalCommands {
    return this.#session(terminalId).commands(limit);
  }

  statuses(): ReadonlyMap<TerminalId, TerminalStatus> {
    return new Map(this.#statuses);
  }

  subscribeStatus(listener: TerminalStatusListener): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  async refreshStatuses(): Promise<void> {
    if (this.#refreshing) {
      return;
    }
    this.#refreshing = true;
    try {
      for (const [terminalId, session] of this.#sessions) {
        const status = await session.readStatus();
        if (status !== null && this.#sessions.get(terminalId) === session) {
          this.#setStatus(terminalId, {
            cwd: status.cwd ?? this.#statuses.get(terminalId)?.cwd ?? null,
            foregroundProcess: status.foregroundProcess,
          });
        }
      }
    } finally {
      this.#refreshing = false;
    }
  }

  #setStatus(terminalId: TerminalId, status: TerminalStatus): void {
    if (sameStatus(this.#statuses.get(terminalId), status)) {
      return;
    }
    this.#statuses.set(terminalId, status);
    for (const listener of this.#statusListeners) {
      listener(terminalId, status);
    }
  }

  #session(terminalId: TerminalId): TerminalSession {
    const session = this.#sessions.get(terminalId);
    if (session === undefined) {
      throw new CommandError('not_found', `terminal ${terminalId} does not exist`);
    }
    return session;
  }

  #reconcile(state: WorkspaceState): void {
    const wanted = workspaceTerminals(state);
    for (const [terminalId, session] of this.#sessions) {
      if (!wanted.has(terminalId)) {
        session.dispose();
        this.#sessions.delete(terminalId);
        if (this.#statuses.delete(terminalId)) {
          for (const listener of this.#statusListeners) {
            listener(terminalId, null);
          }
        }
      }
    }
    for (const [terminalId, { cwd, projectId }] of wanted) {
      if (!this.#sessions.has(terminalId)) {
        const env = {
          ...terminalEnvironment({ ...this.#baseEnv, ...agentOfProject(state, projectId).env }),
          [TERMINAL_VARIABLE]: terminalId,
        };
        this.#spawn(
          terminalId,
          cwd,
          this.#shellIntegrationDirectory === null
            ? env
            : integratedEnvironment(this.#shell, env, this.#shellIntegrationDirectory),
        );
      }
    }
  }

  #spawn(terminalId: TerminalId, cwd: string, env: Record<string, string>): void {
    const session = new TerminalSession(terminalId);
    this.#sessions.set(terminalId, session);
    const saved = this.#restoredScreens.get(terminalId);
    if (saved !== undefined) {
      this.#restoredScreens.delete(terminalId);
      session.restore(saved);
    }
    let directory = cwd;
    if (!isDirectory(cwd)) {
      directory = this.#homeDirectory;
      session.announce(`${cwd} does not exist, starting in ${directory}`);
    }
    session.start(this.#shell, directory, env, () => this.#closePaneOf(terminalId));
    this.#setStatus(terminalId, { cwd: directory, foregroundProcess: null });
  }

  #closePaneOf(terminalId: TerminalId): void {
    const terminal = workspaceTerminals(this.#workspace.state).get(terminalId);
    if (terminal === undefined) {
      return;
    }
    this.#workspace.execute('pane.close', { paneId: terminal.paneId }).catch((error: unknown) => {
      if (!(error instanceof CommandError && error.code === 'not_found')) {
        this.#log(`closing the pane of terminal ${terminalId} failed: ${messageOf(error)}`);
      }
    });
  }
}
