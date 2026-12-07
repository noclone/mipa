import { describe, expect, it } from 'vitest';
import { type BindingSpec, buildKeymap, withBinding, withoutOverride } from './keymap';

const specs: BindingSpec[] = [
  { commandId: 'pane.close', scope: 'global', defaults: ['Alt+x'] },
  { commandId: 'palette', scope: 'global', defaults: ['Alt+p'] },
  { commandId: 'tab.close', scope: 'global', defaults: [] },
  { commandId: 'pane.openTerminal', scope: 'launcher', defaults: ['t'] },
  { commandId: 'conversation.interrupt', scope: 'agent', defaults: ['Escape'] },
];

describe('keymap', () => {
  it('uses the defaults when nothing is overridden', () => {
    const keymap = buildKeymap(specs, {});
    expect(keymap.lookup('global', 'Alt+x')).toBe('pane.close');
    expect(keymap.lookup('launcher', 't')).toBe('pane.openTerminal');
    expect(keymap.lookup('global', 't')).toBeNull();
    expect(keymap.chordsOf('tab.close')).toEqual([]);
    expect(keymap.isDefault('pane.close')).toBe(true);
    expect(keymap.problems).toEqual([]);
  });

  it('replaces the defaults of an overridden command, including with nothing', () => {
    const keymap = buildKeymap(specs, { 'pane.close': ['alt+q', 'Alt+w'], palette: [] });
    expect(keymap.lookup('global', 'Alt+x')).toBeNull();
    expect(keymap.lookup('global', 'Alt+q')).toBe('pane.close');
    expect(keymap.chordsOf('pane.close')).toEqual(['Alt+q', 'Alt+w']);
    expect(keymap.lookup('global', 'Alt+p')).toBeNull();
    expect(keymap.isDefault('pane.close')).toBe(false);
  });

  it('reports invalid, non-global and conflicting chords and keeps the first owner', () => {
    const keymap = buildKeymap(specs, { 'tab.close': ['Alt+x', 'q', 'Alt+Nope'] });
    expect(keymap.lookup('global', 'Alt+x')).toBe('pane.close');
    expect(keymap.chordsOf('tab.close')).toEqual([]);
    expect(keymap.problems.map((problem) => problem.message)).toEqual([
      'q needs Ctrl, Alt or Meta',
      '"Alt+Nope" is not a valid shortcut',
      'Alt+x is already used by pane.close',
    ]);
  });

  it('treats a global chord and the same chord in a content scope as conflicting', () => {
    const keymap = buildKeymap(specs, { palette: ['Alt+p', 'Ctrl+t'], 'pane.openTerminal': ['Ctrl+t'] });
    expect(keymap.conflictingCommand('launcher', 'Ctrl+t')).toBe('pane.openTerminal');
    expect(keymap.conflictingCommand('launcher', 'Alt+x')).toBe('pane.close');
    expect(keymap.conflictingCommand('global', 't')).toBe(null);
    expect(keymap.conflictingCommand('global', 'Ctrl+t')).toBe('palette');
    expect(keymap.problems).toEqual([
      { commandId: 'pane.openTerminal', message: 'Ctrl+t is hidden by palette, which works everywhere' },
    ]);
  });

  it('lets agent commands use Escape but no other bare key', () => {
    const keymap = buildKeymap(specs, {});
    expect(keymap.lookup('agent', 'Escape')).toBe('conversation.interrupt');
    expect(keymap.lookup('launcher', 'Escape')).toBeNull();
    const overridden = buildKeymap(specs, { 'conversation.interrupt': ['q', 'Ctrl+c'] });
    expect(overridden.chordsOf('conversation.interrupt')).toEqual(['Ctrl+c']);
    expect(overridden.problems.map((problem) => problem.message)).toEqual([
      'q needs Ctrl, Alt or Meta, or must be Escape',
    ]);
  });

  it('ignores overrides of commands it does not know', () => {
    expect(buildKeymap(specs, { 'gone.command': ['Alt+g'] }).lookup('global', 'Alt+g')).toBeNull();
  });

  it('stores only what differs from the defaults', () => {
    const changed = withBinding(specs, {}, 'pane.close', ['Alt+q']);
    expect(changed).toEqual({ 'pane.close': ['Alt+q'] });
    expect(withBinding(specs, changed, 'pane.close', ['Alt+x'])).toEqual({});
    expect(withBinding(specs, {}, 'palette', [])).toEqual({ palette: [] });
    expect(withoutOverride(changed, 'pane.close')).toEqual({});
  });
});
