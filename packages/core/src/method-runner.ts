import type { MethodName, MethodResult, ParsedMethodParams, WorkspaceMethodName } from '@mipa/protocol';
import type { ConversationClient, ConversationService } from './conversations/manager';
import type { ExternalToolsApi } from './external-tools';
import type { FileService, FilesClient } from './files';
import type { GitClient, GitService } from './git';
import type { TerminalClient, TerminalService } from './terminals';
import type { TodoImageStore } from './todos/todo-images';
import type { TodoWork } from './todos/todo-work';
import type { Workspace } from './workspace';
import type { WorktreeService } from './worktrees/service';

export type AgentsApi = Pick<TodoWork, 'workOnTodos'>;

export type TodoImagesApi = Pick<TodoImageStore, 'attach' | 'remove' | 'read'>;

export type WorktreeApi = Pick<
  WorktreeService,
  | 'creations'
  | 'subscribe'
  | 'subscribeForgotten'
  | 'context'
  | 'create'
  | 'dismissCreation'
  | 'loss'
  | 'delete'
  | 'deleteBranch'
  | 'setNote'
  | 'setSettings'
  | 'runCleanup'
>;

export interface CoreServices {
  readonly workspace: Workspace;
  readonly terminals: TerminalService;
  readonly conversations: ConversationService;
  readonly files: FileService;
  readonly git: GitService;
  readonly worktrees: WorktreeApi;
  readonly agents: AgentsApi;
  readonly todoImages: TodoImagesApi;
  readonly externalTools: ExternalToolsApi;
}

export const CLIENT_METHOD_NAMES = [
  'terminal.attach',
  'terminal.detach',
  'conversation.attach',
  'conversation.detach',
  'conversation.queueEditing',
  'files.watch',
  'git.watch',
] as const satisfies readonly MethodName[];

export type ClientMethodName = (typeof CLIENT_METHOD_NAMES)[number];

export type ServiceMethodName = Exclude<MethodName, ClientMethodName>;

export const isClientMethodName = (name: MethodName): name is ClientMethodName =>
  (CLIENT_METHOD_NAMES as readonly MethodName[]).includes(name);

export interface MethodClients {
  readonly terminal: TerminalClient;
  readonly conversation: ConversationClient;
  readonly files: FilesClient;
  readonly git: GitClient;
}

type ClientHandler<M extends ClientMethodName> = (
  clients: MethodClients,
  params: ParsedMethodParams<M>,
) => MethodResult<M> | Promise<MethodResult<M>>;

type Handler<M extends MethodName> = (params: ParsedMethodParams<M>) => MethodResult<M> | Promise<MethodResult<M>>;

type OwnHandlerName = Exclude<ServiceMethodName, WorkspaceMethodName>;

const clientHandlers = ({
  terminals,
  conversations,
  files,
  git,
}: CoreServices): { [M in ClientMethodName]: ClientHandler<M> } => ({
  'terminal.attach': (clients, { terminalId }) => terminals.attach(terminalId, clients.terminal),
  'terminal.detach': (clients, { terminalId }) => {
    terminals.detach(terminalId, clients.terminal);
    return {};
  },
  'conversation.attach': (clients, { conversationId }) => conversations.attach(conversationId, clients.conversation),
  'conversation.detach': (clients, { conversationId }) => {
    conversations.detach(conversationId, clients.conversation);
    return {};
  },
  'conversation.queueEditing': async (clients, { conversationId, messageId }) => {
    await conversations.queueEditing(conversationId, messageId, clients.conversation);
    return {};
  },
  'files.watch': (clients, { projectId, paths, files: watchedFiles }) => {
    files.watch(clients.files, projectId, paths, watchedFiles);
    return {};
  },
  'git.watch': (clients, { projectId }) => {
    git.watch(clients.git, projectId);
    return {};
  },
});

