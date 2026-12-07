import { readFile } from 'node:fs/promises';
import os from 'node:os';
import type { ConversationId } from '@mipa/protocol';
import { z } from 'zod';
import { writeAtomically } from '../atomic-file';

export const INTERRUPTIONS_FORMAT = 'mipa-interruptions';
export const INTERRUPTIONS_VERSION = 2;

const REBOOT_GAP_MS = 5_000;
const REBOOT_WINDOW_MS = 10 * 60_000;
const AUTOMATIC_WINDOW_MS = 5 * 60_000;
const AUTOMATIC_LIMIT = 3;
const KEPT_CONTINUATIONS = 50;

export const StopCause = z.enum(['quit', 'crash', 'reboot']);
export type StopCause = z.infer<typeof StopCause>;

export const Waiting = z.object({ kind: z.enum(['permission', 'question']), label: z.string() });
export type Waiting = z.infer<typeof Waiting>;

const LegacyWaiting = z.enum(['permission', 'question']);

const Run = z.object({
  id: z.string().min(1),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
});
type Run = z.infer<typeof Run>;

const Work = z.object({
  conversationId: z.string().min(1),
  startedAt: z.number(),
  replying: z.boolean(),
  waiting: Waiting.nullable(),
  background: z.array(z.string()),
});
type Work = z.infer<typeof Work>;

const Interrupted = Work.extend({
  cause: StopCause,
  run: z.string().min(1),
});
export type Interrupted = z.infer<typeof Interrupted>;

const Continued = z.object({
  conversationId: z.string().min(1),
  startedAt: z.number(),
  at: z.number(),
});

const InterruptionsFile = z.object({
  format: z.literal(INTERRUPTIONS_FORMAT),
  version: z.literal(INTERRUPTIONS_VERSION),
  run: Run,
  work: z.array(Work),
  interrupted: z.array(Interrupted),
  continued: z.array(Continued),
});
type InterruptionsFile = z.infer<typeof InterruptionsFile>;

const legacyWork = (waiting: z.infer<typeof LegacyWaiting> | null) => ({
  replying: true,
  waiting: waiting === null ? null : { kind: waiting, label: '' },
  background: [],
});

const LegacyFile = z
  .object({
    format: z.literal(INTERRUPTIONS_FORMAT),
    version: z.literal(1),
    run: Run,
    turns: z.array(
      z.object({ conversationId: z.string().min(1), startedAt: z.number(), waiting: LegacyWaiting.nullable() }),
    ),
    interrupted: z.array(
      z.object({
        conversationId: z.string().min(1),
        startedAt: z.number(),
        waiting: LegacyWaiting.nullable(),
        cause: StopCause,
        run: z.string().min(1),
      }),
    ),
    continued: z.array(Continued),
  })
  .transform(
    (legacy): InterruptionsFile => ({
      format: INTERRUPTIONS_FORMAT,
      version: INTERRUPTIONS_VERSION,
      run: legacy.run,
      work: legacy.turns.map((turn) => ({ ...turn, ...legacyWork(turn.waiting) })),
      interrupted: legacy.interrupted.map((entry) => ({ ...entry, ...legacyWork(entry.waiting) })),
      continued: legacy.continued,
    }),
  );

const AnyFile = z.union([InterruptionsFile, LegacyFile]);

export interface InterruptionClock {
  now(): number;
  bootTime(): number;
}

export const systemClock: InterruptionClock = {
  now: Date.now,
  bootTime: () => Date.now() - os.uptime() * 1000,
};

export const stopCause = (run: Run, bootTime: number): StopCause => {
  if (run.endedAt === null) {
    return run.startedAt < bootTime ? 'reboot' : 'crash';
  }
  return run.endedAt < bootTime - REBOOT_GAP_MS && bootTime - run.endedAt <= REBOOT_WINDOW_MS ? 'reboot' : 'quit';
};

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';

export interface InterruptionLogOptions {
  readonly clock?: InterruptionClock;
  newId(): string;
  onError(error: unknown): void;
}

export class InterruptionLog {
  readonly #file: string;
  readonly #clock: InterruptionClock;
  readonly #options: InterruptionLogOptions;
  #state: InterruptionsFile | null = null;
  #previousRun: string | null = null;
  #closed = false;
  #writing: Promise<void> = Promise.resolve();

  constructor(file: string, options: InterruptionLogOptions) {
    this.#file = file;
    this.#clock = options.clock ?? systemClock;
    this.#options = options;
  }

