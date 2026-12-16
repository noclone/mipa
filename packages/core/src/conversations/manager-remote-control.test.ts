import { type Conversation, type ConversationId, emptyWorkspace, type PaneId } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { CommandError } from '../errors';
import { Workspace } from '../workspace';
import { FakeProvider } from './fake-provider';
import { ConversationManager } from './manager';
import type { MirroredPermission, Prompt, SessionMirror } from './provider';
import type { RemoteControlHub, TranscriptReplay } from './remote-control-hub';

const SESSION = 'cse_remote';

class RecordingHub implements RemoteControlHub {
  readonly calls: string[] = [];
  readonly prompts: { conversationId: ConversationId; messageId: string; prompt: Prompt }[] = [];
  readonly mirrors = new Map<ConversationId, SessionMirror>();
  failCreate: Error | null = null;

  mirror(conversationId: ConversationId): SessionMirror {
    const mirror: SessionMirror = {
      message: () => undefined,
      permission: (_request: MirroredPermission) => undefined,
    };
    this.mirrors.set(conversationId, mirror);
    return mirror;
  }

  prompted(conversationId: ConversationId, messageId: string, prompt: Prompt): void {
    this.prompts.push({ conversationId, messageId, prompt });
  }

  settled(conversationId: ConversationId, requestId: string): void {
    this.calls.push(`settled:${conversationId}:${requestId}`);
  }

  async create(conversation: Conversation): Promise<string> {
    this.calls.push(`create:${conversation.id}`);
    if (this.failCreate !== null) {
      throw this.failCreate;
    }
    return SESSION;
  }

  connect(conversationId: ConversationId, sessionId: string, replay: TranscriptReplay | null): void {
    this.calls.push(
      `connect:${conversationId}:${sessionId}:${replay === null ? null : `${replay.sessionId} in ${replay.directory}`}`,
    );
  }

  async disconnect(conversationId: ConversationId): Promise<void> {
    this.calls.push(`disconnect:${conversationId}`);
  }
}

const UUID = '0dddf877-63c9-49d2-9c2a-89624faa0a74';

const setup = async (options: { hub?: boolean; remoteSessionId?: string } = {}) => {
  let counter = 0;
  const newId = (): string => `id-${++counter}`;
  const workspace = new Workspace(emptyWorkspace(), { newId, isDirectory: async () => true, now: () => 1000 });
  const { projectId } = await workspace.execute('project.add', { rootPath: '/work/app' });
  const project = workspace.state.projects.find((candidate) => candidate.id === projectId);
  const tab = project?.tabs.find((candidate) => candidate.id === project.activeTabId);
  const { conversationId } = await workspace.execute('pane.openConversation', {
    paneId: tab?.root.id as PaneId,
    conversationId: null,
  });
  if (options.remoteSessionId !== undefined) {
    const current = workspace.state.conversations.find((candidate) => candidate.id === conversationId);
    await workspace.update(() =>
      current === undefined
        ? []
        : [
            {
              type: 'conversation.updated',
              conversation: {
                ...current,
                providerSessionId: 'sdk-session',
                remoteControlSessionId: options.remoteSessionId ?? null,
              },
            },
          ],
    );
  }
  const hub = new RecordingHub();
  const provider = new FakeProvider();
  const manager = new ConversationManager(workspace, {
    provider,
    newId,
    now: () => 1000,
    ...(options.hub === false ? {} : { remoteControl: hub }),
  });
  manager.start();
  const conversation = (): Conversation | undefined =>
    workspace.state.conversations.find((candidate) => candidate.id === conversationId);
  return { workspace, provider, manager, hub, conversationId, conversation, projectId };
};

