import {
  type ConversationId,
  DEFAULT_WORKTREE_SETTINGS,
  emptyWorkspace,
  layoutPanes,
  ProjectId,
  type TodoId,
  type TodoImage,
  TodoImageId,
} from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { Workspace } from '../workspace';
import { createTodoTools } from './todo-tools';
import { TodoWork } from './todo-work';

const imagePath = (ownerId: ProjectId, todoId: TodoId, image: TodoImage): string =>
  `/state/todo-images/${ownerId}/${todoId}/${image.id}.png`;

const setup = async () => {
  let counter = 0;
  const workspace = new Workspace(emptyWorkspace(), {
    newId: () => `id-${++counter}`,
    isDirectory: async () => true,
    now: () => 1000,
  });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const prompts: { conversationId: ConversationId; text: string }[] = [];
  const worktreeNotes: string[] = [];
  const worktreeNames: (string | null)[] = [];
  const folders: { taken: boolean; notes: string[] } = { taken: false, notes: [] };
  let createWorktree = async (_parentId: ProjectId, _name: string | null, _note: string): Promise<ProjectId> =>
    ProjectId.parse('none');
  const work = new TodoWork({
    workspace,
    prompt: async (conversationId, text) => {
      prompts.push({ conversationId, text });
    },
    createWorktree: (parentId, name, note) => createWorktree(parentId, name, note),
    folderFor: async (projectId, note) => {
      folders.notes.push(note);
      return folders.taken ? createWorktree(projectId, null, note) : projectId;
    },
    imagePath,
    now: () => 2000,
    newId: () => `id-${++counter}`,
  });
  createWorktree = async (parentId, name, note) => {
    worktreeNotes.push(note);
    worktreeNames.push(name);
    const id = ProjectId.parse(`wt-${worktreeNotes.length}`);
    await workspace.update(() => [
      {
        type: 'project.worktreeAdded',
        project: {
          id,
          name: 'Salmon',
          rootPath: `/ws/app/salmon-${worktreeNotes.length}`,
          tabs: [],
          activeTabId: null,
          baseRef: null,
          worktree: { parentId, note, preserveBranch: false, createdAt: 1 },
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: { whenAgentsFinish: '' },
        },
      },
    ]);
    return id;
  };
  const add = async (text: string): Promise<TodoId> =>
    (await workspace.execute('todo.add', { projectId, text })).todoId;
  const todos = () => workspace.state.projects.find((project) => project.id === projectId)?.todos ?? [];
  const tool = (conversationId: ConversationId, name: string) => {
    const found = createTodoTools(
      { workspace, work: () => work, imagePath },
      { kind: 'conversation', conversationId },
    ).find((candidate) => candidate.name === name);
    if (found === undefined) {
      throw new Error(`no tool ${name}`);
    }
    return found;
  };
  const attachImage = async (todoId: TodoId, id: string): Promise<void> => {
    await workspace.update((state) => {
      const item = state.projects[0]?.todos.find((candidate) => candidate.id === todoId);
      if (item === undefined) {
        throw new Error(`no todo ${todoId}`);
      }
      const image: TodoImage = { id: TodoImageId.parse(id), mediaType: 'image/png', bytes: 3 };
      return [{ type: 'todo.updated', projectId, item: { ...item, images: [...item.images, image] } }];
    });
  };
  return { workspace, projectId, work, prompts, worktreeNotes, worktreeNames, folders, add, todos, tool, attachImage };
};

