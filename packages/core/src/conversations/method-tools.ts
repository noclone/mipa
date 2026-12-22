import { type MethodName, methods, type ParsedMethodParams, type WorkspaceState } from '@mipa/protocol';
import { z } from 'zod';
import type { ClientMethodName, MethodRunner, ServiceMethodName } from '../method-runner';
import { requireProject } from '../tabs';
import type { Workspace } from '../workspace';
import type { AgentTool } from './agent-tools';
import { callerPane, callerProjectId, type ToolCaller } from './tool-caller';

interface ExposedMethod {
  readonly description: string;
  readonly access: 'read' | 'write';
}

interface ExcludedMethod {
  readonly excluded: string;
}

type MethodExposure = {
  readonly [M in MethodName]: M extends ClientMethodName ? ExcludedMethod : ExposedMethod | ExcludedMethod;
};

const STREAM = 'streams to a connected client, which an agent is not';
const BASE64_IMAGE = 'carries an image as base64 data, which an agent cannot use';
const EXTERNAL = 'serves these tools to the agents that mipa does not run';
const HUMAN_ONLY = 'only the user answers the requests of agents';
const ids = 'Ids come from get_state.';

const read = (description: string): ExposedMethod => ({ description, access: 'read' });
const write = (description: string): ExposedMethod => ({ description, access: 'write' });
const excluded = (reason: string): ExcludedMethod => ({ excluded: reason });

