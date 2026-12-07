import {
  type Conversation,
  type ConversationId,
  type ConversationStatus,
  layoutConversationIds,
  type ProjectId,
  type WorkspaceState,
} from '@mipa/protocol';
import { moveToLauncherTabEvents, requireConversation } from '../conversation-commands';
import { requireProject } from '../tabs';
import type { Workspace } from '../workspace';

export const WORKTREE_NOTE_LENGTH = 80;

export const firstMessagePending = (conversation: Conversation): boolean =>
  conversation.providerSessionId === null || conversation.forkAt !== null;

export const activeAgents = (
  state: WorkspaceState,
  projectId: ProjectId,
  statuses: ReadonlyMap<ConversationId, ConversationStatus>,
): Conversation[] => {
  const shown = new Set(
    state.projects.flatMap((project) => project.tabs.flatMap((tab) => layoutConversationIds(tab.root))),
  );
  return state.conversations.filter(
    (conversation) =>
      conversation.projectId === projectId &&
      ((statuses.get(conversation.id)?.activity ?? 'idle') !== 'idle' ||
        (conversation.providerSessionId !== null && shown.has(conversation.id))),
  );
};

export const worktreeNote = (text: string): string => {
  const first = text.trim().split('\n')[0]?.trim() ?? '';
  return first.length > WORKTREE_NOTE_LENGTH ? `${first.slice(0, WORKTREE_NOTE_LENGTH - 1)}…` : first;
};

export interface AgentFoldersOptions {
  readonly workspace: Workspace;
  statuses(): ReadonlyMap<ConversationId, ConversationStatus>;
  inRepository(rootPath: string): Promise<boolean>;
  createWorktree(parentId: ProjectId, name: string | null, note: string): Promise<ProjectId>;
  newId(): string;
}

export class AgentFolders {
  readonly #options: AgentFoldersOptions;
  readonly #moving = new Map<ConversationId, Promise<void>>();

  constructor(options: AgentFoldersOptions) {
    this.#options = options;
  }

  taken(projectId: ProjectId, except: ConversationId | null): boolean {
    return activeAgents(this.#options.workspace.state, projectId, this.#options.statuses()).some(
      (conversation) => conversation.id !== except,
    );
  }

  beforePrompt(conversationId: ConversationId, text: string): Promise<void> | null {
    const moving = this.#moving.get(conversationId);
    if (moving !== undefined) {
      return moving;
    }
    const conversation = requireConversation(this.#options.workspace.state, conversationId);
    if (!firstMessagePending(conversation) || !this.taken(conversation.projectId, conversationId)) {
      return null;
    }
    const move = this.#move(conversationId, conversation.projectId, worktreeNote(text)).finally(() =>
      this.#moving.delete(conversationId),
    );
    this.#moving.set(conversationId, move);
    return move;
  }

  async folderFor(projectId: ProjectId, note: string): Promise<ProjectId> {
    if (!this.taken(projectId, null)) {
      return projectId;
    }
    return (await this.#ownWorktree(projectId, note)) ?? projectId;
  }

  async #move(conversationId: ConversationId, projectId: ProjectId, note: string): Promise<void> {
    const target = await this.#ownWorktree(projectId, note);
    if (target === null) {
      return;
    }
    await this.#options.workspace.update((state) =>
      moveToLauncherTabEvents({ newId: this.#options.newId }, state, conversationId, target),
    );
  }

  async #ownWorktree(projectId: ProjectId, note: string): Promise<ProjectId | null> {
    const project = requireProject(this.#options.workspace.state, projectId);
    if (!(await this.#options.inRepository(project.rootPath))) {
      return null;
    }
    return this.#options.createWorktree(project.worktree?.parentId ?? project.id, null, note);
  }
}
