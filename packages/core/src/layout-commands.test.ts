import { activePaneId, emptyWorkspace, type LayoutNode, type PaneId, type Tab, type TabId } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { CommandError } from './errors';
import { Workspace, type WorkspaceChange } from './workspace';

const setup = async () => {
  let counter = 0;
  const workspace = new Workspace(emptyWorkspace(), {
    newId: () => `id-${++counter}`,
    isDirectory: async () => true,
  });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/a' });
  const changes: WorkspaceChange[] = [];
  workspace.subscribe((change) => changes.push(change));
  const project = () => {
    const found = workspace.state.projects.find((candidate) => candidate.id === projectId);
    if (found === undefined) {
      throw new Error('project vanished');
    }
    return found;
  };
  const tab = (tabId?: TabId): Tab => {
    const id = tabId ?? project().activeTabId;
    const found = project().tabs.find((candidate) => candidate.id === id);
    if (found === undefined) {
      throw new Error(`tab ${id} not found`);
    }
    return found;
  };
  const firstPane = activePaneId(tab());
  return { workspace, projectId, project, tab, firstPane, changes };
};

const shape = (node: LayoutNode): unknown =>
  node.kind === 'pane' ? node.id : { [node.direction]: node.children.map(shape) };

const expectCommandError = async (promise: Promise<unknown>, code: string): Promise<void> => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(CommandError);
  expect((error as CommandError).code).toBe(code);
};

describe('tab commands', () => {
  it('gives a new project one tab with a launcher pane, and makes it active', async () => {
    const { workspace, project, tab, projectId } = await setup();
    expect(project().tabs).toHaveLength(1);
    expect(tab().root).toMatchObject({ kind: 'pane', content: { kind: 'launcher' } });
    expect(workspace.state.activeProjectId).toBe(projectId);
  });

  it('creates, renames, moves, activates and closes tabs', async () => {
    const { workspace, project, projectId } = await setup();
    const first = project().tabs[0]?.id as TabId;
    const { tabId: second } = await workspace.execute('tab.create', { projectId });
    expect(project().activeTabId).toBe(second);
    expect(project().tabs.map((t) => t.name)).toEqual([null, null]);

    await workspace.execute('tab.rename', { tabId: second, name: 'logs' });
    await workspace.execute('tab.move', { tabId: second, index: 0 });
    expect(project().tabs.map((t) => t.name)).toEqual(['logs', null]);
    await workspace.execute('tab.rename', { tabId: second, name: null });
    expect(project().tabs.map((t) => t.name)).toEqual([null, null]);

    await workspace.execute('tab.activate', { tabId: first });
    expect(project().activeTabId).toBe(first);

    await workspace.execute('tab.close', { tabId: first });
    expect(project().activeTabId).toBe(second);
    await expectCommandError(workspace.execute('tab.move', { tabId: second, index: 1 }), 'invalid_params');
  });

  it('replaces the last closed tab of a project with a launcher tab, in the same commit', async () => {
    const { workspace, project, tab, changes } = await setup();
    const closed = tab().id;
    await workspace.execute('tab.close', { tabId: closed });
    expect(project().tabs).toHaveLength(1);
    expect(project().activeTabId).toBe(tab().id);
    expect(tab().id).not.toBe(closed);
    expect(tab().root).toMatchObject({ kind: 'pane', content: { kind: 'launcher' } });
    expect(changes.map((change) => change.event.type)).toEqual(['tab.closed', 'tab.created', 'tab.activated']);
  });

  it('gives a launcher tab to a project loaded without tabs', async () => {
    const { workspace } = await setup();
    const withoutTabs = {
      ...workspace.state,
      projects: workspace.state.projects.map((project) => ({ ...project, tabs: [], activeTabId: null })),
    };
    const loaded = new Workspace(withoutTabs, { newId: () => 'new', isDirectory: async () => true });
    expect(loaded.state.projects[0]?.tabs.map((t) => t.id)).toEqual(['new']);
    expect(loaded.state.projects[0]?.activeTabId).toBe('new');
  });

  it('activates the project of a tab activated from elsewhere', async () => {
    const { workspace, projectId, project } = await setup();
    const { projectId: other } = await workspace.execute('project.add', { rootPath: '/work/b' });
    expect(workspace.state.activeProjectId).toBe(other);
    await workspace.execute('tab.activate', { tabId: project().activeTabId as TabId });
    expect(workspace.state.activeProjectId).toBe(projectId);
  });
});

