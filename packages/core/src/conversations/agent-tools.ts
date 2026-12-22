import {
  activePaneId,
  type LayoutNode,
  layoutPanes,
  MAX_TERMINAL_COMMANDS,
  PaneId,
  type PaneNode,
  type Project,
  ProjectId,
  SplitId,
  type TerminalCommand,
  TerminalId,
  type WorkspaceEvent,
  type WorkspaceState,
  type WorktreeSettings,
} from '@mipa/protocol';
import { z } from 'zod';
import { CommandError } from '../errors';
import { splitPane } from '../layout';
import { newTab, requireProject, tabUpdated } from '../tabs';
import type { TerminalCommands, TerminalService } from '../terminals';
import type { Workspace } from '../workspace';
import { callerPane, callerProjectId, type ToolCaller } from './tool-caller';

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodRawShape;
  readonly readOnly: boolean;
  readonly alwaysLoad?: boolean;
  run(input: unknown): Promise<string>;
}

export interface WorktreeSettingsService {
  setSettings(projectId: ProjectId, settings: WorktreeSettings): Promise<void>;
}

export interface AgentToolServices {
  readonly workspace: Workspace;
  readonly terminals: TerminalService;
  worktrees(): WorktreeSettingsService;
  newId(): string;
}

export const DEFAULT_SCREEN_LINES = 200;
export const MAX_SCREEN_LINES = 2000;

export const defineTool = <Shape extends z.ZodRawShape>(tool: {
  name: string;
  description: string;
  input: Shape;
  readOnly: boolean;
  alwaysLoad?: boolean;
  run(input: z.infer<z.ZodObject<Shape>>): Promise<string>;
}): AgentTool => {
  const schema = z.object(tool.input);
  return { ...tool, run: async (input) => tool.run(schema.parse(input)) };
};

const describePane = (
  pane: PaneNode,
  state: WorkspaceState,
  terminals: TerminalService,
  active: boolean,
): Record<string, unknown> => {
  const base = { id: pane.id, active };
  switch (pane.content.kind) {
    case 'launcher':
      return { ...base, kind: 'launcher' };
    case 'terminal': {
      const status = terminals.statuses().get(pane.content.terminalId);
      return {
        ...base,
        kind: 'terminal',
        terminalId: pane.content.terminalId,
        cwd: status?.cwd ?? pane.content.cwd,
        foregroundProcess: status?.foregroundProcess ?? null,
      };
    }
    case 'conversation': {
      const { conversationId } = pane.content;
      const conversation = state.conversations.find((candidate) => candidate.id === conversationId);
      return {
        ...base,
        kind: 'conversation',
        conversationId,
        title: conversation?.name ?? conversation?.summary ?? null,
      };
    }
    case 'diff':
      return { ...base, kind: 'diff', target: pane.content.target };
    case 'graph':
      return { ...base, kind: 'graph' };
    case 'merge':
      return { ...base, kind: 'merge', path: pane.content.path };
    case 'explorer':
      return { ...base, kind: 'explorer' };
  }
};

const describeCaller = (state: WorkspaceState, caller: ToolCaller): Record<string, unknown> | null => {
  if (caller.kind === 'outside') {
    return null;
  }
  const { kind, ...id } = caller;
  return { ...id, projectId: callerProjectId(state, caller), paneId: callerPane(state, caller)?.pane.id ?? null };
};

export const describeWorkspace = (
  state: WorkspaceState,
  terminals: TerminalService,
  caller: ToolCaller,
): Record<string, unknown> => {
  return {
    you: describeCaller(state, caller),
    activeProjectId: state.activeProjectId,
    projects: state.projects.map((project) => ({
      id: project.id,
      name: project.name,
      rootPath: project.rootPath,
      active: project.id === state.activeProjectId,
      tabs: project.tabs.map((tab) => {
        const activePane = activePaneId(tab);
        return {
          id: tab.id,
          name: tab.name,
          active: tab.id === project.activeTabId,
          panes: layoutPanes(tab.root).map((pane) => describePane(pane, state, terminals, pane.id === activePane)),
        };
      }),
    })),
  };
};

export type TerminalPlacement = 'right' | 'below' | 'tab';

