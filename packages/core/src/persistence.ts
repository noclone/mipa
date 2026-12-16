import { readFile, rename } from 'node:fs/promises';
import { applyEvent, emptyWorkspace, type Project, type WorkspaceEvent, WorkspaceState } from '@mipa/protocol';
import { z } from 'zod';
import { writeAtomically } from './atomic-file';

export const WORKSPACE_FORMAT = 'mipa-workspace';
export const WORKSPACE_FORMAT_VERSION = 22;

const SavedWorkspace = WorkspaceState.omit({ revision: true });
type SavedWorkspace = z.infer<typeof SavedWorkspace>;

const PersistedWorkspace = z.discriminatedUnion('version', [
  z.object({
    format: z.literal(WORKSPACE_FORMAT),
    version: z.union([z.literal(1), z.literal(2)]),
    workspace: SavedWorkspace.omit({ conversations: true }),
  }),
  z.object({
    format: z.literal(WORKSPACE_FORMAT),
    version: z.union([
      z.literal(3),
      z.literal(4),
      z.literal(5),
      z.literal(6),
      z.literal(7),
      z.literal(8),
      z.literal(9),
      z.literal(10),
      z.literal(11),
      z.literal(12),
      z.literal(13),
      z.literal(14),
      z.literal(15),
      z.literal(16),
      z.literal(17),
      z.literal(18),
      z.literal(19),
      z.literal(20),
      z.literal(21),
      z.literal(WORKSPACE_FORMAT_VERSION),
    ]),
    workspace: SavedWorkspace,
  }),
]);

const NUMBERED_TAB_NAME = /^[0-9]+$/;

const migrateFromVersion1 = (workspace: SavedWorkspace): SavedWorkspace => ({
  ...workspace,
  projects: workspace.projects.map((project) => ({
    ...project,
    tabs: project.tabs.map((tab) =>
      tab.name !== null && NUMBERED_TAB_NAME.test(tab.name) ? { ...tab, name: null } : tab,
    ),
  })),
});

const VersionProbe = z.object({ format: z.literal(WORKSPACE_FORMAT), version: z.number().int() });

export class NewerWorkspaceFormatError extends Error {
  override readonly name = 'NewerWorkspaceFormatError';
}

export type LoadedWorkspace =
  | { readonly state: WorkspaceState; readonly status: 'loaded' | 'missing' }
  | { readonly state: WorkspaceState; readonly status: 'recovered'; readonly reason: string; readonly movedTo: string };

const rebuild = (saved: SavedWorkspace): WorkspaceState => {
  const unplaced = new Map<string, Project>(saved.projects.map((project) => [project.id, project]));
  if (unplaced.size !== saved.projects.length) {
    throw new Error('duplicate project ids');
  }
  const place = (projectId: string): Project => {
    const project = unplaced.get(projectId);
    if (project === undefined) {
      throw new Error(`project ${projectId} is placed twice or not defined`);
    }
    unplaced.delete(projectId);
    return project;
  };
  const events: WorkspaceEvent[] = [{ type: 'settings.updated', settings: saved.settings }];
  const withoutTabs = (project: Project): Project => ({ ...project, tabs: [], activeTabId: null });
  const topLevel = saved.groups.filter((group) => group.parentId === null);
  const subgroups = saved.groups.filter((group) => group.parentId !== null);
  [...topLevel, ...subgroups].forEach((group) => {
    const index = saved.groups
      .slice(0, saved.groups.indexOf(group))
      .filter((sibling) => sibling.parentId === group.parentId).length;
    events.push({
      type: 'group.created',
      group: { id: group.id, name: group.name, parentId: group.parentId },
      index,
    });
    events.push({ type: 'group.agentChanged', groupId: group.id, agent: group.agent });
    group.projectIds.forEach((projectId, index) => {
      events.push({
        type: 'project.added',
        project: withoutTabs(place(projectId)),
        location: { groupId: group.id, index },
      });
    });
  });
  saved.ungroupedProjectIds.forEach((projectId, index) => {
    events.push({ type: 'project.added', project: withoutTabs(place(projectId)), location: { groupId: null, index } });
  });
  for (const project of saved.projects) {
    if (project.worktree !== null && unplaced.has(project.id)) {
      events.push({ type: 'project.worktreeAdded', project: withoutTabs(place(project.id)) });
    }
  }
  if (unplaced.size > 0) {
    throw new Error(`projects ${[...unplaced.keys()].join(', ')} are defined but placed nowhere`);
  }
  for (const conversation of saved.conversations) {
    events.push({ type: 'conversation.created', conversation });
  }
  for (const project of saved.projects) {
    project.tabs.forEach((tab, index) => {
      events.push({ type: 'tab.created', projectId: project.id, tab, index });
    });
    if (project.activeTabId !== null) {
      events.push({ type: 'tab.activated', projectId: project.id, tabId: project.activeTabId });
    }
  }
  if (saved.activeProjectId !== null) {
    events.push({ type: 'project.activated', projectId: saved.activeProjectId });
  }
  const rebuilt = events.reduce((state, event) => applyEvent(state, state.revision + 1, event), emptyWorkspace());
  return { ...rebuilt, revision: 0 };
};

