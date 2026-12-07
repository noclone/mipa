import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { emptyWorkspace, type PaneId } from '@mipa/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Workspace } from '../workspace';
import { ClipboardLog } from './clipboard-log';
import { FakeProvider } from './fake-provider';
import { ConversationManager } from './manager';
import { NO_TOKENS } from './token-meter';

let directory: string;
let counter: number;
let clock: number;
const newId = (): string => `id-${++counter}`;

const setup = async (clipboard?: ClipboardLog) => {
  const workspace = new Workspace(emptyWorkspace(), { newId, isDirectory: async () => true, now: () => clock });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
  const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
  const { conversationId } = await workspace.execute('pane.openConversation', {
    paneId: tab?.root.id as PaneId,
    conversationId: null,
  });
  const provider = new FakeProvider();
  const manager = new ConversationManager(workspace, {
    provider,
    newId,
    now: () => clock,
    ...(clipboard === undefined ? {} : { clipboard }),
    sessionEnv: (id) => ({ MIPA_CONVERSATION_ID: id }),
  });
  manager.start();
  return { workspace, provider, manager, conversationId };
};

const waitFor = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 3000;
  while (!check() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-manager-extras-'));
  counter = 0;
  clock = 1_000_000;
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('ConversationManager extras', () => {
  it('gives each session its own environment', async () => {
    const { provider, manager, conversationId } = await setup();
    await manager.prompt(conversationId, { text: 'hi', attachments: [] });
    expect(provider.last.options.env).toEqual({ MIPA_CONVERSATION_ID: conversationId });
    manager.dispose();
  });

  it('shows what an agent copied in its conversation and remembers the last copy', async () => {
    const clipboard = new ClipboardLog(path.join(directory, 'clipboard'), {
      onError: (error) => {
        throw error;
      },
    });
    await clipboard.open();
    const { manager, conversationId } = await setup(clipboard);
    const { items } = await manager.attach(conversationId, { send: () => undefined });
    expect(items).toEqual([]);
    await writeFile(path.join(clipboard.inbox, `${conversationId}.1796000000000000000.9.copy`), 'git push');
    await waitFor(
      () =>
        manager.statuses().get(conversationId)?.clipboard !== null &&
        manager.statuses().get(conversationId)?.clipboard !== undefined,
    );
    expect(manager.statuses().get(conversationId)?.clipboard).toMatchObject({ preview: 'git push', length: 8 });
    const after = await manager.attach(conversationId, { send: () => undefined });
    expect(after.items).toEqual([
      {
        kind: 'clipboard',
        id: 'clipboard:1796000000000000000-9',
        entryId: '1796000000000000000-9',
        at: 1796000000000,
        preview: 'git push',
        length: 8,
      },
    ]);
    expect(await manager.clipboardText(conversationId, '1796000000000000000-9')).toBe('git push');
    manager.dispose();
    clipboard.close();
  });

  it('shows a session reminder until it is dismissed, and not again once dismissed', async () => {
    const { provider, manager, conversationId } = await setup();
    await manager.prompt(conversationId, { text: 'hi', attachments: [] });
    const reminderOf = () => manager.statuses().get(conversationId)?.reminder ?? null;
    provider.last.listener.reminder('4 items to review (/review).');
    expect(reminderOf()).toMatchObject({ text: '4 items to review (/review).' });
    manager.dismissReminder(conversationId);
    expect(reminderOf()).toBeNull();
    provider.last.listener.reminder('4 items to review (/review).');
    expect(reminderOf()).toBeNull();
    provider.last.listener.reminder('5 items to review (/review).');
    expect(reminderOf()).toMatchObject({ text: '5 items to review (/review).' });
    provider.last.listener.reminder('1 idea noted.');
    expect(reminderOf()).toMatchObject({ text: '5 items to review (/review).\n\n1 idea noted.' });
    manager.dispose();
  });

  it('offers the suggested prompt once the turn is over, until the next turn starts', async () => {
    const { provider, manager, conversationId } = await setup();
    const suggestionOf = () => manager.statuses().get(conversationId)?.suggestion ?? null;
    await manager.prompt(conversationId, { text: 'hi', attachments: [] });
    provider.last.listener.started({ sessionId: 'session-1', model: null });
    provider.last.listener.suggestion('too early');
    expect(suggestionOf()).toBeNull();
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    provider.last.listener.suggestion('run the tests');
    expect(suggestionOf()).toBe('run the tests');
    await manager.prompt(conversationId, { text: 'go on', attachments: [] });
    expect(suggestionOf()).toBeNull();
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    provider.last.listener.suggestion('commit this');
    expect(suggestionOf()).toBe('commit this');
    provider.last.listener.turnStarted();
    expect(suggestionOf()).toBeNull();
    provider.last.listener.turnEnded({ kind: 'completed' }, NO_TOKENS);
    provider.last.listener.suggestion('push it');
    provider.last.listener.reset();
    expect(suggestionOf()).toBeNull();
    manager.dispose();
  });

  it('keeps the latest session and weekly limits, until they reset', async () => {
    const { provider, manager, conversationId } = await setup();
    const seen: number[][] = [];
    manager.subscribeUsage((usage) => seen.push(usage.windows.map((window) => window.usedPercent)));
    await manager.prompt(conversationId, { text: 'hi', attachments: [] });
    provider.last.listener.rateLimit({ kind: 'session', usedPercent: 42, resetsAt: clock + 60_000 });
    provider.last.listener.rateLimit({ kind: 'weekly', usedPercent: 10, resetsAt: null });
    provider.last.listener.rateLimit({ kind: 'session', usedPercent: 45, resetsAt: clock + 60_000 });
    expect(seen).toEqual([[42], [42, 10], [45, 10]]);
    clock += 120_000;
    expect(manager.usage().windows.map((window) => window.kind)).toEqual(['weekly']);
    manager.dispose();
  });
});
