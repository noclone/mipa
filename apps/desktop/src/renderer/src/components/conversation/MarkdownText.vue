<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, useTemplateRef } from 'vue';
import { CODE_COPY_SELECTOR, copiedCodeOf, renderMarkdown, renderMarkdownDocument } from '../../conversation/markdown';

const props = defineProps<{ text: string; document?: boolean }>();

const COPIED_MS = 1500;
const timers = new Map<Element, ReturnType<typeof setTimeout>>();

const html = computed(() => (props.document ? renderMarkdownDocument(props.text) : renderMarkdown(props.text)));
const root = useTemplateRef<HTMLDivElement>('root');

const copyCode = async (event: MouseEvent): Promise<void> => {
  const button = event.target instanceof Element ? event.target.closest(CODE_COPY_SELECTOR) : null;
  const text = button === null ? null : copiedCodeOf(button);
  if (button === null || text === null) {
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return;
  }
  button.classList.add('copied');
  button.setAttribute('title', 'Copied');
  const previous = timers.get(button);
  if (previous !== undefined) {
    clearTimeout(previous);
  }
  timers.set(
    button,
    setTimeout(() => {
      button.classList.remove('copied');
      button.setAttribute('title', 'Copy the code');
      timers.delete(button);
    }, COPIED_MS),
  );
};

const onClick = (event: MouseEvent): void => {
  void copyCode(event);
};

onMounted(() => {
  root.value?.addEventListener('click', onClick);
});

onBeforeUnmount(() => {
  root.value?.removeEventListener('click', onClick);
  for (const timer of timers.values()) {
    clearTimeout(timer);
  }
});
</script>

<template>
  <div ref="root" class="markdown" v-html="html" />
</template>

<style scoped>
.markdown :deep(p),
.markdown :deep(ul),
.markdown :deep(ol),
.markdown :deep(pre),
.markdown :deep(blockquote),
.markdown :deep(table),
.markdown :deep(.code-block) {
  margin: 0 0 8px;
}

.markdown > :deep(:last-child) {
  margin-bottom: 0;
}

.markdown :deep(code) {
  padding: 1px 4px;
  border-radius: 4px;
  background: rgb(255 255 255 / 7%);
  font-family: var(--font-mono);
  font-size: 12px;
}

.markdown :deep(pre) {
  padding: 10px 12px;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-field);
}

.markdown :deep(.code-block) {
  position: relative;
}

.markdown :deep(.code-block pre) {
  margin: 0;
  padding-right: 40px;
}

.markdown :deep(.code-copy) {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 24px;
  height: 24px;
  color: var(--fg-faint);
}

.markdown :deep(.code-copy [data-icon='check']),
.markdown :deep(.code-copy.copied [data-icon='copy']) {
  display: none;
}

.markdown :deep(.code-copy.copied [data-icon='check']) {
  display: block;
}

.markdown :deep(pre code) {
  padding: 0;
  background: transparent;
}

.markdown :deep(h1),
.markdown :deep(h2),
.markdown :deep(h3) {
  margin: 12px 0 6px;
  font-size: 14px;
}

.markdown :deep(blockquote) {
  padding-left: 10px;
  border-left: 2px solid var(--border-strong);
  color: var(--fg-muted);
}

.markdown :deep(table) {
  border-collapse: collapse;
}

.markdown :deep(th),
.markdown :deep(td) {
  padding: 3px 8px;
  border: 1px solid var(--border-strong);
}

.markdown :deep(th) {
  background: rgb(255 255 255 / 4%);
  font-weight: 600;
}

.markdown :deep(a) {
  color: var(--finished);
}

.markdown :deep(a:hover) {
  color: #8cc0ff;
}
</style>
