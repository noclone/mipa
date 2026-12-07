import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConversationId } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Interrupted, InterruptionLog, stopCause } from './interruptions';

const HOUR = 60 * 60_000;
const id = (value: string): ConversationId => value as ConversationId;

let directory: string;
let file: string;
let now: number;
let boot: number;
let ids: number;
const errors: unknown[] = [];

const opened: InterruptionLog[] = [];

const log = (): InterruptionLog => {
  const created = new InterruptionLog(file, {
    clock: { now: () => now, bootTime: () => boot },
    newId: () => `run-${++ids}`,
    onError: (error) => errors.push(error),
  });
  opened.push(created);
  return created;
};

const entryOf = (current: InterruptionLog, conversationId: string): Interrupted => {
  const entry = current.entry(id(conversationId));
  if (entry === undefined) {
    throw new Error(`no interruption for ${conversationId}`);
  }
  return entry;
};

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-interruptions-'));
  file = path.join(directory, 'interruptions.json');
  now = 10 * HOUR;
  boot = 0;
  ids = 0;
  errors.length = 0;
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((created) => created.close()));
  await rm(directory, { recursive: true, force: true });
});

describe('stopCause', () => {
  it('tells a clean stop, a crash and a reboot apart', () => {
    const boot = 10 * HOUR;
    expect(stopCause({ id: 'r', startedAt: boot + 1, endedAt: boot + 2 }, boot)).toBe('quit');
    expect(stopCause({ id: 'r', startedAt: boot + 1, endedAt: null }, boot)).toBe('crash');
    expect(stopCause({ id: 'r', startedAt: boot - HOUR, endedAt: null }, boot)).toBe('reboot');
    expect(stopCause({ id: 'r', startedAt: boot - HOUR, endedAt: boot - 60_000 }, boot)).toBe('reboot');
    expect(stopCause({ id: 'r', startedAt: boot - 2 * HOUR, endedAt: boot - HOUR }, boot)).toBe('quit');
  });
});

describe('InterruptionLog', () => {
  it('turns the conversations still working when mipa stopped into interruptions', async () => {
    const first = log();
    await first.open();
    first.turnStarted(id('a'));
    first.turnStarted(id('b'));
    first.waiting(id('b'), { kind: 'question', label: 'Which colour?' });
    first.turnStarted(id('c'));
    first.turnEnded(id('c'));
    await settle();
    await first.close();

    now += 60_000;
    const second = log();
    await second.open();
    expect(second.interrupted()).toEqual([
      {
        conversationId: 'a',
        startedAt: 10 * HOUR,
        replying: true,
        waiting: null,
        background: [],
        cause: 'quit',
        run: 'run-1',
      },
      {
        conversationId: 'b',
        startedAt: 10 * HOUR,
        replying: true,
        waiting: { kind: 'question', label: 'Which colour?' },
        background: [],
        cause: 'quit',
        run: 'run-1',
      },
    ]);
    expect(second.mayContinueAutomatically(entryOf(second, 'a'))).toBe(true);
    expect(second.mayContinueAutomatically(entryOf(second, 'b'))).toBe(false);
    expect(JSON.parse(await readFile(file, 'utf8')).run).toEqual({ id: 'run-2', startedAt: now, endedAt: null });
  });

  it('treats a core that never recorded its end as crashed, and keeps older interruptions only for manual use', async () => {
    const first = log();
    await first.open();
    first.turnStarted(id('a'));
    await settle();

    now += 60_000;
    const second = log();
    await second.open();
    expect(second.entry(id('a'))?.cause).toBe('crash');
    await second.close();

    now += 60_000;
    const third = log();
    await third.open();
    const kept = entryOf(third, 'a');
    expect(kept.run).toBe('run-1');
    expect(third.mayContinueAutomatically(kept)).toBe(false);
  });

  it('continues a turn once, and at most three times in five minutes', async () => {
    const cycle = async (): Promise<InterruptionLog> => {
      const current = log();
      await current.open();
      current.turnStarted(id('a'));
      await settle();
      await current.close();
      now += 1_000;
      const next = log();
      await next.open();
      return next;
    };
    for (let round = 0; round < 3; round += 1) {
      const current = await cycle();
      const entry = entryOf(current, 'a');
      expect(current.mayContinueAutomatically(entry)).toBe(true);
      current.continued(entry);
      expect(current.entry(id('a'))).toBeUndefined();
      await settle();
      await current.close();
      now += 1_000;
    }
    const fourth = await cycle();
    expect(fourth.mayContinueAutomatically(entryOf(fourth, 'a'))).toBe(false);
  });

  it('forgets interruptions the user moved on from or whose conversation is gone', async () => {
    const first = log();
    await first.open();
    first.turnStarted(id('a'));
    first.turnStarted(id('b'));
    await settle();
    await first.close();
    const second = log();
    await second.open();
    second.settle(id('a'));
    second.forget((conversationId) => conversationId !== 'b');
    expect(second.interrupted()).toEqual([]);
  });

  it('keeps a conversation as unfinished while its background tasks run, until its session ends', async () => {
    const first = log();
    await first.open();
    first.turnStarted(id('a'));
    first.background(id('a'), ['npm test']);
    first.turnEnded(id('a'));
    first.background(id('b'), ['watch logs']);
    first.turnStarted(id('c'));
    first.background(id('c'), ['build']);
    first.turnEnded(id('c'));
    first.sessionEnded(id('c'));
    first.background(id('d'), []);
    await settle();
    await first.close();
    const second = log();
    await second.open();
    expect(second.interrupted().map((entry) => [entry.conversationId, entry.replying, entry.background])).toEqual([
      ['a', false, ['npm test']],
      ['b', false, ['watch logs']],
    ]);
  });

  it('continues automatically a conversation waiting for the user when background work was running', async () => {
    const first = log();
    await first.open();
    first.turnStarted(id('a'));
    first.waiting(id('a'), { kind: 'permission', label: 'Run ls' });
    first.background(id('a'), ['npm test']);
    await settle();
    await first.close();
    const second = log();
    await second.open();
    expect(second.mayContinueAutomatically(entryOf(second, 'a'))).toBe(true);
  });

  it('reads the first version of the file', async () => {
    await writeFile(
      file,
      JSON.stringify({
        format: 'mipa-interruptions',
        version: 1,
        run: { id: 'old', startedAt: now - HOUR, endedAt: now - 1000 },
        turns: [{ conversationId: 'a', startedAt: now - 2000, waiting: 'permission' }],
        interrupted: [],
        continued: [],
      }),
    );
    const current = log();
    await current.open();
    expect(current.interrupted()).toEqual([
      {
        conversationId: 'a',
        startedAt: now - 2000,
        replying: true,
        waiting: { kind: 'permission', label: '' },
        background: [],
        cause: 'quit',
        run: 'old',
      },
    ]);
  });

  it('starts afresh when the file cannot be read', async () => {
    await writeFile(file, '{ not json');
    const current = log();
    await current.open();
    expect(current.interrupted()).toEqual([]);
    expect(errors).toHaveLength(1);
  });
});
