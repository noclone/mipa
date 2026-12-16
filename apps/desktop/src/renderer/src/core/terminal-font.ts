export const SYMBOLS_FONT_FAMILY = 'Symbols Nerd Font Mono';

const DEFAULT_FONTS = ['ui-monospace', '"DejaVu Sans Mono"'];

const quoteFamily = (name: string): string => `"${name.replace(/["\\]/g, (character) => `\\${character}`)}"`;

export const terminalFontFamily = (font: string | null): string => {
  const chosen = font?.trim() ?? '';
  return [
    ...(chosen === '' ? [] : [quoteFamily(chosen)]),
    ...DEFAULT_FONTS,
    quoteFamily(SYMBOLS_FONT_FAMILY),
    'monospace',
  ].join(', ');
};
