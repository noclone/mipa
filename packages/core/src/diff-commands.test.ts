import { type DiffTarget, emptyWorkspace, type Tab } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { Workspace } from './workspace';

const setup = async () => {
  let counter = 0;
  const workspace = new Workspace(emptyWorkspace(), {
    newId: () => `id-${++counter}`,
    isDirectory: async () => true,
  });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/a' });
  const tabs = (): Tab[] => workspace.state.projects.find((project) => project.id === projectId)?.tabs ?? [];
  const activeTabId = () => workspace.state.projects.find((project) => project.id === projectId)?.activeTabId;
  const shown = (tab: Tab | undefined): unknown =>
    tab?.root.kind === 'pane' && tab.root.content.kind === 'diff' ? tab.root.content.target : null;
  return { workspace, projectId, tabs, activeTabId, shown };
};

const file = (path: string, section: 'changes' | 'staged' = 'changes'): DiffTarget => ({
  kind: 'file',
  path,
  section,
});

describe('diff.open', () => {
  it('opens a diff in a preview tab and reuses that tab for the next diff', async () => {
    const { workspace, projectId, tabs, activeTabId, shown } = await setup();
    const first = await workspace.execute('diff.open', { projectId, target: file('a.ts') });
    expect(tabs()).toHaveLength(2);
    expect(tabs()[1]?.preview).toBe(true);
    expect(activeTabId()).toBe(first.tabId);

    const second = await workspace.execute('diff.open', { projectId, target: file('b.ts', 'staged') });
    expect(second.tabId).toBe(first.tabId);
    expect(tabs()).toHaveLength(2);
    expect(shown(tabs()[1])).toEqual(file('b.ts', 'staged'));
  });

  it('activates a tab that already shows the same diff instead of opening another one', async () => {
    const { workspace, projectId, tabs, activeTabId } = await setup();
    const opened = await workspace.execute('diff.open', { projectId, target: file('a.ts'), keep: true });
    expect(tabs()[1]?.preview).toBe(false);
    const first = tabs()[0];
    if (first === undefined) {
      throw new Error('the project has no first tab');
    }
    await workspace.execute('tab.activate', { tabId: first.id });
    const again = await workspace.execute('diff.open', { projectId, target: file('a.ts') });
    expect(again.tabId).toBe(opened.tabId);
    expect(activeTabId()).toBe(opened.tabId);
    expect(tabs()).toHaveLength(2);
  });

  it('keeps a preview tab once asked, so the next diff opens a new preview', async () => {
    const { workspace, projectId, tabs } = await setup();
    const { tabId } = await workspace.execute('diff.open', {
      projectId,
      target: { kind: 'section', section: 'staged' },
    });
    await workspace.execute('tab.keep', { tabId });
    expect(tabs()[1]?.preview).toBe(false);
    await workspace.execute('diff.open', { projectId, target: file('a.ts') });
    expect(tabs().map((tab) => tab.preview)).toEqual([false, false, true]);
  });

  it('stops being a preview once its layout or name changes', async () => {
    const { workspace, projectId, tabs } = await setup();
    const { tabId } = await workspace.execute('diff.open', { projectId, target: file('a.ts') });
    await workspace.execute('tab.rename', { tabId, name: 'Review' });
    expect(tabs()[1]?.preview).toBe(false);
    const other = await workspace.execute('diff.open', { projectId, target: file('b.ts') });
    const pane = tabs()[2]?.root;
    if (pane?.kind !== 'pane') {
      throw new Error('the diff tab does not hold a single pane');
    }
    await workspace.execute('pane.split', { paneId: pane.id, direction: 'row' });
    expect(tabs().find((tab) => tab.id === other.tabId)?.preview).toBe(false);
  });
});

describe('explorer.open', () => {
  it('opens the file explorer in a new tab, then activates that tab instead of opening another', async () => {
    const { workspace, projectId, tabs, activeTabId } = await setup();
    const opened = await workspace.execute('explorer.open', { projectId });
    expect(tabs()).toHaveLength(2);
    expect(tabs()[1]?.root).toMatchObject({ kind: 'pane', content: { kind: 'explorer' } });
    expect(tabs()[1]?.preview).toBe(false);
    expect(activeTabId()).toBe(opened.tabId);

    const first = tabs()[0];
    if (first === undefined) {
      throw new Error('the project has no first tab');
    }
    await workspace.execute('tab.activate', { tabId: first.id });
    const again = await workspace.execute('explorer.open', { projectId });
    expect(again.tabId).toBe(opened.tabId);
    expect(activeTabId()).toBe(opened.tabId);
    expect(tabs()).toHaveLength(2);
  });
});
