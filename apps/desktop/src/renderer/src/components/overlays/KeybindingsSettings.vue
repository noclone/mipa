<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import { type Chord, chordFromKey, chordLabel } from '../../keyboard/chords';
import { type Command, scopeLabel, useCommands } from '../../keyboard/commands';
import { fuzzyFilter } from '../../keyboard/fuzzy';
import { useKeybindings } from '../../keyboard/keybindings';
import { chordRequirement, isChordAllowed, withBinding, withoutOverride } from '../../keyboard/keymap';
import { useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';
import OverlayFrame from './OverlayFrame.vue';

interface Capture {
  readonly commandId: string;
  readonly message: string | null;
  readonly conflict: { readonly chord: Chord; readonly owner: Command } | null;
}

const ui = useUi();
const commands = useCommands();
const keybindings = useKeybindings();
const query = ref('');
const capture = ref<Capture | null>(null);
const filter = useTemplateRef<HTMLInputElement>('filter');

const keymap = computed(() => keybindings.keymap.value);
const rows = computed(() => fuzzyFilter(commands, query.value, (command) => command.title).map(({ item }) => item));
const titleOf = (commandId: string): string =>
  commands.find((command) => command.commandId === commandId)?.title ?? commandId;
const problems = computed(() => [
  ...[keybindings.loadProblem.value, keybindings.saveError.value].filter((problem) => problem !== null),
  ...keymap.value.problems.map((problem) => `${titleOf(problem.commandId)}: ${problem.message}`),
]);
const hasOverrides = computed(() => Object.keys(keybindings.overrides.value).length > 0);

const setChords = (commandId: string, chords: readonly Chord[], base = keybindings.overrides.value) =>
  withBinding(commands, base, commandId, chords);

const startCapture = (command: Command): void => {
  capture.value = { commandId: command.commandId, message: null, conflict: null };
  ui.capturingKeys.value = true;
};

const stopCapture = (): void => {
  capture.value = null;
  ui.capturingKeys.value = false;
};

const assign = (command: Command, chord: Chord, owner: Command | null): void => {
  let overrides = keybindings.overrides.value;
  if (owner !== null) {
    overrides = setChords(
      owner.commandId,
      keymap.value.chordsOf(owner.commandId).filter((existing) => existing !== chord),
      overrides,
    );
  }
  overrides = setChords(command.commandId, [...keymap.value.chordsOf(command.commandId), chord], overrides);
  keybindings.update(overrides);
  stopCapture();
};

const removeChord = (command: Command, chord: Chord): void => {
  keybindings.update(
    setChords(
      command.commandId,
      keymap.value.chordsOf(command.commandId).filter((existing) => existing !== chord),
    ),
  );
};

const reset = (command: Command): void => {
  keybindings.update(withoutOverride(keybindings.overrides.value, command.commandId));
};

const resetAll = (): void => {
  keybindings.update({});
};

const onCaptureKey = (event: KeyboardEvent): void => {
  const current = capture.value;
  if (current === null || current.conflict !== null) {
    return;
  }
  const command = commands.find((candidate) => candidate.commandId === current.commandId);
  if (command === undefined) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
    stopCapture();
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
  if (!isChordAllowed(command.scope, chord)) {
    capture.value = { ...current, message: `${chordLabel(chord)} ${chordRequirement(command.scope)}.` };
    return;
  }
  const ownerId = keymap.value.conflictingCommand(command.scope, chord);
  if (ownerId === command.commandId) {
    stopCapture();
    return;
  }
  const owner = ownerId === null ? null : (commands.find((candidate) => candidate.commandId === ownerId) ?? null);
  if (owner === null) {
    assign(command, chord, null);
  } else {
    capture.value = { ...current, message: null, conflict: { chord, owner } };
  }
};

const confirmConflict = (): void => {
  const current = capture.value;
  const command = commands.find((candidate) => candidate.commandId === current?.commandId);
  if (current?.conflict && command !== undefined) {
    assign(command, current.conflict.chord, current.conflict.owner);
  }
};

const dismiss = (): void => {
  if (capture.value !== null) {
    stopCapture();
    return;
  }
  ui.close();
};

onMounted(() => {
  window.addEventListener('keydown', onCaptureKey, true);
  filter.value?.focus();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onCaptureKey, true);
  ui.capturingKeys.value = false;
});
</script>

