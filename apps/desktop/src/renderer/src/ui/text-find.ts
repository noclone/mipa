export interface TextMatch {
  readonly start: number;
  readonly end: number;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const textMatches = (text: string, query: string): TextMatch[] => {
  if (query === '' || text === '') {
    return [];
  }
  const pattern = new RegExp(escapeRegExp(query), 'giu');
  return [...text.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
};

const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'svg']);

export const findRanges = (root: Node, query: string): Range[] => {
  const ranges: Range[] = [];
  if (query === '') {
    return ranges;
  }
  const document = root.ownerDocument ?? (root as Document);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      return parent === null || SKIPPED_TAGS.has(parent.tagName) || parent.closest('svg') !== null
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    for (const { start, end } of textMatches(node.textContent ?? '', query)) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      ranges.push(range);
    }
  }
  return ranges;
};

export const stepIndex = (count: number, current: number, step: 1 | -1): number =>
  count === 0 ? -1 : (((current + step) % count) + count) % count;

export const firstFromTop = (bottoms: readonly number[], viewTop: number): number => {
  if (bottoms.length === 0) {
    return -1;
  }
  const index = bottoms.findIndex((bottom) => bottom >= viewTop);
  return index === -1 ? 0 : index;
};

export const findCounter = (query: string, count: number, active: number): string | null => {
  if (query === '') {
    return null;
  }
  return count === 0 ? 'No results' : `${active + 1}/${count}`;
};
