import { DEFAULT_GROUP_AGENT, DEFAULT_WORKTREE_SETTINGS, emptyWorkspace, GroupId, ProjectId } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { CommandError } from './errors';
import { Workspace, type WorkspaceChange, type WorkspaceDependencies } from './workspace';

const fakeDependencies = (directories: string[]): WorkspaceDependencies => {
  let counter = 0;
  return {
    newId: () => `id-${++counter}`,
    isDirectory: async (directoryPath) => directories.includes(directoryPath),
  };
};

const setup = () => {
  const workspace = new Workspace(emptyWorkspace(), fakeDependencies(['/work/a', '/work/b', '/']));
  const changes: WorkspaceChange[] = [];
  workspace.subscribe((change) => changes.push(change));
  return { workspace, changes };
};

const expectCommandError = async (promise: Promise<unknown>, code: string): Promise<void> => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(CommandError);
  expect((error as CommandError).code).toBe(code);
};

describe('Workspace', () => {
  it('adds a project named after its directory, at the end of the ungrouped list', async () => {
    const { workspace, changes } = setup();
    const { projectId } = await workspace.execute('project.add', { rootPath: '/work/a/' });
    expect(projectId).toBe('id-1');
    expect(workspace.state.projects).toEqual([
      {
        id: 'id-1',
        name: 'a',
        rootPath: '/work/a',
        tabs: [
          {
            id: 'id-3',
            name: null,
            root: { kind: 'pane', id: 'id-2', content: { kind: 'launcher' } },
            panesByRecency: ['id-2'],
            zoomedPaneId: null,
            preview: false,
          },
        ],
        activeTabId: 'id-3',
        baseRef: null,
        worktree: null,
        worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
        todos: [],
        todoSettings: { whenAgentsFinish: '' },
      },
    ]);
    expect(workspace.state.ungroupedProjectIds).toEqual(['id-1']);
    expect(workspace.state.activeProjectId).toBe('id-1');
    expect(changes.map((change) => [change.revision, change.event.type])).toEqual([
      [1, 'project.added'],
      [2, 'project.activated'],
    ]);
    expect(changes[1]?.state).toBe(workspace.state);
  });

  it('uses the root path as the name of the root directory', async () => {
    const { workspace } = setup();
    await workspace.execute('project.add', { rootPath: '/' });
    expect(workspace.state.projects[0]?.name).toBe('/');
  });

  it('adds a project to a group with an explicit name', async () => {
    const { workspace } = setup();
    const { groupId } = await workspace.execute('group.create', { name: 'work' });
    await workspace.execute('project.add', { rootPath: '/work/a', name: 'Alpha', groupId });
    expect(workspace.state.groups).toEqual([
      { id: groupId, name: 'work', parentId: null, projectIds: ['id-2'], agent: DEFAULT_GROUP_AGENT },
    ]);
    expect(workspace.state.projects[0]?.name).toBe('Alpha');
  });

  it('rejects a path that is not a directory', async () => {
    const { workspace, changes } = setup();
    await expectCommandError(workspace.execute('project.add', { rootPath: '/missing' }), 'invalid_params');
    expect(changes).toEqual([]);
  });

  it('rejects a second project on the same directory', async () => {
    const { workspace } = setup();
    await workspace.execute('project.add', { rootPath: '/work/a' });
    await expectCommandError(workspace.execute('project.add', { rootPath: '/work/a/' }), 'conflict');
  });

  it('reports unknown projects and groups as not found', async () => {
    const { workspace } = setup();
    await expectCommandError(
      workspace.execute('project.rename', { projectId: ProjectId.parse('nope'), name: 'x' }),
      'not_found',
    );
    await expectCommandError(workspace.execute('group.delete', { groupId: GroupId.parse('nope') }), 'not_found');
    await expectCommandError(
      workspace.execute('project.add', { rootPath: '/work/a', groupId: GroupId.parse('nope') }),
      'not_found',
    );
  });

  it('moves a project to the end of a group by default and checks explicit indexes', async () => {
    const { workspace } = setup();
    const { groupId } = await workspace.execute('group.create', { name: 'work' });
    const { projectId: a } = await workspace.execute('project.add', { rootPath: '/work/a', groupId });
    const { projectId: b } = await workspace.execute('project.add', { rootPath: '/work/b' });
    await workspace.execute('project.move', { projectId: b, groupId });
    expect(workspace.state.groups[0]?.projectIds).toEqual([a, b]);
    await workspace.execute('project.move', { projectId: b, groupId, index: 0 });
    expect(workspace.state.groups[0]?.projectIds).toEqual([b, a]);
    await expectCommandError(workspace.execute('project.move', { projectId: b, groupId, index: 2 }), 'invalid_params');
  });

  it('checks group indexes', async () => {
    const { workspace } = setup();
    const { groupId: first } = await workspace.execute('group.create', { name: 'one' });
    await workspace.execute('group.create', { name: 'two', index: 0 });
    expect(workspace.state.groups.map((group) => group.name)).toEqual(['two', 'one']);
    await expectCommandError(workspace.execute('group.create', { name: 'x', index: 3 }), 'invalid_params');
    await expectCommandError(workspace.execute('group.move', { groupId: first, index: 2 }), 'invalid_params');
    await workspace.execute('group.move', { groupId: first, index: 0 });
    expect(workspace.state.groups.map((group) => group.name)).toEqual(['one', 'two']);
  });

  it('creates subgroups one level deep and counts their indexes among their siblings', async () => {
    const { workspace } = setup();
    const { groupId: pro } = await workspace.execute('group.create', { name: 'pro' });
    await workspace.execute('group.create', { name: 'perso' });
    const { groupId: acme } = await workspace.execute('group.create', { name: 'acme', parentId: pro });
    await workspace.execute('group.create', { name: 'globex', parentId: pro, index: 0 });
    const names = (parentId: GroupId | null): string[] =>
      workspace.state.groups.filter((group) => group.parentId === parentId).map((group) => group.name);
    expect(names(null)).toEqual(['pro', 'perso']);
    expect(names(pro)).toEqual(['globex', 'acme']);
    await expectCommandError(workspace.execute('group.create', { name: 'deep', parentId: acme }), 'invalid_params');
    await expectCommandError(
      workspace.execute('group.create', { name: 'x', parentId: GroupId.parse('nope') }),
      'not_found',
    );
    await expectCommandError(
      workspace.execute('group.create', { name: 'x', parentId: pro, index: 3 }),
      'invalid_params',
    );
    await expectCommandError(workspace.execute('group.move', { groupId: acme, index: 2 }), 'invalid_params');
    await workspace.execute('group.move', { groupId: acme, index: 0 });
    expect(names(pro)).toEqual(['acme', 'globex']);
    await workspace.execute('group.move', { groupId: pro, index: 1 });
    expect(names(null)).toEqual(['perso', 'pro']);
  });

  it('runs commands one at a time, in call order', async () => {
    const workspace = new Workspace(emptyWorkspace(), {
      newId: fakeDependencies([]).newId,
      isDirectory: (directoryPath) =>
        new Promise((resolve) => setTimeout(() => resolve(true), directoryPath === '/slow' ? 30 : 0)),
    });
    const slow = workspace.execute('project.add', { rootPath: '/slow' });
    const fast = workspace.execute('project.add', { rootPath: '/slow' });
    await slow;
    await expectCommandError(fast, 'conflict');
    expect(workspace.state.projects).toHaveLength(1);
  });

  it('keeps working after a failed command', async () => {
    const { workspace } = setup();
    await expectCommandError(workspace.execute('group.delete', { groupId: GroupId.parse('nope') }), 'not_found');
    await workspace.execute('group.create', { name: 'ok' });
    expect(workspace.state.groups).toHaveLength(1);
  });

  it('reports each command once, with its final state, after its events', async () => {
    const { workspace, changes } = setup();
    const commits: { revision: number; eventsSeen: number }[] = [];
    workspace.subscribeCommits((state) => commits.push({ revision: state.revision, eventsSeen: changes.length }));
    await workspace.execute('project.add', { rootPath: '/work/a' });
    await workspace.execute('group.create', { name: 'g' });
    await expectCommandError(workspace.execute('group.delete', { groupId: GroupId.parse('nope') }), 'not_found');
    expect(changes.length).toBeGreaterThan(2);
    expect(commits).toEqual([
      { revision: changes.length - 1, eventsSeen: changes.length - 1 },
      { revision: changes.length, eventsSeen: changes.length },
    ]);
  });
});
