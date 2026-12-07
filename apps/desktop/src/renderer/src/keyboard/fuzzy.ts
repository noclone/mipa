export interface FuzzyMatch {
  readonly score: number;
  readonly positions: readonly number[];
}

const isWordStart = (text: string, index: number): boolean => {
  if (index === 0) {
    return true;
  }
  const previous = text[index - 1] ?? '';
  const current = text[index] ?? '';
  return /[\s\-_./:]/.test(previous) || (previous === previous.toLowerCase() && current !== current.toLowerCase());
};

const isSubsequence = (needle: readonly string[], haystack: string, from: number): boolean => {
  let position = from;
  for (const character of needle) {
    const index = haystack.indexOf(character, position);
    if (index === -1) {
      return false;
    }
    position = index + 1;
  }
  return true;
};

export const fuzzyMatch = (query: string, text: string): FuzzyMatch | null => {
  const needle = [...query.toLowerCase()].filter((character) => character.trim() !== '');
  if (needle.length === 0) {
    return { score: 0, positions: [] };
  }
  const haystack = text.toLowerCase();
  const positions: number[] = [];
  let score = 0;
  let from = 0;
  for (const [offset, character] of needle.entries()) {
    let index = haystack.indexOf(character, from);
    if (index === -1) {
      return null;
    }
    const previous = positions.at(-1);
    const rest = needle.slice(offset + 1);
    if (!isWordStart(text, index) && !(previous !== undefined && index === previous + 1)) {
      let candidate = haystack.indexOf(character, index + 1);
      while (candidate !== -1 && !isWordStart(text, candidate)) {
        candidate = haystack.indexOf(character, candidate + 1);
      }
      if (candidate !== -1 && isSubsequence(rest, haystack, candidate + 1)) {
        index = candidate;
      }
    }
    score += 1;
    if (previous !== undefined && index === previous + 1) {
      score += 4;
    }
    if (isWordStart(text, index)) {
      score += 3;
    }
    positions.push(index);
    from = index + 1;
  }
  const first = positions[0] ?? 0;
  return { score: score - first * 0.01 - text.length * 0.001, positions };
};

export const fuzzyFilter = <T>(
  items: readonly T[],
  query: string,
  text: (item: T) => string,
): { item: T; match: FuzzyMatch }[] =>
  items
    .flatMap((item, order) => {
      const match = fuzzyMatch(query, text(item));
      return match === null ? [] : [{ item, match, order }];
    })
    .sort((left, right) => right.match.score - left.match.score || left.order - right.order)
    .map(({ item, match }) => ({ item, match }));