describe('TODO commands', () => {
  it('adds, updates and removes items, shared by the worktrees of the project', async () => {
    const { workspace, projectId, add, todos } = await setup();
    const first = await add('Fix the login');
    expect(todos()).toEqual([
      {
        id: first,
        text: 'Fix the login',
        status: 'open',
        note: null,
        conversationId: null,
        images: [],
        createdAt: 1000,
        updatedAt: 1000,
      },
    ]);
    await workspace.update(() => [
      {
        type: 'project.worktreeAdded',
        project: {
          id: ProjectId.parse('wt'),
          name: 'wt',
          rootPath: '/ws/wt',
          tabs: [],
          activeTabId: null,
          baseRef: null,
          worktree: { parentId: projectId, note: '', preserveBranch: false, createdAt: 1 },
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: { whenAgentsFinish: '' },
        },
      },
    ]);
    await workspace.execute('todo.add', { projectId: ProjectId.parse('wt'), text: 'From the worktree' });
    await workspace.execute('todo.setSettings', {
      projectId: ProjectId.parse('wt'),
      settings: { whenAgentsFinish: 'Run task release' },
    });
    expect(workspace.state.projects.map((project) => [project.id, project.todoSettings.whenAgentsFinish])).toEqual([
      [projectId, 'Run task release'],
      ['wt', ''],
    ]);
    await workspace.execute('todo.update', { projectId, todoId: first, status: 'done', note: 'fixed' });
    expect(todos().map((item) => [item.text, item.status, item.note])).toEqual([
      ['Fix the login', 'done', 'fixed'],
      ['From the worktree', 'open', null],
    ]);
    await workspace.execute('todo.remove', { projectId, todoId: first });
    expect(todos().map((item) => item.text)).toEqual(['From the worktree']);
    await expect(workspace.execute('todo.remove', { projectId, todoId: first })).rejects.toThrow(/does not exist/);
  });
});