export const METHOD_EXPOSURE: MethodExposure = {
  'project.add': write(
    'Add a folder of this computer as a mipa project, optionally in a group, and make it the active project. Returns its id.',
  ),
  'project.rename': write(`Rename a project. ${ids}`),
  'project.setBaseRef': write(
    'Pin the base a project compares its branch with (a ref such as origin/main), or null to go back to the default base.',
  ),
  'project.remove': write(
    'Remove a project from mipa, with its worktree projects, tabs and conversations. Its files stay on disk. A worktree is removed with worktree_delete instead.',
  ),
  'project.move': write('Move a project into a group (null for ungrouped) at an index, the end by default.'),
  'project.activate': write('Make a project the one shown in the mipa window, or null to show none.'),
  'todo.add': excluded('served by the todo_add tool'),
  'todo.update': excluded('served by the todo_update tool'),
  'todo.remove': write('Delete an item of the TODO list of a project.'),
  'todo.setSettings': write(
    'Set the TODO settings of a project: whenAgentsFinish is the instruction sent to the coordinator when every agent it started has finished.',
  ),
  'todoImage.attach': excluded(BASE64_IMAGE),
  'todoImage.remove': write('Remove an image attached to a TODO item.'),
  'todoImage.read': excluded(`${BASE64_IMAGE}; todo_list gives the path of each image`),
  'agents.workOnTodos': write(
    'Start a coordinator agent on the open TODO items of a project, as the Work on TODO button does. Returns its conversation id.',
  ),
  'group.setAgent': write(
    'Set the agent settings of a group, which the agents of its projects run with: system prompt, environment variables, permission mode, model, allowed and denied tool rules.',
  ),
  'group.create': write('Create a group of projects, or a subgroup of a top-level group, at an index. Returns its id.'),
  'group.rename': write('Rename a group.'),
  'group.delete': write('Delete a group; its projects and subgroups move to its parent level.'),
  'group.move': write('Move a group to an index among its siblings.'),
  'tab.create': write('Open a new tab in a project, with an empty launcher pane. Returns the ids of the tab and pane.'),
  'tab.close': write(
    'Close a tab and its panes. Terminals in it are killed; conversations in it keep existing and can be shown again.',
  ),
  'tab.rename': write('Rename a tab, or null to go back to its automatic name.'),
  'tab.move': write('Move a tab to an index within its project.'),
  'tab.join': write(
    'Move the whole layout of a tab next to a pane of another tab of its project, on a side of it. The emptied tab closes.',
  ),
  'tab.activate': write('Show a tab and make its project the active one.'),
  'pane.split': write('Split a pane in two, "row" side by side or "column" stacked. Returns the id of the new pane.'),
  'pane.close': write('Close a pane. A terminal in it is killed; a conversation in it keeps existing.'),
  'pane.focus': write('Give the focus to a pane, showing its tab and project.'),
  'pane.focusNeighbor': write('Give the focus to the pane next to a pane in a direction. Returns that pane, if any.'),
  'pane.swap': write('Swap a pane with its neighbour in a direction.'),
  'pane.resize': write('Grow a pane towards a direction by a fraction of its split (0.05 by default).'),
  'pane.toggleZoom': write('Zoom a pane to fill its tab, or unzoom it.'),
  'pane.sendToTab': write('Move a pane to another tab of its project, or to a new tab with null. Returns the tab.'),
  'pane.move': write('Move a pane next to another pane, on a side of it.'),
  'pane.openConversation': write(
    'Show a conversation in a pane, or start a new one there with null. Returns the conversation id.',
  ),
  'pane.switchConversation': write('Show another conversation in a pane that shows a conversation.'),
  'pane.openTerminal': write('Start a terminal in a launcher pane. Returns the terminal id.'),
  'split.setWeights': write('Set the relative sizes of the children of a split.'),
  'conversation.rename': write('Rename a conversation, or null to go back to its automatic title.'),
  'conversation.show': write('Show a conversation, opening a pane for it when no pane shows it. Returns the pane.'),
  'conversation.move': write('Move a conversation to another project. Returns the pane that shows it.'),
  'conversation.attach': excluded(STREAM),
  'conversation.detach': excluded(STREAM),
  'conversation.prompt': write(
    'Send a message to an agent conversation. While it works the message is queued, unless steer is true.',
  ),
  'conversation.queueSend': write('Send a queued message of a conversation now.'),
  'conversation.queueSendAll': write(
    'Send the queued messages of an idle conversation now, combined into one message.',
  ),
  'conversation.queueEditing': excluded('locks the queue for the text box of a connected client'),
  'conversation.queueEdit': write('Change the text of a queued message of a conversation.'),
  'conversation.queueDelete': write('Delete a queued message of a conversation.'),
  'conversation.queueMove': write('Move a queued message before another one, or to the end with null.'),
  'conversation.queueResume': write('Resume sending the queued messages of a conversation after a Stop paused them.'),
  'conversation.queueClear': write('Delete every queued message of a conversation.'),
  'conversation.fork': write(
    'Fork a conversation into a new one, in a new tab or to the right of it, optionally sending it a first message. Returns the new conversation id.',
  ),
  'conversation.mcpServers': read('List the MCP servers of a running conversation and their status.'),
  'conversation.mcpToggle': write('Enable or disable an MCP server of a running conversation.'),
  'conversation.mcpReconnect': write('Reconnect an MCP server of a running conversation.'),
  'conversation.mcpSignIn': write(
    'Start signing in to an MCP server of a running conversation. Returns the page the user opens to authorize, or null when no page is needed.',
  ),
  'conversation.clipboard': read('List what an agent conversation copied to the clipboard.'),
  'conversation.dismissReminder': write('Dismiss the reminder shown in a conversation.'),
  'conversation.clipboardText': read('Read the text of an entry of the clipboard list of a conversation.'),
  'restart.resume': write('Resume conversations that a restart of mipa interrupted.'),
  'restart.dismiss': write('Dismiss the restart notice of conversations without resuming them.'),
  'conversation.continueInterrupted': write('Continue a conversation that a restart of mipa interrupted.'),
  'conversation.interrupt': write('Stop the current turn of an agent conversation.'),
  'conversation.image': excluded(BASE64_IMAGE),
  'conversation.answerPermission': excluded(HUMAN_ONLY),
  'conversation.answerQuestion': excluded(HUMAN_ONLY),
  'conversation.listExternal': read(
    'List the Claude sessions of the mipa projects that are not mipa conversations yet, which conversation_import brings in.',
  ),
  'conversation.import': write(
    'Import a Claude session into a project as a conversation, in a pane or a new tab. Returns its id and pane.',
  ),
  'conversation.setModel': write('Set the model of a conversation, or null for the default model.'),
  'conversation.setEffort': write('Set the reasoning effort of a conversation, or null for the default.'),
  'settings.update': write(
    'Replace the mipa settings. Read the current ones with get_state and send them back with your changes.',
  ),
  'conversation.setPermissionMode': excluded('only the user changes the permission mode of an agent'),
  'conversation.setRemoteControl': write('Turn on or off the remote control of a conversation from claude.ai.'),
  'conversation.markSeen': write('Mark a conversation as seen, clearing its attention marker.'),
  'conversation.rewindPreview': read('List the files a rewind of a conversation to a message would restore.'),
  'conversation.rewind': write(
    'Rewind a conversation to before a message: its conversation, its files, or both. Returns the text of that message.',
  ),
  'files.list': read('List a folder of a project, relative to its root ("" for the root).'),
  'files.find': read('Find files of a project by a fuzzy query on their path.'),
  'files.watch': excluded(STREAM),
  'files.read': excluded('agents read files with their own tools'),
  'files.write': excluded('agents edit files with their own tools'),
  'git.status': read(
    'Git status of a project: branch, upstream, operation in progress, changes, conflicts, and the changes inside its submodules.',
  ),
  'git.watch': excluded(STREAM),
  'git.diff': read(
    'Diff of a project for a target: a file or a whole section (changes or staged), a commit or one of its files, a branch against its base or one of its files, the changes inside a submodule or one of its files. A submodule whose commit changed is shown as its two commits, with the commits between them.',
  ),
  'git.stage': write('Stage paths of a project.'),
  'git.resolveConflict': write('Resolve a conflicted path of a project.'),
  'git.unstage': write('Unstage paths of a project.'),
  'git.discard': write('Discard the changes of paths of a project, in a section (changes or staged).'),
  'git.commit': write('Commit the staged changes of a project with a message.'),
  'git.log': read('Commit history of a project: all refs, HEAD, or some refs, one page at a time.'),
  'git.refs': read('List the refs of a project matching a query.'),
  'git.commitFiles': read('List the files a commit of a project changed.'),
  'git.checkout': write('Check out a commit of a project, detaching HEAD.'),
  'git.checkoutBranch': write('Check out a branch of a project. Returns the new HEAD.'),
  'git.createBranch': write('Create a branch at a commit of a project.'),
  'git.applyCommit': write('Cherry-pick or revert a commit onto the current branch of a project.'),
  'git.sequencer': write('Continue or abort the merge, rebase, cherry-pick or revert in progress in a project.'),
  'git.rebaseStep': read('Inspect the rebase in progress in a project: the step it stopped at and why.'),
  'git.rebaseContinue': write('Continue the rebase in progress in a project from the step git_rebase_step returned.'),
  'merge.open': write('Open the merge editor for a conflicted path of a project. Returns its tab.'),
  'git.mergeSides': read('Read both sides and the base of a conflicted path of a project.'),
  'git.applyMerge': write('Write the merged text of a conflicted path of a project, and stage it by default.'),
  'git.localBranches': read('List the local branches of a project.'),
  'git.remoteBranches': read('List the remote branches of a project matching a query.'),
  'git.switchBranch': write('Switch a project to a local, remote or new branch.'),
  'git.defaultBaseRef': read('The base a project compares its branch with when none is pinned.'),
  'git.branchCompare': read('Compare the branch of a project with a base: ahead, behind, merge base.'),
  'git.searchBaseRefs': read('Find refs a project can compare its branch with.'),
  'git.branchCommits': read('List the commits of the branch of a project that a base does not have.'),
  'git.branchFiles': read('List the files changed between a merge base and a head of a project.'),
  'git.lineTotals': read('Count the lines added and deleted in a project since a merge base.'),
  'git.rebaseOntoBase': write('Rebase the branch of a project onto a base.'),
  'git.remote': write('Push, force push, publish, pull, fast-forward, fetch or sync the branch of a project.'),
  'graph.open': write('Open the commit graph of a project in a tab. Returns the tab.'),
  'explorer.open': write(
    'Open the file explorer of a project in a tab, with the tree beside an editor of the selected file. Returns the tab.',
  ),
  'diff.open': write('Open a diff of a project in a tab, as a preview unless keep is true. Returns the tab.'),
  'tab.keep': write('Keep a preview tab, so the next preview does not replace it.'),
  'terminal.attach': excluded(STREAM),
  'terminal.detach': excluded(STREAM),
  'terminal.inspect': read('The foreground process of a terminal.'),
  'terminal.commands': excluded('served by the read_terminal tool'),
  'terminal.input': write('Type text into a terminal, as keystrokes (end a command with "\\r").'),
  'terminal.resize': excluded('the size of a terminal follows its pane in the window'),
  'tools.list': excluded(EXTERNAL),
  'tools.call': excluded(EXTERNAL),
  'worktree.context': read('What the creation of a worktree of a project starts from: repository, default base.'),
  'worktree.create': write(
    'Create a git worktree of a project as a new mipa project, on a new or existing branch, optionally running the setup script. Returns its project id.',
  ),
  'worktree.dismissCreation': write('Dismiss the notice of a worktree creation.'),
  'worktree.loss': read('What deleting a worktree would lose: uncommitted changes, commits only it has.'),
  'worktree.delete': write(
    'Delete a worktree: its folder on disk, its mipa project, and its branch when merged. force deletes it even with changes or unmerged commits.',
  ),
  'worktree.deleteBranch': write('Delete a branch kept after its worktree was deleted.'),
  'worktree.setNote': write('Set the note of a worktree project.'),
  'worktree.setSettings': write(
    'Set the worktree settings of a project: setup and archive scripts, when to run the setup, default base.',
  ),
  'worktree.runCleanup': write(
    'Run the worktree cleanup now, with the rules of the cleanup settings (merged, unchanged, inactive worktrees). Busy worktrees are skipped.',
  ),
};

