import type { WorkspaceEvent } from './events';
import {
  type ConversationId,
  layoutConversationIds,
  layoutTerminalIds,
  type Tab,
  type TabId,
  tabProblems,
} from './layout';
import {
  type Conversation,
  DEFAULT_GROUP_AGENT,
  DEFAULT_SETTINGS,
  type Group,
  type GroupId,
  type Project,
  type ProjectId,
  type WorkspaceState,
} from './model';

export class InvalidEventError extends Error {
  override readonly name = 'InvalidEventError';
}

export const emptyWorkspace = (): WorkspaceState => ({
  revision: 0,
  projects: [],
  groups: [],
  ungroupedProjectIds: [],
  activeProjectId: null,
  conversations: [],
  settings: DEFAULT_SETTINGS,
});

const fail = (message: string): never => {
  throw new InvalidEventError(message);
};

const findGroup = (state: WorkspaceState, groupId: GroupId): Group =>
  state.groups.find((group) => group.id === groupId) ?? fail(`unknown group ${groupId}`);

const findProject = (state: WorkspaceState, projectId: ProjectId): Project =>
  state.projects.find((project) => project.id === projectId) ?? fail(`unknown project ${projectId}`);

const findTabIndex = (project: Project, tabId: TabId): number => {
  const index = project.tabs.findIndex((tab) => tab.id === tabId);
  return index === -1 ? fail(`unknown tab ${tabId} in project ${project.id}`) : index;
};

const projectList = (state: WorkspaceState, groupId: GroupId | null): ProjectId[] =>
  groupId === null ? state.ungroupedProjectIds : findGroup(state, groupId).projectIds;

const withProjectList = (state: WorkspaceState, groupId: GroupId | null, projectIds: ProjectId[]): WorkspaceState =>
  groupId === null
    ? { ...state, ungroupedProjectIds: projectIds }
    : { ...state, groups: state.groups.map((group) => (group.id === groupId ? { ...group, projectIds } : group)) };

const withProject = (state: WorkspaceState, projectId: ProjectId, update: (project: Project) => Project) => {
  findProject(state, projectId);
  return {
    ...state,
    projects: state.projects.map((project) => (project.id === projectId ? update(project) : project)),
  };
};

const insertAt = <T>(list: readonly T[], index: number, item: T): T[] => {
  if (index > list.length) {
    fail(`index ${index} is out of range for a list of ${list.length}`);
  }
  return [...list.slice(0, index), item, ...list.slice(index)];
};

const insertAmongSiblings = (groups: readonly Group[], group: Group, index: number): Group[] => {
  const siblings = groups.filter((candidate) => candidate.parentId === group.parentId);
  if (index > siblings.length) {
    fail(`index ${index} is out of range for a list of ${siblings.length}`);
  }
  const next = siblings[index];
  const at = next === undefined ? groups.length : groups.indexOf(next);
  return [...groups.slice(0, at), group, ...groups.slice(at)];
};

const locateProject = (state: WorkspaceState, projectId: ProjectId): GroupId | null => {
  if (state.ungroupedProjectIds.includes(projectId)) {
    return null;
  }
  const group = state.groups.find((candidate) => candidate.projectIds.includes(projectId));
  return group === undefined ? fail(`project ${projectId} is in no list`) : group.id;
};

const detachProject = (state: WorkspaceState, projectId: ProjectId): WorkspaceState => {
  const groupId = locateProject(state, projectId);
  return withProjectList(
    state,
    groupId,
    projectList(state, groupId).filter((id) => id !== projectId),
  );
};

const checkTab = (tab: Tab): void => {
  const problems = tabProblems(tab);
  if (problems.length > 0) {
    fail(problems.join('; '));
  }
};

const allTabIds = (state: WorkspaceState): Set<string> =>
  new Set(state.projects.flatMap((project) => project.tabs.map((tab) => tab.id)));

