<script setup lang="ts">
import type {
  ConversationId,
  Group,
  GroupId,
  Project,
  ProjectId,
  WorkspaceState,
  WorktreeCreation,
} from '@mipa/protocol';
import { computed, shallowRef, useTemplateRef } from 'vue';
import { collapsedProjectBadge, projectBadge } from '../conversation/attention';
import { ongoingTree, waitingCount } from '../conversation/ongoing';
import { useCore } from '../core/connection';
import {
  type ProjectSection,
  projectCollapseKey,
  projectSections,
  UNGROUPED_SECTION_KEY,
} from '../core/selectors';
import { useGitStore } from '../git/git-store';
import { sidebarOperation } from '../git/operation-row';
import { chordLabel } from '../keyboard/chords';
import { commandTarget, useCommands } from '../keyboard/commands';
import { useKeybindings } from '../keyboard/keybindings';
import type { Box } from '../layout/drop-zone';
import { insertion, isSamePlace, type Slot } from '../layout/reorder';
import { projectAvatar } from '../ui/avatar';
import { useCollapsedSections } from '../ui/collapsed-sections';
import { useContextMenus } from '../ui/context-menus';
import { boxOf } from '../ui/pane-drag';
import { usePointerDrags } from '../ui/pointer-drag';
import { useWorktreeActions } from '../worktrees/worktree-actions';
import { worktreesOf } from '../worktrees/worktree-texts';
import AppIcon from './AppIcon.vue';
import AttentionBadge from './AttentionBadge.vue';
import DropMarker from './DropMarker.vue';
import OngoingList from './OngoingList.vue';
import WorktreeRows from './WorktreeRows.vue';

const props = defineProps<{ workspace: WorkspaceState }>();
const core = useCore();
const menus = useContextMenus();
const collapsed = useCollapsedSections();
const git = useGitStore();
const drags = usePointerDrags();
const commands = useCommands();
const keybindings = useKeybindings();
const sectionsElement = useTemplateRef<HTMLDivElement>('sectionsElement');

interface Marker {
  readonly box: Box;
  commit(): Promise<unknown>;
}

const draggedProject = shallowRef<ProjectId | null>(null);
const operationProject = computed((): { readonly id: ProjectId; readonly label: string } | null => {
  const current = git.current.value;
  const load = current?.load.value;
  const label = load?.kind === 'ready' ? sidebarOperation(load.status) : null;
  return current === null || label === null ? null : { id: current.projectId, label };
});
const draggedGroup = shallowRef<GroupId | null>(null);
const marker = shallowRef<Marker | null>(null);

const attention = computed(
  () =>
    new Map(
      props.workspace.projects.map((project) => [
        project.id,
        projectBadge(props.workspace, project, core.conversationStatuses.value),
      ]),
    ),
);

const projectRowBadge = (project: Project) =>
  collapsed.isCollapsed(projectCollapseKey(project.id))
    ? collapsedProjectBadge(props.workspace, project, core.conversationStatuses.value)
    : (attention.value.get(project.id) ?? null);

const currentConversation = computed((): ConversationId | null => {
  const pane = commandTarget(props.workspace).pane;
  return pane?.content.kind === 'conversation' ? pane.content.conversationId : null;
});

const ongoing = computed(() =>
  ongoingTree(props.workspace, core.conversationStatuses.value, currentConversation.value),
);

const waiting = computed(() => waitingCount(props.workspace, core.conversationStatuses.value));

const chordOf = (commandId: string): string | null => {
  const chord = keybindings.keymap.value.chordsOf(commandId)[0];
  return chord === undefined ? null : chordLabel(chord);
};

const isAvailable = (commandId: string): boolean =>
  commands.find((command) => command.commandId === commandId)?.available(commandTarget(props.workspace)) ?? false;

const run = (commandId: string): void => {
  const target = commandTarget(props.workspace);
  const command = commands.find((candidate) => candidate.commandId === commandId);
  if (command?.available(target)) {
    void Promise.resolve(command.run(target)).catch(() => undefined);
  }
};

const worktreeActions = useWorktreeActions();