describe('pane commands', () => {
  it('splits a pane and focuses the new one', async () => {
    const { workspace, tab, firstPane } = await setup();
    const { paneId: right } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    const { paneId: below } = await workspace.execute('pane.split', { paneId: right, direction: 'column' });
    expect(shape(tab().root)).toEqual({ row: [firstPane, { column: [right, below] }] });
    expect(tab().panesByRecency).toEqual([below, right, firstPane]);
  });

  it('closes a pane, then the tab with its last pane', async () => {
    const { workspace, tab, project, firstPane } = await setup();
    const { paneId: second } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    await workspace.execute('pane.close', { paneId: second });
    expect(shape(tab().root)).toBe(firstPane);
    expect(tab().panesByRecency).toEqual([firstPane]);
    const closedTab = tab().id;
    await workspace.execute('pane.close', { paneId: firstPane });
    expect(project().tabs).toHaveLength(1);
    expect(tab().id).not.toBe(closedTab);
    expect(tab().root).toMatchObject({ kind: 'pane', content: { kind: 'launcher' } });
  });

  it('moves the focus to a neighbour and reports the edge without changing anything', async () => {
    const { workspace, tab, firstPane, changes } = await setup();
    const { paneId: right } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    expect(await workspace.execute('pane.focusNeighbor', { paneId: right, direction: 'left' })).toEqual({
      paneId: firstPane,
    });
    expect(activePaneId(tab())).toBe(firstPane);
    changes.length = 0;
    expect(await workspace.execute('pane.focusNeighbor', { paneId: firstPane, direction: 'left' })).toEqual({
      paneId: null,
    });
    expect(changes).toEqual([]);
  });

  it('zooms a pane and unzooms it on a layout change', async () => {
    const { workspace, tab, firstPane } = await setup();
    const { paneId: right } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    await workspace.execute('pane.toggleZoom', { paneId: firstPane });
    expect(tab().zoomedPaneId).toBe(firstPane);
    expect(activePaneId(tab())).toBe(firstPane);
    await workspace.execute('pane.toggleZoom', { paneId: firstPane });
    expect(tab().zoomedPaneId).toBeNull();
    await workspace.execute('pane.toggleZoom', { paneId: right });
    await workspace.execute('pane.split', { paneId: right, direction: 'column' });
    expect(tab().zoomedPaneId).toBeNull();
  });

  it('keeps the zoom when the zoomed pane is focused again, drops it for another pane', async () => {
    const { workspace, tab, firstPane } = await setup();
    const { paneId: right } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    await workspace.execute('pane.toggleZoom', { paneId: right });
    await workspace.execute('pane.focus', { paneId: right });
    expect(tab().zoomedPaneId).toBe(right);
    await workspace.execute('pane.focus', { paneId: firstPane });
    expect(tab().zoomedPaneId).toBeNull();
  });

  it('swaps a pane with its neighbour and keeps the focus on it', async () => {
    const { workspace, tab, firstPane } = await setup();
    const { paneId: right } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    await workspace.execute('pane.swap', { paneId: right, direction: 'left' });
    expect(shape(tab().root)).toEqual({ row: [right, firstPane] });
    expect(activePaneId(tab())).toBe(right);
  });

  it('resizes a pane and does nothing when no border runs along the axis', async () => {
    const { workspace, tab, firstPane, changes } = await setup();
    await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    await workspace.execute('pane.resize', { paneId: firstPane, direction: 'right' });
    expect(tab().root).toMatchObject({ weights: [0.55, 0.45] });
    changes.length = 0;
    await workspace.execute('pane.resize', { paneId: firstPane, direction: 'up' });
    expect(changes).toEqual([]);
  });

  it('sets split weights from the mouse and validates them', async () => {
    const { workspace, tab, firstPane } = await setup();
    await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    const root = tab().root;
    if (root.kind !== 'split') {
      throw new Error('expected a split');
    }
    await workspace.execute('split.setWeights', { splitId: root.id, weights: [1, 3] });
    expect(tab().root).toMatchObject({ weights: [0.25, 0.75] });
    await expectCommandError(
      workspace.execute('split.setWeights', { splitId: root.id, weights: [1, 1, 1] }),
      'invalid_params',
    );
    await expectCommandError(
      workspace.execute('split.setWeights', { splitId: 'nope' as never, weights: [1, 1] }),
      'not_found',
    );
  });

  it('reports unknown panes as not found', async () => {
    const { workspace } = await setup();
    await expectCommandError(workspace.execute('pane.close', { paneId: 'nope' as PaneId }), 'not_found');
  });
});

