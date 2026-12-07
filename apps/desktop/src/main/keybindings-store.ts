import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomically } from '@mipa/core/atomic-file';
import { configDirectory } from '@mipa/core/paths';
import { z } from 'zod';
import type { LoadedKeybindings } from '../shared/bridge';

export const KEYBINDINGS_FORMAT = 'mipa-keybindings';
export const KEYBINDINGS_FORMAT_VERSION = 1;

const Overrides = z.record(z.string().min(1), z.array(z.string().min(1)));

const KeybindingsFile = z.object({
  format: z.literal(KEYBINDINGS_FORMAT),
  version: z.literal(KEYBINDINGS_FORMAT_VERSION),
  bindings: Overrides,
});

const VersionProbe = z.object({ format: z.literal(KEYBINDINGS_FORMAT), version: z.number().int() });

export const keybindingsPath = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(configDirectory(env), 'keybindings.json');

const describe = (error: unknown): string =>
  error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error);

export class KeybindingsStore {
  readonly #filePath: string;
  readonly #now: () => Date;
  #writable = true;

  constructor(filePath: string, now: () => Date = () => new Date()) {
    this.#filePath = filePath;
    this.#now = now;
  }

  async load(): Promise<LoadedKeybindings> {
    let content: string;
    try {
      content = await readFile(this.#filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { overrides: {}, problem: null };
      }
      throw error;
    }
    let data: unknown;
    try {
      data = JSON.parse(content);
      const probe = VersionProbe.safeParse(data);
      if (probe.success && probe.data.version > KEYBINDINGS_FORMAT_VERSION) {
        this.#writable = false;
        return {
          overrides: {},
          problem: `${this.#filePath} comes from a newer mipa (version ${probe.data.version}); defaults are used and the file is left untouched`,
        };
      }
      return { overrides: KeybindingsFile.parse(data).bindings, problem: null };
    } catch (error) {
      const movedTo = `${this.#filePath}.corrupt-${this.#now().toISOString().replaceAll(':', '-')}`;
      await rename(this.#filePath, movedTo);
      return { overrides: {}, problem: `${this.#filePath} was invalid (${describe(error)}), moved to ${movedTo}` };
    }
  }

  async save(overrides: unknown): Promise<void> {
    if (!this.#writable) {
      throw new Error(`${this.#filePath} comes from a newer mipa and is not overwritten`);
    }
    const bindings = Overrides.parse(overrides);
    const file = { format: KEYBINDINGS_FORMAT, version: KEYBINDINGS_FORMAT_VERSION, bindings };
    await writeAtomically(this.#filePath, `${JSON.stringify(file, null, 2)}\n`);
  }
}
