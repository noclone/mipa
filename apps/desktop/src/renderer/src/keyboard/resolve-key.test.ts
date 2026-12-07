import { describe, expect, it } from 'vitest';
import { buildKeymap } from './keymap';
import { type KeySituation, resolveKey } from './resolve-key';

const keymap = buildKeymap(
  [
    { commandId: 'pane.focus.left', scope: 'global', defaults: ['Alt+ArrowLeft'] },
    { commandId: 'palette', scope: 'global', defaults: ['Alt+p'] },
    { commandId: 'tab.new', scope: 'global', defaults: ['Alt+a'] },
    { commandId: 'pane.openTerminal', scope: 'launcher', defaults: ['t'] },
    { commandId: 'terminal.copy', scope: 'terminal', defaults: ['Ctrl+Shift+c'] },
  ],
  {},
);

const situation = (overrides: Partial<KeySituation> = {}): KeySituation => ({
  mode: null,
  overlay: null,
  focusedContent: null,
  keymap,
  togglesOverlay: (commandId) => (commandId === 'palette' ? 'palette' : undefined),
  ...overrides,
});

describe('key resolution', () => {
  it('runs a global binding and lets every other key through', () => {
    expect(resolveKey('Alt+a', situation())).toEqual({
      consume: true,
      effects: [{ kind: 'run', commandId: 'tab.new' }],
    });
    expect(resolveKey('Alt+b', situation())).toEqual({ consume: false, effects: [] });
    expect(resolveKey('t', situation())).toEqual({ consume: false, effects: [] });
  });

  it('uses content bindings only when that content has the focus', () => {
    expect(resolveKey('t', situation({ focusedContent: 'launcher' }))).toEqual({
      consume: true,
      effects: [{ kind: 'run', commandId: 'pane.openTerminal' }],
    });
    expect(resolveKey('t', situation({ focusedContent: 'terminal' }))).toEqual({ consume: false, effects: [] });
    expect(resolveKey('Ctrl+Shift+c', situation({ focusedContent: 'terminal' }))).toEqual({
      consume: true,
      effects: [{ kind: 'run', commandId: 'terminal.copy' }],
    });
    expect(resolveKey('Ctrl+Shift+c', situation({ focusedContent: 'launcher' }))).toEqual({
      consume: false,
      effects: [],
    });
  });

  it('resizes with plain arrows in resize mode and leaves it with Escape or Enter', () => {
    const resizing = situation({ mode: 'resize' });
    expect(resolveKey('ArrowUp', resizing)).toEqual({ consume: true, effects: [{ kind: 'resize', direction: 'up' }] });
    expect(resolveKey('Escape', resizing)).toEqual({ consume: true, effects: [{ kind: 'leaveMode' }] });
    expect(resolveKey('Enter', resizing)).toEqual({ consume: true, effects: [{ kind: 'leaveMode' }] });
  });

  it('leaves resize mode on any other key, which then resolves normally', () => {
    const resizing = situation({ mode: 'resize' });
    expect(resolveKey('Alt+ArrowLeft', resizing)).toEqual({
      consume: true,
      effects: [{ kind: 'leaveMode' }, { kind: 'run', commandId: 'pane.focus.left' }],
    });
    expect(resolveKey('x', resizing)).toEqual({ consume: false, effects: [{ kind: 'leaveMode' }] });
  });

  it('leaves the keys to an open overlay, except the binding that toggles it', () => {
    const open = situation({ overlay: 'palette', focusedContent: 'launcher' });
    expect(resolveKey('Alt+p', open)).toEqual({ consume: true, effects: [{ kind: 'closeOverlay' }] });
    expect(resolveKey('Alt+a', open)).toEqual({ consume: false, effects: [] });
    expect(resolveKey('t', open)).toEqual({ consume: false, effects: [] });
  });
});
