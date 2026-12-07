import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { TerminalId } from '@mipa/protocol';
import { z } from 'zod';
import { writeAtomically } from './atomic-file';

export const TERMINAL_HISTORY_FORMAT = 'mipa-terminal-history';
export const TERMINAL_HISTORY_FORMAT_VERSION = 1;

export interface SavedScreen {
  readonly cols: number;
  readonly rows: number;
  readonly content: string;
}

const PersistedScreen = z.object({
  format: z.literal(TERMINAL_HISTORY_FORMAT),
  version: z.literal(TERMINAL_HISTORY_FORMAT_VERSION),
  terminalId: TerminalId,
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  content: z.string(),
});

const FILE_SUFFIX = '.json';

const fileNameOf = (terminalId: TerminalId): string =>
  `${Buffer.from(terminalId, 'utf8').toString('base64url')}${FILE_SUFFIX}`;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface TerminalHistoryStoreOptions {
  readonly log?: (message: string) => void;
}

export class TerminalHistoryStore {
  readonly #directory: string;
  readonly #log: (message: string) => void;

  constructor(directory: string, options: TerminalHistoryStoreOptions = {}) {
    this.#directory = directory;
    this.#log = options.log ?? ((message) => console.error(message));
  }

  async take(): Promise<Map<TerminalId, SavedScreen>> {
    const screens = new Map<TerminalId, SavedScreen>();
    for (const name of await this.#fileNames()) {
      const file = path.join(this.#directory, name);
      try {
        const saved = PersistedScreen.parse(JSON.parse(await readFile(file, 'utf8')));
        screens.set(saved.terminalId, { cols: saved.cols, rows: saved.rows, content: saved.content });
      } catch (error) {
        this.#log(`ignoring the saved terminal ${file}: ${messageOf(error)}`);
      }
      await this.#remove(file);
    }
    return screens;
  }

  async save(screens: ReadonlyMap<TerminalId, SavedScreen>): Promise<void> {
    const kept = new Set<string>();
    for (const [terminalId, screen] of screens) {
      const name = fileNameOf(terminalId);
      kept.add(name);
      const persisted = {
        format: TERMINAL_HISTORY_FORMAT,
        version: TERMINAL_HISTORY_FORMAT_VERSION,
        terminalId,
        cols: screen.cols,
        rows: screen.rows,
        content: screen.content,
      };
      try {
        await writeAtomically(path.join(this.#directory, name), JSON.stringify(persisted));
      } catch (error) {
        this.#log(`saving terminal ${terminalId} failed: ${messageOf(error)}`);
      }
    }
    for (const name of await this.#fileNames()) {
      if (!kept.has(name)) {
        await this.#remove(path.join(this.#directory, name));
      }
    }
  }

  async #remove(file: string): Promise<void> {
    try {
      await rm(file, { force: true });
    } catch (error) {
      this.#log(`removing the saved terminal ${file} failed: ${messageOf(error)}`);
    }
  }

  async #fileNames(): Promise<string[]> {
    try {
      return (await readdir(this.#directory)).filter((name) => name.endsWith(FILE_SUFFIX));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.#log(`reading the saved terminals in ${this.#directory} failed: ${messageOf(error)}`);
      }
      return [];
    }
  }
}
