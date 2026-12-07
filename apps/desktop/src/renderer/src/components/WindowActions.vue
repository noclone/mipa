<script setup lang="ts">
import { computed } from 'vue';
import { useExplorerPanel } from '../explorer/explorer-panel';
import { chordLabel } from '../keyboard/chords';
import { useKeybindings } from '../keyboard/keybindings';
import AppIcon from './AppIcon.vue';
import WindowControls from './WindowControls.vue';

defineProps<{ explorerToggle: boolean }>();

const panel = useExplorerPanel();
const keybindings = useKeybindings();

const toggleTitle = computed(() => {
  const chord = keybindings.keymap.value.chordsOf('explorer.toggle')[0];
  const action = panel.visible.value ? 'Hide the file explorer' : 'Show the file explorer';
  return chord === undefined ? action : `${action} (${chordLabel(chord)})`;
});
</script>

<template>
  <div class="window-actions">
    <button
      v-if="explorerToggle"
      type="button"
      class="icon-button explorer-toggle"
      :class="{ on: panel.visible.value }"
      :title="toggleTitle"
      :aria-label="toggleTitle"
      :aria-pressed="panel.visible.value"
      @click="panel.setVisible(!panel.visible.value)"
    >
      <AppIcon name="panelRight" :size="15" />
    </button>
    <WindowControls />
  </div>
</template>

<style scoped>
.window-actions {
  display: flex;
  flex: none;
  align-items: stretch;
}

.explorer-toggle {
  align-self: center;
  margin: 0 4px;
  -webkit-app-region: no-drag;
}

.explorer-toggle.on {
  color: var(--fg);
}
</style>
