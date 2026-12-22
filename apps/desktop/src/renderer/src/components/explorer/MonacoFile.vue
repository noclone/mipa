<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue';
import { CODE_EDITOR_OPTIONS, installMonaco, monaco } from '../../diff/monaco';
import type { EditorPort } from '../../explorer/file-document';
import type { EditorViewState } from '../../explorer/file-explorer';

const props = defineProps<{ path: string; text: string; viewState: EditorViewState | null }>();
const emit = defineEmits<{ ready: [port: EditorPort]; change: []; save: []; blur: []; leave: [state: EditorViewState] }>();

const host = useTemplateRef<HTMLDivElement>('host');
let editor: monaco.editor.IStandaloneCodeEditor | null = null;
let model: monaco.editor.ITextModel | null = null;
const subscriptions: monaco.IDisposable[] = [];

let nextScope = 0;

const fileUri = (path: string): monaco.Uri => {
  nextScope += 1;
  return monaco.Uri.from({
    scheme: 'mipa-file',
    authority: `file-${Date.now().toString(36)}-${nextScope}`,
    path: `/${path}`,
  });
};

const replace = (text: string): void => {
  if (editor === null || model === null || model.getValue() === text) {
    return;
  }
  const view = editor.saveViewState();
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
  if (view !== null) {
    editor.restoreViewState(view);
  }
};

onMounted(() => {
  const element = host.value;
  if (element === null) {
    return;
  }
  installMonaco();
  model = monaco.editor.createModel(props.text, undefined, fileUri(props.path));
  editor = monaco.editor.create(element, {
    ...CODE_EDITOR_OPTIONS,
    model,
    folding: true,
    renderLineHighlight: 'line',
    overviewRulerLanes: 2,
  });
  if (props.viewState !== null) {
    editor.restoreViewState(props.viewState);
  }
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => emit('save'));
  const opened = model;
  subscriptions.push(
    opened.onDidChangeContent(() => emit('change')),
    editor.onDidBlurEditorText(() => emit('blur')),
  );
  emit('ready', {
    text: () => opened.getValue(),
    revision: () => opened.getAlternativeVersionId(),
    replace,
  });
});

onBeforeUnmount(() => {
  const state = editor?.saveViewState() ?? null;
  if (state !== null) {
    emit('leave', state);
  }
  for (const subscription of subscriptions) {
    subscription.dispose();
  }
  editor?.dispose();
  editor = null;
  model?.dispose();
  model = null;
});

defineExpose({
  focus: (): void => editor?.focus(),
});
</script>

<template>
  <div ref="host" class="monaco-file" data-local-keys />
</template>

<style scoped>
.monaco-file {
  width: 100%;
  height: 100%;
}
</style>
