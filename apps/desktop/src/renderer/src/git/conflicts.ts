import {
  type ConflictKind,
  type ConflictResolution,
  conflictResolutions,
  type GitChange,
  type GitOperationKind,
  type GitSection,
  type GitStatus,
  type RelativePath,
} from '@mipa/protocol';

export type ConflictState = 'unresolved' | 'resolvedLocally';

export interface ConflictEntry {
  readonly change: GitChange;
  readonly section: GitSection;
  readonly kind: ConflictKind;
  readonly state: ConflictState;
  readonly resolutions: readonly ConflictResolution[];
}

export interface ConflictSplit {
  readonly conflicts: readonly ConflictEntry[];
  readonly changes: readonly GitChange[];
  readonly staged: readonly GitChange[];
}

export interface ConflictTracking {
  readonly operation: GitOperationKind | null;
  readonly paths: ReadonlyMap<RelativePath, ConflictKind>;
}

export const NO_TRACKING: ConflictTracking = { operation: null, paths: new Map() };

const KIND_LABELS: Record<ConflictKind, string> = {
  bothModified: 'both modified',
  bothAdded: 'both added',
  bothDeleted: 'both deleted',
  addedByUs: 'added by us',
  addedByThem: 'added by them',
  deletedByUs: 'deleted by us',
  deletedByThem: 'deleted by them',
};

const RESOLUTION_LABELS: Record<ConflictResolution, string> = {
  markResolved: 'Mark as resolved',
  keepFile: 'Keep file',
  keepDeletion: 'Keep deletion',
  acceptYours: 'Accept Yours',
  acceptTheirs: 'Accept Theirs',
};

export const conflictKindLabel = (kind: ConflictKind): string => KIND_LABELS[kind];

export const resolutionLabel = (resolution: ConflictResolution): string => RESOLUTION_LABELS[resolution];

export const conflictBadge = (entry: Pick<ConflictEntry, 'kind' | 'state'>): { label: string; title: string } =>
  entry.state === 'unresolved'
    ? { label: 'Unresolved', title: `Unresolved conflict (${KIND_LABELS[entry.kind]})` }
    : { label: 'Resolved locally', title: `Conflict resolved locally (${KIND_LABELS[entry.kind]})` };

export const trackConflict = (
  tracking: ConflictTracking,
  path: RelativePath,
  kind: ConflictKind,
): ConflictTracking => ({ ...tracking, paths: new Map(tracking.paths).set(path, kind) });

export const nextTracking = (tracking: ConflictTracking, status: GitStatus | null): ConflictTracking => {
  if (status === null) {
    return NO_TRACKING;
  }
  const operation = status.operation?.kind ?? null;
  const unresolved = new Set(status.conflicts.map((conflict) => conflict.path));
  if (operation === null && tracking.operation !== null && unresolved.size === 0) {
    return { operation, paths: new Map() };
  }
  const listed = new Set([...status.changes, ...status.staged].map((change) => change.path));
  const paths = new Map([...tracking.paths].filter(([path]) => listed.has(path) || unresolved.has(path)));
  return { operation, paths };
};

export const splitConflicts = (status: GitStatus, tracking: ConflictTracking): ConflictSplit => {
  const unresolved = new Map(status.conflicts.map((conflict) => [conflict.path, conflict]));
  const conflicts: ConflictEntry[] = [];
  const pick = (section: GitSection, changes: readonly GitChange[]): GitChange[] =>
    changes.filter((change) => {
      const conflict = section === 'changes' ? unresolved.get(change.path) : undefined;
      if (conflict !== undefined) {
        conflicts.push({
          change,
          section,
          kind: conflict.kind,
          state: 'unresolved',
          resolutions: conflictResolutions(conflict),
        });
        return false;
      }
      const tracked = unresolved.has(change.path) ? undefined : tracking.paths.get(change.path);
      if (tracked !== undefined) {
        conflicts.push({ change, section, kind: tracked, state: 'resolvedLocally', resolutions: [] });
        return false;
      }
      return true;
    });
  const changes = pick('changes', status.changes);
  const staged = pick('staged', status.staged);
  return { conflicts, changes, staged };
};

export const conflictRank =
  (conflicts: readonly ConflictEntry[]) =>
  (change: GitChange): number =>
    conflicts.find((entry) => entry.change === change)?.state === 'unresolved' ? 0 : 1;
