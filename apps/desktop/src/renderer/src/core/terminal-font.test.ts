import { describe, expect, it } from 'vitest';
import { terminalFontFamily } from './terminal-font';

describe('terminalFontFamily', () => {
  it('falls back on the bundled symbols after the default fonts', () => {
    expect(terminalFontFamily(null)).toBe('ui-monospace, "DejaVu Sans Mono", "Symbols Nerd Font Mono", monospace');
  });

  it('puts the chosen font first, quoted', () => {
    expect(terminalFontFamily('Fira Code')).toBe(
      '"Fira Code", ui-monospace, "DejaVu Sans Mono", "Symbols Nerd Font Mono", monospace',
    );
  });

  it('ignores a blank font', () => {
    expect(terminalFontFamily('   ')).toBe(terminalFontFamily(null));
  });

  it('escapes quotes and backslashes in the font name', () => {
    expect(terminalFontFamily('My "Odd" \\Font')).toBe(
      '"My \\"Odd\\" \\\\Font", ui-monospace, "DejaVu Sans Mono", "Symbols Nerd Font Mono", monospace',
    );
  });
});
