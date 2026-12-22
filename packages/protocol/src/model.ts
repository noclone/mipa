import { z } from 'zod';
import { ConversationId, Tab, TabId } from './layout';
import { AbsolutePath, ImageMediaType, Index, Name } from './primitives';

export const GroupId = z.string().min(1).brand<'GroupId'>();
export type GroupId = z.infer<typeof GroupId>;

export const ProjectId = z.string().min(1).brand<'ProjectId'>();
export type ProjectId = z.infer<typeof ProjectId>;

export const WorktreeInfo = z.object({
  parentId: ProjectId,
  note: z.string(),
  preserveBranch: z.boolean(),
  createdAt: z.number().int().nonnegative(),
});
export type WorktreeInfo = z.infer<typeof WorktreeInfo>;

export const SetupRun = z.enum(['ask', 'always', 'never']);
export type SetupRun = z.infer<typeof SetupRun>;

export const WorktreeSettings = z.object({
  setupScript: z.string(),
  archiveScript: z.string(),
  runSetup: SetupRun,
  baseRef: z.string().min(1).nullable(),
  usedNames: z.array(z.string()),
});
export type WorktreeSettings = z.infer<typeof WorktreeSettings>;

export const DEFAULT_WORKTREE_SETTINGS: WorktreeSettings = {
  setupScript: '',
  archiveScript: '',
  runSetup: 'ask',
  baseRef: null,
  usedNames: [],
};

export const TodoId = z.string().min(1).brand<'TodoId'>();
export type TodoId = z.infer<typeof TodoId>;

export const TodoStatus = z.enum(['open', 'inProgress', 'unclear', 'done']);
export type TodoStatus = z.infer<typeof TodoStatus>;

export const TodoText = z.string().trim().min(1).max(4000);

export const MAX_TODO_IMAGES = 20;

export const TodoImageId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .brand<'TodoImageId'>();
export type TodoImageId = z.infer<typeof TodoImageId>;

export const TodoImage = z.object({
  id: TodoImageId,
  mediaType: ImageMediaType,
  bytes: z.number().int().nonnegative(),
});
export type TodoImage = z.infer<typeof TodoImage>;

export const TodoItem = z.object({
  id: TodoId,
  text: TodoText,
  status: TodoStatus,
  note: z.string().max(4000).nullable(),
  conversationId: ConversationId.nullable(),
  images: z.array(TodoImage).max(MAX_TODO_IMAGES).default([]),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type TodoItem = z.infer<typeof TodoItem>;

export const TodoSettings = z.object({
  whenAgentsFinish: z.string().max(4000),
});
export type TodoSettings = z.infer<typeof TodoSettings>;

export const DEFAULT_TODO_SETTINGS: TodoSettings = { whenAgentsFinish: '' };

export const Project = z.object({
  id: ProjectId,
  name: Name,
  rootPath: AbsolutePath,
  tabs: z.array(Tab),
  activeTabId: TabId.nullable(),
  baseRef: z.string().min(1).nullable().default(null),
  worktree: WorktreeInfo.nullable().default(null),
  worktreeSettings: WorktreeSettings.default(DEFAULT_WORKTREE_SETTINGS),
  todos: z.array(TodoItem).default([]),
  todoSettings: TodoSettings.default(DEFAULT_TODO_SETTINGS),
});
export type Project = z.infer<typeof Project>;

export const PermissionMode = z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions']);
export type PermissionMode = z.infer<typeof PermissionMode>;

export const EffortLevel = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type EffortLevel = z.infer<typeof EffortLevel>;

export const BranchPrefix = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('gitUsername') }),
  z.object({ kind: z.literal('custom'), prefix: z.string() }),
  z.object({ kind: z.literal('none') }),
]);
export type BranchPrefix = z.infer<typeof BranchPrefix>;

export const WorkspaceCleanup = z.object({
  deleteMerged: z.boolean(),
  deleteUnchanged: z.boolean(),
  inactiveDays: z.number().int().positive().nullable(),
});
export type WorkspaceCleanup = z.infer<typeof WorkspaceCleanup>;