const checkTabContentIsOwn = (state: WorkspaceState, tab: Tab): void => {
  const elsewhere = new Set<string>(
    state.projects.flatMap((project) =>
      project.tabs.filter((other) => other.id !== tab.id).flatMap((other) => other.panesByRecency),
    ),
  );
  const shared = tab.panesByRecency.find((paneId) => elsewhere.has(paneId));
  if (shared !== undefined) {
    fail(`pane ${shared} already belongs to another tab`);
  }
  const terminalsElsewhere = new Set<string>(
    state.projects.flatMap((project) =>
      project.tabs.filter((other) => other.id !== tab.id).flatMap((other) => layoutTerminalIds(other.root)),
    ),
  );
  const sharedTerminal = layoutTerminalIds(tab.root).find((terminalId) => terminalsElsewhere.has(terminalId));
  if (sharedTerminal !== undefined) {
    fail(`terminal ${sharedTerminal} already belongs to another tab`);
  }
};

const findConversation = (state: WorkspaceState, conversationId: ConversationId): Conversation =>
  state.conversations.find((conversation) => conversation.id === conversationId) ??
  fail(`unknown conversation ${conversationId}`);

const checkConversationsShown = (state: WorkspaceState, projectId: ProjectId, tab: Tab): void => {
  for (const conversationId of layoutConversationIds(tab.root)) {
    if (findConversation(state, conversationId).projectId !== projectId) {
      fail(`conversation ${conversationId} belongs to another project`);
    }
  }
  const elsewhere = new Set<string>(
    state.projects.flatMap((project) =>
      project.tabs.filter((other) => other.id !== tab.id).flatMap((other) => layoutConversationIds(other.root)),
    ),
  );
  const shared = layoutConversationIds(tab.root).find((conversationId) => elsewhere.has(conversationId));
  if (shared !== undefined) {
    fail(`conversation ${shared} is already shown in another tab`);
  }
};

const shownConversationIds = (state: WorkspaceState): Set<string> =>
  new Set(state.projects.flatMap((project) => project.tabs.flatMap((tab) => layoutConversationIds(tab.root))));

const checkNewTab = (state: WorkspaceState, tab: Tab): void => {
  checkTab(tab);
  if (allTabIds(state).has(tab.id)) {
    fail(`tab ${tab.id} already exists`);
  }
  checkTabContentIsOwn(state, tab);
};

const checkNewProject = (state: WorkspaceState, project: Project): void => {
  if (state.projects.some((existing) => existing.id === project.id)) {
    fail(`project ${project.id} already exists`);
  }
  const tabIds = new Set<string>();
  for (const tab of project.tabs) {
    checkNewTab(state, tab);
    checkConversationsShown(state, project.id, tab);
    if (tabIds.has(tab.id)) {
      fail(`tab ${tab.id} is used twice`);
    }
    tabIds.add(tab.id);
  }
  const activeIsValid = project.activeTabId === null ? project.tabs.length === 0 : tabIds.has(project.activeTabId);
  if (!activeIsValid) {
    fail(`project ${project.id} has an invalid active tab`);
  }
};

const closeTab = (project: Project, tabId: TabId): Project => {
  const index = findTabIndex(project, tabId);
  const tabs = project.tabs.filter((tab) => tab.id !== tabId);
  if (project.activeTabId !== tabId) {
    return { ...project, tabs };
  }
  const next = tabs[Math.min(index, tabs.length - 1)];
  return { ...project, tabs, activeTabId: next === undefined ? null : next.id };
};

