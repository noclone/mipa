import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { type ConversationId, type ConversationStatus, Name, type ProjectId } from '@mipa/protocol';
import { type AgentTool, createAgentTools } from './conversations/agent-tools';
import { ClaudeProvider } from './conversations/claude-provider';
import { ClipboardLog } from './conversations/clipboard-log';
import { shimEnvironment, writeShims } from './conversations/clipboard-shims';
import { createConversationTools } from './conversations/conversation-tools';
import { InterruptionLog } from './conversations/interruptions';
import { ConversationManager } from './conversations/manager';
import { createMethodTools } from './conversations/method-tools';
import type { AgentProvider } from './conversations/provider';
import { QueuedMessageStore } from './conversations/queued-messages';
import type { ToolCaller } from './conversations/tool-caller';
import { childEnvironment, findExecutable } from './environment';
import { createExternalTools } from './external-tools';
import { FileManager } from './files';
import { GitManager } from './git';
import { type CoreServices, createMethodRunner, type MethodRunner } from './method-runner';
import { corePidPath, coreSocketPath, type DaemonPaths } from './paths';
import { type LoadedWorkspace, loadWorkspace, WorkspaceStore } from './persistence';
import { type BridgeClient, createRemoteControl, type RemoteConversations } from './remote-control';
import { type CoreServer, listen } from './server';
import { writeShellIntegration } from './shell-integration';
import { SleepGuard, type SleepInhibitor } from './sleep/sleep-guard';
import { systemdInhibitor } from './sleep/systemd-inhibitor';
import { TerminalHistoryStore } from './terminal-history';
import { TerminalManager } from './terminals';
import { AgentFollowUp } from './todos/agent-follow-up';
import { TodoImageStore } from './todos/todo-images';
import { createTodoTools } from './todos/todo-tools';
import { TodoWork } from './todos/todo-work';
import { Workspace } from './workspace';
import { AgentFolders } from './worktrees/agent-folders';
import { projectBusy } from './worktrees/busy';
import { WorktreeService } from './worktrees/service';
import { commonDirectory } from './worktrees/worktree-git';

export interface RunningDaemon {
  readonly socketPath: string;
  readonly loaded: LoadedWorkspace;
  stop(): Promise<void>;
}

export class AlreadyRunningError extends Error {
  override readonly name = 'AlreadyRunningError';
}

const MAX_SOCKET_PATH_BYTES = 107;

const ensurePrivateDirectory = async (directory: string): Promise<void> => {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await stat(directory);
  if (info.uid !== process.getuid?.()) {
    throw new Error(`${directory} belongs to another user`);
  }
  if ((info.mode & 0o077) !== 0) {
    await chmod(directory, 0o700);
  }
};

const acquireLock = (runtimeDir: string): Promise<net.Server> => {
  const digest = createHash('sha256').update(runtimeDir).digest('hex').slice(0, 32);
  const lock = net.createServer((socket) => socket.destroy());
  return new Promise((resolve, reject) => {
    lock.once('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'EADDRINUSE' ? new AlreadyRunningError(`a mipa core already runs for ${runtimeDir}`) : error,
      );
    });
    lock.listen(`\0mipa-core-${digest}`, () => resolve(lock));
  });
};

const claudeProvider = (): AgentProvider => {
  const env = childEnvironment(process.env);
  return new ClaudeProvider({
    executable: () => findExecutable('claude', env.PATH),
    env,
    newId: randomUUID,
  });
};

