import { z } from 'zod';
import { ProjectId } from './model';

export const WorktreeCreationId = z.string().min(1).brand<'WorktreeCreationId'>();
export type WorktreeCreationId = z.infer<typeof WorktreeCreationId>;

export const WorktreeCreationStep = z.enum(['preparing', 'fetching', 'creating', 'settingUp']);
export type WorktreeCreationStep = z.infer<typeof WorktreeCreationStep>;

export const WorktreeCreation = z.object({
  id: WorktreeCreationId,
  parentId: ProjectId,
  name: z.string(),
  step: WorktreeCreationStep,
  error: z.string().nullable(),
});
export type WorktreeCreation = z.infer<typeof WorktreeCreation>;

export const WorktreeBranchChoice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('new'), name: z.string().trim().min(1).nullable() }),
  z.object({ kind: z.literal('existing'), name: z.string().trim().min(1) }),
]);
export type WorktreeBranchChoice = z.infer<typeof WorktreeBranchChoice>;

export const CreateWorktreeRequest = z.object({
  parentId: ProjectId,
  name: z.string().trim().nullable(),
  base: z.string().trim().min(1).nullable(),
  branch: WorktreeBranchChoice,
  note: z.string(),
  runSetup: z.boolean(),
});
export type CreateWorktreeRequest = z.infer<typeof CreateWorktreeRequest>;

export const MainNotUpdatedReason = z.enum(['uncommittedChanges', 'localCommits', 'shallow', 'failed']);
export type MainNotUpdatedReason = z.infer<typeof MainNotUpdatedReason>;

export const WorktreeNotice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('localBase'), remoteRef: z.string(), localRef: z.string() }),
  z.object({ kind: z.literal('mainUpdated'), branch: z.string() }),
  z.object({ kind: z.literal('mainNotUpdated'), branch: z.string(), reason: MainNotUpdatedReason }),
  z.object({ kind: z.literal('mainBehind'), branch: z.string(), behind: z.number().int().positive() }),
]);
export type WorktreeNotice = z.infer<typeof WorktreeNotice>;

export const WorktreeContext = z.object({
  repositoryName: z.string(),
  defaultBase: z.string().nullable(),
  username: z.string().nullable(),
  suggestedName: z.string(),
});
export type WorktreeContext = z.infer<typeof WorktreeContext>;

export const MAX_LOCAL_ONLY_PATHS = 200;

export const WorktreeLoss = z.object({
  changes: z.number().int().nonnegative(),
  localOnly: z.array(z.string()),
  localOnlyCount: z.number().int().nonnegative(),
  conflict: z.boolean(),
});
export type WorktreeLoss = z.infer<typeof WorktreeLoss>;

export const BranchAfterDelete = z.enum(['deleted', 'kept', 'preserved', 'none']);
export type BranchAfterDelete = z.infer<typeof BranchAfterDelete>;

export const DeleteFailureReason = z.enum(['changes', 'locked', 'archiveFailed', 'other']);
export type DeleteFailureReason = z.infer<typeof DeleteFailureReason>;

export const WorktreeDeleteOutcome = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('deleted'),
    name: z.string(),
    branch: BranchAfterDelete,
    branchName: z.string().nullable(),
  }),
  z.object({ kind: z.literal('failed'), name: z.string(), reason: DeleteFailureReason, detail: z.string().nullable() }),
]);
export type WorktreeDeleteOutcome = z.infer<typeof WorktreeDeleteOutcome>;

export const CleanupReport = z.object({
  deleted: z.array(z.string()),
  failed: z.array(z.string()),
  keptBranches: z.array(z.string()),
});
export type CleanupReport = z.infer<typeof CleanupReport>;
