import { describe, expect, it } from 'vitest';
import { type CleanupCandidate, cleanupVerdict } from './cleanup';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const candidate = (overrides: Partial<CleanupCandidate> = {}): CleanupCandidate => ({
  edited: false,
  commitsBeyondBase: 0,
  merged: false,
  unpushed: 0,
  lastActivity: NOW,
  ...overrides,
});

const rules = { deleteMerged: true, deleteUnchanged: true, inactiveDays: 7 };
const none = { deleteMerged: false, deleteUnchanged: false, inactiveDays: null };

describe('cleanupVerdict', () => {
  it('never deletes a worktree with edits', () => {
    expect(cleanupVerdict(candidate({ edited: true }), rules, NOW)).toBeNull();
  });

  it('deletes an unchanged worktree only when that rule is on', () => {
    expect(cleanupVerdict(candidate(), rules, NOW)).toBe('unchanged');
    expect(cleanupVerdict(candidate(), none, NOW)).toBeNull();
  });

  it('deletes a merged worktree that has commits of its own', () => {
    expect(cleanupVerdict(candidate({ commitsBeyondBase: 2, merged: true }), rules, NOW)).toBe('merged');
    expect(cleanupVerdict(candidate({ commitsBeyondBase: 2, merged: false }), rules, NOW)).toBeNull();
  });

  it('deletes an inactive worktree only when everything is pushed', () => {
    const old = NOW - 8 * DAY;
    expect(cleanupVerdict(candidate({ commitsBeyondBase: 1, lastActivity: old }), rules, NOW)).toBe('inactive');
    expect(cleanupVerdict(candidate({ commitsBeyondBase: 1, lastActivity: old, unpushed: 1 }), rules, NOW)).toBeNull();
    expect(
      cleanupVerdict(candidate({ commitsBeyondBase: 1, lastActivity: old, unpushed: null }), rules, NOW),
    ).toBeNull();
    expect(cleanupVerdict(candidate({ commitsBeyondBase: 1, lastActivity: NOW - 6 * DAY }), rules, NOW)).toBeNull();
  });
});
