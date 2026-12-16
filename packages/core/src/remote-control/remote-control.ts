import { randomUUID } from 'node:crypto';
import {
  type Conversation,
  type ConversationActivity,
  type ConversationId,
  type ConversationStatus,
  MAX_ATTACHMENTS_DATA_LENGTH,
  type PermissionAnswer,
  type PermissionMode,
  PromptAttachment,
  type QuestionAnswer,
  type RemoteControlState,
  type RemoteControlStatus,
} from '@mipa/protocol';
import { z } from 'zod';
import { ASK_USER_QUESTION } from '../conversations/claude-provider';
import { promptContent } from '../conversations/prompt-content';
import type { MirroredPermission, Prompt, SessionMirror } from '../conversations/provider';
import type { RemoteControlHub, TranscriptReplay } from '../conversations/remote-control-hub';
import {
  type BridgeActivity,
  type BridgeCallbacks,
  type BridgeClient,
  type BridgeLink,
  BridgeLoginError,
  type BridgeLoss,
  BridgeRejectedError,
  type BridgeVerdict,
} from './bridge-client';
import type { PhoneFiles } from './phone-files';
import { imageMediaType } from './phone-files';
import type { SequenceStore } from './sequence-store';

export interface RemoteConversations {
  promptFromRemote(conversationId: ConversationId, prompt: Prompt, messageId: string): Promise<void>;
  interrupt(conversationId: ConversationId): Promise<void>;
  answerPermission(conversationId: ConversationId, requestId: string, answer: PermissionAnswer): void;
  answerQuestion(conversationId: ConversationId, requestId: string, answer: QuestionAnswer): void;
  setModel(conversationId: ConversationId, model: string | null): Promise<void>;
  setPermissionMode(conversationId: ConversationId, mode: PermissionMode): Promise<void>;
  rename(conversationId: ConversationId, name: string): Promise<void>;
  remoteControlChanged(conversationId: ConversationId, status: RemoteControlStatus | null): void;
  subscribeStatus(listener: (conversationId: ConversationId, status: ConversationStatus | null) => void): () => void;
}

export interface RemoteControlOptions {
  readonly client: BridgeClient;
  readonly sequences: SequenceStore;
  readonly files: PhoneFiles;
  conversations(): RemoteConversations;
  transcript(replay: TranscriptReplay): Promise<readonly unknown[]>;
  watchLogin(changed: () => void): () => void;
  log(message: string): void;
  schedule?(delayMs: number, run: () => void): () => void;
}

export const DEFAULT_TITLE = 'mipa conversation';
export const RETRY_BASE_MS = 5_000;
export const RETRY_MAX_MS = 5 * 60_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ACTIVITIES: Readonly<Record<ConversationActivity, BridgeActivity>> = {
  idle: 'idle',
  starting: 'running',
  running: 'running',
  waiting: 'requires_action',
};

