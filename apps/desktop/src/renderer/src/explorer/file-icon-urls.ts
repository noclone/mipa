import type { EntryIconName } from './file-icons';

const URLS = import.meta.glob<string>('./icons/*.svg', { eager: true, query: '?url', import: 'default' });

export const entryIconUrl = (icon: EntryIconName): string => URLS[`./icons/${icon}.svg`] ?? '';