const worktreesByParent = computed(
  () => new Map(props.workspace.projects.map((project) => [project.id, worktreesOf(props.workspace, project)])),
);

const creationsOf = (projectId: ProjectId): WorktreeCreation[] =>
  core.creations.value.filter((creation) => creation.parentId === projectId);

const SECTION_ATTRIBUTE = 'data-section-key';
const SUBGROUP_ATTRIBUTE = 'data-subgroup-key';
const PROJECT_LIST_ATTRIBUTE = 'data-project-list';
const PROJECT_ATTRIBUTE = 'data-project-id';
const MARKER_PX = 2;

const sections = computed((): ProjectSection[] => {
  const listed = projectSections(props.workspace);
  if (draggedProject.value === null || listed.some((section) => section.group === null)) {
    return listed;
  }
  return [...listed, { key: UNGROUPED_SECTION_KEY, title: 'Ungrouped', group: null, projects: [], subsections: [] }];
});

interface SectionPart {
  readonly section: ProjectSection;
  readonly nested: boolean;
}

const partsOf = (section: ProjectSection): SectionPart[] => [
  { section, nested: false },
  ...section.subsections.map((subsection) => ({ section: subsection, nested: true })),
];

const partAttributes = (part: SectionPart): Record<string, string> =>
  part.nested ? { [SECTION_ATTRIBUTE]: part.section.key, [SUBGROUP_ATTRIBUTE]: part.section.key } : {};

const ownedBy = (section: Element) => (element: Element): boolean =>
  element.parentElement?.closest(`[${SECTION_ATTRIBUTE}]`) === section;

const slotsOf = <Id,>(elements: Iterable<Element>, attribute: string): Slot<Id>[] =>
  [...elements].map((element) => {
    const box = boxOf(element);
    return { id: element.getAttribute(attribute) as Id, start: box.top, end: box.top + box.height };
  });

const line = (area: Box, at: number): Box => ({
  left: area.left,
  top: at - MARKER_PX / 2,
  width: area.width,
  height: MARKER_PX,
});

const sourceGroup = (projectId: ProjectId): GroupId | null =>
  props.workspace.groups.find((group) => group.projectIds.includes(projectId))?.id ?? null;

const endDrag = (): void => {
  draggedProject.value = null;
  draggedGroup.value = null;
  marker.value = null;
};

const dropMarker = (): void => {
  const target = marker.value;
  endDrag();
  void target?.commit().catch(() => undefined);
};

const projectMarker = (projectId: ProjectId, x: number, y: number): Marker | null => {
  const section = document.elementFromPoint(x, y)?.closest(`[${SECTION_ATTRIBUTE}]`);
  if (!section) {
    return null;
  }
  const key = section.getAttribute(SECTION_ATTRIBUTE);
  const groupId = key === UNGROUPED_SECTION_KEY ? null : (key as GroupId);
  const list = [...section.querySelectorAll(`[${PROJECT_LIST_ATTRIBUTE}]`)].find(ownedBy(section));
  const area = boxOf(list ?? section);
  const slots = slotsOf<ProjectId>(
    [...section.querySelectorAll(`[${PROJECT_ATTRIBUTE}]`)].filter(ownedBy(section)),
    PROJECT_ATTRIBUTE,
  );
  const { index, at } = insertion(slots, projectId, y, area.top + area.height);
  if (groupId === sourceGroup(projectId) && isSamePlace(slots, projectId, index)) {
    return null;
  }
  return { box: line(area, at), commit: () => core.request('project.move', { projectId, groupId, index }) };
};

const groupMarker = (groupId: GroupId, x: number, y: number): Marker | null => {
  const container = sectionsElement.value;
  const hovered = document.elementFromPoint(x, y);
  if (container === null || hovered === null || !container.contains(hovered)) {
    return null;
  }
  const groupSections = [...container.querySelectorAll(`:scope > [${SECTION_ATTRIBUTE}]`)].filter(
    (element) => element.getAttribute(SECTION_ATTRIBUTE) !== UNGROUPED_SECTION_KEY,
  );
  const slots = slotsOf<GroupId>(groupSections, SECTION_ATTRIBUTE);
  const area = boxOf(container);
  const { index, at } = insertion(slots, groupId, y, area.top);
  if (isSamePlace(slots, groupId, index)) {
    return null;
  }
  return { box: line(area, at), commit: () => core.request('group.move', { groupId, index }) };
};

