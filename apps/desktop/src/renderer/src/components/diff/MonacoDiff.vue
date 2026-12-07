<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { wholeFileTint } from '../../diff/diff-sides';
import { installMonaco, modelUri, monaco, SHARED_DIFF_OPTIONS } from '../../diff/monaco';

const props = defineProps<{
  path: string;
  original: string;
  modified: string;
  inline: boolean;
  fit: boolean;
}>();

const host = useTemplateRef<HTMLDivElement>('host');
const height = ref<number | null>(null);
const tint = computed(() => wholeFileTint(props.original, props.modified));
let editor: monaco.editor.IStandaloneDiffEditor | null = null;
let models: { original: monaco.editor.ITextModel; modified: monaco.editor.ITextModel } | null = null;
const subscriptions: monaco.IDisposable[] = [];

let nextScope = 0;

const createModels = (): { original: monaco.editor.ITextModel; modified: monaco.editor.ITextModel } => {
  nextScope += 1;
  const scope = `diff-${Date.now().toString(36)}-${nextScope}`;
  return {
    original: monaco.editor.createModel(props.original, undefined, modelUri(`${scope}-original`, props.path)),
    modified: monaco.editor.createModel(props.modified, undefined, modelUri(`${scope}-modified`, props.path)),
  };
};

const disposeModels = (): void => {
  models?.original.dispose();
  models?.modified.dispose();
  models = null;
};

const measure = (): void => {
  if (editor === null || !props.fit) {
    height.value = null;
    return;
  }
  height.value = Math.max(
    editor.getOriginalEditor().getContentHeight(),
    editor.getModifiedEditor().getContentHeight(),
  );
};

const fitOptions = (fit: boolean): monaco.editor.IDiffEditorOptions => ({
  scrollbar: fit
    ? { vertical: 'hidden', handleMouseWheel: false, alwaysConsumeMouseWheel: false }
    : { vertical: 'auto', handleMouseWheel: true, alwaysConsumeMouseWheel: true },
  renderOverviewRuler: !fit,
});

const applyLineNumbers = (inline: boolean): void => {
  editor?.getOriginalEditor().updateOptions({ lineNumbers: inline ? 'off' : 'on' });
};

onMounted(() => {
  const element = host.value;
  if (element === null) {
    return;
  }
  installMonaco();
  editor = monaco.editor.createDiffEditor(element, {
    ...SHARED_DIFF_OPTIONS,
    ...fitOptions(props.fit),
    renderSideBySide: !props.inline,
    useInlineViewWhenSpaceIsLimited: false,
  });
  models = createModels();
  editor.setModel(models);
  applyLineNumbers(props.inline);
  subscriptions.push(
    editor.getOriginalEditor().onDidContentSizeChange(measure),
    editor.getModifiedEditor().onDidContentSizeChange(measure),
  );
  measure();
});

watch(
  () => [props.original, props.modified] as const,
  ([original, modified]) => {
    if (models === null) {
      return;
    }
    if (models.original.getValue() !== original) {
      models.original.setValue(original);
    }
    if (models.modified.getValue() !== modified) {
      models.modified.setValue(modified);
    }
  },
);

watch(
  () => props.path,
  () => {
    if (editor === null) {
      return;
    }
    const previous = models;
    models = createModels();
    editor.setModel(models);
    previous?.original.dispose();
    previous?.modified.dispose();
  },
);

watch(
  () => props.inline,
  (inline) => {
    editor?.updateOptions({ renderSideBySide: !inline });
    applyLineNumbers(inline);
  },
);

watch(
  () => props.fit,
  (fit) => {
    editor?.updateOptions(fitOptions(fit));
    measure();
  },
);

onBeforeUnmount(() => {
  for (const subscription of subscriptions) {
    subscription.dispose();
  }
  editor?.setModel(null);
  editor?.dispose();
  editor = null;
  disposeModels();
});

defineExpose({
  goTo: (direction: 'next' | 'previous'): void => {
    editor?.goToDiff(direction);
    editor?.getModifiedEditor().focus();
  },
  focus: (): void => editor?.getModifiedEditor().focus(),
});
</script>

<template>
  <div
    class="monaco-diff"
    :class="{ fit, inline, 'whole-file-added': tint === 'added', 'whole-file-deleted': tint === 'deleted' }"
    :style="height === null ? undefined : { height: `${height}px` }"
  >
    <div ref="host" class="host" />
  </div>
</template>

<style scoped>
.monaco-diff {
  width: 100%;
  height: 100%;
  min-height: 0;
}

.monaco-diff.fit {
  height: auto;
}

.host {
  height: 100%;
}

.inline .host {
  margin-left: 40px;
}

.whole-file-added
  :deep(
    .monaco-diff-editor
      :is(.monaco-editor, .diff-review)
      :is(.char-insert, .char-delete, .line-delete, .gutter-delete, .inline-deleted-margin-view-zone)
  ),
.whole-file-deleted
  :deep(
    .monaco-diff-editor
      :is(.monaco-editor, .diff-review)
      :is(.char-delete, .char-insert, .line-insert, .gutter-insert, .inline-added-margin-view-zone)
  ) {
  border-color: transparent;
  background-color: transparent;
}

.whole-file-added :deep(.monaco-diff-editor .delete-sign),
.whole-file-deleted :deep(.monaco-diff-editor .insert-sign) {
  visibility: hidden;
}
</style>
