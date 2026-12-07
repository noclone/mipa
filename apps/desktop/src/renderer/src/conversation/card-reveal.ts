import { type InjectionKey, inject, type Ref, readonly, ref } from 'vue';

export class CardReveal {
  readonly path: Readonly<Ref<ReadonlySet<string> | null>>;
  readonly #path = ref<ReadonlySet<string> | null>(null);

  constructor() {
    this.path = readonly(this.#path);
  }

  start(path: readonly string[]): void {
    this.#path.value = new Set(path);
  }

  end(): void {
    this.#path.value = null;
  }

  includes(ids: Iterable<string>): boolean {
    const path = this.#path.value;
    if (path === null) {
      return false;
    }
    for (const id of ids) {
      if (path.has(id)) {
        return true;
      }
    }
    return false;
  }
}

export const CardRevealKey: InjectionKey<CardReveal> = Symbol('CardReveal');

export const useCardReveal = (): CardReveal | null => inject(CardRevealKey, null);
