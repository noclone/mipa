import { z } from 'zod';
import {
  ClipboardEntry,
  ConversationItem,
  ConversationStatus,
  ForkPlacement,
  ImageMediaType,
  MAX_ATTACHMENTS_DATA_LENGTH,
  MAX_IMAGE_BYTES,
  McpServer,
  MessageQueue,
  PermissionAnswer,
  PromptAttachment,
  QuestionAnswer,
  RewindFilesPreview,
} from './conversation';
import { FileContent, FileEntry, FileMatch, FileVersion, FileWriteOutcome, RelativePath } from './files';
import {
  BaseRefName,
  BranchCommits,
  BranchCompare,
  BranchTarget,
  CommitApplyAction,
  CommitApplyOutcome,
  CommitHash,
  ConflictResolution,
  DEFAULT_HISTORY_PAGE,
  DefaultBaseRef,
  DiffTarget,
  FileDiff,
  GitChange,
  GitHead,
  GitHistory,
  GitHistoryScope,
  GitRef,
  GitSection,
  GitStatus,
  LineTotals,
  LocalBranch,
  MAX_BASE_REF_RESULTS,
  MAX_BRANCH_COMMITS,
  MAX_HISTORY_PAGE,
  MAX_REMOTE_BRANCH_RESULTS,
  MergeSides,
  RebaseContinueResult,
  RebaseInspection,
  RebaseOntoBaseOutcome,
  RebaseStop,
  RefName,
  RemoteAction,
  RemoteBranch,
  RemoteOutcome,
  SequencerAction,
  SequencerOperation,
  SequencerOutcome,
  SwitchOutcome,
} from './git';
import {
  ConversationId,
  FocusDirection,
  PaneDropSide,
  PaneId,
  SplitDirection,
  SplitId,
  TabId,
  TerminalId,
} from './layout';
import {
  EffortLevel,
  GroupAgent,
  GroupId,
  MAX_TODO_IMAGES,
  PermissionMode,
  ProjectId,
  Settings,
  TodoId,
  TodoImageId,
  TodoSettings,
  TodoStatus,
  TodoText,
  WorktreeSettings,
} from './model';
import { AbsolutePath, Index, Name } from './primitives';
import { MAX_TERMINAL_COMMANDS, TerminalCommand } from './terminal-status';
import {
  CleanupReport,
  CreateWorktreeRequest,
  WorktreeContext,
  WorktreeCreationId,
  WorktreeDeleteOutcome,
  WorktreeLoss,
  WorktreeNotice,
} from './worktrees';

const Empty = z.object({});

export const ExternalSession = z.object({
  projectId: ProjectId,
  sessionId: z.string().min(1),
  title: z.string(),
  lastActiveAt: z.number().int().nonnegative(),
  worktree: z.string().min(1).nullable(),
});
export type ExternalSession = z.infer<typeof ExternalSession>;

export const TERMINAL_MAX_DIMENSION = 1000;

const TerminalDimension = z.number().int().min(1).max(TERMINAL_MAX_DIMENSION);

export const TodoImageUpload = z.object({
  mediaType: ImageMediaType,
  data: z
    .base64()
    .min(1)
    .max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
});
export type TodoImageUpload = z.infer<typeof TodoImageUpload>;

