import { describe, expect, it } from 'vitest';
import { reminderLines, reminderParts } from './reminder-lines';

describe('session reminder layout', () => {
  it('turns the hook text into headings, items and lines', () => {
    expect(
      reminderLines('2 notes for mipa:\n  rename tabs\n  dark select\n\n4 items to review (/review).').map((line) => [
        line.kind,
        line.parts.map((part) => part.text).join(''),
      ]),
    ).toEqual([
      ['heading', '2 notes for mipa:'],
      ['item', 'rename tabs'],
      ['item', 'dark select'],
      ['line', '4 items to review (/review).'],
    ]);
  });

  it('marks slash commands, but not paths', () => {
    expect(reminderParts('run (/review) or /deploy, in src/main.ts')).toEqual([
      { text: 'run (', command: false },
      { text: '/review', command: true },
      { text: ') or ', command: false },
      { text: '/deploy', command: true },
      { text: ', in src/main.ts', command: false },
    ]);
  });
});