<template>
  <OverlayFrame label="Keyboard shortcuts" wide @dismiss="dismiss">
    <header class="header">
      <h2 class="title">Keyboard shortcuts</h2>
      <input
        ref="filter"
        v-model="query"
        class="field filter"
        type="text"
        spellcheck="false"
        placeholder="Filter commands"
        aria-label="Filter commands"
      />
    </header>
    <ul v-if="problems.length > 0" class="problems">
      <li v-for="problem in problems" :key="problem">{{ problem }}</li>
    </ul>
    <ul class="rows">
      <li v-for="command in rows" :key="command.commandId" class="row">
        <div class="command">
          <span class="name">{{ command.title }}</span>
          <span v-if="command.scope !== 'global'" class="scope">{{ scopeLabel(command.scope) }}</span>
        </div>
        <div v-if="capture?.commandId === command.commandId" class="capture" role="status">
          <template v-if="capture.conflict">
            <span>
              <kbd>{{ chordLabel(capture.conflict.chord) }}</kbd> already runs “{{ capture.conflict.owner.title }}”.
            </span>
            <button type="button" class="link" @click="confirmConflict">Replace</button>
            <button type="button" class="link" @click="stopCapture">Cancel</button>
          </template>
          <template v-else>
            <span>{{ capture.message ?? 'Press the new shortcut…' }}</span>
            <span class="muted">Esc to cancel</span>
          </template>
        </div>
        <div v-else class="chords">
          <span v-for="chord in keymap.chordsOf(command.commandId)" :key="chord" class="chord">
            <kbd>{{ chordLabel(chord) }}</kbd>
            <button
              type="button"
              class="icon-button remove"
              :aria-label="`Remove ${chordLabel(chord)}`"
              @click="removeChord(command, chord)"
            >
              <AppIcon name="cross" :size="11" />
            </button>
          </span>
          <span v-if="keymap.chordsOf(command.commandId).length === 0" class="muted">No shortcut</span>
        </div>
        <div class="actions">
          <button
            v-if="capture?.commandId !== command.commandId"
            type="button"
            class="link"
            @click="startCapture(command)"
          >
            Add
          </button>
          <button v-if="!keymap.isDefault(command.commandId)" type="button" class="link" @click="reset(command)">
            Reset
          </button>
        </div>
      </li>
    </ul>
    <footer class="footer">
      <span class="muted">Esc to close</span>
      <button v-if="hasOverrides" type="button" class="link" @click="resetAll">Reset all to defaults</button>
    </footer>
  </OverlayFrame>
</template>

<style scoped>
.header {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}

.title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}

.filter {
  flex: 1;
}

.problems {
  margin: 0;
  padding: 8px 14px 8px 30px;
  border-bottom: 1px solid var(--danger-border);
  background: var(--danger-bg);
  color: #ffa1a6;
}

.rows {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 6px;
  overflow-y: auto;
  list-style: none;
}

.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) auto;
  gap: 12px;
  align-items: center;
  min-height: 34px;
  padding: 0 10px;
  border-radius: 8px;
}

.row:hover {
  background: rgb(255 255 255 / 4%);
}

.command {
  display: flex;
  gap: 8px;
  align-items: baseline;
  min-width: 0;
}

.name {
  overflow: hidden;
  color: var(--fg-soft);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope {
  padding: 0 6px;
  border-radius: 999px;
  background: rgb(255 255 255 / 7%);
  color: var(--fg-muted);
  font-size: 11px;
  white-space: nowrap;
}

.chords,
.capture {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.capture {
  color: var(--waiting-fg);
}

.chord {
  display: inline-flex;
  gap: 2px;
  align-items: center;
}

.remove {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  color: var(--fg-dim);
}

.remove:hover {
  color: var(--danger-fg);
}

.actions {
  display: flex;
  gap: 4px;
  justify-content: flex-end;
}

.link {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}

.link:hover {
  background: var(--bg-chip);
  color: var(--fg);
}

.link:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.muted {
  color: var(--fg-faint);
  font-size: 12px;
}

.footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 14px;
  border-top: 1px solid var(--border);
}
</style>
