import {
  activePaneId,
  type FocusDirection,
  type Group,
  layoutPanes,
  type PaneNode,
  type Project,
  pendingTodos,
  type SplitDirection,
  type Tab,
  todoOwner,
  type WorkspaceState,
} from '@mipa/protocol';
import { type InjectionKey, inject } from 'vue';
import type { MipaBridge } from '../../../shared/bridge';
import type { ConversationHosts } from '../conversation/hosts';
import { addProjectFromPicker } from '../core/add-project';
import type { CoreConnection } from '../core/connection';
import { activeProject, activeTab } from '../core/selectors';
import type { TerminalHosts } from '../core/terminal-hosts';
import { lastCommandCopy } from '../core/terminal-last-command';
import { type ExplorerPanel, panelViewHasFocus } from '../explorer/explorer-panel';
import type { TabLabels } from '../ui/tab-labels';
import type { Toasts } from '../ui/toasts';
import type { OverlayKind, UiState } from '../ui/ui-state';
import type { WorktreeActions } from '../worktrees/worktree-actions';
import { worktreeCommands } from '../worktrees/worktree-commands';
import type { Chord } from './chords';
import { conversationCommands } from './conversation-commands';
import type { BindingScope, BindingSpec } from './keymap';
import { projectCommands } from './project-commands';
import { runningProcesses } from './running-processes';

export interface CommandTarget {
  readonly state: WorkspaceState | null;
  readonly group: Group | null;
  readonly project: Project | null;
  readonly tab: Tab | null;
  readonly pane: PaneNode | null;
}

export interface TargetFocus {
  readonly group?: Group | null;
  readonly project?: Project | null;
  readonly tab?: Tab;
  readonly pane?: PaneNode;
}

const groupOf = (state: WorkspaceState, project: Project): Group | null =>
  state.groups.find((group) => group.projectIds.includes(project.id)) ?? null;

export const commandTarget = (state: WorkspaceState | null, focus: TargetFocus = {}): CommandTarget => {
  const project = focus.project !== undefined ? focus.project : state === null ? null : activeProject(state);
  const tab = focus.tab ?? (project === null ? null : activeTab(project));
  const paneId = tab === null ? null : activePaneId(tab);
  const pane =
    focus.pane ?? (tab === null ? null : (layoutPanes(tab.root).find((candidate) => candidate.id === paneId) ?? null));
  const group =
    focus.group !== undefined ? focus.group : state === null || project === null ? null : groupOf(state, project);
  return { state, group, project, tab, pane };
};

export interface Command extends BindingSpec {
  readonly title: string;
  readonly toggles?: OverlayKind;
  readonly destructive?: boolean;
  available(target: CommandTarget): boolean;
  run(target: CommandTarget): void | Promise<void>;
}

export const paletteCommands = (commands: readonly Command[], target: CommandTarget): Command[] =>
  commands.filter((command) => command.available(target));

export interface CommandServices {
  readonly core: CoreConnection;
  readonly ui: UiState;
  readonly bridge: MipaBridge;
  readonly terminals: TerminalHosts;
  readonly tabLabels: TabLabels;
  readonly explorer: ExplorerPanel;
  readonly conversations: ConversationHosts;
  readonly worktrees: WorktreeActions;
  readonly toasts: Toasts;
}

const DIRECTIONS: readonly { direction: FocusDirection; key: Chord; where: string; towards: string }[] = [
  { direction: 'left', key: 'ArrowLeft', where: 'on the left', towards: 'left' },
  { direction: 'right', key: 'ArrowRight', where: 'on the right', towards: 'right' },
  { direction: 'up', key: 'ArrowUp', where: 'above', towards: 'up' },
  { direction: 'down', key: 'ArrowDown', where: 'below', towards: 'down' },
];

const TAB_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

const ignore = (): undefined => undefined;

