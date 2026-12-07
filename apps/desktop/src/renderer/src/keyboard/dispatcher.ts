import type { CoreConnection } from '../core/connection';
import type { UiState } from '../ui/ui-state';
import { chordFromKey } from './chords';
import { type Command, commandTarget } from './commands';
import type { Keybindings } from './keybindings';
import { contentScope } from './keymap';
import { resolveKey } from './resolve-key';

export interface KeyboardServices {
  readonly core: CoreConnection;
  readonly ui: UiState;
  readonly commands: readonly Command[];
  readonly keybindings: Keybindings;
}

const isInActivePane = (element: Element | null): boolean =>
  element === null ||
  element === document.body ||
  (element.closest('.pane.active') !== null && element.closest('[data-local-keys]') === null);

export const installKeyboard = ({ core, ui, commands, keybindings }: KeyboardServices): (() => void) => {
  const byId = new Map(commands.map((command) => [command.commandId, command]));

  const listener = (event: KeyboardEvent): void => {
    if (event.isComposing || ui.capturingKeys.value) {
      return;
    }
    const chord = chordFromKey({
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      altGraph: event.getModifierState('AltGraph'),
    });
    if (chord === null) {
      return;
    }
    const target = commandTarget(core.workspace.value);
    const resolution = resolveKey(chord, {
      mode: ui.mode.value,
      overlay: ui.overlay.value?.kind ?? null,
      focusedContent:
        target.pane !== null && isInActivePane(document.activeElement) ? contentScope(target.pane.content.kind) : null,
      keymap: keybindings.keymap.value,
      togglesOverlay: (commandId) => byId.get(commandId)?.toggles,
    });
    if (resolution.consume) {
      event.preventDefault();
      event.stopPropagation();
    }
    for (const effect of resolution.effects) {
      switch (effect.kind) {
        case 'leaveMode':
          ui.setMode(null);
          break;
        case 'closeOverlay':
          ui.close();
          break;
        case 'resize':
          if (target.pane !== null) {
            void core
              .request('pane.resize', { paneId: target.pane.id, direction: effect.direction })
              .catch(() => undefined);
          }
          break;
        case 'run': {
          const command = byId.get(effect.commandId);
          if (command?.available(target)) {
            void Promise.resolve(command.run(target)).catch(() => undefined);
          }
          break;
        }
      }
    }
  };

  window.addEventListener('keydown', listener, true);
  return () => window.removeEventListener('keydown', listener, true);
};
