import path from 'node:path';
import {
  DEFAULT_TODO_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  type Group,
  GroupId,
  type ParsedMethodParams,
  type Project,
  ProjectId,
  RESERVED_ENV_NAMES,
  TodoId,
  type TodoItem,
  todoOwner,
  type WorkspaceEvent,
  type WorkspaceMethodName,
  type WorkspaceState,
} from '@mipa/protocol';
import type { CommandContext, CommandPlan, Handler, Handlers } from './command-types';
import { conversationHandlers } from './conversation-commands';
import { diffHandlers } from './diff-commands';
import { CommandError } from './errors';
import { layoutHandlers } from './layout-commands';
import { paneContentHandlers } from './pane-content-commands';
import { newTab, requireProject } from './tabs';

const findGroup = (state: WorkspaceState, groupId: GroupId): Group => {
  const group = state.groups.find((candidate) => candidate.id === groupId);
  if (group === undefined) {
    throw new CommandError('not_found', `group ${groupId} does not exist`);
  }
  return group;
};

const projectList = (state: WorkspaceState, groupId: GroupId | null): readonly ProjectId[] =>
  groupId === null ? state.ungroupedProjectIds : findGroup(state, groupId).projectIds;

const siblingCount = (state: WorkspaceState, parentId: GroupId | null): number =>
  state.groups.filter((group) => group.parentId === parentId).length;

const resolveIndex = (index: number | undefined, length: number): number => {
  if (index === undefined) {
    return length;
  }
  if (index > length) {
    throw new CommandError('invalid_params', `index ${index} is out of range, the maximum is ${length}`);
  }
  return index;
};

const normalizeRootPath = (rootPath: string): string => {
  const normalized = path.posix.normalize(rootPath);
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
};

type WorkspaceMethod = Exclude<
  WorkspaceMethodName,
  | keyof typeof layoutHandlers
  | keyof typeof paneContentHandlers
  | keyof typeof conversationHandlers
  | keyof typeof diffHandlers
>;

export const requireTodoOwner = (state: WorkspaceState, projectId: ProjectId): Project => {
  requireProject(state, projectId);
  const owner = todoOwner(state, projectId);
  if (owner === null) {
    throw new CommandError('not_found', `the project of worktree ${projectId} does not exist`);
  }
  return owner;
};

export const requireTodo = (project: Project, todoId: TodoId): TodoItem => {
  const item = project.todos.find((candidate) => candidate.id === todoId);
  if (item === undefined) {
    throw new CommandError('not_found', `todo ${todoId} does not exist`);
  }
  return item;
};

