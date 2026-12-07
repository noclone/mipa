<script setup lang="ts">
import { computed } from 'vue';
import { useCore } from '../../core/connection';
import { chordLabel } from '../../keyboard/chords';
import { commandTarget, paletteCommands, useCommands } from '../../keyboard/commands';
import { useKeybindings } from '../../keyboard/keybindings';
import type { PickerItem } from '../../ui/picker';
import { useUi } from '../../ui/ui-state';
import FuzzyPicker from './FuzzyPicker.vue';

const core = useCore();
const ui = useUi();
const commands = useCommands();
const keybindings = useKeybindings();

const target = computed(() => commandTarget(core.workspace.value));

const items = computed((): PickerItem[] =>
  paletteCommands(commands, target.value).map((command) => ({
      id: command.commandId,
      label: command.title,
      hints: keybindings.keymap.value.chordsOf(command.commandId).map(chordLabel),
    })),
);

const choose = (commandId: string): void => {
  const command = commands.find((candidate) => candidate.commandId === commandId);
  const current = target.value;
  ui.close();
  if (command?.available(current)) {
    void Promise.resolve(command.run(current)).catch(() => undefined);
  }
};
</script>

<template>
  <FuzzyPicker
    label="Command palette"
    placeholder="Type a command"
    empty="No matching command"
    :items="items"
    @choose="choose"
    @dismiss="ui.close()"
  />
</template>
