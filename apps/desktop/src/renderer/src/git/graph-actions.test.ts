import type { GitCommit } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { actionDisabled, confirmQuestion, fromApplyOutcome, resultToast } from './graph-actions';

const commit = (parents: number): GitCommit => ({
  hash: 'b6b8993954d3920ab655f6dde7094c48006eb344',
  parents: Array.from({ length: parents }, (_, index) => String(index).repeat(40)),
  subject: 'Hotfix from the start',
  message: 'Hotfix from the start',
  authorName: 'dave',
  authorEmail: 'dave@example.com',
  authoredAt: 0,
  refs: [],
});

describe('confirmQuestion', () => {
  it('names the commit by its short hash, or the branch to check out', () => {
    expect(confirmQuestion('createBranch', commit(1), null)).toBe('Create branch here b6b8993?');
    expect(
      confirmQuestion('checkoutBranch', commit(1), {
        id: 'refs/heads/feature',
        name: 'feature',
        kind: 'branch',
        revision: commit(1).hash,
      }),
    ).toBe('Check out branch feature?');
  });
});

describe('actionDisabled', () => {
  it('disables cherry-pick and revert for a merge, and everything while an action runs', () => {
    expect(actionDisabled('cherryPick', commit(2), false)).toBe(true);
    expect(actionDisabled('checkout', commit(2), false)).toBe(false);
    expect(actionDisabled('revert', commit(1), false)).toBe(false);
    expect(actionDisabled('checkout', commit(1), true)).toBe(true);
  });
});

describe('resultToast', () => {
  it('words each outcome like Orca', () => {
    expect(resultToast('createBranch', { kind: 'landed', commit: commit(1).hash, branch: 'topic' }).title).toBe(
      'Created topic at b6b8993',
    );
    expect(resultToast('checkout', { kind: 'landed', commit: commit(1).hash, branch: null }).title).toBe(
      'Now at b6b8993 on detached HEAD',
    );
    expect(resultToast('revert', fromApplyOutcome({ kind: 'empty' })).title).toBe(
      'Nothing to revert; the changes are already undone.',
    );
    expect(resultToast('cherryPick', fromApplyOutcome({ kind: 'conflicted' })).title).toBe(
      'Resolve the conflicts in Source Control, then continue or abort the operation.',
    );
    expect(
      resultToast(
        'cherryPick',
        fromApplyOutcome({ kind: 'landed', commit: commit(1).hash, branch: 'main', warning: 'hook failed' }),
      ),
    ).toEqual({
      title: 'The action completed, but Git reported a problem.',
      description: 'Now at b6b8993 on main\nhook failed',
    });
    expect(
      resultToast('revert', {
        kind: 'refused',
        message: 'Finish or abort the cherry-pick in progress before trying again.',
      }),
    ).toEqual({
      title: 'The action did not complete.',
      description: 'Finish or abort the Cherry-pick in progress before trying again.',
    });
  });
});
