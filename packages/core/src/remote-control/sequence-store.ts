import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { writeAtomically } from '../atomic-file';

const SAVE_DELAY_MS = 2_000;

const SavedSequences = z.object({
  version: z.literal(1),
  sequences: z.record(z.string(), z.number().int().nonnegative()),
});

export interface SequenceStore {
  get(conversationId: string): number | null;
  set(conversationId: string, sequenceNum: number): void;
  forget(conversationId: string): void;
  flush(): Promise<void>;
}

export class FileSequenceStore implements SequenceStore {
  readonly #filePath: string;
  readonly #sequences: Map<string, number>;
  #timer: NodeJS.Timeout | null = null;
  #saving: Promise<void> = Promise.resolve();

  private constructor(filePath: string, sequences: Map<string, number>) {
    this.#filePath = filePath;
    this.#sequences = sequences;
  }

  static async open(filePath: string): Promise<FileSequenceStore> {
    let sequences = new Map<string, number>();
    try {
      const parsed = SavedSequences.safeParse(JSON.parse(await readFile(filePath, 'utf8')));
      if (parsed.success) {
        sequences = new Map(Object.entries(parsed.data.sequences));
      }
    } catch {
      sequences = new Map();
    }
    return new FileSequenceStore(filePath, sequences);
  }

  get(conversationId: string): number | null {
    return this.#sequences.get(conversationId) ?? null;
  }

  set(conversationId: string, sequenceNum: number): void {
    if (this.#sequences.get(conversationId) === sequenceNum) {
      return;
    }
    this.#sequences.set(conversationId, sequenceNum);
    this.#schedule();
  }

  forget(conversationId: string): void {
    if (this.#sequences.delete(conversationId)) {
      this.#schedule();
    }
  }

  async flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
      this.#save();
    }
    await this.#saving;
  }

  #schedule(): void {
    if (this.#timer !== null) {
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#save();
    }, SAVE_DELAY_MS);
    this.#timer.unref();
  }

  #save(): void {
    const content = JSON.stringify({ version: 1, sequences: Object.fromEntries(this.#sequences) });
    this.#saving = this.#saving.then(
      () => writeAtomically(this.#filePath, content),
      () => writeAtomically(this.#filePath, content),
    );
    this.#saving.catch(() => undefined);
  }
}