export const methodToolName = (method: MethodName): string =>
  method.replace('.', '_').replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const YOUR_OWN = 'This would end your own conversation, so mipa refuses it from you; ask the user to do it in mipa.';
const YOUR_TERMINAL =
  'This acts on the terminal you run in, so mipa refuses it from you; ask the user to do it in mipa.';
const DESTRUCTIVE =
  'This can delete work for good, so mipa refuses it from an agent it does not run. Do not do it another way: ask the user to do it in the mipa window.';

type Check<Caller> = (state: WorkspaceState, caller: Caller, params: Record<string, unknown>) => boolean;
type Checks<Caller> = Partial<Record<ServiceMethodName, Check<Caller>>>;

const callerProject = (state: WorkspaceState, caller: ToolCaller) =>
  requireProject(state, callerProjectId(state, caller));

const ENDS_CONVERSATION: Checks<Extract<ToolCaller, { kind: 'conversation' }>> = {
  'project.remove': (state, caller, { projectId }) => {
    const project = callerProject(state, caller);
    return project.id === projectId || project.worktree?.parentId === projectId;
  },
  'worktree.delete': (state, caller, { projectId }) => callerProject(state, caller).id === projectId,
  'conversation.rewind': (_state, { conversationId }, params) => params.conversationId === conversationId,
};

