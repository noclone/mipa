import {
  type ConversationId,
  ProjectId,
  TodoId,
  type TodoImage,
  TodoStatus,
  TodoText,
  todoOwner,
} from '@mipa/protocol';
import { z } from 'zod';
import { requireTodoOwner } from '../commands';
import { requireConversation } from '../conversation-commands';
import { type AgentTool, defineTool } from '../conversations/agent-tools';
import type { Workspace } from '../workspace';
import { AGENT_NAME_MAX_LENGTH } from './prompts';
import type { TodoWork } from './todo-work';

export interface TodoToolServices {
  readonly workspace: Workspace;
  work(): TodoWork;
  imagePath(ownerId: ProjectId, todoId: TodoId, image: TodoImage): string;
}

const ownerOf = (workspace: Workspace, conversationId: ConversationId, projectId?: ProjectId) => {
  if (projectId !== undefined) {
    return requireTodoOwner(workspace.state, projectId);
  }
  const conversation = requireConversation(workspace.state, conversationId);
  const owner = todoOwner(workspace.state, conversation.projectId);
  if (owner === null) {
    throw new Error('the project of this conversation has no TODO list');
  }
  return owner;
};

const OTHER_PROJECT = 'A worktree shares the TODO list of its project; project ids come from get_state.';

export const createTodoTools = (services: TodoToolServices, conversationId: ConversationId): AgentTool[] => [
  defineTool({
    name: 'todo_list',
    description:
      'List the TODO items of your project (shared with its worktrees): id, text, status (open, inProgress, unclear, done), note, the conversation working on it, and the absolute paths of the images the user attached (open them with Read).',
    input: { includeDone: z.boolean().default(false) },
    readOnly: true,
    run: async ({ includeDone }) => {
      const owner = ownerOf(services.workspace, conversationId);
      return JSON.stringify(
        owner.todos
          .filter((item) => includeDone || item.status !== 'done')
          .map((item) => ({
            id: item.id,
            text: item.text,
            status: item.status,
            note: item.note,
            conversationId: item.conversationId,
            yours: item.conversationId === conversationId,
            images: item.images.map((image) => services.imagePath(owner.id, item.id, image)),
          })),
        null,
        2,
      );
    },
  }),
  defineTool({
    name: 'todo_add',
    description: `Add an item to the TODO list of your project, or of another project with projectId. ${OTHER_PROJECT} Returns its id.`,
    input: { text: TodoText, projectId: ProjectId.optional() },
    readOnly: false,
    run: async ({ text, projectId }) => {
      const owner = ownerOf(services.workspace, conversationId, projectId);
      const { todoId } = await services.workspace.execute('todo.add', { projectId: owner.id, text });
      return JSON.stringify({ id: todoId });
    },
  }),
  defineTool({
    name: 'todo_update',
    description: `Update a TODO item of your project, or of another project with projectId: its status (setting inProgress assigns it to you), a short note (your question when it is unclear, what you did when it is done), or its text. ${OTHER_PROJECT}`,
    input: {
      id: z.string().min(1),
      projectId: ProjectId.optional(),
      status: TodoStatus.optional(),
      note: z.string().max(4000).nullable().optional(),
      text: TodoText.optional(),
    },
    readOnly: false,
    run: async ({ id, projectId, status, note, text }) => {
      const owner = ownerOf(services.workspace, conversationId, projectId);
      await services.workspace.execute('todo.update', {
        projectId: owner.id,
        todoId: TodoId.parse(id),
        status,
        note,
        text,
        ...(status === 'inProgress' ? { conversationId } : {}),
      });
      return 'updated';
    },
  }),
  defineTool({
    name: 'start_agent',
    description:
      'Start another agent on some TODO items, in a new tab the user can follow. It works in a new git worktree of the project, on its own branch, since mipa never lets two agents work in the same folder. The items are set to inProgress for it. name is a short title of 3 to 5 words saying what the agent works on (e.g. "Auto-scroll after send"): it names the agent\'s tab, its worktree and its branch. Returns its conversation id and the id of its worktree.',
    input: {
      name: z.string().trim().min(1).max(AGENT_NAME_MAX_LENGTH),
      todoIds: z.array(z.string().min(1)).min(1),
      instructions: z.string().max(8000).default(''),
    },
    readOnly: false,
    run: async ({ name, todoIds, instructions }) =>
      JSON.stringify(
        await services.work().startAgent(
          conversationId,
          name,
          todoIds.map((todoId) => TodoId.parse(todoId)),
          instructions,
        ),
      ),
  }),
];
