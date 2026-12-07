<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { CODE_EDITOR_OPTIONS, installMonaco, modelUri, monaco } from '../../diff/monaco';
import {
  type AlignedRanges,
  applySide,
  type ChunkState,
  computeMerge,
  ignoreSide,
  initialState,
  isResolved,
  type LineRange,
  type MergeChunk,
  type MergeCounts,
  type MergeSide,
  mapLine,
  remaining,
  splitLines,
} from '../../git/merge-model';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{
  path: string;
  base: string;
  left: string;
  right: string;
  leftLabel: string;
  rightLabel: string;
}>();
const emit = defineEmits<{ counts: [counts: MergeCounts] }>();

const DIVIDER_WIDTH = 30;
const LINE_HEIGHT = 18;

type Pane = 'left' | 'center' | 'right';
type BlockKind = 'conflict' | 'inserted' | 'deleted' | 'modified';

const leftHost = useTemplateRef<HTMLDivElement>('leftHost');
const centerHost = useTemplateRef<HTMLDivElement>('centerHost');
const rightHost = useTemplateRef<HTMLDivElement>('rightHost');

const merge = computeMerge(props.base, props.left, props.right);
const states = shallowRef<ChunkState[]>(merge.chunks.map(initialState));
const geometry = ref(0);

let editors: Record<Pane, monaco.editor.IStandaloneCodeEditor> | null = null;
let models: monaco.editor.ITextModel[] = [];
let tracked: string[] = [];
let syncing = false;
const subscriptions: monaco.IDisposable[] = [];
const highlights: Partial<Record<Pane, monaco.editor.IEditorDecorationsCollection>> = {};

let nextScope = 0;

const stateOf = (index: number): ChunkState => {
  const chunk = merge.chunks[index] as MergeChunk;
  return states.value[index] ?? initialState(chunk);
};

const sideKind = (chunk: MergeChunk, side: MergeSide): BlockKind | null => {
  if (chunk.kind === 'conflict') {
    return 'conflict';
  }
  if (chunk.kind !== 'same' && chunk.kind !== side) {
    return null;
  }
  const length = chunk[side].end - chunk[side].start;
  const baseLength = chunk.base.end - chunk.base.start;
  if (baseLength === 0) {
    return 'inserted';
  }
  return length === 0 ? 'deleted' : 'modified';
};

const centerKind = (chunk: MergeChunk): BlockKind =>
  chunk.kind === 'conflict' ? 'conflict' : (sideKind(chunk, chunk.kind === 'right' ? 'right' : 'left') ?? 'modified');

const centerRange = (index: number): LineRange => {
  const model = editors?.center.getModel();
  const id = tracked[index];
  const range = id === undefined ? null : (model?.getDecorationRange(id) ?? null);
  if (range === null) {
    return { start: 0, end: 0 };
  }
  const start = range.startLineNumber - 1;
  if (range.isEmpty()) {
    return { start, end: start };
  }
  return { start, end: range.endColumn === 1 ? range.endLineNumber - 1 : range.endLineNumber };
};

const rangeOf = (pane: Pane, index: number): LineRange => {
  const chunk = merge.chunks[index] as MergeChunk;
  return pane === 'center' ? centerRange(index) : chunk[pane];
};

const lineDecorations = (
  range: LineRange,
  kind: BlockKind,
  resolved: boolean,
  lineCount: number,
): monaco.editor.IModelDeltaDecoration[] => {
  const state = resolved ? 'done' : 'open';
  if (range.start === range.end) {
    const below = range.start >= lineCount;
    const line = below ? lineCount : range.start + 1;
    return [
      {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          isWholeLine: true,
          className: `merge-gap merge-gap-${below ? 'below' : 'above'} merge-${kind} merge-${state}`,
        },
      },
    ];
  }
  return [
    {
      range: new monaco.Range(range.start + 1, 1, range.end, 1),
      options: {
        isWholeLine: true,
        className: `merge-line merge-${kind} merge-${state}`,
        marginClassName: `merge-line merge-${kind} merge-${state}`,
      },
    },
  ];
};