export const WorkspaceSettings = z.object({
  directory: z.string().min(1).nullable(),
  nest: z.boolean(),
  branchPrefix: BranchPrefix,
  keepMainUpToDate: z.boolean(),
  askBeforeDeleting: z.boolean(),
  cleanup: WorkspaceCleanup,
});
export type WorkspaceSettings = z.infer<typeof WorkspaceSettings>;

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  directory: null,
  nest: true,
  branchPrefix: { kind: 'gitUsername' },
  keepMainUpToDate: false,
  askBeforeDeleting: true,
  cleanup: { deleteMerged: false, deleteUnchanged: false, inactiveDays: null },
};

export const Settings = z.object({
  defaultPermissionMode: PermissionMode,
  resumeAfterRestart: z.boolean().default(true),
  preventSleep: z.boolean().default(true),
  terminalFont: z.string().min(1).nullable().default(null),
  workspaces: WorkspaceSettings.default(DEFAULT_WORKSPACE_SETTINGS),
});
export type Settings = z.infer<typeof Settings>;

export const DEFAULT_SETTINGS: Settings = {
  defaultPermissionMode: 'default',
  resumeAfterRestart: true,
  preventSleep: true,
  terminalFont: null,
  workspaces: DEFAULT_WORKSPACE_SETTINGS,
};

export const ConversationSummary = z.string().min(1).max(200);

export const Conversation = z.object({
  id: ConversationId,
  projectId: ProjectId,
  name: Name.nullable(),
  summary: ConversationSummary.nullable(),
  cwd: AbsolutePath,
  providerSessionId: z.string().min(1).nullable(),
  forkAt: z.string().min(1).nullable().default(null),
  model: z.string().min(1).nullable(),
  effort: EffortLevel.nullable().default(null),
  permissionMode: PermissionMode,
  lastActiveAt: z.number().int().nonnegative(),
  coordinatorId: ConversationId.nullable().default(null),
  remoteControlSessionId: z.string().min(1).nullable().default(null),
  clearedSessionIds: z.array(z.string().min(1)).default([]),
});
export type Conversation = z.infer<typeof Conversation>;

export const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export type EnvName = z.infer<typeof EnvName>;

export const RESERVED_ENV_NAMES: readonly string[] = [
  'PATH',
  'MIPA_ORIGINAL_PATH',
  'MIPA_CLIPBOARD_INBOX',
  'MIPA_CONVERSATION_ID',
  'MIPA_TERMINAL_ID',
];

export const ToolRule = z.string().trim().min(1);

export const GroupAgent = z.object({
  systemPrompt: z.string(),
  env: z.record(EnvName, z.string()),
  permissionMode: PermissionMode.nullable(),
  model: z.string().trim().min(1).nullable().default(null),
  allowedTools: z.array(ToolRule).default([]),
  deniedTools: z.array(ToolRule).default([]),
});
export type GroupAgent = z.infer<typeof GroupAgent>;

export const DEFAULT_GROUP_AGENT: GroupAgent = {
  systemPrompt: '',
  env: {},
  permissionMode: null,
  model: null,
  allowedTools: [],
  deniedTools: [],
};

export const Group = z.object({
  id: GroupId,
  name: Name,
  parentId: GroupId.nullable().default(null),
  projectIds: z.array(ProjectId),
  agent: GroupAgent.default(DEFAULT_GROUP_AGENT),
});
export type Group = z.infer<typeof Group>;

export const WorkspaceState = z.object({
  revision: Index,
  projects: z.array(Project),
  groups: z.array(Group),
  ungroupedProjectIds: z.array(ProjectId),
  activeProjectId: ProjectId.nullable(),
  conversations: z.array(Conversation),
  settings: Settings.default(DEFAULT_SETTINGS),
});
export type WorkspaceState = z.infer<typeof WorkspaceState>;