describe('pane.move', () => {
  it('moves a pane next to another one of the same tab', async () => {
    const { workspace, tab, firstPane } = await setup();
    const { paneId: second } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    const { paneId: third } = await workspace.execute('pane.split', { paneId: second, direction: 'row' });
    await workspace.execute('pane.focus', { paneId: second });
    await workspace.execute('pane.move', { paneId: third, targetPaneId: firstPane, side: 'up' });
    expect(shape(tab().root)).toEqual({ row: [{ column: [third, firstPane] }, second] });
    expect(activePaneId(tab())).toBe(third);
  });

  it('swaps two panes on the center', async () => {
    const { workspace, tab, firstPane } = await setup();
    const { paneId: second } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'column' });
    await workspace.execute('pane.move', { paneId: second, targetPaneId: firstPane, side: 'center' });
    expect(shape(tab().root)).toEqual({ column: [second, firstPane] });
    expect(activePaneId(tab())).toBe(second);
  });

  it('moves a pane into another tab, closing the emptied source tab', async () => {
    const { workspace, project, tab, firstPane, projectId } = await setup();
    const { tabId: target, paneId: targetPane } = await workspace.execute('tab.create', { projectId });
    await workspace.execute('pane.move', { paneId: firstPane, targetPaneId: targetPane, side: 'left' });
    expect(project().tabs.map((t) => t.id)).toEqual([target]);
    expect(shape(tab(target).root)).toEqual({ row: [firstPane, targetPane] });
    expect(activePaneId(tab(target))).toBe(firstPane);
  });

  it('moves a pane next to one of another tab, but refuses to swap across tabs', async () => {
    const { workspace, project, tab, firstPane, projectId } = await setup();
    const sourceTab = tab().id;
    const { paneId: second } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    const { tabId: target, paneId: targetPane } = await workspace.execute('tab.create', { projectId });
    await workspace.execute('tab.activate', { tabId: sourceTab });
    await expectCommandError(
      workspace.execute('pane.move', { paneId: second, targetPaneId: targetPane, side: 'center' }),
      'invalid_params',
    );
    await workspace.execute('pane.move', { paneId: second, targetPaneId: targetPane, side: 'down' });
    expect(shape(tab(sourceTab).root)).toBe(firstPane);
    expect(shape(tab(target).root)).toEqual({ column: [targetPane, second] });
    expect(project().activeTabId).toBe(target);
  });

  it('ignores a drop on itself and refuses another project', async () => {
    const { workspace, firstPane, changes } = await setup();
    await workspace.execute('pane.move', { paneId: firstPane, targetPaneId: firstPane, side: 'left' });
    expect(changes).toHaveLength(0);
    const { projectId: other } = await workspace.execute('project.add', { rootPath: '/work/b' });
    const otherTab = workspace.state.projects.find((p) => p.id === other)?.tabs[0];
    await expectCommandError(
      workspace.execute('pane.move', {
        paneId: firstPane,
        targetPaneId: activePaneId(otherTab as Tab),
        side: 'center',
      }),
      'invalid_params',
    );
  });
});

