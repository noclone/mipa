import {
  type BranchTarget,
  type GitOperationKind,
  type GitStatus,
  isValidBranchName,
  type LocalBranch,
  MAX_REMOTE_BRANCH_RESULTS,
  type ProjectId,
  type RemoteBranch,
} from '@mipa/protocol';

export const MAX_LOCAL_ROWS = 50;
export const MAX_ROWS = MAX_REMOTE_BRANCH_RESULTS;
export const REMOTE_SEARCH_LIMIT = 50;
export const REMOTE_SEARCH_DELAY_MS = 200;

export interface PickerBlocker {
  readonly text: string;
  readonly allowsCreate: boolean;
}

export type BranchRowKind = 'current' | 'local' | 'remote' | 'create';

export interface BranchRow {
  readonly key: string;
  readonly kind: BranchRowKind;
  readonly label: string;
  readonly trailing: string | null;
  readonly disabled: boolean;
  readonly target: BranchTarget | null;
  readonly openProjectId: ProjectId | null;
}

export interface PickerInput {
  readonly current: string;
  readonly locals: readonly LocalBranch[];
  readonly remotes: readonly RemoteBranch[];
  readonly query: string;
  readonly blocker: PickerBlocker | null;
  readonly now: number;
  readonly projects: readonly { readonly id: ProjectId; readonly rootPath: string }[];
}

const OPERATION_NAMES: Record<GitOperationKind, string> = {
  merge: 'merge',
  rebase: 'rebase',
  cherryPick: 'cherry-pick',
  revert: 'revert',
};

export const pickerBlocker = (status: GitStatus): PickerBlocker | null => {
  if (status.operation !== null) {
    return {
      text: `Finish or abort the ${OPERATION_NAMES[status.operation.kind]} before switching branches.`,
      allowsCreate: false,
    };
  }
  const count = new Set([
    ...status.conflicts.map((entry) => entry.path),
    ...status.staged.map((entry) => entry.path),
    ...status.changes.map((entry) => entry.path),
  ]).size;
  if (count === 0) {
    return null;
  }
  return {
    text: `Commit or discard ${count} changed ${count === 1 ? 'file' : 'files'} before switching branches.`,
    allowsCreate: true,
  };
};

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export const relativeAge = (time: number, now: number): string => {
  const elapsed = Math.max(0, now - time);
  if (elapsed < HOUR) {
    return formatter.format(-Math.floor(elapsed / MINUTE), 'minute');
  }
  if (elapsed < DAY) {
    return formatter.format(-Math.floor(elapsed / HOUR), 'hour');
  }
  return formatter.format(-Math.floor(elapsed / DAY), 'day');
};

const rank = (name: string, needle: string): number | null => {
  const lower = name.toLowerCase();
  if (lower === needle) {
    return 0;
  }
  if (lower.startsWith(needle)) {
    return 1;
  }
  return lower.includes(needle) ? 2 : null;
};

const matchingLocals = (locals: readonly LocalBranch[], current: string, needle: string): LocalBranch[] => {
  const others = locals.filter((branch) => branch.name !== current);
  if (needle === '') {
    return others.slice(0, MAX_LOCAL_ROWS);
  }
  return others
    .flatMap((branch, index) => {
      const order = rank(branch.name, needle);
      return order === null ? [] : [{ branch, order, index }];
    })
    .sort((left, right) => left.order - right.order || left.index - right.index)
    .map((entry) => entry.branch)
    .slice(0, MAX_LOCAL_ROWS);
};

export const pickerRows = (input: PickerInput): BranchRow[] => {
  const query = input.query.trim();
  const needle = query.toLowerCase();
  const blocked = input.blocker !== null;
  const localNames = new Set(input.locals.map((branch) => branch.name));
  const rows: BranchRow[] = [
    {
      key: `current:${input.current}`,
      kind: 'current',
      label: input.current,
      trailing: null,
      disabled: true,
      target: null,
      openProjectId: null,
    },
    ...matchingLocals(input.locals, input.current, needle).map((branch): BranchRow => {
      if (branch.checkedOutIn === null) {
        return {
          key: `local:${branch.name}`,
          kind: 'local',
          label: branch.name,
          trailing: relativeAge(branch.committedAt, input.now),
          disabled: blocked,
          target: { kind: 'local', name: branch.name },
          openProjectId: null,
        };
      }
      const checkout = branch.checkedOutIn;
      const open = input.projects.find(
        (project) => project.rootPath === checkout || project.rootPath.startsWith(`${checkout}/`),
      );
      return {
        key: `local:${branch.name}`,
        kind: 'local',
        label: branch.name,
        trailing: open === undefined ? `Checked out in ${checkout}` : 'Open workspace',
        disabled: open === undefined,
        target: null,
        openProjectId: open?.id ?? null,
      };
    }),
  ];
  const creatable =
    isValidBranchName(query) &&
    !localNames.has(query) &&
    !input.remotes.some((branch) => branch.localName === query || branch.name === query);
  const room = MAX_ROWS - (creatable ? 1 : 0);
  for (const branch of input.remotes) {
    if (rows.length >= room) {
      break;
    }
    if (!localNames.has(branch.localName)) {
      rows.push({
        key: `remote:${branch.id}`,
        kind: 'remote',
        label: branch.name,
        trailing: 'remote',
        disabled: blocked,
        target: { kind: 'remote', ref: branch.id },
        openProjectId: null,
      });
    }
  }
  if (creatable) {
    rows.push({
      key: `create:${query}`,
      kind: 'create',
      label: `Create branch ${query} from ${input.current}`,
      trailing: null,
      disabled: blocked && input.blocker?.allowsCreate !== true,
      target: { kind: 'new', name: query },
      openProjectId: null,
    });
  }
  return rows;
};
