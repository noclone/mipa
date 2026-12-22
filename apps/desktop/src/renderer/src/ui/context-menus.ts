import {
  activePaneId,
  type FileKind,
  type Group,
  layoutPanes,
  type PaneNode,
  type Project,
  type RelativePath,
  type Tab,
} from '@mipa/protocol';
import { useCore } from '../core/connection';
import { useFileActions } from '../explorer/file-actions';
import { chordLabel } from '../keyboard/chords';
import { type CommandTarget, commandTarget, type TargetFocus, useCommands } from '../keyboard/commands';
import { useKeybindings } from '../keyboard/keybindings';
import { useTabLabels } from './tab-labels';
import { type MenuEntry, useUi } from './ui-state';

export interface ContextMenus {
  openForPane(event: MouseEvent, pane: PaneNode): void;
  openForTab(event: MouseEvent, project: Project, tab: Tab): void;
  openForProject(event: MouseEvent, project: Project): void;
  openForGroup(event: MouseEvent, group: Group): void;
  openForSidebar(event: MouseEvent): void;
  openForFile(event: MouseEvent, project: Project, path: RelativePath, kind: FileKind): void;
  openForChange(event: MouseEvent, project: Project, path: RelativePath, view: () => void): void;
}

const MAX_TAB_NUMBER = 9;

const anchor = (event: MouseEvent): { x: number; y: number } => {
  if (event.clientX !== 0 || event.clientY !== 0 || !(event.currentTarget instanceof Element)) {
    return { x: event.clientX, y: event.clientY };
  }
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom };
};

export const useContextMenus = (): ContextMenus => {
  const core = useCore();
  const ui = useUi();
  const commands = useCommands();
  const keybindings = useKeybindings();
  const tabLabels = useTabLabels();
  const files = useFileActions();

  const entry = (commandId: string, target: CommandTarget, label?: string): MenuEntry[] => {
    const command = commands.find((candidate) => candidate.commandId === commandId);
    if (command === undefined) {
      return [];
    }
    const chord = keybindings.keymap.value.chordsOf(commandId)[0];
    return [
      {
        label: label ?? command.title,
        hint: chord === undefined ? null : chordLabel(chord),
        enabled: command.available(target),
        destructive: command.destructive === true,
        run: () => void Promise.resolve(command.run(target)).catch(() => undefined),
      },
    ];
  };

  const action = (label: string, run: () => unknown): MenuEntry => ({
    label,
    hint: null,
    enabled: true,
    destructive: false,
    run: () => void Promise.resolve(run()).catch(() => undefined),
  });

  const open = (event: MouseEvent, entries: MenuEntry[]): void => {
    event.preventDefault();
    event.stopPropagation();
    ui.open({ kind: 'contextMenu', menu: { ...anchor(event), entries } });
  };

  const target = (focus: TargetFocus): CommandTarget => commandTarget(core.workspace.value, focus);

  const locatePane = (pane: PaneNode): { project: Project; tab: Tab } | null => {
    for (const project of core.workspace.value?.projects ?? []) {
      const tab = project.tabs.find((candidate) => layoutPanes(candidate.root).some(({ id }) => id === pane.id));
      if (tab !== undefined) {
        return { project, tab };
      }
    }
    return null;
  };

  return {
    openForPane: (event, pane) => {
      const location = locatePane(pane);
      if (location === null) {
        return;
      }
      const { project, tab } = location;
      const at = target({ project, tab, pane });
      const sendTargets = project.tabs.flatMap((other, index) =>
        other.id === tab.id || index >= MAX_TAB_NUMBER
          ? []
          : entry(`pane.sendToTab.${index + 1}`, at, `Send to tab ${index + 1} · ${tabLabels.of(other, project).text}`),
      );
      open(event, [
        ...(pane.content.kind === 'terminal'
          ? [
              ...entry('terminal.copy', at),
              ...entry('terminal.copyLastOutput', at),
              ...entry('terminal.paste', at),
              'separator' as const,
            ]
          : []),
        ...(pane.content.kind === 'launcher' ? [...entry('pane.openTerminal', at), 'separator' as const] : []),
        ...(pane.content.kind === 'conversation'
          ? [...entry('conversation.rename', at), ...entry('conversation.move', at), 'separator' as const]
          : []),
        ...entry('pane.split.right', at),
        ...entry('pane.split.down', at),
        ...entry('pane.zoom', at, tab.zoomedPaneId === pane.id ? 'Unzoom the pane' : undefined),
        'separator',
        ...sendTargets,
        ...entry('pane.sendToNewTab', at),
        'separator',
        ...entry('pane.close', at),
      ]);
    },
    openForTab: (event, project, tab) => {
      const at = target({ project, tab });
      const sendTargets = project.tabs.flatMap((other, index) =>
        other.id === tab.id || index >= MAX_TAB_NUMBER
          ? []
          : [
              action(`Send to tab ${index + 1} · ${tabLabels.of(other, project).text}`, () =>
                core.request('tab.join', { tabId: tab.id, targetPaneId: activePaneId(other), side: 'right' }),
              ),
            ],
      );
      open(event, [
        ...entry('tab.rename', at),
        ...entry('tab.close', at),
        'separator',
        ...(sendTargets.length === 0 ? [] : [...sendTargets, 'separator' as const]),
        ...entry('tab.new', at),
      ]);
    },
    openForProject: (event, project) => {
      const at = target({ project });
      if (project.worktree !== null) {
        open(event, [
          ...entry('worktree.editDetails', at, 'Edit Details…'),
          ...entry('worktree.create', at, 'New worktree…'),
          'separator',
          action('Copy path', () => navigator.clipboard.writeText(project.rootPath)),
          action('Copy worktree name', () => navigator.clipboard.writeText(project.name)),
          'separator',
          ...entry('worktree.delete', at, 'Delete Worktree'),
        ]);
        return;
      }
      open(event, [
        ...entry('worktree.create', at, 'Create worktree…'),
        ...entry('project.settings', at, 'Project Settings'),
        'separator',
        ...entry('project.rename', at),
        ...entry('project.moveToGroup', at),
        'separator',
        ...entry('project.remove', at),
      ]);
    },
    openForGroup: (event, group) => {
      const at = target({ group, project: null });
      open(event, [
        ...entry('group.settings', at),
        ...entry('group.rename', at),
        ...entry('group.delete', at),
        'separator',
        ...(group.parentId === null ? entry('group.createSubgroup', at) : []),
        ...entry('group.create', at),
      ]);
    },
    openForSidebar: (event) => {
      const at = target({});
      open(event, [...entry('project.add', at), ...entry('group.create', at)]);
    },
    openForFile: (event, project, path, kind) => {
      open(event, [
        ...(kind === 'file'
          ? [
              action('Open in nvim', () => files.editInNvim(project, path)),
              action('Open with the system app', () => files.open(project.rootPath, path)),
              'separator' as const,
            ]
          : []),
        action('Copy path', () => files.copyAbsolutePath(project.rootPath, path)),
        action('Copy relative path', () => files.copyRelativePath(path)),
        'separator',
        action('Show in file manager', () => files.showInFolder(project.rootPath, path)),
      ]);
    },
    openForChange: (event, project, path, view) => {
      open(event, [
        action('View', view),
        'separator',
        action('Copy path', () => files.copyAbsolutePath(project.rootPath, path)),
        action('Copy relative path', () => files.copyRelativePath(path)),
        'separator',
        action('Show in file manager', () => files.showInFolder(project.rootPath, path)),
      ]);
    },
  };
};
