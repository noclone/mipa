import type { ConversationAttachment } from '@mipa/client';
import {
  type ConversationId,
  type ConversationItem,
  EMPTY_QUEUE,
  layoutConversationIds,
  type MessageQueue,
  type WorkspaceState,
} from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, readonly, ref, shallowReactive, watch } from 'vue';
import type { CoreConnection } from '../core/connection';
import type { DraftAttachment } from './attachments';
import { type Draft, EMPTY_DRAFT } from './draft';
import type { QuestionProgress } from './question-draft';
import { ReadTracker } from './read-tracker';
import { Transcript } from './transcript';

export type ConversationLoad = 'loading' | 'ready' | 'failed';

export class ConversationHost {
  readonly conversationId: ConversationId;
  readonly items: readonly ConversationItem[];
  readonly load: Readonly<Ref<ConversationLoad>>;
  readonly draft = ref<Draft>(EMPTY_DRAFT);
  readonly attachments = ref<readonly DraftAttachment[]>([]);
  readonly question = ref<QuestionProgress | null>(null);
  readonly queue: Readonly<Ref<MessageQueue>>;
  readonly #queue = ref<MessageQueue>(EMPTY_QUEUE);
  readonly newFrom: Readonly<Ref<number | null>>;
  readonly findRequest: Readonly<Ref<number>>;
  readonly #findRequest = ref(0);
  readonly #load = ref<ConversationLoad>('loading');
  readonly #newFrom = ref<number | null>(null);
  readonly #reads = new ReadTracker();
  readonly #connection: CoreConnection;
  readonly #transcript: Transcript;
  #generation = -1;
  #attachment: ConversationAttachment | null = null;
  #disposed = false;

  constructor(conversationId: ConversationId, connection: CoreConnection) {
    this.conversationId = conversationId;
    this.#connection = connection;
    const items = shallowReactive<ConversationItem[]>([]);
    this.items = items;
    this.#transcript = new Transcript(items);
    this.load = readonly(this.#load);
    this.queue = this.#queue;
    this.newFrom = readonly(this.#newFrom);
    this.findRequest = readonly(this.#findRequest);
  }

  requestFind(): void {
    this.#findRequest.value += 1;
  }

  read(): void {
    this.#reads.read(this.items.length);
    this.#newFrom.value = this.#reads.newFrom;
  }

  stopReading(): void {
    this.#reads.stopReading();
  }

  clearNew(): void {
    this.#reads.clearNew();
    this.#newFrom.value = null;
  }

  async connect(generation: number): Promise<void> {
    if (this.#generation === generation || this.#disposed) {
      return;
    }
    this.#generation = generation;
    this.#attachment = null;
    let attachment: ConversationAttachment;
    try {
      attachment = await this.#connection.attachConversation(this.conversationId, {
        snapshot: (items, _status, queue) => {
          this.#queue.value = queue;
          this.#transcript.reset(items);
          this.#reads.loaded(items.length);
          this.#load.value = 'ready';
        },
        update: (update) => {
          if (update.type === 'queue') {
            this.#queue.value = update.queue;
            return;
          }
          this.#transcript.apply(update);
          if (update.type === 'reset') {
            this.#reads.reset(update.items.length);
            this.#newFrom.value = this.#reads.newFrom;
          }
        },
      });
    } catch {
      if (this.#generation === generation) {
        this.#generation = -1;
        this.#load.value = 'failed';
      }
      return;
    }
    if (this.#disposed || this.#generation !== generation) {
      await attachment.detach().catch(() => undefined);
      return;
    }
    this.#attachment = attachment;
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    void this.#attachment?.detach().catch(() => undefined);
    this.#attachment = null;
  }
}

export interface ConversationHosts {
  acquire(conversationId: ConversationId): ConversationHost;
}

const shownConversationIds = (state: WorkspaceState | null): Set<ConversationId> =>
  new Set(
    state === null
      ? []
      : state.projects.flatMap((project) => project.tabs.flatMap((tab) => layoutConversationIds(tab.root))),
  );

export const createConversationHosts = (connection: CoreConnection): ConversationHosts => {
  const hosts = new Map<ConversationId, ConversationHost>();

  const create = (conversationId: ConversationId): ConversationHost => {
    const host = new ConversationHost(conversationId, connection);
    hosts.set(conversationId, host);
    return host;
  };

  watch(
    [connection.workspace, connection.generation, connection.status],
    ([state, generation, status]) => {
      const wanted = shownConversationIds(state);
      for (const [conversationId, host] of hosts) {
        if (!wanted.has(conversationId)) {
          host.dispose();
          hosts.delete(conversationId);
        }
      }
      for (const conversationId of wanted) {
        const host = hosts.get(conversationId) ?? create(conversationId);
        if (status === 'connected') {
          void host.connect(generation);
        }
      }
    },
    { immediate: true },
  );

  return {
    acquire: (conversationId) => hosts.get(conversationId) ?? create(conversationId),
  };
};

export const ConversationHostsKey: InjectionKey<ConversationHosts> = Symbol('ConversationHosts');

export const useConversationHosts = (): ConversationHosts => {
  const hosts = inject(ConversationHostsKey);
  if (hosts === undefined) {
    throw new Error('the conversation hosts are not provided');
  }
  return hosts;
};
