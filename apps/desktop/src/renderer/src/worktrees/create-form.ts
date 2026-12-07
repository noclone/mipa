import type { CreateWorktreeRequest, LocalBranch, Project, ProjectId, SetupRun } from '@mipa/protocol';

export const MAX_BRANCH_SUGGESTIONS = 8;

export type Suggestion =
  | { readonly kind: 'name'; readonly label: string; readonly name: string }
  | {
      readonly kind: 'branch';
      readonly label: string;
      readonly branch: string;
      readonly trailing: string | null;
      readonly openProjectId: ProjectId | null;
      readonly disabled: boolean;
    };

export const suggestions = (
  query: string,
  branches: readonly LocalBranch[],
  projects: readonly Project[],
): Suggestion[] => {
  const trimmed = query.trim();
  if (trimmed === '') {
    return [];
  }
  const needle = trimmed.toLowerCase();
  const matching = branches
    .filter((branch) => branch.name.toLowerCase().includes(needle))
    .slice(0, MAX_BRANCH_SUGGESTIONS)
    .map((branch): Suggestion => {
      const open =
        branch.checkedOutIn === null
          ? null
          : (projects.find(
              (project) =>
                project.rootPath === branch.checkedOutIn || project.rootPath.startsWith(`${branch.checkedOutIn}/`),
            ) ?? null);
      return {
        kind: 'branch',
        label: branch.name,
        branch: branch.name,
        trailing:
          branch.checkedOutIn === null
            ? null
            : open === null
              ? `Checked out in ${branch.checkedOutIn}`
              : 'Open workspace',
        openProjectId: open?.id ?? null,
        disabled: branch.checkedOutIn !== null && open === null,
      };
    });
  return [{ kind: 'name', label: `Use "${trimmed}" as workspace name`, name: trimmed }, ...matching];
};

export type BranchMode = 'existing' | 'new';

export interface CreateForm {
  readonly parentId: ProjectId;
  readonly name: string;
  readonly pickedBranch: string | null;
  readonly branchMode: BranchMode;
  readonly newBranchName: string;
  readonly advancedBranchName: string;
  readonly base: string | null;
  readonly note: string;
  readonly runSetup: boolean;
}

const blankToNull = (value: string): string | null => (value.trim() === '' ? null : value.trim());

export const createRequest = (form: CreateForm): CreateWorktreeRequest => {
  if (form.pickedBranch !== null && form.branchMode === 'existing') {
    return {
      parentId: form.parentId,
      name: blankToNull(form.name),
      base: null,
      branch: { kind: 'existing', name: form.pickedBranch },
      note: form.note,
      runSetup: form.runSetup,
    };
  }
  return {
    parentId: form.parentId,
    name: blankToNull(form.name),
    base: form.pickedBranch ?? form.base,
    branch: {
      kind: 'new',
      name: form.pickedBranch !== null ? blankToNull(form.newBranchName) : blankToNull(form.advancedBranchName),
    },
    note: form.note,
    runSetup: form.runSetup,
  };
};

export const defaultRunSetup = (run: SetupRun): boolean => run !== 'never';

export const setupDecisionShown = (script: string): boolean => script.trim() !== '';
