import { describe, expect, it } from 'vitest';
import {
  createExplorerPanel,
  EXPLORER_DEFAULT_WIDTH,
  EXPLORER_MAX_WIDTH,
  EXPLORER_MIN_WIDTH,
  type PanelStorage,
} from './explorer-panel';

const memory = (initial: string | null): PanelStorage & { value: string | null } => {
  const storage = {
    value: initial,
    read: () => storage.value,
    write: (next: string) => {
      storage.value = next;
    },
  };
  return storage;
};

describe('createExplorerPanel', () => {
  it('starts shown at the default width, and ignores a saved value it cannot read', () => {
    for (const saved of [null, 'not json', '42', '{"visible":"yes","width":"wide"}']) {
      const panel = createExplorerPanel(memory(saved));
      expect([panel.visible.value, panel.width.value]).toEqual([true, EXPLORER_DEFAULT_WIDTH]);
    }
  });

  it('shows from the mouse without asking for the focus', () => {
    const panel = createExplorerPanel(memory('{"visible":false,"width":300}'));
    panel.setVisible(true);
    expect([panel.visible.value, panel.pendingFocus.value]).toEqual([true, null]);
  });

  it('shows itself and asks for the search field to find files', () => {
    const panel = createExplorerPanel(memory('{"visible":false,"width":300}'));
    panel.find();
    expect([panel.visible.value, panel.pendingFocus.value]).toEqual([true, 'filter']);
    panel.focusHandled();
    expect(panel.pendingFocus.value).toBeNull();
  });

  it('restores and saves the visibility and a width kept within bounds', () => {
    const storage = memory('{"visible":false,"width":10000}');
    const panel = createExplorerPanel(storage);
    expect([panel.visible.value, panel.width.value]).toEqual([false, EXPLORER_MAX_WIDTH]);
    panel.setWidth(12.4);
    panel.setVisible(true);
    expect(JSON.parse(storage.value ?? '')).toEqual({
      visible: true,
      width: EXPLORER_MIN_WIDTH,
      view: 'explorer',
      changesAsTree: false,
    });
  });

  it('shows and focuses from the keyboard, then hides once it has the focus', () => {
    const panel = createExplorerPanel(memory('{"visible":false,"width":300}'));
    expect(panel.toggleFromKeyboard('explorer', false)).toBe('shown');
    expect([panel.visible.value, panel.pendingFocus.value]).toEqual([true, 'tree']);
    panel.focusHandled();
    expect(panel.toggleFromKeyboard('explorer', false)).toBe('focused');
    expect([panel.visible.value, panel.pendingFocus.value]).toEqual([true, 'tree']);
    expect(panel.toggleFromKeyboard('explorer', true)).toBe('hidden');
    expect([panel.visible.value, panel.pendingFocus.value]).toEqual([false, null]);
  });

  it('switches to source control from the keyboard and focuses its message, remembering the view', () => {
    const storage = memory('{"visible":true,"width":300}');
    const panel = createExplorerPanel(storage);
    expect(panel.view.value).toBe('explorer');
    expect(panel.toggleFromKeyboard('sourceControl', false)).toBe('shown');
    expect([panel.view.value, panel.pendingFocus.value]).toEqual(['sourceControl', 'message']);
    expect(createExplorerPanel(storage).view.value).toBe('sourceControl');
    expect(panel.toggleFromKeyboard('explorer', true)).toBe('shown');
    expect([panel.visible.value, panel.view.value]).toEqual([true, 'explorer']);
    panel.find();
    panel.setView('sourceControl');
    expect([panel.visible.value, panel.view.value]).toEqual([true, 'sourceControl']);
    panel.setChangesAsTree(true);
    expect(createExplorerPanel(storage).changesAsTree.value).toBe(true);
  });
});