interface Link {
  readonly conversationId: ConversationId;
  readonly sessionId: string;
  state: RemoteControlState;
  bridge: BridgeLink | null;
  generation: number;
  attempts: number;
  cancelRetry: (() => void) | null;
  waitingLogin: boolean;
  stopped: boolean;
  replay: TranscriptReplay | null;
  readonly asked: Map<string, string>;
  inbound: Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const QuestionAnswers = z.record(z.string(), z.string());

const ImageBlock = z.object({
  type: z.literal('image'),
  source: z.object({ type: z.literal('base64'), media_type: z.string(), data: z.string() }),
});

export const remotePrompt = (message: Record<string, unknown>): Prompt | null => {
  if (message.type !== 'user' || !isRecord(message.message)) {
    return null;
  }
  const content = message.message.content;
  const blocks: unknown[] =
    typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
  const text = blocks
    .flatMap((block) =>
      isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
    )
    .join('\n');
  const attachments = blocks.flatMap((block, index) => {
    const image = ImageBlock.safeParse(block);
    if (!image.success) {
      return [];
    }
    const attachment = PromptAttachment.safeParse({
      kind: 'image',
      name: `phone-image-${index + 1}`,
      mediaType: image.data.source.media_type,
      data: image.data.source.data,
    });
    return attachment.success ? [attachment.data] : [];
  });
  const remoteAttachments = Array.isArray(message.file_attachments) ? message.file_attachments : [];
  if (text.trim() === '' && attachments.length === 0 && remoteAttachments.length === 0) {
    return null;
  }
  return { text, attachments, ...(remoteAttachments.length === 0 ? {} : { remoteAttachments }) };
};

const PhoneFile = z.object({
  file_uuid: z.string().min(1),
  file_name: z.string().nullish(),
  is_image: z.boolean().nullish(),
});

export const withPhoneImages = async (
  prompt: Prompt,
  files: PhoneFiles,
  log: (message: string) => void,
): Promise<Prompt> => {
  const remote = prompt.remoteAttachments ?? [];
  if (remote.length === 0) {
    return prompt;
  }
  const downloads = await Promise.all(
    remote.map(async (entry) => {
      const file = PhoneFile.safeParse(entry);
      if (!file.success || file.data.is_image === false) {
        return null;
      }
      const download = await files.download(file.data.file_uuid);
      if (download.kind === 'failed') {
        log(`remote control: kept phone file ${file.data.file_uuid} for the agent: ${download.reason}`);
        return null;
      }
      const mediaType = imageMediaType(download.bytes);
      if (mediaType === null) {
        return null;
      }
      const attachment = PromptAttachment.safeParse({
        kind: 'image',
        name: file.data.file_name || 'Phone photo',
        mediaType,
        data: download.bytes.toString('base64'),
      });
      return attachment.success && attachment.data.kind === 'image' ? attachment.data : null;
    }),
  );
  let budget =
    MAX_ATTACHMENTS_DATA_LENGTH -
    prompt.attachments.reduce(
      (total, attachment) => total + (attachment.kind === 'image' ? attachment.data.length : 0),
      0,
    );
  const attachments = [...prompt.attachments];
  const kept: unknown[] = [];
  remote.forEach((entry, index) => {
    const image = downloads[index];
    if (image != null && image.data.length <= budget) {
      budget -= image.data.length;
      attachments.push(image);
    } else {
      kept.push(entry);
    }
  });
  return { text: prompt.text, attachments, ...(kept.length === 0 ? {} : { remoteAttachments: kept }) };
};

export const replayedMessage = (message: unknown): unknown => {
  if (!isRecord(message)) {
    return message;
  }
  const { parent_agent_id: _agent, timestamp: _timestamp, origin: _origin, ...rest } = message;
  return rest;
};

export const questionAnswer = (verdict: BridgeVerdict): QuestionAnswer => {
  if (verdict.behavior === 'deny') {
    return { kind: 'declined' };
  }
  const answers = QuestionAnswers.safeParse(verdict.updatedInput?.answers);
  return answers.success ? { kind: 'answered', answers: answers.data } : { kind: 'declined' };
};

export const permissionAnswer = (verdict: BridgeVerdict): PermissionAnswer =>
  verdict.behavior === 'deny' ? 'deny' : verdict.alwaysAllow ? 'allowAlways' : 'allow';

export const retryDelay = (attempts: number): number => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempts);

const defaultSchedule = (delayMs: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
};

export class RemoteControl implements RemoteControlHub {
  readonly #options: RemoteControlOptions;
  readonly #schedule: (delayMs: number, run: () => void) => () => void;
  readonly #links = new Map<ConversationId, Link>();
  readonly #activities = new Map<ConversationId, BridgeActivity>();
  #unsubscribeStatus: (() => void) | null = null;
  #unwatchLogin: (() => void) | null = null;
  #disposed = false;

  constructor(options: RemoteControlOptions) {
    this.#options = options;
    this.#schedule = options.schedule ?? defaultSchedule;
  }

  mirror(conversationId: ConversationId): SessionMirror {
    return {
      message: (message) => {
        const bridge = this.#links.get(conversationId)?.bridge;
        if (bridge == null) {
          return;
        }
        bridge.write(message);
        if (isRecord(message) && message.type === 'result') {
          bridge.turnEnded();
        }
      },
      permission: (request: MirroredPermission) => {
        const link = this.#links.get(conversationId);
        if (link === undefined) {
          return;
        }
        link.asked.set(request.requestId, request.toolName);
        link.bridge?.askPermission(request);
      },
    };
  }

