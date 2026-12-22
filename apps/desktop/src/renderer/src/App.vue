<script setup lang="ts">
import { computed, onBeforeUnmount, provide, watch } from 'vue';
import AppIcon from './components/AppIcon.vue';
import OverlayHost from './components/overlays/OverlayHost.vue';
import ToastStack from './components/overlays/ToastStack.vue';
import PaneDropIndicator from './components/PaneDropIndicator.vue';
import ProjectSidebar from './components/ProjectSidebar.vue';
import RightPanel from './components/RightPanel.vue';
import StatusBar from './components/StatusBar.vue';
import TabBar from './components/TabBar.vue';
import TabView from './components/TabView.vue';
import TitleBar from './components/TitleBar.vue';
import WindowActions from './components/WindowActions.vue';
import { ConversationHostsKey, createConversationHosts } from './conversation/hosts';
import { installAgentNotifications } from './conversation/notifications';
import { addProjectFromPicker } from './core/add-project';
import { CoreConnectionKey, createCoreConnection } from './core/connection';
import { activeProject, activeTab } from './core/selectors';
import { createTerminalHosts, TerminalHostsKey } from './core/terminal-hosts';
import { createExplorerPanel, ExplorerPanelKey, localPanelStorage } from './explorer/explorer-panel';
import { createFileActions, FileActionsKey } from './explorer/file-actions';
import { createFileExplorer, FileExplorerKey } from './explorer/file-explorer';
import { createFilesTabOpener } from './explorer/files-tab';
import { createNvimOpener } from './explorer/nvim';
import { createGitStore, GitStoreKey } from './git/git-store';
import { createGraphStore, GraphStoreKey } from './git/graph-store';
import { CommandsKey, createCommands } from './keyboard/commands';
import { installKeyboard } from './keyboard/dispatcher';
import { createKeybindings, KeybindingsKey } from './keyboard/keybindings';
import { CollapsedSectionsKey, createCollapsedSections, localCollapsedStorage } from './ui/collapsed-sections';
import { installExpandOnActivation, installExpandOnCreation, installExpandOnWaiting } from './ui/expand-on-waiting';
import { createPaneDrag, PaneDragKey } from './ui/pane-drag';
import { createPointerDrags, PointerDragsKey } from './ui/pointer-drag';
import { createTabLabels, TabLabelsKey } from './ui/tab-labels';
import { createToasts, ToastsKey } from './ui/toasts';
import { createUiState, UiStateKey } from './ui/ui-state';
import { createWindowFocus, WindowFocusKey } from './ui/window-focus';
import { createWorktreeActions, WorktreeActionsKey } from './worktrees/worktree-actions';
import { forgottenToast } from './worktrees/worktree-texts';

const core = createCoreConnection(window.mipa.core);
const ui = createUiState();
const terminals = createTerminalHosts(core, (url) => window.mipa.openExternal(url));
const conversations = createConversationHosts(core);
const windowFocus = createWindowFocus();
onBeforeUnmount(windowFocus.dispose);
const pointerDrags = createPointerDrags();
onBeforeUnmount(pointerDrags.dispose);
const paneDrag = createPaneDrag(core, pointerDrags);
const git = createGitStore(core);
onBeforeUnmount(git.dispose);
const toasts = createToasts();
onBeforeUnmount(toasts.dispose);
const graphs = createGraphStore(core, toasts);
onBeforeUnmount(graphs.dispose);
const tabLabels = createTabLabels(core, git, () => window.mipa.homeDirectory());
const explorerPanel = createExplorerPanel(localPanelStorage);
const collapsedSections = createCollapsedSections(localCollapsedStorage);
const fileExplorer = createFileExplorer(core);
onBeforeUnmount(fileExplorer.dispose);
const fileActions = createFileActions(window.mipa.files, navigator.clipboard, {
  filesTab: createFilesTabOpener(core, fileExplorer),
  nvim: createNvimOpener(core),
});
const worktreeActions = createWorktreeActions({ core, ui, toasts });
onBeforeUnmount(
  core.onWorktreesForgotten((names) => toasts.show({ kind: 'warning', ...forgottenToast(names), durationMs: 10_000 })),
);
const commands = createCommands({
  core,
  ui,
  bridge: window.mipa,
  terminals,
  tabLabels,
  explorer: explorerPanel,
  conversations,
  worktrees: worktreeActions,
  toasts,
});
const keybindings = createKeybindings(window.mipa.keybindings, commands);
provide(CoreConnectionKey, core);
provide(TerminalHostsKey, terminals);
provide(ConversationHostsKey, conversations);
provide(WindowFocusKey, windowFocus);
provide(UiStateKey, ui);
provide(CommandsKey, commands);
provide(TabLabelsKey, tabLabels);
provide(KeybindingsKey, keybindings);
provide(PointerDragsKey, pointerDrags);
provide(PaneDragKey, paneDrag);
provide(ExplorerPanelKey, explorerPanel);
provide(CollapsedSectionsKey, collapsedSections);
provide(FileExplorerKey, fileExplorer);
provide(FileActionsKey, fileActions);
provide(GitStoreKey, git);
provide(ToastsKey, toasts);
provide(WorktreeActionsKey, worktreeActions);
provide(GraphStoreKey, graphs);
onBeforeUnmount(installKeyboard({ core, ui, commands, keybindings }));
onBeforeUnmount(installAgentNotifications(core, windowFocus, window.mipa.window));
onBeforeUnmount(installExpandOnWaiting(core, collapsedSections));
onBeforeUnmount(installExpandOnCreation(core, collapsedSections));
onBeforeUnmount(installExpandOnActivation(core, collapsedSections));