const workspaceHandlers: Handlers<WorkspaceMethod> = {
  'project.add': async (context, params) => {
    const rootPath = normalizeRootPath(params.rootPath);
    if (!(await context.isDirectory(rootPath))) {
      throw new CommandError('invalid_params', `${rootPath} is not a directory`);
    }
    const { state } = context;
    if (state.projects.some((project) => project.rootPath === rootPath)) {
      throw new CommandError('conflict', `a project already uses ${rootPath}`);
    }
    const groupId = params.groupId ?? null;
    const index = projectList(state, groupId).length;
    const projectId = ProjectId.parse(context.newId());
    const name = params.name ?? (path.posix.basename(rootPath) || rootPath);
    const tab = newTab(context, null);
    return {
      result: { projectId },
      events: [
        {
          type: 'project.added',
          project: {
            id: projectId,
            name,
            rootPath,
            tabs: [tab],
            activeTabId: tab.id,
            baseRef: null,
            worktree: null,
            worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
            todos: [],
            todoSettings: DEFAULT_TODO_SETTINGS,
          },
          location: { groupId, index },
        },
        { type: 'project.activated', projectId },
      ],
    };
  },

  'project.rename': async ({ state }, { projectId, name }) => {
    requireProject(state, projectId);
    return { result: {}, events: [{ type: 'project.renamed', projectId, name }] };
  },

  'project.setBaseRef': async ({ state }, { projectId, baseRef }) => {
    requireProject(state, projectId);
    return { result: {}, events: [{ type: 'project.baseRefChanged', projectId, baseRef }] };
  },

  'project.remove': async ({ state }, { projectId }) => {
    if (requireProject(state, projectId).worktree !== null) {
      throw new CommandError('invalid_params', 'Delete a worktree from its own menu, which removes it from disk too.');
    }
    const worktrees = state.projects.filter((project) => project.worktree?.parentId === projectId);
    return {
      result: {},
      events: [
        ...worktrees.map((worktree): WorkspaceEvent => ({ type: 'project.removed', projectId: worktree.id })),
        { type: 'project.removed', projectId },
      ],
    };
  },

  'project.move': async ({ state }, { projectId, groupId, index }) => {
    if (requireProject(state, projectId).worktree !== null) {
      throw new CommandError('invalid_params', 'A worktree moves with its project.');
    }
    const remaining = projectList(state, groupId).filter((id) => id !== projectId);
    return {
      result: {},
      events: [{ type: 'project.moved', projectId, to: { groupId, index: resolveIndex(index, remaining.length) } }],
    };
  },

  'project.activate': async ({ state }, { projectId }) => {
    if (projectId !== null) {
      requireProject(state, projectId);
    }
    return {
      result: {},
      events: state.activeProjectId === projectId ? [] : [{ type: 'project.activated', projectId }],
    };
  },

  'group.create': async (context, { name, parentId, index }) => {
    const parent = parentId === undefined ? null : findGroup(context.state, parentId);
    if (parent !== null && parent.parentId !== null) {
      throw new CommandError('invalid_params', `${parent.name} is a subgroup; a subgroup cannot hold subgroups.`);
    }
    const groupId = GroupId.parse(context.newId());
    const placedIn = parent?.id ?? null;
    return {
      result: { groupId },
      events: [
        {
          type: 'group.created',
          group: { id: groupId, name, parentId: placedIn },
          index: resolveIndex(index, siblingCount(context.state, placedIn)),
        },
      ],
    };
  },

  'group.rename': async ({ state }, { groupId, name }) => {
    findGroup(state, groupId);
    return { result: {}, events: [{ type: 'group.renamed', groupId, name }] };
  },

  'todo.add': async (context, { projectId, text }) => {
    const owner = requireTodoOwner(context.state, projectId);
    const todoId = TodoId.parse(context.newId());
    const now = context.now();
    return {
      result: { todoId },
      events: [
        {
          type: 'todo.added',
          projectId: owner.id,
          item: {
            id: todoId,
            text,
            status: 'open',
            note: null,
            conversationId: null,
            images: [],
            createdAt: now,
            updatedAt: now,
          },
        },
      ],
    };
  },

  'todo.update': async (context, { projectId, todoId, ...changes }) => {
    const owner = requireTodoOwner(context.state, projectId);
    const item = requireTodo(owner, todoId);
    const defined = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    return {
      result: {},
      events: [{ type: 'todo.updated', projectId: owner.id, item: { ...item, ...defined, updatedAt: context.now() } }],
    };
  },

  'todo.remove': async ({ state }, { projectId, todoId }) => {
    const owner = requireTodoOwner(state, projectId);
    requireTodo(owner, todoId);
    return { result: {}, events: [{ type: 'todo.removed', projectId: owner.id, todoId }] };
  },

  'todo.setSettings': async ({ state }, { projectId, settings }) => {
    const owner = requireTodoOwner(state, projectId);
    return { result: {}, events: [{ type: 'project.todoSettingsChanged', projectId: owner.id, settings }] };
  },

  'group.setAgent': async ({ state }, { groupId, agent }) => {
    findGroup(state, groupId);
    const reserved = Object.keys(agent.env).filter((name) => RESERVED_ENV_NAMES.includes(name));
    if (reserved.length > 0) {
      throw new CommandError('invalid_params', `mipa sets ${reserved.join(', ')} itself; choose other variable names.`);
    }
    return { result: {}, events: [{ type: 'group.agentChanged', groupId, agent }] };
  },

  'group.delete': async ({ state }, { groupId }) => {
    findGroup(state, groupId);
    return { result: {}, events: [{ type: 'group.deleted', groupId }] };
  },

  'group.move': async ({ state }, { groupId, index }) => {
    const group = findGroup(state, groupId);
    return {
      result: {},
      events: [{ type: 'group.moved', groupId, index: resolveIndex(index, siblingCount(state, group.parentId) - 1) }],
    };
  },

  'settings.update': async (_context, { settings }) => ({
    result: {},
    events: [{ type: 'settings.updated', settings }],
  }),
};

const handlers: Handlers = {
  ...workspaceHandlers,
  ...layoutHandlers,
  ...paneContentHandlers,
  ...conversationHandlers,
  ...diffHandlers,
};

export const planCommand = <M extends WorkspaceMethodName>(
  method: M,
  context: CommandContext,
  params: ParsedMethodParams<M>,
): Promise<CommandPlan<M>> => (handlers[method] as Handler<M>)(context, params);
