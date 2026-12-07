export type DiffLine =
  | { readonly kind: 'context' | 'added' | 'removed'; readonly text: string }
  | { readonly kind: 'skipped'; readonly count: number };

const MAX_CELLS = 4_000_000;
const CONTEXT_LINES = 3;

const splitLines = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

const naiveDiff = (before: readonly string[], after: readonly string[]): DiffLine[] => [
  ...before.map((text): DiffLine => ({ kind: 'removed', text })),
  ...after.map((text): DiffLine => ({ kind: 'added', text })),
];

export const lineDiff = (beforeText: string, afterText: string): DiffLine[] => {
  const before = splitLines(beforeText);
  const after = splitLines(afterText);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    start++;
  }
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const head = before.slice(0, start).map((text): DiffLine => ({ kind: 'context', text }));
  const tail = before.slice(endBefore).map((text): DiffLine => ({ kind: 'context', text }));
  const left = before.slice(start, endBefore);
  const right = after.slice(start, endAfter);
  if ((left.length + 1) * (right.length + 1) > MAX_CELLS) {
    return [...head, ...naiveDiff(left, right), ...tail];
  }
  const width = right.length + 1;
  const lengths = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      lengths[i * width + j] =
        left[i] === right[j]
          ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lengths[(i + 1) * width + j] ?? 0, lengths[i * width + j + 1] ?? 0);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      middle.push({ kind: 'context', text: left[i] as string });
      i++;
      j++;
    } else if (
      i < left.length &&
      (j === right.length || (lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0))
    ) {
      middle.push({ kind: 'removed', text: left[i] as string });
      i++;
    } else {
      middle.push({ kind: 'added', text: right[j] as string });
      j++;
    }
  }
  return [...head, ...middle, ...tail];
};

export const withContext = (lines: readonly DiffLine[], context = CONTEXT_LINES): DiffLine[] => {
  const changed = lines.map((line) => line.kind === 'added' || line.kind === 'removed');
  const near = (index: number): boolean =>
    changed.some((isChange, position) => isChange && Math.abs(position - index) <= context);
  const kept: DiffLine[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (line.kind !== 'context' || near(index)) {
      if (skipped > 0) {
        kept.push({ kind: 'skipped', count: skipped });
        skipped = 0;
      }
      kept.push(line);
    } else {
      skipped++;
    }
  });
  if (skipped > 0) {
    kept.push({ kind: 'skipped', count: skipped });
  }
  return kept;
};

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const editDiff = (edit: Record<string, unknown> | null): DiffLine[] | null => {
  const before = text(edit?.old_string);
  const after = text(edit?.new_string);
  return before === null || after === null ? null : withContext(lineDiff(before, after));
};

export const toolDiff = (toolName: string, input: unknown): DiffLine[] | null => {
  const fields = record(input);
  if (toolName === 'Edit') {
    return editDiff(fields);
  }
  if (toolName === 'MultiEdit' && Array.isArray(fields?.edits)) {
    const parts = fields.edits.map((edit) => editDiff(record(edit)));
    if (parts.some((part) => part === null)) {
      return null;
    }
    return parts.flatMap((part, index) =>
      index === 0 ? (part ?? []) : [{ kind: 'skipped' as const, count: 0 }, ...(part ?? [])],
    );
  }
  if (toolName === 'Write') {
    const content = text(fields?.content);
    return content === null ? null : lineDiff('', content);
  }
  return null;
};