export const createCommands = ({
  core,
  ui,
  bridge,
  terminals,
  tabLabels,
  explorer,
  conversations,
  worktrees,
  toasts,
}: CommandServices): Command[] => {
  const request = core.request;

  const closeAfterConfirmation = async (
    panes: readonly PaneNode[],
    title: string,
    close: () => Promise<unknown>,
  ): Promise<void> => {
    const running = await runningProcesses(core, panes);
    if (running.length === 0) {
      await close().catch(ignore);
      return;
    }
    ui.open({
      kind: 'confirm',
      confirmation: {
        title,
        message:
          running.length === 1
            ? `${running[0]} is still running and will be stopped.`
            : `These processes are still running and will be stopped: ${running.join(', ')}.`,
        confirmLabel: 'Close',
        confirm: async () => {
          await close().catch(ignore);
        },
      },
    });
  };

  const hasPane = (target: CommandTarget): boolean => target.pane !== null;

  const paneCommand = (
    id: string,
    title: string,
    defaults: Chord[],
    run: (pane: PaneNode, target: CommandTarget) => Promise<unknown>,
  ): Command => ({
    commandId: id,
    title,
    scope: 'global',
    defaults,
    available: hasPane,
    run: async (target) => {
      if (target.pane !== null) {
        await run(target.pane, target).catch(ignore);
      }
    },
  });

  const split = (direction: SplitDirection) => (pane: PaneNode) =>
    request('pane.split', { paneId: pane.id, direction });

  const commands: Command[] = [
    ...DIRECTIONS.map(({ direction, key, where }) =>
      paneCommand(`pane.focus.${direction}`, `Focus the pane ${where}`, [`Alt+${key}`], (pane) =>
        request('pane.focusNeighbor', { paneId: pane.id, direction }),
      ),
    ),
    ...DIRECTIONS.map(({ direction, key, towards }) =>
      paneCommand(`pane.move.${direction}`, `Move the pane ${towards}`, [`Alt+Shift+${key}`], (pane) =>
        request('pane.swap', { paneId: pane.id, direction }),
      ),
    ),
    paneCommand('pane.zoom', 'Zoom the pane', ['Alt+Enter'], (pane) => request('pane.toggleZoom', { paneId: pane.id })),
    paneCommand('pane.split.right', 'Split side by side', ['Alt+h'], split('row')),
    paneCommand('pane.split.down', 'Split stacked', ['Alt+v'], split('column')),
    {
      ...paneCommand('pane.close', 'Close the pane', ['Alt+x'], (pane) =>
        closeAfterConfirmation([pane], 'Close the pane?', () => request('pane.close', { paneId: pane.id })),
      ),
      destructive: true,
    },
    ...TAB_NUMBERS.map(
      (number): Command => ({
        commandId: `tab.goto.${number}`,
        title: `Go to tab ${number}`,
        scope: 'global',
        defaults: [`Alt+${number}`],
        available: (target) => (target.project?.tabs.length ?? 0) >= number,
        run: async ({ project }) => {
          const tab = project?.tabs[number - 1];
          if (tab !== undefined) {
            await request('tab.activate', { tabId: tab.id }).catch(ignore);
          }
        },
      }),
    ),
    ...TAB_NUMBERS.map((number) =>
      paneCommand(
        `pane.sendToTab.${number}`,
        `Send the pane to tab ${number}`,
        [`Alt+Shift+${number}`],
        (pane, target) => {
          const tab = target.project?.tabs[number - 1];
          if (tab?.id === target.tab?.id) {
            return Promise.resolve();
          }
          return request('pane.sendToTab', { paneId: pane.id, tabId: tab?.id ?? null });
        },
      ),
    ),
    {
      commandId: 'tab.new',
      title: 'New tab',
      scope: 'global',
      defaults: ['Alt+a'],
      available: (target) => target.project !== null,
      run: async ({ project }) => {
        if (project !== null) {
          await request('tab.create', { projectId: project.id }).catch(ignore);
        }
      },
    },
    paneCommand('pane.sendToNewTab', 'Send the pane to a new tab', [], (pane) =>
      request('pane.sendToTab', { paneId: pane.id, tabId: null }),
    ),
    {
      commandId: 'tab.rename',
      title: 'Rename the tab',
      scope: 'global',
      defaults: ['Alt+,'],
      toggles: 'prompt',
      available: (target) => target.tab !== null,
      run: ({ tab, project }) => {
        if (tab !== null && project !== null) {
          ui.open({
            kind: 'prompt',
            prompt: {
              title: 'Rename the tab',
              initial: tab.name ?? '',
              submitLabel: 'Rename',
              whenEmpty: {
                placeholder: tabLabels.of(tab, project).automatic,
                help: 'Leave empty to name the tab after what it shows.',
              },
              submit: (name) =>
                request('tab.rename', { tabId: tab.id, name: name === '' ? null : name }).then(ignore, ignore),
            },
          });
        }
      },
    },
    {
      commandId: 'tab.close',
      title: 'Close the tab',
      scope: 'global',
      defaults: [],
      destructive: true,
      available: (target) => target.tab !== null,
      run: async ({ tab }) => {
        if (tab !== null) {
          await closeAfterConfirmation(layoutPanes(tab.root), 'Close the tab?', () =>
            request('tab.close', { tabId: tab.id }),
          );
        }
      },
    },
    {
      commandId: 'project.picker',
      title: 'Go to project…',
      scope: 'global',
      defaults: ['Alt+w'],
      toggles: 'projects',
      available: (target) => (target.state?.projects.length ?? 0) > 0,
      run: () => ui.open({ kind: 'projects' }),
    },
    {
      commandId: 'project.add',
      title: 'Add project…',
      scope: 'global',
      defaults: [],
      available: (target) => target.state !== null,
      run: () => addProjectFromPicker(core),
    },
    ...projectCommands({ core, ui }),
    ...worktreeCommands({ ui, worktrees }),
    {
      commandId: 'palette',
      title: 'Command palette',
      scope: 'global',
      defaults: ['Alt+p'],
      toggles: 'palette',
      available: () => true,
      run: () => ui.open({ kind: 'palette' }),
    },
    {
      commandId: 'explorer.toggle',
      title: 'Toggle the file explorer',
      scope: 'global',
      defaults: ['Alt+e'],
      available: (target) => target.project !== null,
      run: () => {
        if (explorer.toggleFromKeyboard('explorer', panelViewHasFocus('explorer')) === 'hidden') {
          ui.requestPaneFocus();
        }
      },
    },
    {
      commandId: 'sourceControl.toggle',
      title: 'Toggle source control',
      scope: 'global',
      defaults: ['Alt+g'],
      available: (target) => target.project !== null,
      run: () => {
        if (explorer.toggleFromKeyboard('sourceControl', panelViewHasFocus('sourceControl')) === 'hidden') {
          ui.requestPaneFocus();
        }
      },
    },
    {
      commandId: 'todo.toggle',
      title: 'Toggle the TODO list',
      scope: 'global',
      defaults: ['Alt+t'],
      available: (target) => target.project !== null,
      run: () => {
        if (explorer.toggleFromKeyboard('todo', panelViewHasFocus('todo')) === 'hidden') {
          ui.requestPaneFocus();
        }
      },
    },
    {
      commandId: 'todo.work',
      title: 'Work on TODO',
      scope: 'global',
      defaults: ['Alt+Shift+t'],
      available: (target) =>
        target.state !== null &&
        target.project !== null &&
        pendingTodos(todoOwner(target.state, target.project.id)?.todos ?? []).length > 0,
      run: async (target) => {
        if (target.project !== null) {
          await request('agents.workOnTodos', { projectId: target.project.id }).catch(ignore);
        }
      },
    },
    {
      commandId: 'git.graph',
      title: 'Git Graph',
      scope: 'global',
      defaults: ['Alt+l'],
      available: (target) => target.project !== null,
      run: async (target) => {
        if (target.project !== null) {
          await request('graph.open', { projectId: target.project.id }).catch(ignore);
        }
      },
    },
    {
      commandId: 'explorer.openTab',
      title: 'Open the file explorer in a tab',
      scope: 'global',
      defaults: ['Alt+Shift+e'],
      available: (target) => target.project !== null,
      run: async (target) => {
        if (target.project !== null) {
          await request('explorer.open', { projectId: target.project.id }).catch(ignore);
        }
      },
    },
    {
      commandId: 'explorer.find',
      title: 'Find files',
      scope: 'launcher',
      defaults: ['Ctrl+f'],
      available: (target) => target.project !== null,
      run: () => explorer.find(),
    },
    {
      commandId: 'resize.start',
      title: 'Resize mode',
      scope: 'global',
      defaults: ['Alt+r'],
      available: (target) => target.tab !== null && layoutPanes(target.tab.root).length > 1,
      run: () => ui.setMode('resize'),
    },
    {
      commandId: 'settings.keybindings',
      title: 'Keyboard shortcuts',
      scope: 'global',
      defaults: [],
      toggles: 'keybindings',
      available: () => true,
      run: () => ui.open({ kind: 'keybindings' }),
    },
    {
      commandId: 'settings.open',
      title: 'Settings',
      scope: 'global',
      defaults: [],
      toggles: 'settings',
      available: () => true,
      run: () => ui.open({ kind: 'settings' }),
    },
    {
      commandId: 'window.reload',
      title: 'Reload the window',
      scope: 'global',
      defaults: [],
      available: () => true,
      run: () => bridge.window.reload(),
    },
    {
      commandId: 'window.toggleDevTools',
      title: 'Toggle developer tools',
      scope: 'global',
      defaults: [],
      available: () => true,
      run: () => bridge.window.toggleDevTools(),
    },
    {
      commandId: 'pane.openTerminal',
      title: 'Open a terminal in the pane',
      scope: 'launcher',
      defaults: ['t'],
      available: (target) => target.pane?.content.kind === 'launcher',
      run: async ({ pane }) => {
        if (pane !== null) {
          await request('pane.openTerminal', { paneId: pane.id }).catch(ignore);
        }
      },
    },
    ...conversationCommands({ core, ui, conversations }),
    {
      commandId: 'terminal.find',
      title: 'Search in the terminal',
      scope: 'terminal',
      defaults: ['Ctrl+f'],
      available: (target) => target.pane?.content.kind === 'terminal',
      run: ({ pane }) => {
        if (pane?.content.kind === 'terminal') {
          terminals.acquire(pane.content.terminalId).requestFind();
        }
      },
    },
    {
      commandId: 'terminal.copyLastOutput',
      title: 'Copy the output of the last command',
      scope: 'terminal',
      defaults: ['Ctrl+Shift+o'],
      available: (target) => target.pane?.content.kind === 'terminal',
      run: async ({ pane }) => {
        if (pane?.content.kind !== 'terminal') {
          return;
        }
        const result = await request('terminal.commands', { terminalId: pane.content.terminalId, limit: 1 }).catch(
          ignore,
        );
        if (result === undefined) {
          return;
        }
        const { text, toast } = lastCommandCopy(result);
        if (text !== null) {
          await navigator.clipboard.writeText(text);
        }
        toasts.show(toast);
      },
    },
    ...(
      [
        { id: 'terminal.copy', title: 'Copy the terminal selection', chord: 'Ctrl+Shift+c', action: 'copySelection' },
        { id: 'terminal.paste', title: 'Paste into the terminal', chord: 'Ctrl+Shift+v', action: 'paste' },
      ] as const
    ).map(
      ({ id, title, chord, action }): Command => ({
        commandId: id,
        title,
        scope: 'terminal',
        defaults: [chord],
        available: (target) => target.pane?.content.kind === 'terminal',
        run: async ({ pane }) => {
          if (pane?.content.kind === 'terminal') {
            await terminals.acquire(pane.content.terminalId)[action]().catch(ignore);
          }
        },
      }),
    ),
  ];
  return commands;
};

const SCOPE_LABELS: Readonly<Record<BindingScope, string>> = {
  global: 'Everywhere',
  launcher: 'In a launcher pane',
  terminal: 'In a terminal',
  agent: 'In a conversation',
  diff: 'In a diff',
  graph: 'In the Git Graph',
};

export const scopeLabel = (scope: BindingScope): string => SCOPE_LABELS[scope];

export const CommandsKey: InjectionKey<readonly Command[]> = Symbol('Commands');

export const useCommands = (): readonly Command[] => {
  const commands = inject(CommandsKey);
  if (commands === undefined) {
    throw new Error('the commands are not provided');
  }
  return commands;
};