const ownHandlers = ({
  terminals,
  conversations,
  files,
  git,
  worktrees,
  agents,
  todoImages,
  externalTools,
}: CoreServices): { [M in OwnHandlerName]: Handler<M> } => ({
  'terminal.inspect': ({ terminalId }) => terminals.inspect(terminalId),
  'terminal.commands': ({ terminalId, limit }) => terminals.commands(terminalId, limit),
  'terminal.input': ({ terminalId, data }) => {
    terminals.input(terminalId, data);
    return {};
  },
  'terminal.resize': ({ terminalId, cols, rows }) => {
    terminals.resize(terminalId, cols, rows);
    return {};
  },

  'files.list': async ({ projectId, path }) => ({ entries: await files.list(projectId, path) }),
  'files.find': ({ projectId, query }) => files.find(projectId, query),
  'files.read': async ({ projectId, path }) => ({ content: await files.read(projectId, path) }),
  'files.write': async ({ projectId, path, text, version }) => ({
    outcome: await files.write(projectId, path, text, version),
  }),

  'git.status': async ({ projectId }) => ({ status: await git.status(projectId) }),
  'git.diff': async ({ projectId, target }) => ({ files: await git.diff(projectId, target) }),
  'git.stage': async ({ projectId, paths }) => {
    await git.stage(projectId, paths);
    return {};
  },
  'git.resolveConflict': async ({ projectId, path, resolution }) => {
    await git.resolveConflict(projectId, path, resolution);
    return {};
  },
  'git.unstage': async ({ projectId, paths }) => {
    await git.unstage(projectId, paths);
    return {};
  },
  'git.discard': async ({ projectId, section, paths }) => {
    await git.discard(projectId, section, paths);
    return {};
  },
  'git.commit': async ({ projectId, message }) => {
    await git.commit(projectId, message);
    return {};
  },
  'git.log': async ({ projectId, scope, skip, limit }) => ({ history: await git.log(projectId, scope, skip, limit) }),
  'git.refs': async ({ projectId, query }) => ({ refs: await git.refs(projectId, query) }),
  'git.commitFiles': async ({ projectId, commit }) => ({ files: await git.commitFiles(projectId, commit) }),
  'git.checkout': async ({ projectId, commit }) => {
    await git.checkout(projectId, commit);
    return {};
  },
  'git.checkoutBranch': async ({ projectId, ref }) => ({ head: await git.checkoutBranch(projectId, ref) }),
  'git.createBranch': async ({ projectId, commit, name }) => {
    await git.createBranch(projectId, commit, name);
    return {};
  },
  'git.applyCommit': async ({ projectId, commit, action }) => ({
    outcome: await git.applyCommit(projectId, commit, action),
  }),
  'git.mergeSides': async ({ projectId, path }) => ({ sides: await git.mergeSides(projectId, path) }),
  'git.applyMerge': async ({ projectId, path, text, stage }) => {
    await git.applyMerge(projectId, path, text, stage);
    return {};
  },
  'git.localBranches': async ({ projectId }) => ({ branches: await git.localBranches(projectId) }),
  'git.remoteBranches': async ({ projectId, query, limit }) => ({
    branches: await git.remoteBranches(projectId, query, limit),
  }),
  'git.switchBranch': async ({ projectId, target }) => ({ outcome: await git.switchBranch(projectId, target) }),
  'git.defaultBaseRef': async ({ projectId }) => await git.defaultBaseRef(projectId),
  'git.branchCompare': async ({ projectId, baseRef }) => ({ compare: await git.branchCompare(projectId, baseRef) }),
  'git.searchBaseRefs': async ({ projectId, query, limit }) => ({
    refs: await git.searchBaseRefs(projectId, query, limit),
  }),
  'git.branchCommits': async ({ projectId, baseRef, limit }) => await git.branchCommits(projectId, baseRef, limit),
  'git.branchFiles': async ({ projectId, mergeBase, head }) => ({
    files: await git.branchFiles(projectId, mergeBase, head),
  }),
  'git.lineTotals': async ({ projectId, mergeBase }) => ({ totals: await git.lineTotals(projectId, mergeBase) }),
  'git.rebaseOntoBase': async ({ projectId, baseRef }) => ({
    outcome: await git.rebaseOntoBase(projectId, baseRef),
  }),
  'git.remote': async ({ projectId, action }) => ({ outcome: await git.remote(projectId, action) }),
  'git.rebaseStep': async ({ projectId }) => ({ inspection: await git.rebaseStep(projectId) }),
  'git.rebaseContinue': async ({ projectId, expected }) => ({
    result: await git.rebaseContinue(projectId, expected),
  }),
  'git.sequencer': async ({ projectId, operation, action, identity }) => ({
    outcome: await git.sequencer(projectId, operation, action, identity),
  }),

  'tools.list': ({ terminalId }) => externalTools.list(terminalId),
  'tools.call': ({ terminalId, name, input }) => externalTools.call(terminalId, name, input),

  'agents.workOnTodos': ({ projectId }) => agents.workOnTodos(projectId),

  'todoImage.attach': async ({ projectId, todoId, images }) => ({
    imageIds: await todoImages.attach(projectId, todoId, images),
  }),
  'todoImage.remove': async ({ projectId, todoId, imageId }) => {
    await todoImages.remove(projectId, todoId, imageId);
    return {};
  },
  'todoImage.read': ({ projectId, todoId, imageId }) => todoImages.read(projectId, todoId, imageId),

  'worktree.context': ({ parentId }) => worktrees.context(parentId),
  'worktree.create': (request) => worktrees.create(request),
  'worktree.dismissCreation': ({ creationId }) => {
    worktrees.dismissCreation(creationId);
    return {};
  },
  'worktree.loss': ({ projectId }) => worktrees.loss(projectId),
  'worktree.delete': async ({ projectId, force }) => ({ outcome: await worktrees.delete(projectId, force) }),
  'worktree.deleteBranch': async ({ parentId, branch }) => {
    await worktrees.deleteBranch(parentId, branch);
    return {};
  },
  'worktree.setNote': async ({ projectId, note }) => {
    await worktrees.setNote(projectId, note);
    return {};
  },
  'worktree.setSettings': async ({ projectId, settings }) => {
    await worktrees.setSettings(projectId, settings);
    return {};
  },
  'worktree.runCleanup': async () => ({ report: await worktrees.runCleanup() }),

  'conversation.prompt': async ({ conversationId, text, attachments, steer }) => {
    await conversations.prompt(conversationId, { text, attachments }, steer);
    return {};
  },
  'conversation.queueSend': async ({ conversationId, messageId }) => {
    await conversations.queueSend(conversationId, messageId);
    return {};
  },
  'conversation.queueSendAll': async ({ conversationId }) => {
    await conversations.queueSendAll(conversationId);
    return {};
  },
  'conversation.queueEdit': async ({ conversationId, messageId, text }) => {
    await conversations.queueEdit(conversationId, messageId, text);
    return {};
  },
  'conversation.queueDelete': async ({ conversationId, messageId }) => {
    await conversations.queueDelete(conversationId, messageId);
    return {};
  },
  'conversation.queueMove': async ({ conversationId, messageId, beforeId }) => {
    await conversations.queueMove(conversationId, messageId, beforeId);
    return {};
  },
  'conversation.queueResume': async ({ conversationId }) => {
    await conversations.queueResume(conversationId);
    return {};
  },
  'conversation.queueClear': async ({ conversationId }) => {
    await conversations.queueClear(conversationId);
    return {};
  },
  'conversation.clipboard': async ({ conversationId }) => ({ entries: await conversations.clipboard(conversationId) }),
  'conversation.dismissReminder': ({ conversationId }) => {
    conversations.dismissReminder(conversationId);
    return {};
  },
  'conversation.clipboardText': async ({ conversationId, entryId }) => ({
    text: await conversations.clipboardText(conversationId, entryId),
  }),
  'restart.resume': async ({ conversationIds }) => {
    await conversations.resumeAfterRestart(conversationIds);
    return {};
  },
  'restart.dismiss': ({ conversationIds }) => {
    conversations.dismissRestart(conversationIds);
    return {};
  },
  'conversation.continueInterrupted': async ({ conversationId }) => {
    await conversations.continueInterrupted(conversationId);
    return {};
  },
  'conversation.interrupt': async ({ conversationId }) => {
    await conversations.interrupt(conversationId);
    return {};
  },
  'conversation.answerPermission': ({ conversationId, requestId, answer }) => {
    conversations.answerPermission(conversationId, requestId, answer);
    return {};
  },
  'conversation.answerQuestion': ({ conversationId, requestId, answer }) => {
    conversations.answerQuestion(conversationId, requestId, answer);
    return {};
  },
  'conversation.listExternal': async () => ({ sessions: await conversations.listExternal() }),
  'conversation.fork': ({ conversationId, placement, prompt }) => conversations.fork(conversationId, placement, prompt),
  'conversation.mcpServers': async ({ conversationId }) => ({
    servers: await conversations.mcpServers(conversationId),
  }),
  'conversation.mcpToggle': async ({ conversationId, name, enabled }) => {
    await conversations.mcpToggle(conversationId, name, enabled);
    return {};
  },
  'conversation.mcpReconnect': async ({ conversationId, name }) => {
    await conversations.mcpReconnect(conversationId, name);
    return {};
  },
  'conversation.mcpSignIn': async ({ conversationId, name }) => ({
    url: await conversations.mcpSignIn(conversationId, name),
  }),
  'conversation.import': ({ projectId, sessionId, paneId }) =>
    conversations.importSession(projectId, sessionId, paneId),
  'conversation.setModel': async ({ conversationId, model }) => {
    await conversations.setModel(conversationId, model);
    return {};
  },
  'conversation.setEffort': async ({ conversationId, effort }) => {
    await conversations.setEffort(conversationId, effort);
    return {};
  },
  'conversation.setRemoteControl': async ({ conversationId, enabled }) => {
    await conversations.setRemoteControl(conversationId, enabled);
    return {};
  },
  'conversation.setPermissionMode': async ({ conversationId, mode }) => {
    await conversations.setPermissionMode(conversationId, mode);
    return {};
  },
  'conversation.markSeen': ({ conversationId }) => {
    conversations.markSeen(conversationId);
    return {};
  },
  'conversation.image': ({ conversationId, itemId, index }) => conversations.image(conversationId, itemId, index),
  'conversation.rewindPreview': async ({ conversationId, messageId }) => ({
    files: await conversations.rewindPreview(conversationId, messageId),
  }),
  'conversation.rewind': ({ conversationId, messageId, conversation, files: rewindFiles }) =>
    conversations.rewind(conversationId, messageId, { conversation, files: rewindFiles }),
});

export interface MethodRunner {
  run<M extends ServiceMethodName>(method: M, params: ParsedMethodParams<M>): Promise<MethodResult<M>>;
  runWithClients<M extends ClientMethodName>(
    method: M,
    params: ParsedMethodParams<M>,
    clients: MethodClients,
  ): Promise<MethodResult<M>>;
}

export const createMethodRunner = (services: CoreServices): MethodRunner => {
  const own = ownHandlers(services);
  const withClients = clientHandlers(services);
  const isOwn = (method: ServiceMethodName): method is OwnHandlerName => Object.hasOwn(own, method);
  return {
    run: async (method, params) => {
      if (isOwn(method)) {
        return (await (own[method] as Handler<typeof method>)(
          params as ParsedMethodParams<typeof method>,
        )) as MethodResult<typeof method>;
      }
      return services.workspace.execute(
        method as WorkspaceMethodName,
        params as ParsedMethodParams<WorkspaceMethodName>,
      ) as Promise<MethodResult<typeof method>>;
    },
    runWithClients: async (method, params, clients) =>
      await (withClients[method] as ClientHandler<typeof method>)(clients, params),
  };
};