const subgroupMarker = (groupId: GroupId, parentId: GroupId, x: number, y: number): Marker | null => {
  const parent = sectionsElement.value?.querySelector(`:scope > [${SECTION_ATTRIBUTE}="${CSS.escape(parentId)}"]`);
  const hovered = document.elementFromPoint(x, y);
  if (parent === null || parent === undefined || hovered === null || !parent.contains(hovered)) {
    return null;
  }
  const slots = slotsOf<GroupId>(parent.querySelectorAll(`:scope > [${SUBGROUP_ATTRIBUTE}]`), SUBGROUP_ATTRIBUTE);
  const area = boxOf(parent);
  const { index, at } = insertion(slots, groupId, y, area.top);
  if (isSamePlace(slots, groupId, index)) {
    return null;
  }
  return { box: line(area, at), commit: () => core.request('group.move', { groupId, index }) };
};

const startProjectDrag = (event: PointerEvent, projectId: ProjectId): void => {
  drags.start(event, {
    move: (moved) => {
      draggedProject.value = projectId;
      marker.value = projectMarker(projectId, moved.clientX, moved.clientY);
    },
    drop: dropMarker,
    cancel: endDrag,
  });
};

const startGroupDrag = (event: PointerEvent, group: Group): void => {
  const { id, parentId } = group;
  drags.start(event, {
    move: (moved) => {
      draggedGroup.value = id;
      marker.value =
        parentId === null
          ? groupMarker(id, moved.clientX, moved.clientY)
          : subgroupMarker(id, parentId, moved.clientX, moved.clientY);
    },
    drop: dropMarker,
    cancel: endDrag,
  });
};

const activate = (projectId: ProjectId): void => {
  collapsed.expand([projectCollapseKey(projectId)]);
  if (projectId !== props.workspace.activeProjectId) {
    void core.request('project.activate', { projectId }).catch(() => undefined);
  }
};
</script>

