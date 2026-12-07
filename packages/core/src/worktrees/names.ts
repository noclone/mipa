import { type BranchPrefix, isValidBranchName } from '@mipa/protocol';

export const NAME_POOL: readonly string[] = [
  'Abalone',
  'Albacore',
  'Anchovy',
  'Angelfish',
  'Anemone',
  'Barnacle',
  'Barracuda',
  'Beluga',
  'Blenny',
  'Bluefin',
  'Bonito',
  'Brittlestar',
  'Butterflyfish',
  'Capelin',
  'Catfish',
  'Clownfish',
  'Cockle',
  'Coral',
  'Cowrie',
  'Crab',
  'Cuttlefish',
  'Damselfish',
  'Dolphin',
  'Dory',
  'Dugong',
  'Eel',
  'Flounder',
  'Garibaldi',
  'Grouper',
  'Gurnard',
  'Haddock',
  'Hake',
  'Halibut',
  'Herring',
  'Hogfish',
  'Jellyfish',
  'John-dory',
  'Kelpfish',
  'Krill',
  'Lamprey',
  'Lanternfish',
  'Limpet',
  'Lionfish',
  'Lobster',
  'Mackerel',
  'Manatee',
  'Manta',
  'Marlin',
  'Minke',
  'Monkfish',
  'Moray',
  'Mullet',
  'Mussel',
  'Narwhal',
  'Nautilus',
  'Needlefish',
  'Nudibranch',
  'Octopus',
  'Orca',
  'Otter',
  'Oyster',
  'Parrotfish',
  'Periwinkle',
  'Pilchard',
  'Plaice',
  'Pollock',
  'Pompano',
  'Porpoise',
  'Prawn',
  'Pufferfish',
  'Remora',
  'Roughy',
  'Sailfish',
  'Salmon',
  'Sanddab',
  'Sardine',
  'Scallop',
  'Scorpionfish',
  'Seahorse',
  'Seal',
  'Shrimp',
  'Snapper',
  'Sole',
  'Sponge',
  'Sprat',
  'Squid',
  'Starfish',
  'Stingray',
  'Sturgeon',
  'Sunfish',
  'Surgeonfish',
  'Swordfish',
  'Tang',
  'Tarpon',
  'Triggerfish',
  'Trout',
  'Tuna',
  'Turbot',
  'Turtle',
  'Urchin',
  'Wahoo',
  'Walrus',
  'Whelk',
  'Whiting',
  'Wrasse',
];

export const MAX_NAME_ATTEMPTS = 100;

export class InvalidWorktreeNameError extends Error {
  override readonly name = 'InvalidWorktreeNameError';
}

const UNSAFE_CHARACTER = /[^A-Za-z0-9._-]+/g;

export const folderName = (input: string): string => {
  const cleaned = input
    .trim()
    .replace(/\s+/g, '-')
    .replace(UNSAFE_CHARACTER, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/-+$/, '')
    .replace(/\.lock$/i, '-lock');
  if (cleaned === '' || cleaned === '.' || cleaned === '..') {
    throw new InvalidWorktreeNameError('Invalid worktree name');
  }
  return cleaned;
};

export const slugName = (input: string): string | null => {
  const slug = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? null : slug;
};

export const withAttempt = (name: string, attempt: number): string => (attempt === 0 ? name : `${name}-${attempt + 1}`);

const VALID_USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_USERNAME_LENGTH = 39;

export const usableUsername = (value: string | null): string | null => {
  const trimmed = value?.trim() ?? '';
  return trimmed.length <= MAX_USERNAME_LENGTH &&
    VALID_USERNAME.test(trimmed) &&
    !trimmed.includes('..') &&
    !trimmed.endsWith('.') &&
    !trimmed.endsWith('.lock')
    ? trimmed
    : null;
};

const trimSlashes = (value: string): string =>
  value
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');

export const isValidBranchPrefix = (prefix: string): boolean => {
  const trimmed = trimSlashes(prefix);
  return trimmed === '' || (isValidBranchName(trimmed) && !trimmed.split('/').some((part) => part.startsWith('.')));
};

export const prefixOf = (setting: BranchPrefix, username: string | null): string | null => {
  switch (setting.kind) {
    case 'gitUsername':
      return username === null ? null : trimSlashes(username) || null;
    case 'custom':
      return trimSlashes(setting.prefix) || null;
    case 'none':
      return null;
  }
};

export const branchNameFor = (name: string, prefix: string | null): string => {
  const branch = name
    .split('/')
    .map((part) => part.replace(/-?\.lock$/, '-lock'))
    .join('/');
  return prefix === null || !isValidBranchPrefix(prefix) ? branch : `${prefix}/${branch}`;
};

export const generatedName = (used: readonly string[], random: () => number = Math.random): string => {
  const taken = new Set(used.map((name) => name.toLowerCase()));
  for (let tier = 0; ; tier++) {
    const free = NAME_POOL.filter((name) => !taken.has(withAttempt(name, tier).toLowerCase()));
    const picked = free[Math.min(free.length - 1, Math.floor(random() * free.length))];
    if (picked !== undefined) {
      return withAttempt(picked, tier);
    }
  }
};
