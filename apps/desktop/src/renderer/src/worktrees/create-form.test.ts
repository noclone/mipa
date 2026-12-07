import { DEFAULT_WORKTREE_SETTINGS, type Project, type ProjectId } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { type CreateForm, createRequest, defaultRunSetup, suggestions } from './create-form';

const parentId = 'p' as ProjectId;

const project = (id: string, rootPath: string): Project => ({
  id: id as ProjectId,
  name: id,
  rootPath,
  tabs: [],
  activeTabId: null,
  baseRef: null,
  worktree: null,
  worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
  todos: [],
  todoSettings: { whenAgentsFinish: '' },
});

const form = (overrides: Partial<CreateForm> = {}): CreateForm => ({
  parentId,
  name: '',
  pickedBranch: null,
  branchMode: 'new',
  newBranchName: '',
  advancedBranchName: '',
  base: null,
  note: '',
  runSetup: false,
  ...overrides,
});

describe('create worktree form', () => {
  it('suggests the typed name, then matching branches, like Orca', () => {
    const branches = [
      { name: 'feature/login', committedAt: 0, checkedOutIn: null },
      { name: 'login-fix', committedAt: 0, checkedOutIn: '/ws/app/login-fix' },
      { name: 'old-login', committedAt: 0, checkedOutIn: '/elsewhere/old' },
      { name: 'main', committedAt: 0, checkedOutIn: null },
    ];
    const rows = suggestions(' login ', branches, [project('w', '/ws/app/login-fix')]);
    expect(rows.map((row) => [row.label, row.kind === 'branch' ? row.trailing : null])).toEqual([
      ['Use "login" as workspace name', null],
      ['feature/login', null],
      ['login-fix', 'Open workspace'],
      ['old-login', 'Checked out in /elsewhere/old'],
    ]);
    expect(rows[2]).toMatchObject({ openProjectId: 'w', disabled: false });
    expect(rows[3]).toMatchObject({ disabled: true });
    expect(suggestions('  ', branches, [])).toEqual([]);
  });

  it('builds the request for a generated name from the chosen base', () => {
    expect(createRequest(form({ base: 'origin/develop', note: 'n', runSetup: true }))).toEqual({
      parentId,
      name: null,
      base: 'origin/develop',
      branch: { kind: 'new', name: null },
      note: 'n',
      runSetup: true,
    });
    expect(createRequest(form({ name: ' Fix ', advancedBranchName: 'feat/x' })).branch).toEqual({
      kind: 'new',
      name: 'feat/x',
    });
  });

  it('checks out a picked branch, or branches a new one from it', () => {
    expect(createRequest(form({ pickedBranch: 'topic', branchMode: 'existing' }))).toMatchObject({
      base: null,
      branch: { kind: 'existing', name: 'topic' },
    });
    expect(createRequest(form({ pickedBranch: 'topic', branchMode: 'new', newBranchName: 'topic-2' }))).toMatchObject({
      base: 'topic',
      branch: { kind: 'new', name: 'topic-2' },
    });
  });

  it('runs the setup by default unless the project skips it', () => {
    expect([defaultRunSetup('ask'), defaultRunSetup('always'), defaultRunSetup('never')]).toEqual([true, true, false]);
  });
});
