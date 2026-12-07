import {
  DEFAULT_GROUP_AGENT,
  DEFAULT_SETTINGS,
  DEFAULT_TODO_SETTINGS,
  DEFAULT_WORKTREE_SETTINGS,
  type Group,
  GroupId,
  type Project,
  ProjectId,
  type WorkspaceState,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  collapseKeysOfProject,
  flattenSections,
  groupPath,
  groupsInOrder,
  projectSections,
  sectionKeysOfProject,
} from './selectors';

const project = (id: string): Project => ({
  id: ProjectId.parse(id),
  name: id,
  rootPath: `/work/${id}`,
  tabs: [],
  activeTabId: null,
  baseRef: null,
  worktree: null,
  worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
  todos: [],
  todoSettings: DEFAULT_TODO_SETTINGS,
});

const group = (id: string, parentId: string | null, projectIds: string[]): Group => ({
  id: GroupId.parse(id),
  name: id,
  parentId: parentId === null ? null : GroupId.parse(parentId),
  projectIds: projectIds.map((projectId) => ProjectId.parse(projectId)),
  agent: DEFAULT_GROUP_AGENT,
});

const state = (groups: Group[], ungrouped: string[]): WorkspaceState => ({
  revision: 0,
  projects: ['a', 'b', 'c', 'd'].map(project),
  groups,
  ungroupedProjectIds: ungrouped.map((id) => ProjectId.parse(id)),
  activeProjectId: null,
  conversations: [],
  settings: DEFAULT_SETTINGS,
});

const nested = state(
  [group('pro', null, ['a']), group('perso', null, []), group('acme', 'pro', ['b']), group('globex', 'pro', ['c'])],
  ['d'],
);

const shape = (sections: ReturnType<typeof projectSections>): unknown =>
  sections.map((section) => ({
    key: section.key,
    title: section.title,
    projects: section.projects.map((candidate) => candidate.id),
    subsections: shape([...section.subsections]),
  }));

describe('projectSections', () => {
  it('nests the subgroups under their group, after its own projects', () => {
    expect(shape(projectSections(nested))).toEqual([
      {
        key: 'pro',
        title: 'pro',
        projects: ['a'],
        subsections: [
          { key: 'acme', title: 'acme', projects: ['b'], subsections: [] },
          { key: 'globex', title: 'globex', projects: ['c'], subsections: [] },
        ],
      },
      { key: 'perso', title: 'perso', projects: [], subsections: [] },
      { key: 'ungrouped', title: 'Ungrouped', projects: ['d'], subsections: [] },
    ]);
  });

  it('lists the sections in sidebar order once flattened', () => {
    expect(flattenSections(projectSections(nested)).map((section) => section.key)).toEqual([
      'pro',
      'acme',
      'globex',
      'perso',
      'ungrouped',
    ]);
    expect(groupsInOrder(nested).map((candidate) => candidate.id)).toEqual(['pro', 'acme', 'globex', 'perso']);
  });
});

describe('groupPath', () => {
  it('names a subgroup after its parent', () => {
    const [pro, , acme] = nested.groups;
    expect(pro && groupPath(nested, pro)).toBe('pro');
    expect(acme && groupPath(nested, acme)).toBe('pro › acme');
  });
});

describe('sectionKeysOfProject', () => {
  it('gives the sections that hold a project, its group before its subgroup', () => {
    expect(sectionKeysOfProject(nested, ProjectId.parse('a'))).toEqual(['pro']);
    expect(sectionKeysOfProject(nested, ProjectId.parse('b'))).toEqual(['pro', 'acme']);
    expect(sectionKeysOfProject(nested, ProjectId.parse('d'))).toEqual(['ungrouped']);
  });

  it('places a worktree in the sections of its parent project', () => {
    const worktree: Project = {
      ...project('w'),
      worktree: { parentId: ProjectId.parse('b'), note: '', preserveBranch: false, createdAt: 1 },
    };
    const withWorktree = { ...nested, projects: [...nested.projects, worktree] };
    expect(sectionKeysOfProject(withWorktree, ProjectId.parse('w'))).toEqual(['pro', 'acme']);
  });
});

describe('collapseKeysOfProject', () => {
  it('gives the sections that hold a project, then the project itself', () => {
    expect(collapseKeysOfProject(nested, ProjectId.parse('b'))).toEqual(['pro', 'acme', 'project:b']);
    expect(collapseKeysOfProject(nested, ProjectId.parse('d'))).toEqual(['ungrouped', 'project:d']);
  });

  it('gives the parent project of a worktree', () => {
    const worktree: Project = {
      ...project('w'),
      worktree: { parentId: ProjectId.parse('b'), note: '', preserveBranch: false, createdAt: 1 },
    };
    const withWorktree = { ...nested, projects: [...nested.projects, worktree] };
    expect(collapseKeysOfProject(withWorktree, ProjectId.parse('w'))).toEqual(['pro', 'acme', 'project:b']);
  });
});