<template>
  <nav class="sidebar" aria-label="Projects" @contextmenu="menus.openForSidebar($event)">
    <div class="shortcuts">
      <button type="button" class="row commands" @click="run('palette')">
        <AppIcon name="search" />
        <span class="label">Commands</span>
        <kbd v-if="chordOf('palette') !== null">{{ chordOf('palette') }}</kbd>
      </button>
      <button
        type="button"
        class="row conversations"
        :disabled="!isAvailable('session.picker')"
        @click="run('session.picker')"
      >
        <AppIcon name="chat" />
        <span class="label">Conversations</span>
        <span v-if="waiting > 0" class="count" :aria-label="`${waiting} waiting for you`">{{ waiting }}</span>
      </button>
      <button type="button" class="row" @click="run('settings.keybindings')">
        <AppIcon name="keyboard" />
        <span class="label">Keyboard shortcuts</span>
      </button>
      <button type="button" class="row" @click="run('settings.open')">
        <AppIcon name="settings" />
        <span class="label">Settings</span>
      </button>
    </div>
    <div class="divider" />
    <div class="projects-header">
      <span class="label">Projects</span>
      <button type="button" class="icon-button" title="New group" aria-label="New group" @click="run('group.create')">
        <AppIcon name="folderPlus" />
      </button>
      <button type="button" class="icon-button" title="Add project" aria-label="Add project" @click="run('project.add')">
        <AppIcon name="plus" />
      </button>
    </div>
    <div ref="sectionsElement" class="sections">
      <section
        v-for="section in sections"
        :key="section.key"
        class="section"
        :class="{ dragged: section.group !== null && section.group.id === draggedGroup }"
        v-bind="{ [SECTION_ATTRIBUTE]: section.key }"
      >
        <h2
          v-if="section.title !== null"
          class="section-title"
          :class="{ movable: section.group !== null }"
          @contextmenu="section.group !== null ? menus.openForGroup($event, section.group) : menus.openForSidebar($event)"
        >
          <button
            type="button"
            class="section-toggle"
            :aria-expanded="!collapsed.isCollapsed(section.key)"
            @pointerdown="section.group !== null && startGroupDrag($event, section.group)"
            @click="collapsed.toggle(section.key)"
          >
            <AppIcon
              :name="collapsed.isCollapsed(section.key) ? 'chevronRight' : 'chevronDown'"
              :size="12"
              class="chevron"
            />
            <span class="section-name">{{ section.title }}</span>
          </button>
        </h2>
        <div
          v-for="part in section.title !== null && collapsed.isCollapsed(section.key) ? [] : partsOf(section)"
          :key="part.section.key"
          :class="part.nested ? 'subsection' : 'own-projects'"
          :data-dragged="part.nested && part.section.group?.id === draggedGroup ? '' : undefined"
          v-bind="partAttributes(part)"
        >
          <h3
            v-if="part.nested && part.section.group !== null"
            class="subsection-title movable"
            @contextmenu="menus.openForGroup($event, part.section.group)"
          >
            <button
              type="button"
              class="section-toggle"
              :aria-expanded="!collapsed.isCollapsed(part.section.key)"
              @pointerdown="startGroupDrag($event, part.section.group)"
              @click="collapsed.toggle(part.section.key)"
            >
              <AppIcon
                :name="collapsed.isCollapsed(part.section.key) ? 'chevronRight' : 'chevronDown'"
                :size="12"
                class="chevron"
              />
              <span class="section-name">{{ part.section.title }}</span>
            </button>
          </h3>
          <div
            v-if="!part.nested || !collapsed.isCollapsed(part.section.key)"
            class="project-list"
            v-bind="{ [PROJECT_LIST_ATTRIBUTE]: '' }"
          >
            <div
              v-for="project in part.section.projects"
              :key="project.id"
              class="project-block"
              :class="{ dragged: project.id === draggedProject }"
              v-bind="{ [PROJECT_ATTRIBUTE]: project.id }"
            >
              <div class="project-row" :class="{ collapsed: collapsed.isCollapsed(projectCollapseKey(project.id)) }">
              <button
                type="button"
                class="project"
                :class="{ active: project.id === workspace.activeProjectId }"
                :title="project.rootPath"
                @click="activate(project.id)"
                @pointerdown="startProjectDrag($event, project.id)"
                @contextmenu="menus.openForProject($event, project)"
              >
                <span
                  class="avatar"
                  :style="{ background: projectAvatar(project.name).background, color: projectAvatar(project.name).color }"
                  aria-hidden="true"
                >
                  {{ projectAvatar(project.name).initials }}
                </span>
                <span class="project-text">
                  <span class="project-name">{{ project.name }}</span>
                  <span v-if="project.id === operationProject?.id" class="operation-badge">
                    <AppIcon name="circleAlert" :size="12" class="operation-icon" />
                    <span>{{ operationProject.label }}</span>
                  </span>
                </span>
                <AttentionBadge :reason="projectRowBadge(project)" />
              </button>
              <button
                type="button"
                class="add-worktree"
                :title="`Create new worktree for ${project.name}`"
                :aria-label="`Create new worktree for ${project.name}`"
                @click="worktreeActions.openCreate(project)"
              >
                <AppIcon name="plus" :size="14" />
              </button>
              <button
                type="button"
                class="collapse-project"
                :title="`${collapsed.isCollapsed(projectCollapseKey(project.id)) ? 'Expand' : 'Collapse'} ${project.name}`"
                :aria-label="`${collapsed.isCollapsed(projectCollapseKey(project.id)) ? 'Expand' : 'Collapse'} ${project.name}`"
                :aria-expanded="!collapsed.isCollapsed(projectCollapseKey(project.id))"
                @click="collapsed.toggle(projectCollapseKey(project.id))"
              >
                <AppIcon
                  :name="collapsed.isCollapsed(projectCollapseKey(project.id)) ? 'chevronRight' : 'chevronDown'"
                  :size="14"
                />
              </button>
              </div>
              <template v-if="!collapsed.isCollapsed(projectCollapseKey(project.id))">
                <OngoingList :conversations="ongoing.rows.get(project.id) ?? []" />
                <WorktreeRows
                  :workspace="workspace"
                  :worktrees="(worktreesByParent.get(project.id) ?? []).filter((worktree) => !ongoing.folded.has(worktree.id))"
                  :creations="creationsOf(project.id)"
                  :attention="attention"
                  :ongoing="ongoing.rows"
                  :started-by="ongoing.startedBy"
                />
              </template>
            </div>
          </div>
        </div>
      </section>
    </div>
    <DropMarker v-if="marker !== null" :box="marker.box" />
  </nav>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 248px;
  min-width: 248px;
  padding: 10px 8px;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border);
}