const parseWorkspace = (content: string): WorkspaceState => {
  const data: unknown = JSON.parse(content);
  const probe = VersionProbe.safeParse(data);
  if (probe.success && probe.data.version > WORKSPACE_FORMAT_VERSION) {
    throw new NewerWorkspaceFormatError(
      `the workspace file has format version ${probe.data.version}, this mipa reads up to ${WORKSPACE_FORMAT_VERSION}`,
    );
  }
  const persisted = PersistedWorkspace.parse(data);
  if (
    persisted.version === 3 ||
    persisted.version === 4 ||
    persisted.version === 5 ||
    persisted.version === 6 ||
    persisted.version === 7 ||
    persisted.version === 8 ||
    persisted.version === 9 ||
    persisted.version === 10 ||
    persisted.version === 11 ||
    persisted.version === 12 ||
    persisted.version === 13 ||
    persisted.version === 14 ||
    persisted.version === 15 ||
    persisted.version === 16 ||
    persisted.version === 17 ||
    persisted.version === 18 ||
    persisted.version === 19 ||
    persisted.version === 20 ||
    persisted.version === 21 ||
    persisted.version === WORKSPACE_FORMAT_VERSION
  ) {
    return rebuild(persisted.workspace);
  }
  const withConversations = { ...persisted.workspace, conversations: [] };
  return rebuild(persisted.version === 1 ? migrateFromVersion1(withConversations) : withConversations);
};

const describeError = (error: unknown): string =>
  error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error);

export const loadWorkspace = async (filePath: string, now: () => Date = () => new Date()): Promise<LoadedWorkspace> => {
  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: emptyWorkspace(), status: 'missing' };
    }
    throw error;
  }
  try {
    return { state: parseWorkspace(content), status: 'loaded' };
  } catch (error) {
    if (error instanceof NewerWorkspaceFormatError) {
      throw error;
    }
    const movedTo = `${filePath}.corrupt-${now().toISOString().replaceAll(':', '-')}`;
    await rename(filePath, movedTo);
    return { state: emptyWorkspace(), status: 'recovered', reason: describeError(error), movedTo };
  }
};

export const serializeWorkspace = (state: WorkspaceState): string => {
  const { revision: _revision, ...workspace } = state;
  return `${JSON.stringify({ format: WORKSPACE_FORMAT, version: WORKSPACE_FORMAT_VERSION, workspace }, null, 2)}\n`;
};

export interface WorkspaceStoreOptions {
  delayMs?: number;
  onError?: (error: unknown) => void;
}

export class WorkspaceStore {
  readonly #filePath: string;
  readonly #delayMs: number;
  readonly #onError: (error: unknown) => void;
  #pending: WorkspaceState | null = null;
  #timer: NodeJS.Timeout | null = null;
  #writing: Promise<void> = Promise.resolve();

  constructor(filePath: string, options: WorkspaceStoreOptions = {}) {
    this.#filePath = filePath;
    this.#delayMs = options.delayMs ?? 200;
    this.#onError = options.onError ?? ((error: unknown) => console.error(error));
  }

  schedule(state: WorkspaceState): void {
    this.#pending = state;
    this.#timer ??= setTimeout(() => {
      this.#timer = null;
      void this.#writePending();
    }, this.#delayMs);
  }

  async flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    await this.#writePending();
  }

  #writePending(): Promise<void> {
    this.#writing = this.#writing.then(async () => {
      const state = this.#pending;
      if (state === null) {
        return;
      }
      this.#pending = null;
      try {
        await writeAtomically(this.#filePath, serializeWorkspace(state));
      } catch (error) {
        this.#onError(error);
      }
    });
    return this.#writing;
  }
}
