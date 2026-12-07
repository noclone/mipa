import { describe, expect, it } from 'vitest';
import { codeKind } from './code-kind';

describe('codeKind', () => {
  it('recognises generated files first, like Orca', () => {
    for (const path of [
      'node_modules/x/index.js',
      'web/dist/app.js',
      'package-lock.json',
      'api/uv.lock',
      'src/model.pb.go',
      'lib/model.g.dart',
      'public/app.min.js',
      'public/app.js.map',
      'src/__snapshots__/view.test.ts.snap',
    ]) {
      expect(codeKind(path), path).toBe('generated');
    }
  });

  it('recognises tests', () => {
    for (const path of [
      'src/app.test.ts',
      'src/app.spec.tsx',
      'tests/helpers.py',
      'pkg/test_models.py',
      'conftest.py',
      'src/user_test.go',
      'src/UserServiceTest.java',
      'e2e/login.ts',
    ]) {
      expect(codeKind(path), path).toBe('test');
    }
  });

  it('treats everything else as source', () => {
    for (const path of ['src/app.ts', 'README.md', 'src/latest.ts', 'src/contest.py', 'src/testing.java']) {
      expect(codeKind(path), path).toBe('source');
    }
  });
});
