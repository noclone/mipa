import type { ConversationId, ConversationStatus, WorkspaceState } from '@mipa/protocol';
import type { ConversationStatusListener } from '../conversations/manager';

export interface SleepHold {
  release(): void;
}

export interface SleepInhibitor {
  hold(): SleepHold;
}

export const agentWorks = (status: ConversationStatus): boolean =>
  status.activity === 'starting' || status.activity === 'running' || status.background.length > 0;

export const shouldPreventSleep = (enabled: boolean, statuses: Iterable<ConversationStatus>): boolean =>
  enabled && [...statuses].some(agentWorks);

export interface SleepGuardDependencies {
  readonly workspace: {
    readonly state: WorkspaceState;
    subscribe(listener: () => void): () => void;
  };
  readonly statuses: () => ReadonlyMap<ConversationId, ConversationStatus>;
  readonly subscribeStatus: (listener: ConversationStatusListener) => () => void;
  readonly inhibitor: SleepInhibitor;
}

export class SleepGuard {
  readonly #dependencies: SleepGuardDependencies;
  #hold: SleepHold | null = null;
  #unsubscribe: (() => void)[] = [];

  constructor(dependencies: SleepGuardDependencies) {
    this.#dependencies = dependencies;
  }

  start(): void {
    const update = (): void => this.#update();
    this.#unsubscribe = [this.#dependencies.workspace.subscribe(update), this.#dependencies.subscribeStatus(update)];
    this.#update();
  }

  dispose(): void {
    for (const unsubscribe of this.#unsubscribe) {
      unsubscribe();
    }
    this.#unsubscribe = [];
    this.#release();
  }

  #update(): void {
    const wanted = shouldPreventSleep(
      this.#dependencies.workspace.state.settings.preventSleep,
      this.#dependencies.statuses().values(),
    );
    if (wanted && this.#hold === null) {
      this.#hold = this.#dependencies.inhibitor.hold();
    } else if (!wanted) {
      this.#release();
    }
  }

  #release(): void {
    this.#hold?.release();
    this.#hold = null;
  }
}
