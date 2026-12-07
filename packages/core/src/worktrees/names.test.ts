import { describe, expect, it } from 'vitest';
import {
  branchNameFor,
  folderName,
  generatedName,
  InvalidWorktreeNameError,
  isValidBranchPrefix,
  NAME_POOL,
  prefixOf,
  slugName,
  usableUsername,
  withAttempt,
} from './names';

describe('worktree names', () => {
  it('turns a typed name into a safe folder name', () => {
    expect(folderName('  Fix the login  ')).toBe('Fix-the-login');
    expect(folderName('feat/oauth')).toBe('feat-oauth');
    expect(folderName('..hidden')).toBe('hidden');
    expect(folderName('cache.lock')).toBe('cache-lock');
    expect(() => folderName(' / ')).toThrow(InvalidWorktreeNameError);
    expect(() => folderName('..')).toThrow(InvalidWorktreeNameError);
  });

  it('slugifies a short title into a worktree name', () => {
    expect(slugName('Auto-scroll after send')).toBe('auto-scroll-after-send');
    expect(slugName('  Éditer   les "réglages" / projet ')).toBe('editer-les-reglages-projet');
    expect(slugName('cache.lock')).toBe('cache-lock');
    expect(slugName(' ?! ')).toBeNull();
  });

  it('numbers attempts from 2, like Orca', () => {
    expect([0, 1, 2].map((attempt) => withAttempt('salmon', attempt))).toEqual(['salmon', 'salmon-2', 'salmon-3']);
  });

  it('accepts only usernames git takes as a prefix, like Orca', () => {
    expect(usableUsername('ada')).toBe('ada');
    expect(usableUsername('Ada Lovelace')).toBeNull();
    expect(usableUsername('-ada')).toBeNull();
    expect(usableUsername(null)).toBeNull();
  });

  it('prefixes branch names from the setting', () => {
    expect(prefixOf({ kind: 'gitUsername' }, 'ada')).toBe('ada');
    expect(prefixOf({ kind: 'gitUsername' }, null)).toBeNull();
    expect(prefixOf({ kind: 'custom', prefix: '/feature/' }, 'ada')).toBe('feature');
    expect(prefixOf({ kind: 'none' }, 'ada')).toBeNull();
    expect(branchNameFor('salmon', 'ada')).toBe('ada/salmon');
    expect(branchNameFor('salmon', null)).toBe('salmon');
    expect(branchNameFor('x.lock', null)).toBe('x-lock');
    expect(isValidBranchPrefix('feature')).toBe(true);
    expect(isValidBranchPrefix('fea ture')).toBe(false);
    expect(isValidBranchPrefix('a..b')).toBe(false);
  });

  it('generates an unused marine name, then numbered ones once the pool is used up', () => {
    const first = generatedName([], () => 0);
    expect(first).toBe(NAME_POOL[0]);
    expect(generatedName([first.toLowerCase()], () => 0)).toBe(NAME_POOL[1]);
    const all = NAME_POOL.map((name) => name.toLowerCase());
    expect(generatedName(all, () => 0)).toBe(`${NAME_POOL[0]}-2`);
  });
});
