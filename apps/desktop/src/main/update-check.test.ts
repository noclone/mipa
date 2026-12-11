import { describe, expect, it } from 'vitest';
import { createUpdateCheck } from './update-check';

const deferred = (): { promise: Promise<string | null>; resolve: (value: string | null) => void } => {
  let resolve: (value: string | null) => void = () => {};
  const promise = new Promise<string | null>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('update check', () => {
  it('keeps the result of the last check when an earlier one ends after it', async () => {
    const early = deferred();
    const late = deferred();
    const checks = [early, late];
    const published: (string | null)[] = [];
    const update = createUpdateCheck(
      () => (checks.shift() ?? deferred()).promise,
      (available) => published.push(available),
    );

    const first = update.refresh();
    const second = update.refresh();
    late.resolve('20261211-1645-a613ed2');
    await second;
    early.resolve(null);
    await first;

    expect(published).toEqual(['20261211-1645-a613ed2']);
  });

  it('publishes only changes', async () => {
    const results: (string | null)[] = [null, 'v2', 'v2', null];
    const published: (string | null)[] = [];
    const update = createUpdateCheck(
      async () => results.shift() ?? null,
      (available) => published.push(available),
    );

    for (let index = 0; index < 4; index += 1) {
      await update.refresh();
    }

    expect(published).toEqual(['v2', null]);
  });
});