export const startDaemon = async (
  paths: DaemonPaths,
  log: (message: string) => void = (message) => console.error(message),
  provider: AgentProvider = claudeProvider(),
  bridgeClient?: BridgeClient,
  sleepInhibitor: SleepInhibitor = systemdInhibitor({
    executable: () => findExecutable('systemd-inhibit', process.env.PATH),
    log,
  }),
): Promise<RunningDaemon> => {
  const socketPath = coreSocketPath(paths.runtimeDir);
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(`socket path ${socketPath} exceeds the ${MAX_SOCKET_PATH_BYTES}-byte limit of Unix sockets`);
  }
  await ensurePrivateDirectory(paths.runtimeDir);
  await ensurePrivateDirectory(paths.stateDir);
  const lock = await acquireLock(paths.runtimeDir);
  try {
    const workspaceFile = path.join(paths.stateDir, 'workspace.json');
    const loaded = await loadWorkspace(workspaceFile);
    if (loaded.status === 'recovered') {
      log(`workspace file was invalid (${loaded.reason}), moved to ${loaded.movedTo}`);
    }
    const workspace = new Workspace(loaded.state);
    const store = new WorkspaceStore(workspaceFile, {
      onError: (error) => log(`saving the workspace failed: ${error}`),
    });
    workspace.subscribe((change) => store.schedule(change.state));
    const terminalHistory = new TerminalHistoryStore(path.join(paths.stateDir, 'terminals'), { log });
    const shellIntegrationDirectory = path.join(paths.runtimeDir, 'shell-integration');
    await writeShellIntegration(shellIntegrationDirectory);
    const terminals = new TerminalManager(workspace, {
      log,
      restoredScreens: await terminalHistory.take(),
      shellIntegrationDirectory,
    });
    terminals.start();
    const interruptions = new InterruptionLog(path.join(paths.stateDir, 'interruptions.json'), {
      newId: randomUUID,
      onError: (error) => log(`recording the running conversations failed: ${error}`),
    });
    await interruptions.open();
    const clipboard = new ClipboardLog(path.join(paths.stateDir, 'clipboard'), {
      onError: (error) => log(`recording a copied text failed: ${error}`),
    });
    await clipboard.open();
    const queuedMessages = new QueuedMessageStore(path.join(paths.stateDir, 'queued-messages.json'), {
      onError: (error) => log(`saving the queued messages failed: ${error}`),
    });
    await queuedMessages.open();
    const todoImages = new TodoImageStore(path.join(paths.stateDir, 'todo-images'), {
      workspace,
      newId: randomUUID,
      now: Date.now,
      log,
    });
    await todoImages.open();
    const shimDirectory = path.join(paths.runtimeDir, 'bin');
    await writeShims(shimDirectory);
    const createAgentWorktree = async (parentId: ProjectId, name: string | null, note: string): Promise<ProjectId> => {
      const parent = workspace.state.projects.find((project) => project.id === parentId);
      const { projectId } = await worktrees.create(
        {
          parentId,
          name,
          base: null,
          branch: { kind: 'new', name: null },
          note,
          runSetup: (parent?.worktreeSettings.runSetup ?? 'ask') !== 'never',
        },
        { background: true },
      );
      return projectId;
    };
    const agentFolders = new AgentFolders({
      workspace,
      statuses: (): ReadonlyMap<ConversationId, ConversationStatus> => conversations.statuses(),
      inRepository: async (rootPath) => (await commonDirectory(rootPath)) !== null,
      createWorktree: createAgentWorktree,
      newId: randomUUID,
    });
    const remoteConversations = (): RemoteConversations => ({
      promptFromRemote: (conversationId, prompt, messageId) =>
        conversations.promptFromRemote(conversationId, prompt, messageId),
      interrupt: (conversationId) => conversations.interrupt(conversationId),
      answerPermission: (conversationId, requestId, answer) =>
        conversations.answerPermission(conversationId, requestId, answer),
      answerQuestion: (conversationId, requestId, answer) =>
        conversations.answerQuestion(conversationId, requestId, answer),
      setModel: (conversationId, model) => conversations.setModel(conversationId, model),
      setPermissionMode: (conversationId, mode) => conversations.setPermissionMode(conversationId, mode),
      rename: async (conversationId, title) => {
        const name = Name.safeParse(title.slice(0, 200));
        if (name.success) {
          await workspace.execute('conversation.rename', { conversationId, name: name.data });
        }
      },
      remoteControlChanged: (conversationId, status) => conversations.remoteControlChanged(conversationId, status),
      subscribeStatus: (listener) => conversations.subscribeStatus(listener),
    });
    const remoteControl = await createRemoteControl({
      stateDir: paths.stateDir,
      env: childEnvironment(process.env),
      conversations: remoteConversations,
      log,
      ...(bridgeClient === undefined ? {} : { client: bridgeClient }),
    });
    const toolsOf = (caller: ToolCaller): AgentTool[] => [
      ...createAgentTools(
        { workspace, terminals, worktrees: (): WorktreeService => worktrees, newId: randomUUID },
        caller,
      ),
      ...createConversationTools({ workspace, conversations: (): ConversationManager => conversations }),
      ...createTodoTools(
        {
          workspace,
          work: (): TodoWork => todoWork,
          imagePath: (owner, todo, image) => todoImages.path(owner, todo, image),
        },
        caller,
      ),
      ...createMethodTools({ workspace, runner: (): MethodRunner => methodRunner }, caller),
    ];
    const conversations = new ConversationManager(workspace, {
      provider,
      remoteControl,
      beforePrompt: (conversationId, text): Promise<void> | null => agentFolders.beforePrompt(conversationId, text),
      newId: randomUUID,
      now: Date.now,
      interruptions,
      clipboard,
      queue: queuedMessages,
      worktreesFolder: (projectId): Promise<string | null> => worktrees.worktreesFolder(projectId),
      sessionEnv: (conversationId) => shimEnvironment(process.env, shimDirectory, clipboard.inbox, conversationId),
      tools: (conversationId) => toolsOf({ kind: 'conversation', conversationId }),
    });
    conversations.start();
    const files = new FileManager(workspace);
    const git = new GitManager(workspace);
    const worktrees = new WorktreeService({
      workspace,
      input: (terminalId, data) => terminals.input(terminalId, data),
      isBusy: (projectId) => projectBusy(workspace.state, projectId, conversations.statuses(), terminals.statuses()),
      newId: randomUUID,
      log,
    });
    worktrees.start();
    const todoWork: TodoWork = new TodoWork({
      workspace,
      prompt: (conversationId, text): Promise<void> => conversations.prompt(conversationId, { text, attachments: [] }),
      createWorktree: createAgentWorktree,
      folderFor: (projectId, note) => agentFolders.folderFor(projectId, note),
      imagePath: (owner, todo, image) => todoImages.path(owner, todo, image),
      now: Date.now,
      newId: randomUUID,
    });
    const followUp = new AgentFollowUp({
      workspace,
      statuses: () => conversations.statuses(),
      subscribeStatus: (listener) => conversations.subscribeStatus(listener),
      prompt: (conversationId, text) => conversations.prompt(conversationId, { text, attachments: [] }),
      log,
    });
    followUp.start();
    const sleepGuard = new SleepGuard({
      workspace,
      statuses: () => conversations.statuses(),
      subscribeStatus: (listener) => conversations.subscribeStatus(listener),
      inhibitor: sleepInhibitor,
    });
    sleepGuard.start();
    const coreServices: CoreServices = {
      workspace,
      terminals,
      conversations,
      files,
      git,
      worktrees,
      agents: todoWork,
      todoImages,
      externalTools: createExternalTools({ workspace, tools: toolsOf }),
    };
    const methodRunner = createMethodRunner(coreServices);
    await rm(socketPath, { force: true });
    let server: CoreServer;
    try {
      server = await listen(socketPath, coreServices, { onInternalError: (error) => log(`internal error: ${error}`) });
    } catch (error) {
      sleepGuard.dispose();
      followUp.dispose();
      todoImages.dispose();
      worktrees.dispose();
      files.dispose();
      git.dispose();
      await remoteControl.dispose();
      conversations.dispose();
      terminals.dispose();
      throw error;
    }
    const pidPath = corePidPath(paths.runtimeDir);
    await writeFile(pidPath, `${process.pid}\n`, { mode: 0o600 });
    let stopping: Promise<void> | null = null;
    return {
      socketPath,
      loaded,
      stop: () => {
        stopping ??= (async () => {
          sleepGuard.dispose();
          followUp.dispose();
          await interruptions.close();
          clipboard.close();
          todoImages.dispose();
          worktrees.dispose();
          files.dispose();
          git.dispose();
          await remoteControl.dispose();
          conversations.dispose();
          await queuedMessages.close();
          await terminalHistory.save(terminals.saveScreens());
          terminals.dispose();
          await server.close();
          await store.flush();
          await rm(socketPath, { force: true });
          await rm(pidPath, { force: true });
          await new Promise<void>((resolve) => lock.close(() => resolve()));
        })();
        return stopping;
      },
    };
  } catch (error) {
    lock.close();
    throw error;
  }
};