const workspace = computed(() => core.workspace.value);
const project = computed(() => (workspace.value === null ? null : activeProject(workspace.value)));
const tab = computed(() => (project.value === null ? null : activeTab(project.value)));

watch(
  () => project.value?.id ?? null,
  (projectId) => git.follow(projectId),
  { immediate: true },
);

const explorerShown = computed(() => project.value !== null && explorerPanel.visible.value);
</script>

<template>
  <div class="shell">
    <div class="body">
    <ProjectSidebar v-if="workspace !== null" :workspace="workspace" />
    <main class="main">
      <TitleBar>
        <TabBar v-if="project !== null" :project="project" />
        <template #actions>
          <WindowActions v-if="!explorerShown" :explorer-toggle="project !== null" />
        </template>
      </TitleBar>
      <div v-if="workspace === null" class="empty">Connecting to the mipa core…</div>
      <template v-else-if="project !== null">
        <TabView v-if="tab !== null" :key="tab.id" :tab="tab" />
      </template>
      <div v-else class="empty">
        <p>{{ workspace.projects.length === 0 ? 'No project yet.' : 'No project selected.' }}</p>
        <button type="button" class="button" @click="addProjectFromPicker(core)">Add project…</button>
      </div>
    </main>
    <RightPanel v-if="explorerShown && project !== null" :project="project">
      <template #top>
        <WindowActions explorer-toggle />
      </template>
    </RightPanel>
    </div>
    <StatusBar />
    <PaneDropIndicator />
    <OverlayHost />
    <ToastStack />
    <div v-if="ui.mode.value === 'resize'" class="mode" role="status">
      <strong>Resize</strong> arrows move the border of the active pane · <kbd>Esc</kbd> or <kbd>Enter</kbd> to finish
    </div>
    <div v-if="core.connectionError.value !== null" class="banner" role="status">
      <span>{{ core.connectionError.value }}</span>
    </div>
    <div v-else-if="core.requestError.value !== null" class="banner" role="alert">
      <span>{{ core.requestError.value }}</span>
      <button type="button" class="icon-button dismiss" title="Dismiss" aria-label="Dismiss" @click="core.dismissRequestError()">
        <AppIcon name="cross" :size="14" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
}

.body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}


.empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 10px;
  align-items: center;
  justify-content: center;
  color: var(--fg-muted);
}

.empty p {
  margin: 0;
}

.banner {
  position: absolute;
  right: 12px;
  bottom: 12px;
  left: 260px;
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
  box-sizing: border-box;
  padding: 4px 6px 4px 12px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius);
  background: #2a1214;
  color: #ffa1a6;
  box-shadow: var(--shadow-menu);
}

.dismiss {
  color: #ffa1a6;
}

.mode {
  position: absolute;
  bottom: 14px;
  left: 50%;
  z-index: 5;
  padding: 7px 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--bg-card);
  box-shadow: var(--shadow-menu);
  color: var(--fg-soft);
  transform: translateX(-50%);
  white-space: nowrap;
}

.mode strong {
  color: var(--fg);
  font-weight: 600;
}
</style>
