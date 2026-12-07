import { type InjectionKey, inject, type Ref, readonly, shallowRef } from 'vue';

export interface CollapsedStorage {
  read(): string | null;
  write(value: string): void;
}

export interface CollapsedSections {
  readonly keys: Readonly<Ref<ReadonlySet<string>>>;
  isCollapsed(key: string): boolean;
  toggle(key: string): void;
  expand(keys: Iterable<string>): void;
}

const parseSaved = (saved: string | null): Set<string> => {
  if (saved === null) {
    return new Set();
  }
  try {
    const value: unknown = JSON.parse(saved);
    return Array.isArray(value) ? new Set(value.filter((key): key is string => typeof key === 'string')) : new Set();
  } catch {
    return new Set();
  }
};

const STORAGE_KEY = 'mipa.sidebar.collapsed';

export const localCollapsedStorage: CollapsedStorage = {
  read: () => {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  },
  write: (value) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      return;
    }
  },
};

export const createCollapsedSections = (storage: CollapsedStorage): CollapsedSections => {
  const keys = shallowRef<ReadonlySet<string>>(parseSaved(storage.read()));
  return {
    keys: readonly(keys),
    isCollapsed: (key) => keys.value.has(key),
    toggle: (key) => {
      const next = new Set(keys.value);
      if (!next.delete(key)) {
        next.add(key);
      }
      keys.value = next;
      storage.write(JSON.stringify([...next]));
    },
    expand: (expanded) => {
      const next = new Set(keys.value);
      let changed = false;
      for (const key of expanded) {
        changed = next.delete(key) || changed;
      }
      if (changed) {
        keys.value = next;
        storage.write(JSON.stringify([...next]));
      }
    },
  };
};

export const CollapsedSectionsKey: InjectionKey<CollapsedSections> = Symbol('CollapsedSections');

export const useCollapsedSections = (): CollapsedSections => {
  const sections = inject(CollapsedSectionsKey);
  if (sections === undefined) {
    throw new Error('the collapsed sections are not provided');
  }
  return sections;
};