describe('TodoWork', () => {
  it('opens a coordinator conversation that is told to clarify first, and refuses an empty list', async () => {
    const { workspace, projectId, work, prompts, add } = await setup();
    await expect(work.workOnTodos(projectId)).rejects.toThrow(/nothing left/);
    await add('Fix the login');
    const { conversationId } = await work.workOnTodos(projectId);
    const conversation = workspace.state.conversations.find((candidate) => candidate.id === conversationId);
    expect(conversation?.name).toBe('Coordinator · app');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.text).toMatch(/AskUserQuestion/);
    expect(prompts[0]?.text).toMatch(/start_agent/);
    const shown = workspace.state.projects[0]?.tabs.flatMap((tab) => layoutPanes(tab.root).map((pane) => pane.content));
    expect(shown).toContainEqual({ kind: 'conversation', conversationId });
  });

  it('numbers coordinators running in the same place, and names them after a worktree there', async () => {
    const { workspace, projectId, work, add } = await setup();
    await add('Fix the login');
    const names = async (id: ProjectId) => {
      await work.workOnTodos(id);
      return workspace.state.conversations.filter((c) => c.projectId === id).map((c) => c.name);
    };
    await names(projectId);
    expect(await names(projectId)).toEqual(['Coordinator · app', 'Coordinator · app 2']);
    const worktree = ProjectId.parse('wt');
    await workspace.update(() => [
      {
        type: 'project.worktreeAdded',
        project: {
          id: worktree,
          name: 'auto-scroll',
          rootPath: '/ws/app/auto-scroll',
          tabs: [],
          activeTabId: null,
          baseRef: null,
          worktree: { parentId: projectId, note: '', preserveBranch: false, createdAt: 1 },
          worktreeSettings: DEFAULT_WORKTREE_SETTINGS,
          todos: [],
          todoSettings: { whenAgentsFinish: '' },
        },
      },
    ]);
    expect(await names(worktree)).toEqual(['Coordinator · auto-scroll']);
  });

  it('starts every agent in its own new worktree, and assigns it its items', async () => {
    const { workspace, projectId, work, prompts, worktreeNotes, worktreeNames, add, todos, tool, attachImage } =
      await setup();
    const login = await add('Fix the login');
    const docs = await add('Write the docs');
    await attachImage(login, 'shot');
    const { conversationId: coordinator } = await work.workOnTodos(projectId);
    const activeBefore = workspace.state.projects[0]?.activeTabId;

    const first = JSON.parse(
      await tool(coordinator, 'start_agent').run({
        name: 'Login token check',
        todoIds: [login],
        instructions: 'Keep it small',
      }),
    );
    expect(first).toEqual({ conversationId: first.conversationId, projectId: 'wt-1' });
    expect(workspace.state.conversations.find((c) => c.id === first.conversationId)).toMatchObject({
      name: 'Login token check',
      projectId: 'wt-1',
      coordinatorId: coordinator,
    });
    expect(workspace.state.projects[0]?.activeTabId).toBe(activeBefore);
    expect(todos().find((item) => item.id === login)).toMatchObject({
      status: 'inProgress',
      conversationId: first.conversationId,
    });
    expect(prompts.at(-1)?.text).toContain(`[${login}] Fix the login`);
    expect(prompts.at(-1)?.text).toContain(
      `Images attached by the user (open them with Read): /state/todo-images/${projectId}/${login}/shot.png`,
    );
    expect(prompts.at(-1)?.text).toContain('From the coordinator: Keep it small');

    const second = JSON.parse(
      await tool(coordinator, 'start_agent').run({ name: 'Docs: first draft!', todoIds: [docs], worktree: false }),
    );
    expect(second).toMatchObject({ projectId: 'wt-2' });
    expect(worktreeNotes).toEqual(['TODO: Fix the login', 'TODO: Write the docs']);
    expect(worktreeNames).toEqual(['login-token-check', 'docs-first-draft']);
    expect(workspace.state.conversations.find((c) => c.id === second.conversationId)).toMatchObject({
      name: 'Docs: first draft!',
      projectId: 'wt-2',
      coordinatorId: coordinator,
    });
    expect(workspace.state.conversations.find((c) => c.id === coordinator)?.coordinatorId).toBeNull();

    await workspace.execute('todo.update', { projectId, todoId: docs, status: 'done' });
    await expect(tool(coordinator, 'start_agent').run({ name: 'Docs', todoIds: [docs] })).rejects.toThrow(
      /already done/,
    );
  });

  it('opens the coordinator in a new worktree, named after it, when another agent is active in the folder', async () => {
    const { workspace, projectId, work, folders, add, prompts } = await setup();
    await add('Fix the login');
    folders.taken = true;
    const { conversationId } = await work.workOnTodos(projectId);
    expect(folders.notes).toEqual(['TODO coordinator']);
    expect(workspace.state.conversations.find((c) => c.id === conversationId)).toMatchObject({
      projectId: 'wt-1',
      name: 'Coordinator · Salmon',
    });
    expect(prompts.at(-1)?.conversationId).toBe(conversationId);
  });

  it('lets an agent list, add and take items', async () => {
    const { work, projectId, add, todos, tool, attachImage } = await setup();
    const login = await add('Fix the login');
    await attachImage(login, 'first');
    await attachImage(login, 'second');
    const { conversationId } = await work.workOnTodos(projectId);
    JSON.parse(await tool(conversationId, 'todo_add').run({ text: 'Found a second bug' }));
    await tool(conversationId, 'todo_update').run({ id: login, status: 'inProgress' });
    const listed = JSON.parse(await tool(conversationId, 'todo_list').run({}));
    expect(
      listed.map((item: { text: string; yours: boolean; images: string[] }) => [item.text, item.yours, item.images]),
    ).toEqual([
      [
        'Fix the login',
        true,
        [`/state/todo-images/${projectId}/${login}/first.png`, `/state/todo-images/${projectId}/${login}/second.png`],
      ],
      ['Found a second bug', false, []],
    ]);
    await tool(conversationId, 'todo_update').run({ id: login, status: 'done', note: 'Fixed the token check' });
    expect(
      JSON.parse(await tool(conversationId, 'todo_list').run({})).map((item: { text: string }) => item.text),
    ).toEqual(['Found a second bug']);
    expect(todos()[0]).toMatchObject({ status: 'done', note: 'Fixed the token check', conversationId });
  });

  it('lets an agent add and update items of another project', async () => {
    const { work, workspace, projectId, add, tool } = await setup();
    await add('Fix the login');
    const { projectId: otherId } = await workspace.execute('project.add', { rootPath: '/work/other' });
    const { conversationId } = await work.workOnTodos(projectId);
    const { id } = JSON.parse(await tool(conversationId, 'todo_add').run({ text: 'Elsewhere', projectId: otherId }));
    await tool(conversationId, 'todo_update').run({ id, projectId: otherId, status: 'done', note: 'Done there' });
    const other = workspace.state.projects.find((project) => project.id === otherId);
    expect(other?.todos).toMatchObject([{ id, text: 'Elsewhere', status: 'done', note: 'Done there' }]);
    await expect(tool(conversationId, 'todo_add').run({ text: 'Nowhere', projectId: 'missing' })).rejects.toThrow(
      'does not exist',
    );
  });
});
