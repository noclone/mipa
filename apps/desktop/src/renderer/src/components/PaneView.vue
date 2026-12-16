<script setup lang="ts">
import type { PaneNode } from '@mipa/protocol';
import { computed, nextTick, onMounted, useTemplateRef, watch } from 'vue';
import { useCore } from '../core/connection';
import { chordLabel } from '../keyboard/chords';
import { useKeybindings } from '../keyboard/keybindings';
import { useContextMenus } from '../ui/context-menus';
import { PANE_ID_ATTRIBUTE, usePaneDrag } from '../ui/pane-drag';
import { useUi } from '../ui/ui-state';
import ConversationView from './conversation/ConversationView.vue';
import DiffView from './diff/DiffView.vue';
import ExplorerPane from './explorer/ExplorerPane.vue';
import GitGraph from './git/GitGraph.vue';
import MergeView from './merge/MergeView.vue';
import TerminalView from './TerminalView.vue';

const props = defineProps<{ pane: PaneNode; active: boolean }>();
const core = useCore();
const ui = useUi();
const keybindings = useKeybindings();
const menus = useContextMenus();
const drag = usePaneDrag();
const dragging = computed(() => drag.state.value?.paneId === props.pane.id);
const launcherKey = (commandId: string): string | null => {
  const chord = keybindings.keymap.value.chordsOf(commandId)[0];
  return chord === undefined ? null : chordLabel(chord).toLowerCase();
};
const terminalKey = computed(() => launcherKey('pane.openTerminal'));
const conversationKey = computed(() => launcherKey('pane.openConversation'));
const launcher = useTemplateRef<HTMLDivElement>('launcher');

const focus = (): void => {
  if (!props.active) {
    void core.request('pane.focus', { paneId: props.pane.id }).catch(() => undefined);
  }
};

const openTerminal = (): void => {
  void core.request('pane.openTerminal', { paneId: props.pane.id }).catch(() => undefined);
};

const openConversation = (): void => {
  void core.request('pane.openConversation', { paneId: props.pane.id, conversationId: null }).catch(() => undefined);
};

const focusLauncher = (): void => {
  if (props.active && ui.overlay.value === null && launcher.value !== null && !launcher.value.contains(document.activeElement)) {
    launcher.value.focus();
  }
};

onMounted(focusLauncher);
watch(ui.focusRequest, () => void nextTick(focusLauncher));
watch(
  () => [props.active, props.pane.content.kind],
  () => void nextTick(focusLauncher),
);
</script>

<template>
  <section
    class="pane"
    :class="[pane.content.kind, { active, dragging }]"
    v-bind="{ [PANE_ID_ATTRIBUTE]: pane.id }"
    aria-label="Pane"
    tabindex="-1"
    @focusin="focus"
    @contextmenu="menus.openForPane($event, pane)"
  >
    <button
      type="button"
      class="grip"
      title="Drag to move the pane"
      aria-label="Move the pane"
      tabindex="-1"
      @pointerdown="drag.start($event, pane.id)"
    >
      ⠿
    </button>
    <div
      v-if="pane.content.kind === 'launcher'"
      ref="launcher"
      class="launcher"
      role="toolbar"
      aria-label="Open in this pane"
      tabindex="-1"
    >
      <button type="button" class="choice" @click="openTerminal">
        <kbd v-if="terminalKey !== null">{{ terminalKey }}</kbd> Terminal
      </button>
      <button type="button" class="choice" @click="openConversation">
        <kbd v-if="conversationKey !== null">{{ conversationKey }}</kbd> Agent
      </button>
    </div>
    <TerminalView v-else-if="pane.content.kind === 'terminal'" :terminal-id="pane.content.terminalId" :active="active" />
    <ConversationView
      v-else-if="pane.content.kind === 'conversation'"
      :key="pane.content.conversationId"
      :pane="pane"
      :conversation-id="pane.content.conversationId"
      :active="active"
    />
    <DiffView v-else-if="pane.content.kind === 'diff'" :pane-id="pane.id" :target="pane.content.target" :active="active" />
    <GitGraph v-else-if="pane.content.kind === 'graph'" :pane-id="pane.id" :active="active" />
    <MergeView
      v-else-if="pane.content.kind === 'merge'"
      :pane-id="pane.id"
      :path="pane.content.path"
      :active="active"
    />
    <ExplorerPane v-else-if="pane.content.kind === 'explorer'" :pane-id="pane.id" :active="active" />
  </section>
</template>

<style scoped>
.pane {
  --pane-grip-offset: 6px;
  --pane-grip-size: 22px;
  --pane-overlay-right: calc(var(--pane-grip-offset) * 2 + var(--pane-grip-size));
  position: relative;
  box-sizing: border-box;
  height: 100%;
  background: var(--bg-pane);
  overflow: hidden;
}

.pane::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 5;
  border: 1px solid transparent;
  pointer-events: none;
}

.pane.terminal {
  background: var(--bg-terminal);
}

.pane:focus {
  outline: none;
}

.pane.active::after {
  border-color: var(--border-focus);
}

.pane.dragging {
  opacity: 0.5;
}

.grip {
  position: absolute;
  top: var(--pane-grip-offset);
  right: var(--pane-grip-offset);
  z-index: 10;
  width: var(--pane-grip-size);
  height: var(--pane-grip-size);
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--fg-muted);
  font-size: 13px;
  line-height: 20px;
  opacity: 0;
  cursor: grab;
  transition: opacity 0.1s;
}

.pane:hover .grip {
  opacity: 1;
}

.pane .grip:hover {
  background: var(--bg-selected);
  color: var(--fg);
}

.launcher {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--fg-muted);
}

.choice {
  display: flex;
  gap: 10px;
  align-items: center;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-soft);
  cursor: pointer;
}

.choice:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.launcher:focus {
  outline: none;
}

kbd {
  min-width: 1.2em;
  text-align: center;
}
</style>
