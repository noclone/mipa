import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import {
  applyEvent,
  type MethodResult,
  type ParsedMethodParams,
  type WorkspaceEvent,
  type WorkspaceMethodName,
  type WorkspaceState,
} from '@mipa/protocol';
import { planCommand } from './commands';
import { missingTabEvents } from './tabs';

export interface WorkspaceChange {
  readonly revision: number;
  readonly event: WorkspaceEvent;
  readonly state: WorkspaceState;
}

export interface WorkspaceDependencies {
  newId(): string;
  isDirectory(directoryPath: string): Promise<boolean>;
  now?(): number;
}

export const systemDependencies: WorkspaceDependencies = {
  newId: () => randomUUID(),
  isDirectory: async (directoryPath) => {
    try {
      return (await stat(directoryPath)).isDirectory();
    } catch {
      return false;
    }
  },
};

export class Workspace {
  #state: WorkspaceState;
  readonly #dependencies: WorkspaceDependencies;
  readonly #listeners = new Set<(change: WorkspaceChange) => void>();
  readonly #commitListeners = new Set<(state: WorkspaceState) => void>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(initial: WorkspaceState, dependencies: WorkspaceDependencies = systemDependencies) {
    this.#dependencies = dependencies;
    this.#state = missingTabEvents(initial, dependencies).reduce(
      (state, event) => applyEvent(state, state.revision + 1, event),
      initial,
    );
  }

  get state(): WorkspaceState {
    return this.#state;
  }

  subscribe(listener: (change: WorkspaceChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  subscribeCommits(listener: (state: WorkspaceState) => void): () => void {
    this.#commitListeners.add(listener);
    return () => this.#commitListeners.delete(listener);
  }

  execute<M extends WorkspaceMethodName>(method: M, params: ParsedMethodParams<M>): Promise<MethodResult<M>> {
    const run = this.#queue.then(() => this.#run(method, params));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #run<M extends WorkspaceMethodName>(method: M, params: ParsedMethodParams<M>): Promise<MethodResult<M>> {
    const plan = await planCommand(
      method,
      {
        state: this.#state,
        newId: this.#dependencies.newId,
        isDirectory: this.#dependencies.isDirectory,
        now: this.#dependencies.now ?? Date.now,
      },
      params,
    );
    this.#commit(plan.events);
    return plan.result;
  }

  update(build: (state: WorkspaceState) => readonly WorkspaceEvent[]): Promise<void> {
    const run = this.#queue.then(() => this.#commit(build(this.#state)));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #commit(events: readonly WorkspaceEvent[]): void {
    let next = this.#state;
    const changes: WorkspaceChange[] = [];
    const apply = (event: WorkspaceEvent): void => {
      next = applyEvent(next, next.revision + 1, event);
      changes.push({ revision: next.revision, event, state: next });
    };
    events.forEach(apply);
    missingTabEvents(next, this.#dependencies).forEach(apply);
    this.#state = next;
    for (const change of changes) {
      for (const listener of this.#listeners) {
        listener(change);
      }
    }
    if (changes.length > 0) {
      for (const listener of this.#commitListeners) {
        listener(next);
      }
    }
  }
}
