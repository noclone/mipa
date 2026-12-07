import type { BranchCompare, DefaultBaseRef, GitStatus, LineTotals, ProjectId } from '@mipa/protocol';
import { type ShallowRef, shallowRef } from 'vue';
import type { CoreConnection } from '../core/connection';

export type CompareLoad =
  | { readonly kind: 'none' }
  | { readonly kind: 'loading'; readonly baseRef: string }
  | { readonly kind: 'done'; readonly compare: BranchCompare }
  | { readonly kind: 'failed'; readonly baseRef: string; readonly message: string };

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message !== '' ? error.message : 'Failed to load branch compare';

export class CompareTracker {
  readonly defaults: ShallowRef<DefaultBaseRef | null> = shallowRef(null);
  readonly load: ShallowRef<CompareLoad> = shallowRef({ kind: 'none' });
  readonly totals: ShallowRef<LineTotals | null> = shallowRef(null);
  readonly #core: CoreConnection;
  readonly #projectId: ProjectId;
  #key: string | null = null;
  #baseRef: string | null = null;
  #serial = 0;
  #totalsSerial = 0;
  #defaultsSerial = 0;

  constructor(core: CoreConnection, projectId: ProjectId) {
    this.#core = core;
    this.#projectId = projectId;
  }

  refreshDefaults(): void {
    const serial = ++this.#defaultsSerial;
    this.#core.requestQuietly('git.defaultBaseRef', { projectId: this.#projectId }).then(
      (defaults) => {
        if (serial === this.#defaultsSerial) {
          this.defaults.value = defaults;
        }
      },
      () => undefined,
    );
  }

  update(baseRef: string | null, status: GitStatus | null, force = false): void {
    if (baseRef === null || status === null || status.head === null) {
      ++this.#serial;
      this.#key = null;
      this.#baseRef = null;
      this.load.value = { kind: 'none' };
      this.totals.value = null;
      return;
    }
    const key = JSON.stringify([baseRef, status.branch, status.head, status.upstream]);
    if (force || key !== this.#key) {
      this.#key = key;
      this.#fetch(baseRef);
    } else {
      this.#fetchTotals();
    }
  }

  retry(): void {
    if (this.#baseRef !== null) {
      this.#fetch(this.#baseRef);
    }
  }

  #fetch(baseRef: string): void {
    const serial = ++this.#serial;
    const previous = this.load.value;
    const sameBase =
      (previous.kind === 'done' && previous.compare.baseRef === baseRef) ||
      ((previous.kind === 'loading' || previous.kind === 'failed') && previous.baseRef === baseRef);
    this.#baseRef = baseRef;
    if (!sameBase) {
      this.load.value = { kind: 'loading', baseRef };
      this.totals.value = null;
    }
    this.#core.requestQuietly('git.branchCompare', { projectId: this.#projectId, baseRef }).then(
      ({ compare }) => {
        if (serial === this.#serial) {
          this.load.value = { kind: 'done', compare };
          this.#fetchTotals();
        }
      },
      (error: unknown) => {
        if (serial === this.#serial) {
          this.load.value = { kind: 'failed', baseRef, message: messageOf(error) };
          this.totals.value = null;
        }
      },
    );
  }

  #fetchTotals(): void {
    const load = this.load.value;
    if (load.kind !== 'done' || load.compare.status !== 'ready') {
      this.totals.value = null;
      return;
    }
    const serial = ++this.#totalsSerial;
    this.#core.requestQuietly('git.lineTotals', { projectId: this.#projectId, mergeBase: load.compare.mergeBase }).then(
      ({ totals }) => {
        if (serial === this.#totalsSerial) {
          this.totals.value = totals;
        }
      },
      () => undefined,
    );
  }
}
