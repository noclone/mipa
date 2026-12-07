import { describe, expect, it } from 'vitest';
import { projectAvatar } from './avatar';

describe('projectAvatar', () => {
  it('takes the first two letters or digits of the name, in capitals', () => {
    expect(projectAvatar('mipa').initials).toBe('MI');
    expect(projectAvatar('web-shop').initials).toBe('WE');
    expect(projectAvatar('-x').initials).toBe('X');
    expect(projectAvatar('été 2').initials).toBe('ÉT');
    expect(projectAvatar('--').initials).toBe('?');
  });

  it('gives a name the same colours every time and spreads names over the palette', () => {
    expect(projectAvatar('mipa')).toEqual(projectAvatar('mipa'));
    const colours = new Set(
      ['mipa', 'atlas', 'ledger', 'web-shop', 'orca', 'notes'].map((name) => projectAvatar(name).background),
    );
    expect(colours.size).toBeGreaterThan(2);
  });
});