const paint = (): void => {
  if (editors === null) {
    return;
  }
  for (const pane of ['left', 'center', 'right'] as const) {
    const model = editors[pane].getModel();
    if (model === null) {
      continue;
    }
    const decorations = merge.chunks.flatMap((chunk, index) => {
      const state = stateOf(index);
      if (pane === 'center') {
        return lineDecorations(centerRange(index), centerKind(chunk), isResolved(chunk, state), model.getLineCount());
      }
      const kind = sideKind(chunk, pane);
      return kind === null ? [] : lineDecorations(chunk[pane], kind, state[pane] !== 'pending', model.getLineCount());
    });
    const collection = highlights[pane];
    if (collection === undefined) {
      highlights[pane] = editors[pane].createDecorationsCollection(decorations);
    } else {
      collection.set(decorations);
    }
  }
  geometry.value += 1;
  emit('counts', remaining(merge.chunks, states.value));
};

const lineOffsets = (text: string): number[] => {
  const offsets = [0];
  for (const line of splitLines(text)) {
    offsets.push((offsets.at(-1) ?? 0) + line.length);
  }
  return offsets;
};

const track = (model: monaco.editor.ITextModel): void => {
  const offsets = lineOffsets(merge.result);
  const at = (line: number): monaco.IPosition => model.getPositionAt(offsets[line] ?? offsets.at(-1) ?? 0);
  tracked = model.deltaDecorations(
    [],
    merge.chunks.map((chunk) => {
      const start = at(chunk.result.start);
      const end = at(chunk.result.end);
      return {
        range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
        options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
      };
    }),
  );
};

const aligned = (from: Pane, to: Pane): AlignedRanges[] =>
  merge.chunks.map((_chunk, index) => ({ from: rangeOf(from, index), to: rangeOf(to, index) }));

const follow = (source: Pane): void => {
  if (editors === null || syncing) {
    return;
  }
  const top = editors[source].getScrollTop();
  const line = Math.floor(top / LINE_HEIGHT);
  const fraction = top - line * LINE_HEIGHT;
  syncing = true;
  try {
    for (const target of ['left', 'center', 'right'] as const) {
      if (target !== source) {
        editors[target].setScrollTop(mapLine(aligned(source, target), line) * LINE_HEIGHT + fraction);
      }
    }
  } finally {
    syncing = false;
  }
  geometry.value += 1;
};

const topOf = (pane: Pane, line: number): number => {
  const editor = editors?.[pane];
  if (editor === undefined) {
    return 0;
  }
  const count = editor.getModel()?.getLineCount() ?? 1;
  const top = line < count ? editor.getTopForLineNumber(line + 1) : editor.getTopForLineNumber(count) + LINE_HEIGHT;
  return top - editor.getScrollTop();
};

interface GutterLine {
  readonly number: number;
  readonly top: number;
}

interface GutterBlock {
  readonly index: number;
  readonly top: number;
  readonly height: number;
  readonly kind: BlockKind;
  readonly resolved: boolean;
}

interface GutterAction {
  readonly index: number;
  readonly top: number;
  readonly append: boolean;
}

interface Gutter {
  readonly lines: readonly GutterLine[];
  readonly blocks: readonly GutterBlock[];
  readonly actions: readonly GutterAction[];
}

const gutter = (side: MergeSide): Gutter => {
  void geometry.value;
  const editor = editors?.[side];
  if (editor === undefined) {
    return { lines: [], blocks: [], actions: [] };
  }
  const count = editor.getModel()?.getLineCount() ?? 0;
  const scrollTop = editor.getScrollTop();
  const height = editor.getLayoutInfo().height;
  const first = Math.max(0, Math.floor(scrollTop / LINE_HEIGHT));
  const last = Math.min(count, Math.ceil((scrollTop + height) / LINE_HEIGHT));
  const lines = Array.from({ length: Math.max(0, last - first) }, (_, offset) => ({
    number: first + offset + 1,
    top: topOf(side, first + offset),
  }));
  const other = side === 'left' ? 'right' : 'left';
  const blocks: GutterBlock[] = [];
  const actions: GutterAction[] = [];
  merge.chunks.forEach((chunk, index) => {
    const kind = sideKind(chunk, side);
    if (kind === null) {
      return;
    }
    const state = stateOf(index);
    const top = topOf(side, chunk[side].start);
    blocks.push({
      index,
      top,
      height: topOf(side, chunk[side].end) - top,
      kind,
      resolved: state[side] !== 'pending',
    });
    if (state[side] === 'pending') {
      actions.push({ index, top, append: state[other] === 'applied' });
    }
  });
  return { lines, blocks, actions };
};

