import type { FocusDirection } from '@mipa/protocol';
import type { Mode, OverlayKind } from '../ui/ui-state';
import type { Chord } from './chords';
import type { ContentScope, Keymap } from './keymap';

export type KeyEffect =
  | { readonly kind: 'leaveMode' }
  | { readonly kind: 'resize'; readonly direction: FocusDirection }
  | { readonly kind: 'closeOverlay' }
  | { readonly kind: 'run'; readonly commandId: string };

export interface KeyResolution {
  readonly consume: boolean;
  readonly effects: readonly KeyEffect[];
}

export interface KeySituation {
  readonly mode: Mode | null;
  readonly overlay: OverlayKind | null;
  readonly focusedContent: ContentScope | null;
  readonly keymap: Keymap;
  togglesOverlay(commandId: string): OverlayKind | undefined;
}

const RESIZE_ARROWS: Readonly<Record<string, FocusDirection>> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

const PASS: KeyResolution = { consume: false, effects: [] };

export const resolveKey = (chord: Chord, situation: KeySituation): KeyResolution => {
  const effects: KeyEffect[] = [];
  if (situation.mode === 'resize') {
    const direction = RESIZE_ARROWS[chord];
    if (direction !== undefined) {
      return { consume: true, effects: [{ kind: 'resize', direction }] };
    }
    if (chord === 'Escape' || chord === 'Enter') {
      return { consume: true, effects: [{ kind: 'leaveMode' }] };
    }
    effects.push({ kind: 'leaveMode' });
  }
  const global = situation.keymap.lookup('global', chord);
  if (situation.overlay !== null) {
    if (global !== null && situation.togglesOverlay(global) === situation.overlay) {
      return { consume: true, effects: [...effects, { kind: 'closeOverlay' }] };
    }
    return effects.length === 0 ? PASS : { consume: false, effects };
  }
  if (global !== null) {
    return { consume: true, effects: [...effects, { kind: 'run', commandId: global }] };
  }
  const local = situation.focusedContent === null ? null : situation.keymap.lookup(situation.focusedContent, chord);
  if (local !== null) {
    return { consume: true, effects: [...effects, { kind: 'run', commandId: local }] };
  }
  return effects.length === 0 ? PASS : { consume: false, effects };
};
