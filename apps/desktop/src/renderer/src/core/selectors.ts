import {
  type Conversation,
  type ConversationId,
  type Group,
  groupOfProject,
  layoutPanes,
  type PaneId,
  type Project,
  type ProjectId,
  parentGroup,
  type Tab,
  type WorkspaceState,
} from '@mipa/protocol';

export interface ProjectSection {
  readonly key: string;
  readonly title: string | null;
  readonly group: Group | null;
  readonly projects: readonly Project[];
  readonly subsections: readonly ProjectSection[];
}

export const UNGROUPED_SECTION_KEY = 'ungrouped';

export const projectSections = (state: WorkspaceState): ProjectSection[] => {
  const byId = new Map<ProjectId, Project>(state.projects.map((project) => [project.id, project]));
  const resolve = (ids: readonly ProjectId[]): Project[] =>
    ids.flatMap((id) => {
      const project = byId.get(id);
      return project === undefined ? [] : [project];
    });
  const sectionOf = (group: Group): ProjectSection => ({
    key: group.id,
    title: group.name,
    group,
    projects: resolve(group.projectIds),
    subsections: state.groups.filter((child) => child.parentId === group.id).map(sectionOf),
  });
  const sections = state.groups.filter((group) => group.parentId === null).map(sectionOf);
  if (state.ungroupedProjectIds.length > 0 || sections.length === 0) {
    sections.push({
      key: UNGROUPED_SECTION_KEY,
      title: sections.length === 0 ? null : 'Ungrouped',
      group: null,
      projects: resolve(state.ungroupedProjectIds),
      subsections: [],
    });
  }
  return sections;
};

export const sectionKeysOfProject = (state: WorkspaceState, projectId: ProjectId): string[] => {
  const group = groupOfProject(state, projectId);
  if (group === null) {
    return [UNGROUPED_SECTION_KEY];
  }
  return group.parentId === null ? [group.id] : [group.parentId, group.id];
};

export const projectCollapseKey = (projectId: ProjectId): string => `project:${projectId}`;

export const collapseKeysOfProject = (state: WorkspaceState, projectId: ProjectId): string[] => {
  const project = state.projects.find((candidate) => candidate.id === projectId);
  return [...sectionKeysOfProject(state, projectId), projectCollapseKey(project?.worktree?.parentId ?? projectId)];
};

export const flattenSections = (sections: readonly ProjectSection[]): ProjectSection[] =>
  sections.flatMap((section) => [section, ...section.subsections]);

export const groupPath = (state: WorkspaceState, group: Group): string => {
  const parent = parentGroup(state, group);
  return parent === null ? group.name : `${parent.name} › ${group.name}`;
};

export const groupsInOrder = (state: WorkspaceState): Group[] =>
  flattenSections(projectSections(state)).flatMap((section) => (section.group === null ? [] : [section.group]));

export const activeProject = (state: WorkspaceState): Project | null =>
  state.projects.find((project) => project.id === state.activeProjectId) ?? null;

export const activeTab = (project: Project): Tab | null =>
  project.tabs.find((tab) => tab.id === project.activeTabId) ?? null;

export const conversationById = (state: WorkspaceState, conversationId: ConversationId): Conversation | null =>
  state.conversations.find((conversation) => conversation.id === conversationId) ?? null;

export const paneLocation = (state: WorkspaceState, paneId: PaneId): { project: Project; tab: Tab } | null => {
  for (const project of state.projects) {
    const tab = project.tabs.find((candidate) => layoutPanes(candidate.root).some(({ id }) => id === paneId));
    if (tab !== undefined) {
      return { project, tab };
    }
  }
  return null;
};