export const methods = {
  'project.add': {
    params: z.object({
      rootPath: AbsolutePath,
      name: Name.optional(),
      groupId: GroupId.nullable().optional(),
    }),
    result: z.object({ projectId: ProjectId }),
  },
  'project.rename': {
    params: z.object({ projectId: ProjectId, name: Name }),
    result: Empty,
  },
  'project.setBaseRef': {
    params: z.object({ projectId: ProjectId, baseRef: z.string().trim().min(1).nullable() }),
    result: Empty,
  },
  'project.remove': {
    params: z.object({ projectId: ProjectId }),
    result: Empty,
  },
  'project.move': {
    params: z.object({ projectId: ProjectId, groupId: GroupId.nullable(), index: Index.optional() }),
    result: Empty,
  },
  'project.activate': {
    params: z.object({ projectId: ProjectId.nullable() }),
    result: Empty,
  },
  'todo.add': {
    params: z.object({ projectId: ProjectId, text: TodoText }),
    result: z.object({ todoId: TodoId }),
  },
  'todo.update': {
    params: z.object({
      projectId: ProjectId,
      todoId: TodoId,
      text: TodoText.optional(),
      status: TodoStatus.optional(),
      note: z.string().max(4000).nullable().optional(),
      conversationId: ConversationId.nullable().optional(),
    }),
    result: Empty,
  },
  'todo.remove': {
    params: z.object({ projectId: ProjectId, todoId: TodoId }),
    result: Empty,
  },
  'todo.setSettings': {
    params: z.object({ projectId: ProjectId, settings: TodoSettings }),
    result: Empty,
  },
  'todoImage.attach': {
    params: z.object({
      projectId: ProjectId,
      todoId: TodoId,
      images: z
        .array(TodoImageUpload)
        .min(1)
        .max(MAX_TODO_IMAGES)
        .refine(
          (images) => images.reduce((total, image) => total + image.data.length, 0) <= MAX_ATTACHMENTS_DATA_LENGTH,
          'the images are too large to attach together',
        ),
    }),
    result: z.object({ imageIds: z.array(TodoImageId) }),
  },
  'todoImage.remove': {
    params: z.object({ projectId: ProjectId, todoId: TodoId, imageId: TodoImageId }),
    result: Empty,
  },
  'todoImage.read': {
    params: z.object({ projectId: ProjectId, todoId: TodoId, imageId: TodoImageId }),
    result: z.object({ mediaType: ImageMediaType, data: z.string().min(1) }),
  },
  'agents.workOnTodos': {
    params: z.object({ projectId: ProjectId }),
    result: z.object({ conversationId: ConversationId }),
  },
  'group.setAgent': {
    params: z.object({ groupId: GroupId, agent: GroupAgent }),
    result: Empty,
  },
  'group.create': {
    params: z.object({ name: Name, parentId: GroupId.optional(), index: Index.optional() }),
    result: z.object({ groupId: GroupId }),
  },
  'group.rename': {
    params: z.object({ groupId: GroupId, name: Name }),
    result: Empty,
  },
  'group.delete': {
    params: z.object({ groupId: GroupId }),
    result: Empty,
  },
  'group.move': {
    params: z.object({ groupId: GroupId, index: Index }),
    result: Empty,
  },
  'tab.create': {
    params: z.object({ projectId: ProjectId, name: Name.optional() }),
    result: z.object({ tabId: TabId, paneId: PaneId }),
  },
  'tab.close': {
    params: z.object({ tabId: TabId }),
    result: Empty,
  },
  'tab.rename': {
    params: z.object({ tabId: TabId, name: Name.nullable() }),
    result: Empty,
  },
  'tab.move': {
    params: z.object({ tabId: TabId, index: Index }),
    result: Empty,
  },
  'tab.join': {
    params: z.object({ tabId: TabId, targetPaneId: PaneId, side: FocusDirection }),
    result: Empty,
  },
  'tab.activate': {
    params: z.object({ tabId: TabId }),
    result: Empty,
  },
  'pane.split': {
    params: z.object({ paneId: PaneId, direction: SplitDirection }),
    result: z.object({ paneId: PaneId }),
  },
  'pane.close': {
    params: z.object({ paneId: PaneId }),
    result: Empty,
  },
  'pane.focus': {
    params: z.object({ paneId: PaneId }),
    result: Empty,
  },
  'pane.focusNeighbor': {
    params: z.object({ paneId: PaneId, direction: FocusDirection }),
    result: z.object({ paneId: PaneId.nullable() }),
  },
  'pane.swap': {
    params: z.object({ paneId: PaneId, direction: FocusDirection }),
    result: Empty,
  },
  'pane.resize': {
    params: z.object({ paneId: PaneId, direction: FocusDirection, amount: z.number().gt(0).lt(1).optional() }),
    result: Empty,
  },
  'pane.toggleZoom': {
    params: z.object({ paneId: PaneId }),
    result: Empty,
  },
  'pane.sendToTab': {
    params: z.object({ paneId: PaneId, tabId: TabId.nullable() }),
    result: z.object({ tabId: TabId }),
  },
  'pane.move': {
    params: z.object({ paneId: PaneId, targetPaneId: PaneId, side: PaneDropSide }),
    result: Empty,
  },
  'pane.openConversation': {
    params: z.object({ paneId: PaneId, conversationId: ConversationId.nullable() }),
    result: z.object({ conversationId: ConversationId }),
  },
  'pane.switchConversation': {
    params: z.object({ paneId: PaneId, conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.rename': {
    params: z.object({ conversationId: ConversationId, name: Name.nullable() }),
    result: Empty,
  },
  'conversation.show': {
    params: z.object({ conversationId: ConversationId }),
    result: z.object({ paneId: PaneId }),
  },
  'conversation.move': {
    params: z.object({ conversationId: ConversationId, projectId: ProjectId }),
    result: z.object({ paneId: PaneId }),
  },
  'conversation.attach': {
    params: z.object({ conversationId: ConversationId }),
    result: z.object({ items: z.array(ConversationItem), status: ConversationStatus, queue: MessageQueue }),
  },
  'conversation.detach': {
    params: z.object({ conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.prompt': {
    params: z
      .object({
        conversationId: ConversationId,
        text: z.string(),
        attachments: z.array(PromptAttachment).default([]),
        steer: z.boolean().default(false),
      })
      .refine((params) => params.text.trim() !== '' || params.attachments.length > 0, 'the message is empty')
      .refine(
        (params) =>
          params.attachments.reduce((total, item) => total + (item.kind === 'image' ? item.data.length : 0), 0) <=
          MAX_ATTACHMENTS_DATA_LENGTH,
        'the attached images are too large to send together',
      ),
    result: Empty,
  },
  'conversation.queueSend': {
    params: z.object({ conversationId: ConversationId, messageId: z.string().min(1) }),
    result: Empty,
  },
  'conversation.queueSendAll': {
    params: z.object({ conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.queueEditing': {
    params: z.object({ conversationId: ConversationId, messageId: z.string().min(1).nullable() }),
    result: Empty,
  },
  'conversation.queueEdit': {
    params: z.object({ conversationId: ConversationId, messageId: z.string().min(1), text: z.string() }),
    result: Empty,
  },
  'conversation.queueDelete': {
    params: z.object({ conversationId: ConversationId, messageId: z.string().min(1) }),
    result: Empty,
  },
  'conversation.queueMove': {
    params: z.object({
      conversationId: ConversationId,
      messageId: z.string().min(1),
      beforeId: z.string().min(1).nullable(),
    }),
    result: Empty,
  },
  'conversation.queueResume': {
    params: z.object({ conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.queueClear': {
    params: z.object({ conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.fork': {
    params: z.object({
      conversationId: ConversationId,
      placement: ForkPlacement,
      prompt: z.string().trim().min(1).nullable().default(null),
    }),
    result: z.object({ conversationId: ConversationId }),
  },
  'conversation.mcpServers': {
    params: z.object({ conversationId: ConversationId }),
    result: z.object({ servers: z.array(McpServer).nullable() }),
  },
  'conversation.mcpToggle': {
    params: z.object({ conversationId: ConversationId, name: z.string().min(1), enabled: z.boolean() }),
    result: Empty,
  },
  'conversation.mcpReconnect': {
    params: z.object({ conversationId: ConversationId, name: z.string().min(1) }),
    result: Empty,
  },
  'conversation.mcpSignIn': {
    params: z.object({ conversationId: ConversationId, name: z.string().min(1) }),
    result: z.object({ url: z.string().nullable() }),
  },
  'conversation.clipboard': {
    params: z.object({ conversationId: ConversationId }),
    result: z.object({ entries: z.array(ClipboardEntry) }),
  },
  'conversation.dismissReminder': {
    params: z.object({ conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.clipboardText': {
    params: z.object({ conversationId: ConversationId, entryId: z.string().regex(/^\d+-\d+$/) }),
    result: z.object({ text: z.string().nullable() }),
  },
  'restart.resume': {
    params: z.object({ conversationIds: z.array(ConversationId).min(1) }),
    result: Empty,
  },
  'restart.dismiss': {
    params: z.object({ conversationIds: z.array(ConversationId).min(1) }),
    result: Empty,
  },
  'conversation.continueInterrupted': {
    params: z.object({ conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.interrupt': {
    params: z.object({ conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.image': {
    params: z.object({
      conversationId: ConversationId,
      itemId: z.string().min(1),
      index: z.number().int().nonnegative(),
    }),
    result: z.object({ mediaType: ImageMediaType, data: z.string().min(1) }),
  },
  'conversation.answerPermission': {
    params: z.object({ conversationId: ConversationId, requestId: z.string().min(1), answer: PermissionAnswer }),
    result: Empty,
  },
  'conversation.answerQuestion': {
    params: z.object({ conversationId: ConversationId, requestId: z.string().min(1), answer: QuestionAnswer }),
    result: Empty,
  },
  'conversation.listExternal': {
    params: Empty,
    result: z.object({ sessions: z.array(ExternalSession) }),
  },
  'conversation.import': {
    params: z.object({ projectId: ProjectId, sessionId: z.string().min(1), paneId: PaneId.optional() }),
    result: z.object({ conversationId: ConversationId, paneId: PaneId }),
  },
  'conversation.setModel': {
    params: z.object({ conversationId: ConversationId, model: z.string().min(1).nullable() }),
    result: Empty,
  },
  'conversation.setEffort': {
    params: z.object({ conversationId: ConversationId, effort: EffortLevel.nullable() }),
    result: Empty,
  },
  'settings.update': {
    params: z.object({ settings: Settings }),
    result: Empty,
  },
  'conversation.setPermissionMode': {
    params: z.object({ conversationId: ConversationId, mode: PermissionMode }),
    result: Empty,
  },
  'conversation.setRemoteControl': {
    params: z.object({ conversationId: ConversationId, enabled: z.boolean() }),
    result: Empty,
  },
  'conversation.markSeen': {
    params: z.object({ conversationId: ConversationId }),
    result: Empty,
  },
  'conversation.rewindPreview': {
    params: z.object({ conversationId: ConversationId, messageId: z.string().min(1) }),
    result: z.object({ files: RewindFilesPreview }),
  },
  'conversation.rewind': {
    params: z
      .object({
        conversationId: ConversationId,
        messageId: z.string().min(1),
        conversation: z.boolean(),
        files: z.boolean(),
      })
      .refine((params) => params.conversation || params.files, 'rewind the conversation, the files or both'),
    result: z.object({ text: z.string().nullable() }),
  },
  'pane.openTerminal': {
    params: z.object({ paneId: PaneId }),
    result: z.object({ terminalId: TerminalId }),
  },
  'split.setWeights': {
    params: z.object({ splitId: SplitId, weights: z.array(z.number().positive()).min(2) }),
    result: Empty,
  },
  'files.list': {
    params: z.object({ projectId: ProjectId, path: RelativePath }),
    result: z.object({ entries: z.array(FileEntry) }),
  },
  'files.find': {
    params: z.object({ projectId: ProjectId, query: z.string().trim().min(1) }),
    result: z.object({ matches: z.array(FileMatch), truncated: z.boolean() }),
  },
  'files.watch': {
    params: z.object({ projectId: ProjectId.nullable(), paths: z.array(RelativePath), files: z.array(RelativePath) }),
    result: Empty,
  },
  'files.read': {
    params: z.object({ projectId: ProjectId, path: RelativePath }),
    result: z.object({ content: FileContent }),
  },
  'files.write': {
    params: z.object({ projectId: ProjectId, path: RelativePath, text: z.string(), version: FileVersion.nullable() }),
    result: z.object({ outcome: FileWriteOutcome }),
  },
  'git.status': {
    params: z.object({ projectId: ProjectId }),
    result: z.object({ status: GitStatus.nullable() }),
  },
  'git.watch': {
    params: z.object({ projectId: ProjectId.nullable() }),
    result: Empty,
  },
  'git.diff': {
    params: z.object({ projectId: ProjectId, target: DiffTarget }),
    result: z.object({ files: z.array(FileDiff) }),
  },
  'git.stage': {
    params: z.object({ projectId: ProjectId, paths: z.array(RelativePath).min(1) }),
    result: Empty,
  },
  'git.resolveConflict': {
    params: z.object({ projectId: ProjectId, path: RelativePath, resolution: ConflictResolution }),
    result: Empty,
  },
  'git.unstage': {
    params: z.object({ projectId: ProjectId, paths: z.array(RelativePath).min(1) }),
    result: Empty,
  },
  'git.discard': {
    params: z.object({ projectId: ProjectId, section: GitSection, paths: z.array(RelativePath).min(1) }),
    result: Empty,
  },
  'git.commit': {
    params: z.object({ projectId: ProjectId, message: z.string().trim().min(1) }),
    result: Empty,
  },
  'git.log': {
    params: z.object({
      projectId: ProjectId,
      scope: GitHistoryScope,
      skip: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(MAX_HISTORY_PAGE).default(DEFAULT_HISTORY_PAGE),
    }),
    result: z.object({ history: GitHistory }),
  },
  'git.refs': {
    params: z.object({ projectId: ProjectId, query: z.string().default('') }),
    result: z.object({ refs: z.array(GitRef) }),
  },
  'git.commitFiles': {
    params: z.object({ projectId: ProjectId, commit: CommitHash }),
    result: z.object({ files: z.array(GitChange) }),
  },
  'git.checkout': {
    params: z.object({ projectId: ProjectId, commit: CommitHash }),
    result: Empty,
  },
  'git.checkoutBranch': {
    params: z.object({ projectId: ProjectId, ref: RefName }),
    result: z.object({ head: GitHead }),
  },
  'git.createBranch': {
    params: z.object({ projectId: ProjectId, commit: CommitHash, name: z.string().trim().min(1) }),
    result: Empty,
  },
  'git.applyCommit': {
    params: z.object({ projectId: ProjectId, commit: CommitHash, action: CommitApplyAction }),
    result: z.object({ outcome: CommitApplyOutcome }),
  },
  'git.sequencer': {
    params: z.object({
      projectId: ProjectId,
      operation: SequencerOperation,
      action: SequencerAction,
      identity: z.string().min(1).nullable().default(null),
    }),
    result: z.object({ outcome: SequencerOutcome }),
  },
  'git.rebaseStep': {
    params: z.object({ projectId: ProjectId }),
    result: z.object({ inspection: RebaseInspection }),
  },
  'git.rebaseContinue': {
    params: z.object({ projectId: ProjectId, expected: RebaseStop }),
    result: z.object({ result: RebaseContinueResult }),
  },
  'merge.open': {
    params: z.object({ projectId: ProjectId, path: RelativePath }),
    result: z.object({ tabId: TabId }),
  },
  'git.mergeSides': {
    params: z.object({ projectId: ProjectId, path: RelativePath }),
    result: z.object({ sides: MergeSides }),
  },
  'git.applyMerge': {
    params: z.object({ projectId: ProjectId, path: RelativePath, text: z.string(), stage: z.boolean().default(true) }),
    result: Empty,
  },
  'git.localBranches': {
    params: z.object({ projectId: ProjectId }),
    result: z.object({ branches: z.array(LocalBranch) }),
  },
  'git.remoteBranches': {
    params: z.object({
      projectId: ProjectId,
      query: z.string(),
      limit: z.number().int().positive().max(MAX_REMOTE_BRANCH_RESULTS),
    }),
    result: z.object({ branches: z.array(RemoteBranch) }),
  },
  'git.switchBranch': {
    params: z.object({ projectId: ProjectId, target: BranchTarget }),
    result: z.object({ outcome: SwitchOutcome }),
  },
  'git.defaultBaseRef': {
    params: z.object({ projectId: ProjectId }),
    result: DefaultBaseRef,
  },
  'git.branchCompare': {
    params: z.object({ projectId: ProjectId, baseRef: BaseRefName }),
    result: z.object({ compare: BranchCompare }),
  },
  'git.searchBaseRefs': {
    params: z.object({
      projectId: ProjectId,
      query: z.string(),
      limit: z.number().int().positive().max(MAX_BASE_REF_RESULTS),
    }),
    result: z.object({ refs: z.array(z.string().min(1)) }),
  },
  'git.branchCommits': {
    params: z.object({
      projectId: ProjectId,
      baseRef: BaseRefName.nullable(),
      limit: z.number().int().positive().max(MAX_BRANCH_COMMITS),
    }),
    result: BranchCommits,
  },
  'git.branchFiles': {
    params: z.object({ projectId: ProjectId, mergeBase: CommitHash, head: CommitHash }),
    result: z.object({ files: z.array(GitChange) }),
  },
  'git.lineTotals': {
    params: z.object({ projectId: ProjectId, mergeBase: CommitHash }),
    result: z.object({ totals: LineTotals }),
  },
  'git.rebaseOntoBase': {
    params: z.object({ projectId: ProjectId, baseRef: BaseRefName }),
    result: z.object({ outcome: RebaseOntoBaseOutcome }),
  },
  'git.remote': {
    params: z.object({ projectId: ProjectId, action: RemoteAction }),
    result: z.object({ outcome: RemoteOutcome }),
  },
  'graph.open': {
    params: z.object({ projectId: ProjectId }),
    result: z.object({ tabId: TabId }),
  },
  'explorer.open': {
    params: z.object({ projectId: ProjectId }),
    result: z.object({ tabId: TabId }),
  },
  'diff.open': {
    params: z.object({ projectId: ProjectId, target: DiffTarget, keep: z.boolean().optional() }),
    result: z.object({ tabId: TabId }),
  },
  'tab.keep': {
    params: z.object({ tabId: TabId }),
    result: Empty,
  },
  'terminal.attach': {
    params: z.object({ terminalId: TerminalId }),
    result: z.object({ snapshot: z.string(), cols: TerminalDimension, rows: TerminalDimension }),
  },
  'terminal.detach': {
    params: z.object({ terminalId: TerminalId }),
    result: Empty,
  },
  'terminal.inspect': {
    params: z.object({ terminalId: TerminalId }),
    result: z.object({ foregroundProcess: z.string().nullable() }),
  },
  'terminal.input': {
    params: z.object({ terminalId: TerminalId, data: z.string().min(1) }),
    result: Empty,
  },
  'terminal.commands': {
    params: z.object({
      terminalId: TerminalId,
      limit: z.number().int().min(1).max(MAX_TERMINAL_COMMANDS).default(1),
    }),
    result: z.object({ reported: z.boolean(), commands: z.array(TerminalCommand) }),
  },
  'worktree.context': {
    params: z.object({ parentId: ProjectId }),
    result: WorktreeContext,
  },
  'worktree.create': {
    params: CreateWorktreeRequest,
    result: z.object({ projectId: ProjectId, notices: z.array(WorktreeNotice) }),
  },
  'worktree.dismissCreation': {
    params: z.object({ creationId: WorktreeCreationId }),
    result: Empty,
  },
  'worktree.loss': {
    params: z.object({ projectId: ProjectId }),
    result: WorktreeLoss,
  },
  'worktree.delete': {
    params: z.object({ projectId: ProjectId, force: z.boolean() }),
    result: z.object({ outcome: WorktreeDeleteOutcome }),
  },
  'worktree.deleteBranch': {
    params: z.object({ parentId: ProjectId, branch: z.string().min(1) }),
    result: Empty,
  },
  'worktree.setNote': {
    params: z.object({ projectId: ProjectId, note: z.string() }),
    result: Empty,
  },
  'worktree.setSettings': {
    params: z.object({ projectId: ProjectId, settings: WorktreeSettings }),
    result: Empty,
  },
  'worktree.runCleanup': {
    params: Empty,
    result: z.object({ report: CleanupReport }),
  },
  'terminal.resize': {
    params: z.object({ terminalId: TerminalId, cols: TerminalDimension, rows: TerminalDimension }),
    result: Empty,
  },
  'tools.list': {
    params: z.object({ terminalId: TerminalId.nullable() }),
    result: z.object({
      tools: z.array(
        z.object({
          name: z.string().min(1),
          description: z.string(),
          inputSchema: z.record(z.string(), z.unknown()),
          readOnly: z.boolean(),
          alwaysLoad: z.boolean(),
        }),
      ),
    }),
  },
  'tools.call': {
    params: z.object({
      terminalId: TerminalId.nullable(),
      name: z.string().min(1),
      input: z.record(z.string(), z.unknown()),
    }),
    result: z.object({ text: z.string(), isError: z.boolean() }),
  },
} as const satisfies Record<string, { params: z.ZodType; result: z.ZodType }>;

export type MethodName = keyof typeof methods;
export type TerminalMethodName = Extract<MethodName, `terminal.${string}`>;
export const CONVERSATION_METHOD_NAMES = [
  'conversation.attach',
  'conversation.detach',
  'conversation.prompt',
  'conversation.queueSend',
  'conversation.queueSendAll',
  'conversation.queueEditing',
  'conversation.queueEdit',
  'conversation.queueDelete',
  'conversation.queueMove',
  'conversation.queueResume',
  'conversation.queueClear',
  'conversation.interrupt',
  'conversation.answerPermission',
  'conversation.answerQuestion',
  'conversation.image',
  'conversation.listExternal',
  'conversation.import',
  'conversation.setModel',
  'conversation.setEffort',
  'conversation.setPermissionMode',
  'conversation.setRemoteControl',
  'conversation.markSeen',
  'conversation.rewindPreview',
  'conversation.rewind',
  'conversation.fork',
  'conversation.mcpServers',
  'conversation.mcpToggle',
  'conversation.mcpReconnect',
  'conversation.mcpSignIn',
  'conversation.continueInterrupted',
  'restart.resume',
  'restart.dismiss',
  'conversation.clipboard',
  'conversation.clipboardText',
  'conversation.dismissReminder',
] as const satisfies readonly MethodName[];
export type ConversationMethodName = (typeof CONVERSATION_METHOD_NAMES)[number];
export type FilesMethodName = Extract<MethodName, `files.${string}`>;
export type GitMethodName = Extract<MethodName, `git.${string}`>;
export type WorktreeMethodName = Extract<MethodName, `worktree.${string}`>;
export type AgentsMethodName = Extract<MethodName, `agents.${string}`>;
export type TodoImageMethodName = Extract<MethodName, `todoImage.${string}`>;
export type ToolsMethodName = Extract<MethodName, `tools.${string}`>;
export type WorkspaceMethodName = Exclude<
  MethodName,
  | TerminalMethodName
  | ConversationMethodName
  | FilesMethodName
  | GitMethodName
  | WorktreeMethodName
  | AgentsMethodName
  | TodoImageMethodName
  | ToolsMethodName
>;
export type MethodParams<M extends MethodName> = z.input<(typeof methods)[M]['params']>;
export type ParsedMethodParams<M extends MethodName> = z.output<(typeof methods)[M]['params']>;
export type MethodResult<M extends MethodName> = z.output<(typeof methods)[M]['result']>;

export const isMethodName = (name: string): name is MethodName => Object.hasOwn(methods, name);

export const isTerminalMethodName = (name: MethodName): name is TerminalMethodName => name.startsWith('terminal.');

export const isFilesMethodName = (name: MethodName): name is FilesMethodName => name.startsWith('files.');

export const isGitMethodName = (name: MethodName): name is GitMethodName => name.startsWith('git.');

export const isWorktreeMethodName = (name: MethodName): name is WorktreeMethodName => name.startsWith('worktree.');

export const isAgentsMethodName = (name: MethodName): name is AgentsMethodName => name.startsWith('agents.');

export const isTodoImageMethodName = (name: MethodName): name is TodoImageMethodName => name.startsWith('todoImage.');

export const isConversationMethodName = (name: MethodName): name is ConversationMethodName =>
  (CONVERSATION_METHOD_NAMES as readonly MethodName[]).includes(name);
