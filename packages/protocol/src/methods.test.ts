import { describe, expect, it } from 'vitest';
import { isMethodName, methods } from './methods';

describe('method schemas', () => {
  it('accepts a project with only an absolute path', () => {
    expect(methods['project.add'].params.parse({ rootPath: '/home/me/code' })).toEqual({ rootPath: '/home/me/code' });
  });

  it('rejects a relative project path', () => {
    expect(methods['project.add'].params.safeParse({ rootPath: 'code' }).success).toBe(false);
  });

  it('trims names and rejects blank ones', () => {
    expect(methods['group.create'].params.parse({ name: '  work  ' })).toEqual({ name: 'work' });
    expect(methods['group.create'].params.safeParse({ name: '   ' }).success).toBe(false);
  });

  it('rejects a negative or fractional index', () => {
    const params = methods['group.move'].params;
    expect(params.safeParse({ groupId: 'g', index: -1 }).success).toBe(false);
    expect(params.safeParse({ groupId: 'g', index: 1.5 }).success).toBe(false);
  });

  it('knows its method names only', () => {
    expect(isMethodName('project.add')).toBe(true);
    expect(isMethodName('toString')).toBe(false);
    expect(isMethodName('project.delete')).toBe(false);
  });
});