export const openTerminalEvents = (
  state: WorkspaceState,
  caller: ToolCaller,
  placement: TerminalPlacement,
  ids: { readonly paneId: PaneId; readonly splitId: SplitId; readonly terminalId: TerminalId; readonly tabId: string },
  projectId?: ProjectId,
): WorkspaceEvent[] => {
  const project = requireProject(state, projectId ?? callerProjectId(state, caller));
  const pane: PaneNode = {
    kind: 'pane',
    id: ids.paneId,
    content: { kind: 'terminal', terminalId: ids.terminalId, cwd: project.rootPath },
  };
  const shown = placement === 'tab' ? null : callerPane(state, caller);
  if (shown === null || shown.location.project.id !== project.id) {
    const tab = newTab({ newId: () => ids.tabId }, null, pane);
    return [{ type: 'tab.created', projectId: project.id, tab, index: project.tabs.length }];
  }
  const { location } = shown;
  const root: LayoutNode = splitPane(
    location.tab.root,
    shown.pane.id,
    placement === 'right' ? 'row' : 'column',
    pane,
    ids.splitId,
  );
  return [
    tabUpdated(location, {
      root,
      panesByRecency: [...location.tab.panesByRecency, ids.paneId],
      zoomedPaneId: null,
    }),
  ];
};

const setupScriptOwner = (state: WorkspaceState, caller: ToolCaller, projectId?: ProjectId): Project => {
  const project = requireProject(state, projectId ?? callerProjectId(state, caller));
  return project.worktree === null ? project : requireProject(state, project.worktree.parentId);
};

const SETUP_SCRIPT_USE =
  'When mipa creates a git worktree of the project and setup is not skipped, it runs the script in a "Setup" terminal of the worktree, from its root, with MIPA_ROOT_PATH (the main checkout), MIPA_WORKTREE_PATH and MIPA_WORKSPACE_NAME set. A new worktree only has the files git tracks: the script brings what the project needs that git ignores, such as installed dependencies (npm ci, uv sync) or ignored instruction files copied from the main checkout (cp "$MIPA_ROOT_PATH/CLAUDE.md" .).';

export const ownTabTerminal = (state: WorkspaceState, caller: ToolCaller): TerminalId => {
  const shown = callerPane(state, caller);
  const panes = shown === null ? [] : layoutPanes(shown.location.tab.root);
  const recency = shown === null ? [] : [...shown.location.tab.panesByRecency].reverse();
  for (const paneId of recency) {
    const pane = panes.find((candidate) => candidate.id === paneId);
    if (pane?.content.kind === 'terminal' && pane.id !== shown?.pane.id) {
      return pane.content.terminalId;
    }
  }
  throw new CommandError(
    'not_found',
    caller.kind === 'outside'
      ? 'you run outside mipa: pass the terminalId of a terminal, from get_workspace or open_terminal'
      : 'your tab has no terminal: pass the terminalId of another terminal, from get_workspace, or open one with open_terminal',
  );
};

const lastLines = (output: string, lines: number): { text: string; left: number } => {
  const all = output.split('\n');
  return all.length <= lines
    ? { text: output, left: 0 }
    : { text: all.slice(-lines).join('\n'), left: all.length - lines };
};

const describeCommand = (command: TerminalCommand, lines: number): string => {
  const { text, left } = lastLines(command.output, lines);
  const parts = [`$ ${command.command ?? '(command line unknown)'}`];
  if (command.truncated) {
    parts.push('(the start of the output left the terminal history)');
  }
  if (left > 0) {
    parts.push(`(${left} earlier lines left out)`);
  }
  if (text !== '') {
    parts.push(text);
  }
  parts.push(
    command.running
      ? '[still running]'
      : command.exitCode === null
        ? '[exit code unknown]'
        : `[exit code ${command.exitCode}]`,
  );
  return parts.join('\n');
};

export const describeCommands = (result: TerminalCommands, lines: number): string => {
  if (result.commands.length > 0) {
    return result.commands.map((command) => describeCommand(command, lines)).join('\n\n');
  }
  return result.reported
    ? '(no command has run in this terminal yet)'
    : '(the shell of this terminal does not report its commands: read its lines instead)';
};