  async open(): Promise<void> {
    const previous = await this.#read();
    const now = this.#clock.now();
    const cause = previous === null ? null : stopCause(previous.run, this.#clock.bootTime());
    this.#previousRun = previous?.run.id ?? null;
    const cut =
      previous === null || cause === null
        ? []
        : previous.work.map((work) => ({ ...work, cause, run: previous.run.id }));
    const kept = (previous?.interrupted ?? []).filter(
      (entry) => !cut.some((turn) => turn.conversationId === entry.conversationId),
    );
    this.#state = {
      format: INTERRUPTIONS_FORMAT,
      version: INTERRUPTIONS_VERSION,
      run: { id: this.#options.newId(), startedAt: now, endedAt: null },
      work: [],
      interrupted: [...kept, ...cut],
      continued: (previous?.continued ?? []).slice(-KEPT_CONTINUATIONS),
    };
    await this.#save();
  }

  interrupted(): readonly Interrupted[] {
    return this.#state?.interrupted ?? [];
  }

  entry(conversationId: ConversationId): Interrupted | undefined {
    return this.interrupted().find((entry) => entry.conversationId === conversationId);
  }

  forget(keep: (conversationId: string) => boolean): void {
    this.#change((state) => ({
      ...state,
      interrupted: state.interrupted.filter((entry) => keep(entry.conversationId)),
    }));
  }

  turnStarted(conversationId: ConversationId): void {
    const startedAt = this.#clock.now();
    this.#updateWork(conversationId, (work) => ({
      ...(work ?? this.#idle(conversationId, startedAt)),
      startedAt,
      replying: true,
    }));
  }

  waiting(conversationId: ConversationId, waiting: Waiting | null): void {
    this.#updateWork(conversationId, (work) => (work === undefined ? undefined : { ...work, waiting }));
  }

  background(conversationId: ConversationId, labels: readonly string[]): void {
    this.#updateWork(conversationId, (work) =>
      work === undefined && labels.length === 0
        ? undefined
        : { ...(work ?? this.#idle(conversationId, this.#clock.now())), background: [...labels] },
    );
  }

  turnEnded(conversationId: ConversationId): void {
    this.#updateWork(conversationId, (work) =>
      work === undefined ? undefined : { ...work, replying: false, waiting: null },
    );
  }

  sessionEnded(conversationId: ConversationId): void {
    this.#updateWork(conversationId, () => undefined);
  }

  #idle(conversationId: string, startedAt: number): Work {
    return { conversationId, startedAt, replying: false, waiting: null, background: [] };
  }

  #updateWork(conversationId: string, update: (work: Work | undefined) => Work | undefined): void {
    this.#change((state) => {
      const current = state.work.find((work) => work.conversationId === conversationId);
      const next = update(current);
      const kept = next === undefined || (!next.replying && next.background.length === 0) ? undefined : next;
      if (JSON.stringify(kept) === JSON.stringify(current)) {
        return state;
      }
      const others = state.work.filter((work) => work.conversationId !== conversationId);
      return { ...state, work: kept === undefined ? others : [...others, kept] };
    });
  }

  settle(conversationId: ConversationId): void {
    this.#change((state) =>
      state.interrupted.some((entry) => entry.conversationId === conversationId)
        ? { ...state, interrupted: state.interrupted.filter((entry) => entry.conversationId !== conversationId) }
        : state,
    );
  }

  mayContinueAutomatically(entry: Interrupted): boolean {
    if (entry.run !== this.#previousRun || (entry.waiting !== null && entry.background.length === 0)) {
      return false;
    }
    const now = this.#clock.now();
    const earlier = (this.#state?.continued ?? []).filter((done) => done.conversationId === entry.conversationId);
    return (
      !earlier.some((done) => done.startedAt === entry.startedAt) &&
      earlier.filter((done) => now - done.at <= AUTOMATIC_WINDOW_MS).length < AUTOMATIC_LIMIT
    );
  }

  continued(entry: Interrupted): void {
    const at = this.#clock.now();
    this.#change((state) => ({
      ...state,
      interrupted: state.interrupted.filter((candidate) => candidate.conversationId !== entry.conversationId),
      continued: [...state.continued, { conversationId: entry.conversationId, startedAt: entry.startedAt, at }].slice(
        -KEPT_CONTINUATIONS,
      ),
    }));
  }

  async close(): Promise<void> {
    if (this.#closed || this.#state === null) {
      this.#closed = true;
      return;
    }
    const endedAt = this.#clock.now();
    this.#state = { ...this.#state, run: { ...this.#state.run, endedAt } };
    this.#closed = true;
    await this.#save();
  }

  #change(update: (state: InterruptionsFile) => InterruptionsFile): void {
    if (this.#closed || this.#state === null) {
      return;
    }
    const next = update(this.#state);
    if (next !== this.#state) {
      this.#state = next;
      void this.#save();
    }
  }

  #save(): Promise<void> {
    const state = this.#state;
    this.#writing = this.#writing
      .then(async () => {
        if (state !== null) {
          await writeAtomically(this.#file, `${JSON.stringify(state, null, 2)}\n`);
        }
      })
      .catch((error: unknown) => this.#options.onError(error));
    return this.#writing;
  }

  async #read(): Promise<InterruptionsFile | null> {
    let content: string;
    try {
      content = await readFile(this.#file, 'utf8');
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }
      throw error;
    }
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch (error) {
      this.#options.onError(new Error(`ignoring an unreadable interruptions file: ${String(error)}`));
      return null;
    }
    const parsed = AnyFile.safeParse(data);
    if (!parsed.success) {
      this.#options.onError(new Error(`ignoring an unreadable interruptions file: ${z.prettifyError(parsed.error)}`));
      return null;
    }
    return parsed.data;
  }
}
