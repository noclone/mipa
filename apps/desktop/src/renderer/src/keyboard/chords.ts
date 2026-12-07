export type Chord = string;

export interface KeyInput {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly altGraph: boolean;
}

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
type Modifier = (typeof MODIFIERS)[number];

const MODIFIER_KEYS = new Set([
  'Control',
  'Alt',
  'AltGraph',
  'Shift',
  'Meta',
  'OS',
  'Super',
  'Hyper',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
  'Dead',
  'Process',
  'Unidentified',
  'Compose',
]);

const NAMED_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Enter',
  'Escape',
  'Tab',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Space',
  ...Array.from({ length: 24 }, (_, index) => `F${index + 1}`),
]);

const DIGIT_CODE = /^Digit([0-9])$/;

const hasCase = (character: string): boolean => character.toLowerCase() !== character.toUpperCase();

const isCharacterKey = (key: string): boolean => [...key].length === 1;

const assemble = (modifiers: ReadonlySet<Modifier>, key: string): Chord =>
  [...MODIFIERS.filter((modifier) => modifiers.has(modifier)), key].join('+');

export const chordFromKey = (input: KeyInput): Chord | null => {
  if (input.altGraph || MODIFIER_KEYS.has(input.key)) {
    return null;
  }
  const modifiers = new Set<Modifier>();
  if (input.ctrlKey) modifiers.add('Ctrl');
  if (input.altKey) modifiers.add('Alt');
  if (input.shiftKey) modifiers.add('Shift');
  if (input.metaKey) modifiers.add('Meta');

  const digit = DIGIT_CODE.exec(input.code)?.[1];
  if (digit !== undefined) {
    return assemble(modifiers, digit);
  }
  if (input.key === ' ') {
    return assemble(modifiers, 'Space');
  }
  if (isCharacterKey(input.key)) {
    if (hasCase(input.key)) {
      return assemble(modifiers, input.key.toLowerCase());
    }
    modifiers.delete('Shift');
    return assemble(modifiers, input.key);
  }
  return NAMED_KEYS.has(input.key) ? assemble(modifiers, input.key) : null;
};

const MODIFIER_BY_NAME = new Map<string, Modifier>([
  ['ctrl', 'Ctrl'],
  ['control', 'Ctrl'],
  ['alt', 'Alt'],
  ['shift', 'Shift'],
  ['meta', 'Meta'],
  ['super', 'Meta'],
]);

const NAMED_BY_LOWER = new Map([...NAMED_KEYS].map((name) => [name.toLowerCase(), name]));

export const parseChord = (text: string): Chord | null => {
  const trimmed = text.trim();
  const plusKey = trimmed.endsWith('++') || trimmed === '+';
  const parts = plusKey ? [...trimmed.slice(0, -1).split('+').filter(Boolean), '+'] : trimmed.split('+');
  const key = parts.pop();
  if (key === undefined || key === '') {
    return null;
  }
  const modifiers = new Set<Modifier>();
  for (const part of parts) {
    const modifier = MODIFIER_BY_NAME.get(part.toLowerCase());
    if (modifier === undefined || modifiers.has(modifier)) {
      return null;
    }
    modifiers.add(modifier);
  }
  if (isCharacterKey(key)) {
    if (key === ' ') {
      return null;
    }
    if (hasCase(key)) {
      return assemble(modifiers, key.toLowerCase());
    }
    if (/[0-9]/.test(key)) {
      return assemble(modifiers, key);
    }
    modifiers.delete('Shift');
    return assemble(modifiers, key);
  }
  const named = NAMED_BY_LOWER.get(key.toLowerCase());
  return named === undefined ? null : assemble(modifiers, named);
};

const chordKey = (chord: Chord): string =>
  chord.endsWith('++') || chord === '+' ? '+' : (chord.split('+').at(-1) ?? '');

export const chordModifiers = (chord: Chord): Modifier[] => {
  const key = chordKey(chord);
  const head = chord.slice(0, chord.length - key.length);
  return head
    .split('+')
    .filter(Boolean)
    .filter((part): part is Modifier => (MODIFIERS as readonly string[]).includes(part));
};

export const isGlobalChord = (chord: Chord): boolean => {
  const modifiers = chordModifiers(chord);
  return (
    modifiers.includes('Ctrl') ||
    modifiers.includes('Alt') ||
    modifiers.includes('Meta') ||
    /^F[0-9]+$/.test(chordKey(chord))
  );
};

const KEY_LABELS: Readonly<Record<string, string>> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Backspace: '⌫',
};

export const chordLabel = (chord: Chord): string => {
  const key = chordKey(chord);
  const label = KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  return [...chordModifiers(chord), label].join('+');
};
