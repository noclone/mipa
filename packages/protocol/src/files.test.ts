import { describe, expect, it } from 'vitest';
import { joinRelativePath, parentRelativePath, RelativePath } from './files';

describe('RelativePath', () => {
  it('accepts the root and paths made of plain segments', () => {
    for (const path of ['', 'src', 'src/main.ts', '.github/workflows', 'a b/c..d']) {
      expect(RelativePath.safeParse(path).success).toBe(true);
    }
  });

  it('rejects paths that are absolute, empty inside or leave the project', () => {
    for (const path of ['/etc', 'src/', 'a//b', '..', 'src/../..', './src']) {
      expect(RelativePath.safeParse(path).success).toBe(false);
    }
  });
});

describe('relative path helpers', () => {
  it('joins a name to a directory and finds the parent', () => {
    expect(joinRelativePath('', 'src')).toBe('src');
    expect(joinRelativePath('src', 'main.ts')).toBe('src/main.ts');
    expect(parentRelativePath('src/main.ts')).toBe('src');
    expect(parentRelativePath('src')).toBe('');
  });
});