interface Ribbon {
  readonly index: number;
  readonly points: string;
  readonly kind: BlockKind;
  readonly resolved: boolean;
}

const ribbons = (side: MergeSide): Ribbon[] => {
  void geometry.value;
  if (editors === null) {
    return [];
  }
  return merge.chunks.flatMap((chunk, index) => {
    const kind = sideKind(chunk, side);
    if (kind === null) {
      return [];
    }
    const sideTop = topOf(side, chunk[side].start);
    const sideBottom = topOf(side, chunk[side].end);
    const result = centerRange(index);
    const resultTop = topOf('center', result.start);
    const resultBottom = topOf('center', result.end);
    const [x1, x2] = side === 'left' ? [0, DIVIDER_WIDTH] : [DIVIDER_WIDTH, 0];
    const points = [`${x1},${sideTop}`, `${x2},${resultTop}`, `${x2},${resultBottom}`, `${x1},${sideBottom}`].join(
      ' ',
    );
    return [{ index, points, kind, resolved: stateOf(index)[side] !== 'pending' }];
  });
};

const setTracked = (index: number, model: monaco.editor.ITextModel, startOffset: number, length: number): void => {
  const start = model.getPositionAt(startOffset);
  const end = model.getPositionAt(startOffset + length);
  const id = tracked[index];
  const [next] = model.deltaDecorations(id === undefined ? [] : [id], [
    {
      range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
      options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
    },
  ]);
  if (next !== undefined) {
    tracked[index] = next;
  }
};

const apply = (index: number, side: MergeSide): void => {
  const chunk = merge.chunks[index];
  const model = editors?.center.getModel();
  const id = tracked[index];
  const range = id === undefined ? null : (model?.getDecorationRange(id) ?? null);
  if (chunk === undefined || model === undefined || model === null || range === null) {
    return;
  }
  const change = applySide(merge, chunk, stateOf(index), side, model.getValueInRange(range));
  const startOffset = model.getOffsetAt(range.getStartPosition());
  editors?.center.executeEdits('merge', [{ range, text: change.text, forceMoveMarkers: true }]);
  setTracked(index, model, startOffset, change.text.length);
  states.value = states.value.map((current, position) => (position === index ? change.state : current));
};

const ignore = (index: number, side: MergeSide): void => {
  states.value = states.value.map((current, position) => (position === index ? ignoreSide(current, side) : current));
};

const go = (direction: 'next' | 'previous'): void => {
  const center = editors?.center;
  if (center === undefined) {
    return;
  }
  const open = merge.chunks
    .map((chunk, index) => ({ chunk, index }))
    .filter(({ chunk, index }) => !isResolved(chunk, stateOf(index)));
  const candidates = (open.length > 0 ? open : merge.chunks.map((chunk, index) => ({ chunk, index }))).map(
    ({ index }) => centerRange(index).start,
  );
  if (candidates.length === 0) {
    return;
  }
  const line = (center.getPosition()?.lineNumber ?? 1) - 1;
  const sorted = [...new Set(candidates)].sort((first, second) => first - second);
  const target =
    direction === 'next'
      ? (sorted.find((start) => start > line) ?? sorted[0])
      : ([...sorted].reverse().find((start) => start < line) ?? sorted.at(-1));
  if (target === undefined) {
    return;
  }
  center.setPosition({ lineNumber: target + 1, column: 1 });
  center.revealLineInCenter(target + 1);
  center.focus();
};

onMounted(() => {
  installMonaco();
  const hosts = { left: leftHost.value, center: centerHost.value, right: rightHost.value };
  if (hosts.left === null || hosts.center === null || hosts.right === null) {
    return;
  }
  nextScope += 1;
  const scope = `merge-${Date.now().toString(36)}-${nextScope}`;
  const texts: Record<Pane, string> = { left: props.left, center: merge.result, right: props.right };
  const created = (['left', 'center', 'right'] as const).map((pane) => {
    const model = monaco.editor.createModel(texts[pane], undefined, modelUri(`${scope}-${pane}`, props.path));
    models.push(model);
    return [
      pane,
      monaco.editor.create(hosts[pane] as HTMLDivElement, {
        ...CODE_EDITOR_OPTIONS,
        model,
        readOnly: pane !== 'center',
        lineNumbers: pane === 'center' ? 'on' : 'off',
        lineDecorationsWidth: pane === 'center' ? 10 : 16,
      }),
    ] as const;
  });
  editors = Object.fromEntries(created) as Record<Pane, monaco.editor.IStandaloneCodeEditor>;
  const centerModel = editors.center.getModel();
  if (centerModel !== null) {
    track(centerModel);
    subscriptions.push(centerModel.onDidChangeContent(() => paint()));
  }
  for (const pane of ['left', 'center', 'right'] as const) {
    subscriptions.push(
      editors[pane].onDidScrollChange((event) => {
        if (event.scrollTopChanged) {
          follow(pane);
        }
      }),
      editors[pane].onDidLayoutChange(() => {
        geometry.value += 1;
      }),
    );
  }
  paint();
});

