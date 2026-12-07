import {
  activePaneId,
  ConversationId,
  layoutPanes,
  type PaneId,
  type ProjectId,
  pendingTodos,
  type TodoId,
  type TodoImage,
  type TodoItem,
  todoOwner,
  type WorkspaceEvent,
} from '@mipa/protocol';
import { requireConversation } from '../conversation-commands';
import { CommandError } from '../errors';
import { newTab, requireProject } from '../tabs';
import type { Workspace } from '../workspace';
import { slugName } from '../worktrees/names';
import { agentPrompt, coordinatorName, coordinatorPrompt, itemsSummary } from './prompts';

export const COORDINATOR_NOTE = 'TODO coordinator';

export interface TodoWorkOptions {
  readonly workspace: Workspace;
  prompt(conversationId: ConversationId, text: string): Promise<void>;
  createWorktree(parentId: ProjectId, name: string | null, note: string): Promise<ProjectId>;
  folderFor(projectId: ProjectId, note: string): Promise<ProjectId>;
  imagePath(ownerId: ProjectId, todoId: TodoId, image: TodoImage): string;
  now(): number;
  newId(): string;
}

export interface StartedAgent {
  readonly conversationId: ConversationId;
  readonly projectId: ProjectId;
}

export class TodoWork {
  readonly #options: TodoWorkOptions;

  constructor(options: TodoWorkOptions) {
    this.#options = options;
  }

  async workOnTodos(projectId: ProjectId): Promise<{ conversationId: ConversationId }> {
    const owner = this.#owner(projectId);
    if (pendingTodos(owner.todos).length === 0) {
      throw new CommandError('conflict', 'The TODO list has nothing left to do.');
    }
    const folder = await this.#options.folderFor(projectId, COORDINATOR_NOTE);
    const conversationId = await this.#openConversation(folder, this.#coordinatorName(folder), true);
    await this.#options.prompt(conversationId, coordinatorPrompt());
    return { conversationId };
  }

  async startAgent(
    caller: ConversationId,
    name: string,
    todoIds: readonly TodoId[],
    instructions: string,
  ): Promise<StartedAgent> {
    const state = this.#options.workspace.state;
    const conversation = requireConversation(state, caller);
    const owner = this.#owner(conversation.projectId);
    const items = todoIds.map((todoId) => {
      const item = owner.todos.find((candidate) => candidate.id === todoId);
      if (item === undefined) {
        throw new CommandError('not_found', `todo ${todoId} does not exist`);
      }
      if (item.status === 'done') {
        throw new CommandError('conflict', `todo ${todoId} is already done`);
      }
      return item;
    });
    if (items.length === 0) {
      throw new CommandError('invalid_params', 'Give at least one TODO item to the agent.');
    }
    const projectId = await this.#options.createWorktree(owner.id, slugName(name), itemsSummary(items));
    const conversationId = await this.#openConversation(projectId, name, false);
    await this.#link(conversationId, caller);
    await this.#assign(owner.id, items, conversationId);
    await this.#options.prompt(
      conversationId,
      agentPrompt(items, instructions, (item, image) => this.#options.imagePath(owner.id, item.id, image)),
    );
    return { conversationId, projectId };
  }

  #coordinatorName(projectId: ProjectId): string {
    const state = this.#options.workspace.state;
    const project = requireProject(state, projectId);
    const shown = new Set(
      project.tabs.flatMap((tab) =>
        layoutPanes(tab.root).flatMap((pane) =>
          pane.content.kind === 'conversation' ? [pane.content.conversationId] : [],
        ),
      ),
    );
    const taken = state.conversations.flatMap((conversation) =>
      shown.has(conversation.id) && conversation.name !== null ? [conversation.name] : [],
    );
    return coordinatorName(project.name, taken);
  }

  #owner(projectId: ProjectId) {
    requireProject(this.#options.workspace.state, projectId);
    const owner = todoOwner(this.#options.workspace.state, projectId);
    if (owner === null) {
      throw new CommandError('not_found', `the project of worktree ${projectId} does not exist`);
    }
    return owner;
  }

  async #link(conversationId: ConversationId, coordinatorId: ConversationId): Promise<void> {
    await this.#options.workspace.update((state) => [
      {
        type: 'conversation.updated',
        conversation: { ...requireConversation(state, conversationId), coordinatorId },
      },
    ]);
  }

  async #assign(ownerId: ProjectId, items: readonly TodoItem[], conversationId: ConversationId): Promise<void> {
    const now = this.#options.now();
    await this.#options.workspace.update((state) => {
      const owner = state.projects.find((project) => project.id === ownerId);
      return items.flatMap((item): WorkspaceEvent[] => {
        const current = owner?.todos.find((candidate) => candidate.id === item.id);
        return current === undefined
          ? []
          : [
              {
                type: 'todo.updated',
                projectId: ownerId,
                item: { ...current, status: 'inProgress', conversationId, updatedAt: now },
              },
            ];
      });
    });
  }

  async #backgroundTab(projectId: ProjectId): Promise<PaneId> {
    const tab = newTab({ newId: this.#options.newId }, null);
    await this.#options.workspace.update((state) => [
      { type: 'tab.created', projectId, tab, index: requireProject(state, projectId).tabs.length },
    ]);
    return activePaneId(tab);
  }

  async #openConversation(projectId: ProjectId, name: string, focus: boolean): Promise<ConversationId> {
    const { workspace } = this.#options;
    const project = requireProject(workspace.state, projectId);
    const launcher = project.tabs
      .flatMap((tab) => (tab.root.kind === 'pane' ? layoutPanes(tab.root) : []))
      .find((pane) => pane.content.kind === 'launcher');
    const paneId =
      launcher?.id ??
      (focus ? (await workspace.execute('tab.create', { projectId })).paneId : await this.#backgroundTab(projectId));
    const { conversationId } = await workspace.execute('pane.openConversation', { paneId, conversationId: null });
    await workspace.execute('conversation.rename', { conversationId, name });
    if (focus) {
      await workspace.execute('conversation.show', { conversationId });
    }
    return ConversationId.parse(conversationId);
  }
}