const reduce = (state: WorkspaceState, event: WorkspaceEvent): WorkspaceState => {
  switch (event.type) {
    case 'project.added': {
      checkNewProject(state, event.project);
      const { groupId, index } = event.location;
      const added = { ...state, projects: [...state.projects, event.project] };
      return withProjectList(added, groupId, insertAt(projectList(state, groupId), index, event.project.id));
    }
    case 'project.worktreeAdded': {
      checkNewProject(state, event.project);
      const parentId = event.project.worktree?.parentId;
      if (parentId === undefined) {
        return fail(`project ${event.project.id} is not a worktree`);
      }
      if (findProject(state, parentId).worktree !== null) {
        fail(`project ${parentId} is itself a worktree`);
      }
      return { ...state, projects: [...state.projects, event.project] };
    }
    case 'todo.added':
      return withProject(state, event.projectId, (project) => {
        if (project.worktree !== null) {
          fail(`worktree ${event.projectId} shares the TODO list of its project`);
        }
        if (project.todos.some((item) => item.id === event.item.id)) {
          fail(`todo ${event.item.id} already exists`);
        }
        return { ...project, todos: [...project.todos, event.item] };
      });
    case 'todo.updated':
      return withProject(state, event.projectId, (project) => {
        if (!project.todos.some((item) => item.id === event.item.id)) {
          fail(`unknown todo ${event.item.id}`);
        }
        return { ...project, todos: project.todos.map((item) => (item.id === event.item.id ? event.item : item)) };
      });
    case 'todo.removed':
      return withProject(state, event.projectId, (project) => {
        if (!project.todos.some((item) => item.id === event.todoId)) {
          fail(`unknown todo ${event.todoId}`);
        }
        return { ...project, todos: project.todos.filter((item) => item.id !== event.todoId) };
      });
    case 'project.worktreeChanged':
      return withProject(state, event.projectId, (project) => {
        if (project.worktree === null || project.worktree.parentId !== event.worktree.parentId) {
          fail(`project ${event.projectId} is not a worktree of ${event.worktree.parentId}`);
        }
        return { ...project, worktree: event.worktree };
      });
    case 'project.worktreeSettingsChanged':
      return withProject(state, event.projectId, (project) => ({ ...project, worktreeSettings: event.settings }));
    case 'project.todoSettingsChanged':
      return withProject(state, event.projectId, (project) => {
        if (project.worktree !== null) {
          fail(`worktree ${event.projectId} shares the TODO settings of its project`);
        }
        return { ...project, todoSettings: event.settings };
      });
    case 'project.renamed':
      return withProject(state, event.projectId, (project) => ({ ...project, name: event.name }));
    case 'project.baseRefChanged':
      return withProject(state, event.projectId, (project) => ({ ...project, baseRef: event.baseRef }));
    case 'project.removed': {
      const removed = findProject(state, event.projectId);
      if (state.projects.some((project) => project.worktree?.parentId === event.projectId)) {
        fail(`project ${event.projectId} still has worktrees`);
      }
      const detached = removed.worktree === null ? detachProject(state, event.projectId) : state;
      return {
        ...detached,
        projects: detached.projects.filter((project) => project.id !== event.projectId),
        conversations: detached.conversations.filter((conversation) => conversation.projectId !== event.projectId),
        activeProjectId: state.activeProjectId === event.projectId ? null : state.activeProjectId,
      };
    }
    case 'project.moved': {
      if (findProject(state, event.projectId).worktree !== null) {
        fail(`worktree ${event.projectId} moves with its project`);
      }
      const detached = detachProject(state, event.projectId);
      const { groupId, index } = event.to;
      return withProjectList(detached, groupId, insertAt(projectList(detached, groupId), index, event.projectId));
    }
    case 'project.activated': {
      if (event.projectId !== null) {
        findProject(state, event.projectId);
      }
      return { ...state, activeProjectId: event.projectId };
    }
    case 'group.created': {
      if (state.groups.some((group) => group.id === event.group.id)) {
        fail(`group ${event.group.id} already exists`);
      }
      const { parentId } = event.group;
      if (parentId !== null && findGroup(state, parentId).parentId !== null) {
        fail(`group ${parentId} is a subgroup and cannot hold subgroups`);
      }
      const created: Group = { ...event.group, projectIds: [], agent: DEFAULT_GROUP_AGENT };
      return { ...state, groups: insertAmongSiblings(state.groups, created, event.index) };
    }
    case 'group.agentChanged': {
      findGroup(state, event.groupId);
      return {
        ...state,
        groups: state.groups.map((group) => (group.id === event.groupId ? { ...group, agent: event.agent } : group)),
      };
    }
    case 'group.renamed': {
      findGroup(state, event.groupId);
      return {
        ...state,
        groups: state.groups.map((group) => (group.id === event.groupId ? { ...group, name: event.name } : group)),
      };
    }
    case 'group.deleted': {
      const deleted = findGroup(state, event.groupId);
      const position = state.groups.indexOf(deleted);
      const promoted = state.groups
        .filter((group) => group.parentId === deleted.id)
        .map((group) => ({ ...group, parentId: null }));
      const before = state.groups.slice(0, position).filter((group) => group.parentId !== deleted.id);
      const after = state.groups.slice(position + 1).filter((group) => group.parentId !== deleted.id);
      const remaining = { ...state, groups: [...before, ...promoted, ...after] };
      return withProjectList(remaining, deleted.parentId, [
        ...projectList(remaining, deleted.parentId),
        ...deleted.projectIds,
      ]);
    }
    case 'group.moved': {
      const moved = findGroup(state, event.groupId);
      const others = state.groups.filter((group) => group.id !== event.groupId);
      return { ...state, groups: insertAmongSiblings(others, moved, event.index) };
    }
    case 'tab.created': {
      checkNewTab(state, event.tab);
      checkConversationsShown(state, event.projectId, event.tab);
      return withProject(state, event.projectId, (project) => ({
        ...project,
        tabs: insertAt(project.tabs, event.index, event.tab),
        activeTabId: project.activeTabId ?? event.tab.id,
      }));
    }
    case 'tab.updated': {
      checkTab(event.tab);
      checkTabContentIsOwn(state, event.tab);
      checkConversationsShown(state, event.projectId, event.tab);
      return withProject(state, event.projectId, (project) => {
        findTabIndex(project, event.tab.id);
        return { ...project, tabs: project.tabs.map((tab) => (tab.id === event.tab.id ? event.tab : tab)) };
      });
    }
    case 'tab.closed':
      return withProject(state, event.projectId, (project) => closeTab(project, event.tabId));
    case 'tab.moved':
      return withProject(state, event.projectId, (project) => {
        const moved = project.tabs[findTabIndex(project, event.tabId)] ?? fail(`unknown tab ${event.tabId}`);
        const others = project.tabs.filter((tab) => tab.id !== event.tabId);
        return { ...project, tabs: insertAt(others, event.index, moved) };
      });
    case 'tab.activated':
      return withProject(state, event.projectId, (project) => {
        findTabIndex(project, event.tabId);
        return { ...project, activeTabId: event.tabId };
      });
    case 'conversation.created': {
      if (state.conversations.some((conversation) => conversation.id === event.conversation.id)) {
        fail(`conversation ${event.conversation.id} already exists`);
      }
      findProject(state, event.conversation.projectId);
      return { ...state, conversations: [...state.conversations, event.conversation] };
    }
    case 'settings.updated':
      return { ...state, settings: event.settings };
    case 'conversation.updated': {
      const current = findConversation(state, event.conversation.id);
      findProject(state, event.conversation.projectId);
      if (current.projectId !== event.conversation.projectId && shownConversationIds(state).has(current.id)) {
        fail(`conversation ${current.id} is shown in a pane and cannot change project`);
      }
      return {
        ...state,
        conversations: state.conversations.map((conversation) =>
          conversation.id === event.conversation.id ? event.conversation : conversation,
        ),
      };
    }
  }
};

export const applyEvent = (state: WorkspaceState, revision: number, event: WorkspaceEvent): WorkspaceState => {
  if (revision !== state.revision + 1) {
    fail(`expected revision ${state.revision + 1}, got ${revision}`);
  }
  return { ...reduce(state, event), revision };
};