watch(states, paint);

onBeforeUnmount(() => {
  for (const subscription of subscriptions) {
    subscription.dispose();
  }
  if (editors !== null) {
    for (const editor of Object.values(editors)) {
      editor.dispose();
    }
  }
  editors = null;
  for (const model of models) {
    model.dispose();
  }
  models = [];
});

defineExpose({
  result: (): string => editors?.center.getValue() ?? merge.result,
  go,
  focus: (): void => editors?.center.focus(),
});
</script>

<template>
  <div class="monaco-merge">
    <div class="header left">
      <AppIcon name="lock" :size="12" class="lock" />
      <span class="label">{{ leftLabel }}</span>
    </div>
    <div class="header center">
      <span class="label">Result</span>
      <span class="file">{{ path }}</span>
    </div>
    <div class="header right">
      <AppIcon name="lock" :size="12" class="lock" />
      <span class="label">{{ rightLabel }}</span>
    </div>
    <div ref="leftHost" class="host" />
      <div class="gutter left-gutter">
        <span
          v-for="block in gutter('left').blocks"
          :key="`k${block.index}`"
          class="block"
          :class="[`merge-${block.kind}`, block.resolved ? 'merge-done' : 'merge-open', { gap: block.height === 0 }]"
          :style="{ top: `${block.top}px`, height: `${Math.max(block.height, 2)}px` }"
        />
        <span v-for="line in gutter('left').lines" :key="line.number" class="number" :style="{ top: `${line.top}px` }">
          {{ line.number }}
        </span>
        <span
          v-for="action in gutter('left').actions"
          :key="`a${action.index}`"
          class="actions"
          :style="{ top: `${action.top}px` }"
        >
          <button
            type="button"
            class="act"
            title="Ignore"
            aria-label="Ignore left change"
            @click="ignore(action.index, 'left')"
          >
            <AppIcon name="cross" :size="12" />
          </button>
          <button
            type="button"
            class="act"
            :title="action.append ? 'Append' : 'Apply'"
            :aria-label="action.append ? 'Append left change' : 'Apply left change'"
            @click="apply(action.index, 'left')"
          >
            <AppIcon name="chevronsRight" :size="12" />
          </button>
        </span>
      </div>
      <svg class="divider" :width="DIVIDER_WIDTH" aria-hidden="true">
        <polygon
          v-for="ribbon in ribbons('left')"
          :key="ribbon.index"
          :points="ribbon.points"
          class="ribbon"
          :class="[`merge-${ribbon.kind}`, ribbon.resolved ? 'merge-done' : 'merge-open']"
        />
      </svg>
      <div ref="centerHost" class="host" />
      <svg class="divider" :width="DIVIDER_WIDTH" aria-hidden="true">
        <polygon
          v-for="ribbon in ribbons('right')"
          :key="ribbon.index"
          :points="ribbon.points"
          class="ribbon"
          :class="[`merge-${ribbon.kind}`, ribbon.resolved ? 'merge-done' : 'merge-open']"
        />
      </svg>
      <div class="gutter right-gutter">
        <span
          v-for="block in gutter('right').blocks"
          :key="`k${block.index}`"
          class="block"
          :class="[`merge-${block.kind}`, block.resolved ? 'merge-done' : 'merge-open', { gap: block.height === 0 }]"
          :style="{ top: `${block.top}px`, height: `${Math.max(block.height, 2)}px` }"
        />
        <span
          v-for="line in gutter('right').lines"
          :key="line.number"
          class="number"
          :style="{ top: `${line.top}px` }"
        >
          {{ line.number }}
        </span>
        <span
          v-for="action in gutter('right').actions"
          :key="`a${action.index}`"
          class="actions"
          :style="{ top: `${action.top}px` }"
        >
          <button
            type="button"
            class="act"
            :title="action.append ? 'Append' : 'Apply'"
            :aria-label="action.append ? 'Append right change' : 'Apply right change'"
            @click="apply(action.index, 'right')"
          >
            <AppIcon name="chevronsLeft" :size="12" />
          </button>
          <button
            type="button"
            class="act"
            title="Ignore"
            aria-label="Ignore right change"
            @click="ignore(action.index, 'right')"
          >
            <AppIcon name="cross" :size="12" />
          </button>
        </span>
      </div>
      <div ref="rightHost" class="host" />
  </div>