.shortcuts {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.row {
  display: flex;
  gap: 10px;
  align-items: center;
  height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--fg-soft);
  text-align: left;
  cursor: pointer;
}

.row:disabled {
  color: var(--fg-dim);
  cursor: default;
}

.row:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.row:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--fg);
}

.row.commands {
  height: 34px;
  margin-bottom: 4px;
  background: var(--bg-sidebar-item);
  color: var(--fg-muted);
}

.row.commands:hover {
  background: #383838;
}

.label {
  flex: 1;
  min-width: 0;
}

.count {
  padding: 0 6px;
  border-radius: 999px;
  background: rgb(254 110 0 / 14%);
  color: var(--waiting-fg);
  font-size: 11px;
  font-weight: 600;
}

.divider {
  flex: none;
  height: 1px;
  margin: 10px 2px;
  background: rgb(255 255 255 / 8%);
}

.projects-header {
  display: flex;
  align-items: center;
  height: 30px;
  padding: 0 4px 0 10px;
  color: var(--fg-muted);
}

.projects-header .label {
  font-weight: 500;
}

.sections {
  flex: 1;
  margin: 0 -8px;
  padding: 0 8px;
  overflow-y: auto;
}

.section.dragged,
.subsection[data-dragged],
.project-block.dragged {
  opacity: 0.5;
}

.subsection {
  padding-left: 12px;
}

.subsection-title {
  margin: 0;
  padding: 8px 10px 2px 6px;
  font-size: 12px;
  font-weight: 400;
  color: var(--fg-faint);
  cursor: grab;
}

.section-title {
  margin: 0;
  padding: 8px 10px 2px 6px;
  font-size: 12px;
  font-weight: 400;
  color: var(--fg-faint);
}

.section-title:hover,
.subsection-title:hover {
  color: var(--fg-muted);
}

.section + .section .section-title {
  padding-top: 12px;
}

.section-title.movable {
  cursor: grab;
}

.section-toggle {
  display: flex;
  gap: 4px;
  align-items: center;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: inherit;
}

.section-toggle:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
  border-radius: 4px;
}

.chevron {
  flex: none;
}

.section-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-block {
  display: flex;
  flex-direction: column;
  margin-top: 2px;
}

.project {
  display: flex;
  gap: 10px;
  align-items: center;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--fg);
  text-align: left;
  cursor: pointer;
}

.project:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.project:hover {
  background: var(--bg-hover);
}

.project.active {
  padding: 0 9px;
  border: 1px solid var(--border-strong);
  background: var(--bg-sidebar-active);
}

.avatar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 700;
}

.project-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.operation-badge {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
  color: var(--fg-muted);
  font-size: 11px;
  line-height: 11px;
}

.operation-icon {
  flex: none;
  color: rgb(234 179 8);
}

.project-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-row {
  position: relative;
}

.project-row.collapsed .project {
  padding-right: 34px;
}

.add-worktree,
.collapse-project {
  position: absolute;
  top: 50%;
  right: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-muted);
  opacity: 0;
  transform: translateY(-50%);
  cursor: pointer;
  transition: opacity 0.1s;
}

.add-worktree {
  right: 28px;
}

.add-worktree:hover,
.collapse-project:hover {
  background: rgb(255 255 255 / 7%);
  color: var(--fg);
}

.add-worktree:focus-visible,
.collapse-project:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.add-worktree:focus-visible,
.collapse-project:focus-visible,
.project-row:hover .add-worktree,
.project-row:hover .collapse-project,
.project-row.collapsed .collapse-project {
  opacity: 1;
}
</style>
