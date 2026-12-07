<script setup lang="ts">
import type { MergeSides, PaneId, ProjectId, RelativePath } from '@mipa/protocol';
import { computed, defineAsyncComponent, onMounted, ref, shallowRef, useTemplateRef } from 'vue';
import { useCore } from '../../core/connection';
import { paneLocation } from '../../core/selectors';
import type { MergeCounts } from '../../git/merge-model';
import { useToasts } from '../../ui/toasts';
import { useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';
import type MonacoMergeComponent from './MonacoMerge.vue';

const MonacoMerge = defineAsyncComponent(() => import('./MonacoMerge.vue'));

const props = defineProps<{ paneId: PaneId; path: RelativePath; active: boolean }>();
const core = useCore();
const ui = useUi();
const toasts = useToasts();
const editor = useTemplateRef<InstanceType<typeof MonacoMergeComponent>>('editor');

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly sides: MergeSides };

const load = shallowRef<Load>({ kind: 'loading' });
const counts = ref<MergeCounts>({ changes: 0, conflicts: 0 });
const busy = ref(false);

const projectId = computed<ProjectId | null>(() => {
  const state = core.workspace.value;
  return state === null ? null : (paneLocation(state, props.paneId)?.project.id ?? null);
});

const texts = computed(() => {
  if (load.value.kind !== 'ready') {
    return null;
  }
  const { base, ours, theirs } = load.value.sides;
  if (ours.kind !== 'text' || theirs.kind !== 'text' || (base.kind !== 'text' && base.kind !== 'missing')) {
    return null;
  }
  return { base: base.kind === 'text' ? base.text : '', left: ours.text, right: theirs.text };
});

const notice = computed(() => {
  if (load.value.kind !== 'ready' || texts.value !== null) {
    return null;
  }
  const { ours, theirs } = load.value.sides;
  if (ours.kind === 'missing' || theirs.kind === 'missing') {
    return 'One side deleted this file. Use Keep file or Keep deletion in Source Control.';
  }
  return 'This file cannot be merged line by line. Accept your version or theirs.';
});

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const summary = computed(() => {
  const { changes, conflicts } = counts.value;
  const parts = [
    ...(changes === 0 ? [] : [plural(changes, 'change')]),
    ...(conflicts === 0 ? [] : [plural(conflicts, 'conflict')]),
  ];
  return parts.length === 0 ? 'All changes have been processed' : parts.join(', ');
});

const reload = async (): Promise<void> => {
  const id = projectId.value;
  if (id === null) {
    return;
  }
  load.value = { kind: 'loading' };
  try {
    const { sides } = await core.requestQuietly('git.mergeSides', { projectId: id, path: props.path });
    load.value = { kind: 'ready', sides };
  } catch (error) {
    load.value = { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
};

onMounted(() => void reload());

const close = (): void => {
  void core.request('pane.close', { paneId: props.paneId }).catch(() => undefined);
};

const finish = async (run: (id: ProjectId) => Promise<unknown>): Promise<void> => {
  const id = projectId.value;
  if (id === null || busy.value) {
    return;
  }
  busy.value = true;
  try {
    await run(id);
    close();
  } catch (error) {
    toasts.show({ kind: 'error', title: error instanceof Error ? error.message : String(error) });
  } finally {
    busy.value = false;
  }
};

const accept = (resolution: 'acceptYours' | 'acceptTheirs'): void => {
  void finish((id) => core.requestQuietly('git.resolveConflict', { projectId: id, path: props.path, resolution }));
};

const writeResult = (stage: boolean): void => {
  const text = editor.value?.result();
  if (text === undefined) {
    return;
  }
  void finish((id) => core.requestQuietly('git.applyMerge', { projectId: id, path: props.path, text, stage }));
};

const applyResult = (): void => writeResult(true);

const saveAndClose = (): void => writeResult(false);

const apply = (): void => {
  const left = counts.value.conflicts;
  if (left === 0) {
    applyResult();
    return;
  }
  ui.open({
    kind: 'confirm',
    confirmation: {
      title: 'Apply with unresolved conflicts?',
      message: `${left === 1 ? '1 conflict is' : `${left} conflicts are`} not resolved. The result keeps the base text there.`,
      confirmLabel: 'Apply',
      subject: props.path,
      confirm: async () => applyResult(),
    },
  });
};
</script>

<template>
  <div class="merge-view">
    <header class="toolbar">
      <button
        v-if="texts !== null"
        type="button"
        class="icon-button"
        title="Previous conflict"
        aria-label="Previous conflict"
        @click="editor?.go('previous')"
      >
        <AppIcon name="arrowUp" :size="14" />
      </button>
      <button
        v-if="texts !== null"
        type="button"
        class="icon-button"
        title="Next conflict"
        aria-label="Next conflict"
        @click="editor?.go('next')"
      >
        <AppIcon name="arrowDown" :size="14" />
      </button>
      <span class="spacer" />
      <span v-if="texts !== null" class="summary">{{ summary }}</span>
    </header>
    <p v-if="load.kind === 'loading'" class="notice">Loading…</p>
    <div v-else-if="load.kind === 'failed'" class="notice">
      <p>{{ load.message }}</p>
      <button type="button" class="text-button" @click="reload">Retry</button>
    </div>
    <p v-else-if="notice !== null" class="notice">{{ notice }}</p>
    <MonacoMerge
      v-else-if="texts !== null && load.kind === 'ready'"
      ref="editor"
      :path="path"
      :base="texts.base"
      :left="texts.left"
      :right="texts.right"
      :left-label="`Changes from ${load.sides.oursLabel}`"
      :right-label="`Changes from ${load.sides.theirsLabel}`"
      @counts="counts = $event"
    />
    <footer v-if="load.kind === 'ready'" class="footer">
      <button type="button" class="text-button" :disabled="busy" @click="accept('acceptYours')">Accept Left</button>
      <button type="button" class="text-button" :disabled="busy" @click="accept('acceptTheirs')">Accept Right</button>
      <span class="spacer" />
      <button v-if="texts !== null" type="button" class="primary" :disabled="busy" @click="apply">
        Apply Changes
      </button>
      <button v-if="texts !== null" type="button" class="text-button" :disabled="busy" @click="saveAndClose">
        Save and Close
      </button>
    </footer>
  </div>
</template>

<style scoped>
.merge-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--bg-pane);
}

.toolbar {
  display: flex;
  flex: none;
  gap: 4px;
  align-items: center;
  box-sizing: border-box;
  height: 36px;
  padding: 0 calc(var(--pane-overlay-right) + 4px) 0 14px;
  border-bottom: 1px solid var(--border);
}

.spacer {
  flex: 1;
}

.footer {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  box-sizing: border-box;
  height: 44px;
  padding: 0 14px;
  border-top: 1px solid var(--border);
}

.summary {
  flex: none;
  color: var(--fg-muted);
  font-size: 12px;
}

.text-button {
  height: 24px;
  padding: 0 8px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  font-size: 12px;
  cursor: pointer;
}

.text-button:disabled {
  color: var(--fg-faint);
  cursor: default;
}

.text-button:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.text-button:hover:not(:disabled) {
  background: var(--bg-hover);
}

.primary {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: rgb(56 113 225);
  color: rgb(255 255 255);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.primary:disabled {
  opacity: 0.5;
  cursor: default;
}

.primary:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.notice {
  margin: 0;
  padding: 16px;
  color: var(--fg-muted);
  font-size: 13px;
}
</style>