describe('ConversationManager remote control', () => {
  it('connects the conversations that were exposed before a restart, without replaying their history', async () => {
    const { hub, conversationId } = await setup({ remoteSessionId: SESSION });
    expect(hub.calls).toContain(`connect:${conversationId}:${SESSION}:null`);
  });

  it('creates a claude.ai session, remembers it and connects it with the history to replay', async () => {
    const { manager, hub, conversationId, conversation, workspace } = await setup();
    const current = conversation();
    await workspace.update(() =>
      current === undefined
        ? []
        : [{ type: 'conversation.updated', conversation: { ...current, providerSessionId: 'sdk-1' } }],
    );
    await manager.setRemoteControl(conversationId, true);
    expect(conversation()?.remoteControlSessionId).toBe(SESSION);
    expect(hub.calls).toEqual([`create:${conversationId}`, `connect:${conversationId}:${SESSION}:sdk-1 in /work/app`]);
  });

  it('reconnects instead of creating a second session when the conversation is already exposed', async () => {
    const { manager, hub, conversationId } = await setup({ remoteSessionId: SESSION });
    hub.calls.length = 0;
    await manager.setRemoteControl(conversationId, true);
    expect(hub.calls).toEqual([`connect:${conversationId}:${SESSION}:null`]);
  });

  it('forgets the session and disconnects it when remote control is turned off', async () => {
    const { manager, hub, conversationId, conversation } = await setup({ remoteSessionId: SESSION });
    manager.remoteControlChanged(conversationId, { state: 'online', error: null });
    await manager.setRemoteControl(conversationId, false);
    expect(conversation()?.remoteControlSessionId).toBeNull();
    expect(hub.calls).toContain(`disconnect:${conversationId}`);
    const snapshot = await manager.attach(conversationId, { send: () => undefined });
    expect(snapshot.status.remoteControl).toBeNull();
  });

  it('leaves the conversation unexposed when claude.ai refuses to create the session', async () => {
    const { manager, hub, conversationId, conversation } = await setup();
    hub.failCreate = new Error('refused');
    await expect(manager.setRemoteControl(conversationId, true)).rejects.toThrow('refused');
    expect(conversation()?.remoteControlSessionId).toBeNull();
    const snapshot = await manager.attach(conversationId, { send: () => undefined });
    expect(snapshot.status.remoteControl).toBeNull();
  });

  it('refuses to turn remote control on when the core has no remote control', async () => {
    const { manager, conversationId } = await setup({ hub: false });
    await expect(manager.setRemoteControl(conversationId, true)).rejects.toBeInstanceOf(CommandError);
  });

  it('shows the remote control state in the status, also to clients that attach later', async () => {
    const { manager, conversationId } = await setup({ remoteSessionId: SESSION });
    manager.remoteControlChanged(conversationId, { state: 'needsLogin', error: 'log in' });
    const snapshot = await manager.attach(conversationId, { send: () => undefined });
    expect(snapshot.status.remoteControl).toEqual({ state: 'needsLogin', error: 'log in' });
    manager.remoteControlChanged(conversationId, { state: 'online', error: null });
    expect(manager.statuses().get(conversationId)?.remoteControl).toEqual({ state: 'online', error: null });
  });

  it('gives each session the mirror of its conversation', async () => {
    const { manager, provider, hub, conversationId } = await setup({ remoteSessionId: SESSION });
    await manager.prompt(conversationId, { text: 'hello', attachments: [] });
    expect(provider.last.options.mirror).toBe(hub.mirrors.get(conversationId));
  });

  it('mirrors the prompts typed in mipa, but not the ones that came from the phone', async () => {
    const { manager, provider, hub, conversationId } = await setup({ remoteSessionId: SESSION });
    await manager.prompt(conversationId, { text: 'typed here', attachments: [] });
    await manager.promptFromRemote(conversationId, { text: 'typed on the phone', attachments: [] }, UUID);
    expect(hub.prompts.map((entry) => entry.prompt.text)).toEqual(['typed here']);
    expect(hub.prompts[0]?.messageId).toBe(provider.last.messageIds[0]);
    expect(provider.last.messageIds[1]).toBe(UUID);
    expect(provider.last.prompts[1]?.text).toBe('typed on the phone');
  });

  it('shows a prompt from the phone in the conversation, under the id the phone gave it', async () => {
    const { manager, conversationId } = await setup({ remoteSessionId: SESSION });
    await manager.promptFromRemote(conversationId, { text: 'from the phone', attachments: [] }, UUID);
    const snapshot = await manager.attach(conversationId, { send: () => undefined });
    expect(snapshot.items).toContainEqual(expect.objectContaining({ kind: 'user', id: UUID, text: 'from the phone' }));
  });

  it('tells the hub when a permission request is settled, whoever answered it', async () => {
    const { manager, provider, hub, conversationId } = await setup({ remoteSessionId: SESSION });
    await manager.prompt(conversationId, { text: 'go', attachments: [] });
    const abort = new AbortController();
    const answer = provider.last.listener.permission(
      {
        requestId: 'req-1',
        toolUseId: 'tool-1',
        toolName: 'Bash',
        title: 'Run ls',
        description: null,
        canAlwaysAllow: false,
        defaultToNo: false,
      },
      abort.signal,
    );
    manager.answerPermission(conversationId, 'req-1', 'allow');
    await expect(answer).resolves.toBe('allow');
    expect(hub.calls).toContain(`settled:${conversationId}:req-1`);
  });

  it('disconnects the session of a conversation whose project was removed', async () => {
    const { workspace, hub, conversationId, conversation } = await setup({ remoteSessionId: SESSION });
    const projectId = conversation()?.projectId;
    if (projectId === undefined) {
      throw new Error('expected the conversation');
    }
    await workspace.execute('project.remove', { projectId });
    expect(hub.calls).toContain(`disconnect:${conversationId}`);
  });
});
