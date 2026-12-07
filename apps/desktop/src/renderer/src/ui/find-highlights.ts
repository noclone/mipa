export const MATCH_HIGHLIGHT = 'chat-find-match';
export const ACTIVE_HIGHLIGHT = 'chat-find-active';

export interface HighlightStore {
  set(name: string, ranges: readonly Range[]): void;
  delete(name: string): void;
}

export interface FindHighlights {
  show(owner: string, matches: readonly Range[], active: Range | null): void;
  clear(owner: string): void;
}

export const createFindHighlights = (store: HighlightStore | null): FindHighlights => {
  const matches = new Map<string, readonly Range[]>();
  const actives = new Map<string, Range>();
  const publish = (): void => {
    if (store === null) {
      return;
    }
    const all = [...matches.values()].flat();
    const active = [...actives.values()];
    for (const [name, ranges] of [
      [MATCH_HIGHLIGHT, all],
      [ACTIVE_HIGHLIGHT, active],
    ] as const) {
      if (ranges.length === 0) {
        store.delete(name);
      } else {
        store.set(name, ranges);
      }
    }
  };
  return {
    show: (owner, ranges, active) => {
      matches.set(
        owner,
        ranges.filter((range) => range !== active),
      );
      if (active === null) {
        actives.delete(owner);
      } else {
        actives.set(owner, active);
      }
      publish();
    },
    clear: (owner) => {
      matches.delete(owner);
      actives.delete(owner);
      publish();
    },
  };
};

const cssHighlightStore = (): HighlightStore | null => {
  if (typeof Highlight !== 'function' || typeof CSS === 'undefined' || !('highlights' in CSS)) {
    return null;
  }
  return {
    set: (name, ranges) => {
      CSS.highlights.set(name, new Highlight(...ranges));
    },
    delete: (name) => {
      CSS.highlights.delete(name);
    },
  };
};

let shared: FindHighlights | null = null;

export const findHighlights = (): FindHighlights => {
  shared ??= createFindHighlights(cssHighlightStore());
  return shared;
};