const ACTS_ON_TERMINAL: Checks<Extract<ToolCaller, { kind: 'terminal' }>> = {
  'pane.close': (state, caller, { paneId }) => callerPane(state, caller)?.pane.id === paneId,
  'tab.close': (state, caller, { tabId }) => callerPane(state, caller)?.location.tab.id === tabId,
  'terminal.input': (_state, { terminalId }, params) => params.terminalId === terminalId,
};

const DELETES_WORK: Checks<ToolCaller> = {
  'project.remove': () => true,
  'worktree.delete': () => true,
  'worktree.deleteBranch': () => true,
  'worktree.runCleanup': () => true,
  'git.discard': () => true,
  'git.remote': (_state, _caller, { action }) => action === 'forcePush',
  'conversation.rewind': (_state, _caller, { files }) => files === true,
};

const refusal = (
  state: WorkspaceState,
  caller: ToolCaller,
  method: ServiceMethodName,
  params: Record<string, unknown>,
): string | null => {
  if (caller.kind === 'conversation') {
    return ENDS_CONVERSATION[method]?.(state, caller, params) === true ? YOUR_OWN : null;
  }
  if (DELETES_WORK[method]?.(state, caller, params) === true) {
    return DESTRUCTIVE;
  }
  return caller.kind === 'terminal' && ACTS_ON_TERMINAL[method]?.(state, caller, params) === true
    ? YOUR_TERMINAL
    : null;
};

export interface MethodToolServices {
  readonly workspace: Workspace;
  runner(): Pick<MethodRunner, 'run'>;
}

const exposedMethods = (): [ServiceMethodName, ExposedMethod][] =>
  Object.entries(METHOD_EXPOSURE).flatMap(([method, exposure]) =>
    'excluded' in exposure ? [] : [[method as ServiceMethodName, exposure]],
  );

const methodTool = (
  services: MethodToolServices,
  caller: ToolCaller,
  method: ServiceMethodName,
  exposure: ExposedMethod,
): AgentTool => {
  const schema = methods[method].params;
  return {
    name: methodToolName(method),
    description: exposure.description,
    input: schema.shape,
    readOnly: exposure.access === 'read',
    run: async (input) => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        throw new Error(z.prettifyError(parsed.error));
      }
      const refused = refusal(services.workspace.state, caller, method, parsed.data);
      if (refused !== null) {
        throw new Error(refused);
      }
      return JSON.stringify(
        await services.runner().run(method, parsed.data as ParsedMethodParams<typeof method>),
        null,
        2,
      );
    },
  };
};

export const createMethodTools = (services: MethodToolServices, caller: ToolCaller): AgentTool[] =>
  exposedMethods().map(([method, exposure]) => methodTool(services, caller, method, exposure));
