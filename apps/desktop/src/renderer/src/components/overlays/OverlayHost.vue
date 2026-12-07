<script setup lang="ts">
import { useUi } from '../../ui/ui-state';
import ActionMenu from './ActionMenu.vue';
import BaseRefDialog from './BaseRefDialog.vue';
import BranchPicker from './BranchPicker.vue';
import ChoicePicker from './ChoicePicker.vue';
import CommandPalette from './CommandPalette.vue';
import ConfirmDialog from './ConfirmDialog.vue';
import ContextMenu from './ContextMenu.vue';
import CreateWorktreeDialog from './CreateWorktreeDialog.vue';
import DeleteWorktreeDialog from './DeleteWorktreeDialog.vue';
import GroupSettingsDialog from './GroupSettingsDialog.vue';
import ImageViewer from './ImageViewer.vue';
import KeybindingsSettings from './KeybindingsSettings.vue';
import ProjectPicker from './ProjectPicker.vue';
import ProjectSettingsDialog from './ProjectSettingsDialog.vue';
import PromptDialog from './PromptDialog.vue';
import ScopeMenu from './ScopeMenu.vue';
import SessionPicker from './SessionPicker.vue';
import SettingsView from './SettingsView.vue';
import WorktreeDetailsDialog from './WorktreeDetailsDialog.vue';

const ui = useUi();
</script>

<template>
  <template v-if="ui.overlay.value !== null">
    <CommandPalette v-if="ui.overlay.value.kind === 'palette'" :key="ui.overlaySerial.value" />
    <ProjectPicker v-else-if="ui.overlay.value.kind === 'projects'" :key="ui.overlaySerial.value" />
    <SessionPicker v-else-if="ui.overlay.value.kind === 'sessions'" :key="ui.overlaySerial.value" />
    <PromptDialog v-else-if="ui.overlay.value.kind === 'prompt'" :key="ui.overlaySerial.value" :prompt="ui.overlay.value.prompt" />
    <ChoicePicker v-else-if="ui.overlay.value.kind === 'choice'" :key="ui.overlaySerial.value" :choice="ui.overlay.value.choice" />
    <ConfirmDialog v-else-if="ui.overlay.value.kind === 'confirm'" :key="ui.overlaySerial.value" :confirmation="ui.overlay.value.confirmation" />
    <ContextMenu v-else-if="ui.overlay.value.kind === 'contextMenu'" :key="ui.overlaySerial.value" :menu="ui.overlay.value.menu" />
    <ActionMenu v-else-if="ui.overlay.value.kind === 'actionMenu'" :key="ui.overlaySerial.value" :menu="ui.overlay.value.menu" />
    <BranchPicker v-else-if="ui.overlay.value.kind === 'branchPicker'" :key="ui.overlaySerial.value" :anchor="ui.overlay.value.anchor" />
    <ScopeMenu v-else-if="ui.overlay.value.kind === 'scopeMenu'" :key="ui.overlaySerial.value" :menu="ui.overlay.value.menu" />
    <BaseRefDialog v-else-if="ui.overlay.value.kind === 'baseRef'" :key="ui.overlaySerial.value" :choice="ui.overlay.value.choice" />
    <KeybindingsSettings v-else-if="ui.overlay.value.kind === 'keybindings'" :key="ui.overlaySerial.value" />
    <SettingsView v-else-if="ui.overlay.value.kind === 'settings'" :key="ui.overlaySerial.value" />
    <ImageViewer v-else-if="ui.overlay.value.kind === 'image'" :key="ui.overlaySerial.value" :image="ui.overlay.value.image" />
    <CreateWorktreeDialog v-else-if="ui.overlay.value.kind === 'worktreeCreate'" :key="ui.overlaySerial.value" :parent-id="ui.overlay.value.parentId" :branch="ui.overlay.value.branch" />
    <DeleteWorktreeDialog v-else-if="ui.overlay.value.kind === 'worktreeDelete'" :key="ui.overlaySerial.value" :project-id="ui.overlay.value.projectId" />
    <WorktreeDetailsDialog v-else-if="ui.overlay.value.kind === 'worktreeDetails'" :key="ui.overlaySerial.value" :project-id="ui.overlay.value.projectId" />
    <ProjectSettingsDialog v-else-if="ui.overlay.value.kind === 'projectSettings'" :key="ui.overlaySerial.value" :project-id="ui.overlay.value.projectId" />
    <GroupSettingsDialog v-else-if="ui.overlay.value.kind === 'groupSettings'" :key="ui.overlaySerial.value" :group-id="ui.overlay.value.groupId" />
  </template>
</template>
