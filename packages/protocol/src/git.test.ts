import { describe, expect, it } from 'vitest';
import { conflictResolutions } from './git';

describe('conflictResolutions', () => {
  it("offers Orca's resolutions, plus taking one whole side when both exist", () => {
    expect(conflictResolutions({ kind: 'bothModified', deleted: false })).toEqual([
      'markResolved',
      'acceptYours',
      'acceptTheirs',
    ]);
    expect(conflictResolutions({ kind: 'addedByUs', deleted: false })).toEqual(['markResolved']);
    expect(conflictResolutions({ kind: 'deletedByThem', deleted: false })).toEqual(['keepFile', 'keepDeletion']);
    expect(conflictResolutions({ kind: 'deletedByUs', deleted: false })).toEqual(['keepFile', 'keepDeletion']);
    expect(conflictResolutions({ kind: 'deletedByThem', deleted: true })).toEqual(['keepDeletion']);
    expect(conflictResolutions({ kind: 'bothDeleted', deleted: true })).toEqual(['keepDeletion']);
  });
});