  prompted(conversationId: ConversationId, messageId: string, prompt: Prompt): void {
    this.#links.get(conversationId)?.bridge?.write({
      type: 'user',
      uuid: messageId,
      session_id: '',
      parent_tool_use_id: null,
      message: { role: 'user', content: promptContent(prompt) },
    });
  }

  settled(conversationId: ConversationId, requestId: string): void {
    const link = this.#links.get(conversationId);
    if (link?.asked.delete(requestId)) {
      link.bridge?.cancelPermission(requestId);
    }
  }

  async create(conversation: Conversation): Promise<string> {
    return this.#options.client.create({
      title: conversation.name ?? conversation.summary ?? DEFAULT_TITLE,
      cwd: conversation.cwd,
      model: conversation.model,
    });
  }

  connect(conversationId: ConversationId, sessionId: string, replay: TranscriptReplay | null): void {
    if (this.#disposed) {
      return;
    }
    this.#watch();
    const existing = this.#links.get(conversationId);
    if (existing?.sessionId === sessionId && (existing.state === 'online' || existing.state === 'connecting')) {
      return;
    }
    if (existing !== undefined) {
      void this.#stop(existing);
    }
    const link: Link = {
      conversationId,
      sessionId,
      state: 'connecting',
      bridge: null,
      generation: 0,
      attempts: 0,
      cancelRetry: null,
      waitingLogin: false,
      stopped: false,
      replay,
      asked: new Map(),
      inbound: Promise.resolve(),
    };
    this.#links.set(conversationId, link);
    void this.#attach(link);
  }

  async disconnect(conversationId: ConversationId): Promise<void> {
    const link = this.#links.get(conversationId);
    this.#links.delete(conversationId);
    this.#options.sequences.forget(conversationId);
    if (link !== undefined) {
      await this.#stop(link);
    }
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    this.#unsubscribeStatus?.();
    this.#unwatchLogin?.();
    const links = [...this.#links.values()];
    this.#links.clear();
    for (const link of links) {
      const bridge = link.bridge;
      if (bridge !== null) {
        this.#options.sequences.set(link.conversationId, bridge.sequenceNum());
      }
    }
    await Promise.all(links.map((link) => this.#stop(link)));
    await this.#options.sequences.flush();
  }

  #watch(): void {
    if (this.#unsubscribeStatus === null) {
      this.#unsubscribeStatus = this.#options.conversations().subscribeStatus((conversationId, status) => {
        const activity = ACTIVITIES[status?.activity ?? 'idle'];
        if (this.#activities.get(conversationId) === activity) {
          return;
        }
        this.#activities.set(conversationId, activity);
        this.#links.get(conversationId)?.bridge?.reportActivity(activity);
      });
    }
    this.#unwatchLogin ??= this.#options.watchLogin(() => {
      for (const link of this.#links.values()) {
        if (link.waitingLogin && !link.stopped) {
          link.waitingLogin = false;
          void this.#attach(link);
        }
      }
    });
  }

  async #stop(link: Link): Promise<void> {
    link.stopped = true;
    link.generation += 1;
    link.cancelRetry?.();
    link.cancelRetry = null;
    const bridge = link.bridge;
    link.bridge = null;
    await bridge?.close();
  }

  #status(link: Link, status: RemoteControlStatus): void {
    link.state = status.state;
    if (!link.stopped && this.#links.get(link.conversationId) === link) {
      this.#options.conversations().remoteControlChanged(link.conversationId, status);
    }
  }

  async #attach(link: Link): Promise<void> {
    link.generation += 1;
    const generation = link.generation;
    link.cancelRetry = null;
    this.#status(link, { state: 'connecting', error: null });
    let bridge: BridgeLink;
    try {
      bridge = await this.#options.client.attach(
        link.sessionId,
        this.#options.sequences.get(link.conversationId),
        this.#callbacks(link, generation),
      );
    } catch (error) {
      if (link.stopped || link.generation !== generation) {
        return;
      }
      if (error instanceof BridgeLoginError) {
        link.waitingLogin = true;
        this.#status(link, { state: 'needsLogin', error: error.message });
      } else if (error instanceof BridgeRejectedError) {
        this.#status(link, { state: 'failed', error: error.message });
      } else {
        this.#retry(link, messageOf(error));
      }
      return;
    }
    if (link.stopped || link.generation !== generation) {
      await bridge.close();
      return;
    }
    link.bridge = bridge;
    link.attempts = 0;
    this.#status(link, { state: 'online', error: null });
    bridge.reportActivity(this.#activities.get(link.conversationId) ?? 'idle');
    const replay = link.replay;
    if (replay !== null) {
      link.replay = null;
      try {
        const messages = await this.#options.transcript(replay);
        if (link.bridge === bridge) {
          for (const message of messages) {
            bridge.write(replayedMessage(message));
          }
          bridge.turnEnded();
        }
      } catch (error) {
        this.#options.log(
          `remote control: could not replay the history of ${link.conversationId}: ${messageOf(error)}`,
        );
      }
    }
  }

  #retry(link: Link, error: string): void {
    const delay = retryDelay(link.attempts);
    link.attempts += 1;
    this.#status(link, { state: 'connecting', error });
    link.cancelRetry = this.#schedule(delay, () => {
      if (!link.stopped) {
        void this.#attach(link);
      }
    });
  }

  #lost(link: Link, generation: number, loss: BridgeLoss): void {
    if (link.stopped || link.generation !== generation) {
      return;
    }
    const bridge = link.bridge;
    if (bridge !== null) {
      this.#options.sequences.set(link.conversationId, bridge.sequenceNum());
    }
    link.bridge = null;
    link.generation += 1;
    if (loss.kind === 'replaced') {
      this.#status(link, { state: 'replaced', error: 'Another client took over this claude.ai session' });
    } else if (loss.kind === 'rejected') {
      this.#status(link, { state: 'failed', error: loss.message });
    } else {
      this.#retry(link, loss.kind === 'expired' ? 'The connection expired' : 'The connection dropped');
    }
  }

  #callbacks(link: Link, generation: number): BridgeCallbacks {
    const live = (): boolean => !link.stopped && link.generation === generation;
    const conversations = (): RemoteConversations => this.#options.conversations();
    const report = (action: string) => (error: unknown) =>
      this.#options.log(`remote control: ${action} failed for ${link.conversationId}: ${messageOf(error)}`);
    return {
      message: (message) => {
        if (!live()) {
          return;
        }
        if (link.bridge !== null) {
          this.#options.sequences.set(link.conversationId, link.bridge.sequenceNum());
        }
        const prompt = remotePrompt(message);
        if (prompt === null) {
          return;
        }
        const uuid = typeof message.uuid === 'string' && UUID_PATTERN.test(message.uuid) ? message.uuid : randomUUID();
        link.inbound = link.inbound
          .then(async () => {
            const resolved = await withPhoneImages(prompt, this.#options.files, this.#options.log);
            await conversations().promptFromRemote(link.conversationId, resolved, uuid);
          })
          .catch(report('a prompt'));
      },
      permissionAnswer: (requestId, verdict) => {
        const toolName = link.asked.get(requestId);
        if (!live() || toolName === undefined) {
          return false;
        }
        link.asked.delete(requestId);
        try {
          if (toolName === ASK_USER_QUESTION) {
            conversations().answerQuestion(link.conversationId, requestId, questionAnswer(verdict));
          } else {
            conversations().answerPermission(link.conversationId, requestId, permissionAnswer(verdict));
          }
          return true;
        } catch {
          return false;
        }
      },
      interrupt: () => {
        if (live()) {
          conversations().interrupt(link.conversationId).catch(report('an interrupt'));
        }
      },
      setModel: async (model) => {
        if (live()) {
          await conversations().setModel(link.conversationId, model);
        }
      },
      setPermissionMode: async (mode) => {
        if (live()) {
          await conversations().setPermissionMode(link.conversationId, mode);
        }
      },
      rename: (title) => {
        if (live()) {
          conversations().rename(link.conversationId, title).catch(report('a rename'));
        }
      },
      lost: (loss) => this.#lost(link, generation, loss),
    };
  }
}
