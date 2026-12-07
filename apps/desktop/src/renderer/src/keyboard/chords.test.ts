import { describe, expect, it } from 'vitest';
import { chordFromKey, chordLabel, isGlobalChord, type KeyInput, parseChord } from './chords';

const key = (overrides: Partial<KeyInput> & Pick<KeyInput, 'key' | 'code'>): KeyInput => ({
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  altGraph: false,
  ...overrides,
});

describe('chords from AZERTY key events', () => {
  it('binds digits to the physical key, with or without Shift', () => {
    expect(chordFromKey(key({ key: '&', code: 'Digit1', altKey: true }))).toBe('Alt+1');
    expect(chordFromKey(key({ key: '1', code: 'Digit1', altKey: true, shiftKey: true }))).toBe('Alt+Shift+1');
    expect(chordFromKey(key({ key: 'à', code: 'Digit0', altKey: true }))).toBe('Alt+0');
  });

  it('binds letters to the produced character and keeps Shift', () => {
    expect(chordFromKey(key({ key: 'a', code: 'KeyQ', altKey: true }))).toBe('Alt+a');
    expect(chordFromKey(key({ key: 'A', code: 'KeyQ', altKey: true, shiftKey: true }))).toBe('Alt+Shift+a');
  });

  it('binds punctuation to the produced character, Shift being part of it', () => {
    expect(chordFromKey(key({ key: ',', code: 'KeyM', altKey: true }))).toBe('Alt+,');
    expect(chordFromKey(key({ key: '?', code: 'KeyM', altKey: true, shiftKey: true }))).toBe('Alt+?');
  });

  it('keeps Shift on named keys and orders modifiers', () => {
    expect(chordFromKey(key({ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true, shiftKey: true }))).toBe(
      'Alt+Shift+ArrowLeft',
    );
    expect(chordFromKey(key({ key: 'Enter', code: 'Enter', altKey: true, ctrlKey: true }))).toBe('Ctrl+Alt+Enter');
    expect(chordFromKey(key({ key: ' ', code: 'Space', ctrlKey: true }))).toBe('Ctrl+Space');
  });

  it('never makes a chord from AltGr, a lone modifier or a dead key', () => {
    expect(chordFromKey(key({ key: '@', code: 'Digit0', altGraph: true }))).toBeNull();
    expect(chordFromKey(key({ key: 'Alt', code: 'AltLeft', altKey: true }))).toBeNull();
    expect(chordFromKey(key({ key: 'Dead', code: 'BracketLeft' }))).toBeNull();
    expect(chordFromKey(key({ key: 'MediaPlayPause', code: 'MediaPlayPause' }))).toBeNull();
  });
});

describe('chord text', () => {
  it('parses user text into the canonical form', () => {
    expect(parseChord('alt+shift+H')).toBe('Alt+Shift+h');
    expect(parseChord(' Shift+Alt+arrowleft ')).toBe('Alt+Shift+ArrowLeft');
    expect(parseChord('Alt+Shift+,')).toBe('Alt+,');
    expect(parseChord('Alt++')).toBe('Alt++');
    expect(parseChord('Super+Enter')).toBe('Meta+Enter');
    expect(parseChord('F5')).toBe('F5');
  });

  it('rejects text that is not a chord', () => {
    expect(parseChord('')).toBeNull();
    expect(parseChord('Alt+')).toBeNull();
    expect(parseChord('Hyper+a')).toBeNull();
    expect(parseChord('Alt+Alt+a')).toBeNull();
    expect(parseChord('Alt+Banana')).toBeNull();
  });

  it('round-trips every chord made from a key event', () => {
    for (const chord of ['Alt+1', 'Alt+Shift+1', 'Alt+a', 'Alt+,', 'Alt++', 'Ctrl+Alt+Enter', 'Alt+Shift+ArrowUp']) {
      expect(parseChord(chord)).toBe(chord);
    }
  });

  it('needs Ctrl, Alt or Meta, or a function key, to be global', () => {
    expect(isGlobalChord('Alt+a')).toBe(true);
    expect(isGlobalChord('Ctrl+Shift+p')).toBe(true);
    expect(isGlobalChord('F2')).toBe(true);
    expect(isGlobalChord('t')).toBe(false);
    expect(isGlobalChord('Shift+Enter')).toBe(false);
    expect(isGlobalChord('Shift++')).toBe(false);
  });

  it('labels chords for display', () => {
    expect(chordLabel('Alt+Shift+ArrowLeft')).toBe('Alt+Shift+←');
    expect(chordLabel('Alt+a')).toBe('Alt+A');
    expect(chordLabel('Alt++')).toBe('Alt++');
    expect(chordLabel('Escape')).toBe('Esc');
  });
});