describe('pane.sendToTab', () => {
  it('moves a pane to a new tab', async () => {
    const { workspace, project, tab, firstPane } = await setup();
    const sourceTab = tab().id;
    const { paneId: right } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'row' });
    const { tabId } = await workspace.execute('pane.sendToTab', { paneId: right, tabId: null });
    expect(project().activeTabId).toBe(tabId);
    expect(shape(tab(tabId).root)).toBe(right);
    expect(shape(tab(sourceTab).root)).toBe(firstPane);
  });

  it('splits the active pane of the target tab and closes an emptied source tab', async () => {
    const { workspace, project, tab, firstPane, projectId } = await setup();
    const sourceTab = tab().id;
    const { tabId: target, paneId: targetPane } = await workspace.execute('tab.create', { projectId });
    await workspace.execute('pane.sendToTab', { paneId: firstPane, tabId: target });
    expect(project().tabs.map((t) => t.id)).toEqual([target]);
    expect(project().activeTabId).toBe(target);
    expect(shape(tab(target).root)).toEqual({ row: [targetPane, firstPane] });
    expect(activePaneId(tab(target))).toBe(firstPane);
    expect(project().tabs.some((t) => t.id === sourceTab)).toBe(false);
  });

  it('keeps a pane inside its project and refuses its own tab', async () => {
    const { workspace, tab, firstPane } = await setup();
    const { projectId: other } = await workspace.execute('project.add', { rootPath: '/work/b' });
    const otherTab = workspace.state.projects.find((p) => p.id === other)?.activeTabId as TabId;
    await expectCommandError(
      workspace.execute('pane.sendToTab', { paneId: firstPane, tabId: otherTab }),
      'invalid_params',
    );
    await expectCommandError(
      workspace.execute('pane.sendToTab', { paneId: firstPane, tabId: tab().id }),
      'invalid_params',
    );
  });
});

describe('tab.join', () => {
  it('moves the whole layout of a tab next to a pane, keeping its arrangement and its active pane', async () => {
    const { workspace, project, tab, firstPane, projectId } = await setup();
    const sourceTab = tab().id;
    const { paneId: below } = await workspace.execute('pane.split', { paneId: firstPane, direction: 'column' });
    const { tabId: target, paneId: targetPane } = await workspace.execute('tab.create', { projectId });
    await workspace.execute('tab.activate', { tabId: sourceTab });
    await workspace.execute('tab.join', { tabId: sourceTab, targetPaneId: targetPane, side: 'right' });
    expect(project().tabs.map((t) => t.id)).toEqual([target]);
    expect(project().activeTabId).toBe(target);
    expect(shape(tab(target).root)).toEqual({ row: [targetPane, { column: [firstPane, below] }] });
    expect(activePaneId(tab(target))).toBe(below);
  });

  it('shows the joined tab when another one was active', async () => {
    const { workspace, project, tab, firstPane, projectId } = await setup();
    const target = tab().id;
    const { tabId: source, paneId: sourcePane } = await workspace.execute('tab.create', { projectId });
    const { tabId: other } = await workspace.execute('tab.create', { projectId });
    await workspace.execute('tab.join', { tabId: source, targetPaneId: firstPane, side: 'up' });
    expect(project().tabs.map((t) => t.id)).toEqual([target, other]);
    expect(project().activeTabId).toBe(target);
    expect(shape(tab(target).root)).toEqual({ column: [sourcePane, firstPane] });
  });

  it('refuses a pane of the tab itself and a pane of another project', async () => {
    const { workspace, tab, firstPane } = await setup();
    const { projectId: other } = await workspace.execute('project.add', { rootPath: '/work/b' });
    const otherTab = workspace.state.projects.find((p) => p.id === other)?.tabs[0] as Tab;
    for (const targetPaneId of [firstPane, activePaneId(otherTab)]) {
      await expectCommandError(
        workspace.execute('tab.join', { tabId: tab().id, targetPaneId, side: 'left' }),
        'invalid_params',
      );
    }
  });
});
