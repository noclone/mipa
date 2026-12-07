export interface Avatar {
  readonly initials: string;
  readonly background: string;
  readonly color: string;
}

const PALETTE: readonly (readonly [background: string, color: string])[] = [
  ['#1f4d33', '#7ee2a8'],
  ['#3d2a5c', '#c9b1ff'],
  ['#5a3a1c', '#ffc98a'],
  ['#1c3f5c', '#8cc8ff'],
  ['#5c1f2a', '#ffa1a6'],
  ['#17474a', '#7fe0d8'],
  ['#4d4416', '#f5d76e'],
  ['#55204a', '#ffa3dc'],
];

const hash = (text: string): number => {
  let value = 0;
  for (const character of text) {
    value = (value * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  }
  return value;
};

export const projectAvatar = (name: string): Avatar => {
  const letters = [...name].filter((character) => /[\p{L}\p{N}]/u.test(character));
  const initials = letters.slice(0, 2).join('').toLocaleUpperCase() || '?';
  const [background, color] = PALETTE[hash(name) % PALETTE.length] ?? ['#262626', '#f0f0f0'];
  return { initials, background, color };
};
