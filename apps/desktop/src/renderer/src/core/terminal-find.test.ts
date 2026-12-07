import { describe, expect, it } from 'vitest';
import { isValidQuery, NO_RESULTS, sameFindToggles, terminalFindCounter, terminalSearchOptions } from './terminal-find';

describe('terminalFindCounter', () => {
  it('shows the position, a capped count, no results or nothing typed', () => {
    expect(terminalFindCounter('npm', true, { index: 2, count: 7 })).toBe('3/7');
    expect(terminalFindCounter('npm', true, { index: -1, count: 1000 })).toBe('1000+');
    expect(terminalFindCounter('npm', true, NO_RESULTS)).toBe('No results');
    expect(terminalFindCounter('', true, NO_RESULTS)).toBe('0/0');
    expect(terminalFindCounter('(', false, NO_RESULTS)).toBe('Invalid regex');
  });
});

describe('isValidQuery', () => {
  it('only checks the pattern in regex mode', () => {
    expect(isValidQuery('(', { caseSensitive: false, regex: false })).toBe(true);
    expect(isValidQuery('(', { caseSensitive: false, regex: true })).toBe(false);
    expect(isValidQuery('a+b', { caseSensitive: false, regex: true })).toBe(true);
  });
});

describe('terminalSearchOptions', () => {
  it('passes the toggles and highlights every match', () => {
    const options = terminalSearchOptions({ caseSensitive: true, regex: false }, true);
    expect(options).toMatchObject({ caseSensitive: true, regex: false, incremental: true });
    expect(options.decorations?.activeMatchBackground).toBe('#c4580e');
  });
});

describe('sameFindToggles', () => {
  it('compares case sensitivity and regex', () => {
    const plain = { caseSensitive: false, regex: false };
    expect(sameFindToggles(plain, { caseSensitive: false, regex: false })).toBe(true);
    expect(sameFindToggles(plain, { caseSensitive: true, regex: false })).toBe(false);
    expect(sameFindToggles(plain, { caseSensitive: false, regex: true })).toBe(false);
  });
});
