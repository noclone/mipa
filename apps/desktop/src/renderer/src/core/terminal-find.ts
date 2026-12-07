import type { ISearchOptions } from '@xterm/addon-search';

export interface TerminalFindToggles {
  readonly caseSensitive: boolean;
  readonly regex: boolean;
}

export interface TerminalFindResults {
  readonly index: number;
  readonly count: number;
}

export const NO_RESULTS: TerminalFindResults = { index: -1, count: 0 };

const DECORATIONS = {
  matchBackground: '#5c4a00',
  matchBorder: '#5c4a00',
  matchOverviewRuler: '#ffcc00',
  activeMatchBackground: '#c4580e',
  activeMatchBorder: '#ffcf6b',
  activeMatchColorOverviewRuler: '#ff9900',
} as const;

export const terminalSearchOptions = (toggles: TerminalFindToggles, incremental: boolean): ISearchOptions => ({
  caseSensitive: toggles.caseSensitive,
  regex: toggles.regex,
  incremental,
  decorations: DECORATIONS,
});

export const sameFindToggles = (left: TerminalFindToggles, right: TerminalFindToggles): boolean =>
  left.caseSensitive === right.caseSensitive && left.regex === right.regex;

export const isValidQuery = (query: string, toggles: TerminalFindToggles): boolean => {
  if (!toggles.regex) {
    return true;
  }
  try {
    new RegExp(query);
    return true;
  } catch {
    return false;
  }
};

export const terminalFindCounter = (query: string, valid: boolean, results: TerminalFindResults): string => {
  if (query === '') {
    return '0/0';
  }
  if (!valid) {
    return 'Invalid regex';
  }
  if (results.count === 0) {
    return 'No results';
  }
  return results.index === -1 ? `${results.count}+` : `${results.index + 1}/${results.count}`;
};
