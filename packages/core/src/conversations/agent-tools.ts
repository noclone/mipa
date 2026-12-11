import {
  activePaneId,
  type ConversationId,
  type LayoutNode,
  layoutPanes,
  PaneId,
  type PaneNode,
  type Project,
  type ProjectId,
  SplitId,
  TerminalId,
  type WorkspaceEvent,
  type WorkspaceState,
  type WorktreeSettings,
} from '@mipa/protocol';
import { z } from 'zod';
import { findConversationPane, requireConversation } from '../conversation-commands';
import { splitPane } from '../layout';
import { newTab, requireProject, tabUpdated } from '../tabs';
import type { TerminalService } from '../terminals';
import type { Workspace } from '../workspace';

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodRawShape;
  readonly readOnly: boolean;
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
  }
};

export const describeWorkspace = (
  state: WorkspaceState,
  terminals: TerminalService,
  conversationId: ConversationId,
): Record<string, unknown> => {
  const conversation = requireConversation(state, conversationId);
  return {
    you: {
      conversationId,
      projectId: conversation.projectId,
      paneId: findConversationPane(state, conversationId)?.pane.id ?? null,
    },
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
  conversationId: ConversationId,
  placement: TerminalPlacement,
  ids: { readonly paneId: PaneId; readonly splitId: SplitId; readonly terminalId: TerminalId; readonly tabId: string },
): WorkspaceEvent[] => {
  const conversation = requireConversation(state, conversationId);
  const project = requireProject(state, conversation.projectId);
  const pane: PaneNode = {
    kind: 'pane',
    id: ids.paneId,
    content: { kind: 'terminal', terminalId: ids.terminalId, cwd: project.rootPath },
  };
  const shown = placement === 'tab' ? null : findConversationPane(state, conversationId);
  if (shown === null) {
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

const setupScriptOwner = (state: WorkspaceState, conversationId: ConversationId): Project => {
  const project = requireProject(state, requireConversation(state, conversationId).projectId);
  return project.worktree === null ? project : requireProject(state, project.worktree.parentId);
};

const SETUP_SCRIPT_USE =
  'When mipa creates a git worktree of the project and setup is not skipped, it runs the script in a "Setup" terminal of the worktree, from its root, with MIPA_ROOT_PATH (the main checkout), MIPA_WORKTREE_PATH and MIPA_WORKSPACE_NAME set. A new worktree only has the files git tracks: the script brings what the project needs that git ignores, such as installed dependencies (npm ci, uv sync) or ignored instruction files copied from the main checkout (cp "$MIPA_ROOT_PATH/CLAUDE.md" .).';

export const createAgentTools = (services: AgentToolServices, conversationId: ConversationId): AgentTool[] => [
  defineTool({
    name: 'get_workspace',
    description:
      'Describe the mipa workspace: projects, their tabs and panes, what each pane shows (terminals with their live directory and foreground process, agent conversations), and which pane shows you.',
    input: {},
    readOnly: true,
    run: async () =>
      JSON.stringify(describeWorkspace(services.workspace.state, services.terminals, conversationId), null, 2),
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
      'Open a new terminal in your project, started in the project root, without taking the focus from the user. It opens next to your pane ("right" or "below"), or in a new tab ("tab", also used when your conversation is not shown). Returns the ids of the terminal and its pane.',
    input: { placement: z.enum(['right', 'below', 'tab']).default('right') },
    readOnly: false,
    run: async ({ placement }) => {
      const ids = {
        paneId: PaneId.parse(services.newId()),
        splitId: SplitId.parse(services.newId()),
        terminalId: TerminalId.parse(services.newId()),
        tabId: services.newId(),
      };
      await services.workspace.update((state) => openTerminalEvents(state, conversationId, placement, ids));
      return JSON.stringify({ terminalId: ids.terminalId, paneId: ids.paneId });
    },
  }),
  defineTool({
    name: 'get_setup_script',
    description: `Read the worktree setup script of your project (of its main project when you work in a worktree). ${SETUP_SCRIPT_USE} Returns the script and its project; an empty script means none.`,
    input: {},
    readOnly: true,
    run: async () => {
      const owner = setupScriptOwner(services.workspace.state, conversationId);
      return JSON.stringify({
        projectId: owner.id,
        projectName: owner.name,
        setupScript: owner.worktreeSettings.setupScript,
      });
    },
  }),
  defineTool({
    name: 'set_setup_script',
    description: `Set the worktree setup script of your project (of its main project when you work in a worktree), replacing the current one; an empty script removes it. ${SETUP_SCRIPT_USE} Use it when a new worktree lacks git-ignored files the project needs, after reading the current script with get_setup_script so you keep what it already does. It applies to worktrees created afterwards.`,
    input: { setupScript: z.string().max(8000) },
    readOnly: false,
    run: async ({ setupScript }) => {
      const owner = setupScriptOwner(services.workspace.state, conversationId);
      await services.worktrees().setSettings(owner.id, { ...owner.worktreeSettings, setupScript });
      return JSON.stringify({ projectId: owner.id, projectName: owner.name, setupScript });
    },
  }),
  defineTool({
    name: 'read_terminal',
    description:
      'Read the text on the screen of a mipa terminal: the last lines, including scrollback, without colours. Terminal ids come from get_workspace or open_terminal.',
    input: {
      terminalId: z.string().min(1),
      lines: z.number().int().min(1).max(MAX_SCREEN_LINES).default(DEFAULT_SCREEN_LINES),
    },
    readOnly: true,
    run: async ({ terminalId, lines }) => {
      const text = services.terminals.screenText(TerminalId.parse(terminalId), lines);
      return text === '' ? '(the screen is empty)' : text;
    },
  }),
];