</template>

<style scoped>
.monaco-merge {
  --merge-modified: rgb(40 53 65);
  --merge-modified-ribbon: rgb(56 85 112);
  --merge-conflict: rgb(69 48 43);
  --merge-inserted: rgb(41 68 54);
  --merge-deleted: rgb(52 54 58);
  --merge-number: rgb(75 80 89);

  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr) 64px 30px minmax(0, 1fr) 30px 64px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
}

.header.left {
  grid-column: 1 / 3;
}

.header.center {
  grid-column: 3 / 6;
}

.header.right {
  grid-column: 6 / 8;
}

.header {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  color: var(--fg);
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
}

.lock {
  flex: none;
  color: var(--fg-muted);
}

.label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.file {
  overflow: hidden;
  color: var(--fg-muted);
  text-overflow: ellipsis;
}

.host {
  min-width: 0;
  min-height: 0;
}

.gutter {
  position: relative;
  overflow: hidden;
  background: var(--bg-pane);
  font-family: var(--font-mono);
  font-size: 12px;
}

.block {
  position: absolute;
  right: 0;
  left: 0;
}

.number {
  position: absolute;
  height: 18px;
  color: var(--merge-number);
  line-height: 18px;
}

.left-gutter .number {
  right: 8px;
}

.right-gutter .number {
  left: 8px;
}

.actions {
  position: absolute;
  display: flex;
  gap: 2px;
  align-items: center;
  height: 18px;
}

.left-gutter .actions {
  left: 4px;
}

.right-gutter .actions {
  right: 4px;
}

.act {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}

.act:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.act:hover {
  background: rgb(255 255 255 / 10%);
  color: var(--fg);
}

.divider {
  height: 100%;
  overflow: hidden;
  background: var(--bg-pane);
}

.block.merge-modified,
.ribbon.merge-modified {
  fill: var(--merge-modified-ribbon);
  background: var(--merge-modified);
}

.block.merge-conflict,
.ribbon.merge-conflict {
  fill: var(--merge-conflict);
  background: var(--merge-conflict);
}

.block.merge-inserted,
.ribbon.merge-inserted {
  fill: var(--merge-inserted);
  background: var(--merge-inserted);
}

.block.merge-deleted,
.ribbon.merge-deleted {
  fill: var(--merge-deleted);
  background: var(--merge-deleted);
}

.block.merge-done,
.ribbon.merge-done {
  opacity: 0.35;
}

.monaco-merge :deep(.merge-line.merge-modified) {
  background: var(--merge-modified);
}

.monaco-merge :deep(.merge-line.merge-conflict) {
  background: var(--merge-conflict);
}

.monaco-merge :deep(.merge-line.merge-inserted) {
  background: var(--merge-inserted);
}

.monaco-merge :deep(.merge-line.merge-deleted) {
  background: var(--merge-deleted);
}

.monaco-merge :deep(.merge-line.merge-done) {
  opacity: 0.35;
}

.monaco-merge :deep(.merge-gap) {
  --merge-gap-color: var(--merge-modified-ribbon);
}

.monaco-merge :deep(.merge-gap.merge-conflict) {
  --merge-gap-color: var(--merge-conflict);
}

.monaco-merge :deep(.merge-gap.merge-inserted) {
  --merge-gap-color: var(--merge-inserted);
}

.monaco-merge :deep(.merge-gap.merge-deleted) {
  --merge-gap-color: var(--merge-deleted);
}

.monaco-merge :deep(.merge-gap-above) {
  box-shadow: inset 0 2px 0 var(--merge-gap-color);
}

.monaco-merge :deep(.merge-gap-below) {
  box-shadow: inset 0 -2px 0 var(--merge-gap-color);
}
</style>
