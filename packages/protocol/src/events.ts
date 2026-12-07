import { z } from 'zod';
import { Tab, TabId } from './layout';
import {
  Conversation,
  GroupAgent,
  GroupId,
  Project,
  ProjectId,
  Settings,
  TodoId,
  TodoItem,
  TodoSettings,
  WorktreeInfo,
  WorktreeSettings,
} from './model';
import { Index, Name } from './primitives';

export const ProjectLocation = z.object({
  groupId: GroupId.nullable(),
  index: Index,
});
export type ProjectLocation = z.infer<typeof ProjectLocation>;

export const WorkspaceEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('project.added'), project: Project, location: ProjectLocation }),
  z.object({ type: z.literal('project.renamed'), projectId: ProjectId, name: Name }),
  z.object({ type: z.literal('project.worktreeAdded'), project: Project }),
  z.object({ type: z.literal('todo.added'), projectId: ProjectId, item: TodoItem }),
  z.object({ type: z.literal('todo.updated'), projectId: ProjectId, item: TodoItem }),
  z.object({ type: z.literal('todo.removed'), projectId: ProjectId, todoId: TodoId }),
  z.object({ type: z.literal('project.worktreeChanged'), projectId: ProjectId, worktree: WorktreeInfo }),
  z.object({
    type: z.literal('project.worktreeSettingsChanged'),
    projectId: ProjectId,
    settings: WorktreeSettings,
  }),
  z.object({ type: z.literal('project.todoSettingsChanged'), projectId: ProjectId, settings: TodoSettings }),
  z.object({
    type: z.literal('project.baseRefChanged'),
    projectId: ProjectId,
    baseRef: z.string().min(1).nullable(),
  }),
  z.object({ type: z.literal('project.removed'), projectId: ProjectId }),
  z.object({ type: z.literal('project.moved'), projectId: ProjectId, to: ProjectLocation }),
  z.object({ type: z.literal('project.activated'), projectId: ProjectId.nullable() }),
  z.object({
    type: z.literal('group.created'),
    group: z.object({ id: GroupId, name: Name, parentId: GroupId.nullable().default(null) }),
    index: Index,
  }),
  z.object({ type: z.literal('group.renamed'), groupId: GroupId, name: Name }),
  z.object({ type: z.literal('group.agentChanged'), groupId: GroupId, agent: GroupAgent }),
  z.object({ type: z.literal('group.deleted'), groupId: GroupId }),
  z.object({ type: z.literal('group.moved'), groupId: GroupId, index: Index }),
  z.object({ type: z.literal('tab.created'), projectId: ProjectId, tab: Tab, index: Index }),
  z.object({ type: z.literal('tab.updated'), projectId: ProjectId, tab: Tab }),
  z.object({ type: z.literal('tab.closed'), projectId: ProjectId, tabId: TabId }),
  z.object({ type: z.literal('tab.moved'), projectId: ProjectId, tabId: TabId, index: Index }),
  z.object({ type: z.literal('tab.activated'), projectId: ProjectId, tabId: TabId }),
  z.object({ type: z.literal('conversation.created'), conversation: Conversation }),
  z.object({ type: z.literal('conversation.updated'), conversation: Conversation }),
  z.object({ type: z.literal('settings.updated'), settings: Settings }),
]);
export type WorkspaceEvent = z.infer<typeof WorkspaceEvent>;