export const createAgentTools = (services: AgentToolServices, caller: ToolCaller): AgentTool[] => [
  defineTool({
    name: 'get_workspace',
    description:
      'Describe the mipa workspace: projects, their tabs and panes, what each pane shows (terminals with their live directory and foreground process, agent conversations), and which pane shows you.',
    input: {},
    readOnly: true,
    alwaysLoad: true,
    run: async () => JSON.stringify(describeWorkspace(services.workspace.state, services.terminals, caller), null, 2),
  }),
  defineTool({
    name: 'get_state',
    description:
      'The whole mipa workspace state, as the mipa window sees it: groups and their agent settings, projects with their worktree info, tabs, layouts and TODO lists, every conversation (shown in a pane or not), and the settings. It gives the ids the other mipa tools take; get_workspace is a shorter summary.',
    input: {},
    readOnly: true,
    run: async () => JSON.stringify(services.workspace.state),
  }),
  defineTool({
    name: 'open_terminal',
    description:
      'Open a new terminal in your project, started in the project root, without taking the focus from the user. It opens next to your pane ("right" or "below"), or in a new tab ("tab", also used when you are not shown), or in a new tab of another project with projectId. Returns the ids of the terminal and its pane.',
    input: { placement: z.enum(['right', 'below', 'tab']).default('right'), projectId: ProjectId.optional() },
    readOnly: false,
    alwaysLoad: true,
    run: async ({ placement, projectId }) => {
      const ids = {
        paneId: PaneId.parse(services.newId()),
        splitId: SplitId.parse(services.newId()),
        terminalId: TerminalId.parse(services.newId()),
        tabId: services.newId(),
      };
      await services.workspace.update((state) => openTerminalEvents(state, caller, placement, ids, projectId));
      return JSON.stringify({ terminalId: ids.terminalId, paneId: ids.paneId });
    },
  }),
  defineTool({
    name: 'get_setup_script',
    description: `Read the worktree setup script of your project (of its main project when you work in a worktree). ${SETUP_SCRIPT_USE} Returns the script and its project; an empty script means none. projectId reads the one of another project.`,
    input: { projectId: ProjectId.optional() },
    readOnly: true,
    run: async ({ projectId }) => {
      const owner = setupScriptOwner(services.workspace.state, caller, projectId);
      return JSON.stringify({
        projectId: owner.id,
        projectName: owner.name,
        setupScript: owner.worktreeSettings.setupScript,
      });
    },
  }),
  defineTool({
    name: 'set_setup_script',
    description: `Set the worktree setup script of your project (of its main project when you work in a worktree), replacing the current one; an empty script removes it. ${SETUP_SCRIPT_USE} Use it when a new worktree lacks git-ignored files the project needs, after reading the current script with get_setup_script so you keep what it already does. It applies to worktrees created afterwards. projectId sets the one of another project.`,
    input: { setupScript: z.string().max(8000), projectId: ProjectId.optional() },
    readOnly: false,
    run: async ({ setupScript, projectId }) => {
      const owner = setupScriptOwner(services.workspace.state, caller, projectId);
      await services.worktrees().setSettings(owner.id, { ...owner.worktreeSettings, setupScript });
      return JSON.stringify({ projectId: owner.id, projectName: owner.name, setupScript });
    },
  }),
  defineTool({
    name: 'read_terminal',
    description:
      'Read a mipa terminal, without colours. Without commands, it returns the last lines of the screen, scrollback included. With commands, it returns the last commands run in the terminal, each with its command line, its whole output and its exit code (zsh terminals report their commands, other shells do not). When you asked the user to run a command, read its output here instead of asking them to paste it. Without terminalId, it reads the terminal used last in your tab; ids of other terminals come from get_workspace or open_terminal.',
    input: {
      terminalId: z.string().min(1).optional(),
      lines: z.number().int().min(1).max(MAX_SCREEN_LINES).default(DEFAULT_SCREEN_LINES),
      commands: z.number().int().min(1).max(MAX_TERMINAL_COMMANDS).optional(),
    },
    readOnly: true,
    alwaysLoad: true,
    run: async ({ terminalId, lines, commands }) => {
      const terminal =
        terminalId === undefined ? ownTabTerminal(services.workspace.state, caller) : TerminalId.parse(terminalId);
      if (commands !== undefined) {
        return describeCommands(services.terminals.commands(terminal, commands), lines);
      }
      const text = services.terminals.screenText(terminal, lines);
      return text === '' ? '(the screen is empty)' : text;
    },
  }),
];
