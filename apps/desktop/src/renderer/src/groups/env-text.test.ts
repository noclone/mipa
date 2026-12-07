import { describe, expect, it } from 'vitest';
import { formatEnv, parseEnv } from './env-text';

describe('group variables', () => {
  it('reads NAME=value lines, skipping blanks and comments', () => {
    expect(parseEnv('# perso\nAPP_MODE=review\n\nGREETING = hello = world \n')).toEqual({
      kind: 'ok',
      env: { APP_MODE: 'review', GREETING: 'hello = world' },
    });
    expect(parseEnv('')).toEqual({ kind: 'ok', env: {} });
  });

  it('explains what is wrong, line by line', () => {
    expect(parseEnv('OK=1\nnot a variable')).toEqual({
      kind: 'error',
      message: 'Line 2: write NAME=value, with a name made of letters, digits and _.',
    });
    expect(parseEnv('PATH=/bin')).toEqual({ kind: 'error', message: 'Line 1: mipa sets PATH itself.' });
    expect(parseEnv('A=1\nA=2')).toEqual({ kind: 'error', message: 'Line 2: A is already set above.' });
  });

  it('writes the variables back one per line', () => {
    expect(formatEnv({ A: '1', B: 'two words' })).toBe('A=1\nB=two words');
  });
});
