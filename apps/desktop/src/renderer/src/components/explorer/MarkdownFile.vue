<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef } from 'vue';
import MarkdownText from '../conversation/MarkdownText.vue';
import TextFindBar from '../TextFindBar.vue';

const props = defineProps<{ text: string; scrollTop: number }>();
const emit = defineEmits<{ leave: [scrollTop: number] }>();

const root = useTemplateRef<HTMLDivElement>('root');
const findBar = useTemplateRef<InstanceType<typeof TextFindBar>>('findBar');
const findOwner = `markdown-file-${useId()}`;
const finding = ref(false);

const focus = (): void => root.value?.focus();

const onKeydown = async (event: KeyboardEvent): Promise<void> => {
  if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    finding.value = true;
    await nextTick();
    findBar.value?.focus();
  }
};

const closeFind = (): void => {
  finding.value = false;
  focus();
};

onMounted(() => {
  if (root.value !== null) {
    root.value.scrollTop = props.scrollTop;
  }
});

onBeforeUnmount(() => {
  if (root.value !== null) {
    emit('leave', root.value.scrollTop);
  }
});

defineExpose({ focus });
</script>

<template>
  <div class="markdown-view">
    <TextFindBar
      v-if="finding"
      ref="findBar"
      :owner="findOwner"
      placeholder="Find in preview"
      :root="root"
      :scroller="root"
      @close="closeFind"
    />
    <div ref="root" class="markdown-file" role="document" tabindex="-1" data-local-keys @keydown="onKeydown">
      <MarkdownText class="content" :text="text" document />
    </div>
  </div>
</template>

<style scoped>
.markdown-view {
  --pane-overlay-right: 16px;

  height: 100%;
}

.markdown-file {
  height: 100%;
  padding: 24px 32px 48px;
  overflow: auto;
  outline: none;
  box-sizing: border-box;
}

.content {
  max-width: 820px;
  margin: 0 auto;
  color: var(--fg-soft);
  font-size: 14px;
  line-height: 1.65;
  overflow-wrap: break-word;
  user-select: text;
}

.markdown-file :deep(.markdown p),
.markdown-file :deep(.markdown ul),
.markdown-file :deep(.markdown ol),
.markdown-file :deep(.markdown blockquote),
.markdown-file :deep(.markdown table),
.markdown-file :deep(.markdown .code-block) {
  margin-bottom: 14px;
}

.markdown-file :deep(.markdown li > ul),
.markdown-file :deep(.markdown li > ol),
.markdown-file :deep(.markdown blockquote > :last-child) {
  margin-bottom: 0;
}

.markdown-file :deep(.markdown :is(h1, h2, h3, h4, h5, h6)) {
  margin: 26px 0 10px;
  color: var(--fg);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.3;
}

.markdown-file :deep(.markdown h1) {
  font-size: 24px;
}

.markdown-file :deep(.markdown h2) {
  font-size: 19px;
}

.markdown-file :deep(.markdown h3) {
  font-size: 16px;
}

.markdown-file :deep(.markdown > :first-child) {
  margin-top: 0;
}

.markdown-file :deep(.markdown hr) {
  margin: 24px 0;
  border: 0;
  border-top: 1px solid var(--border-strong);
}

.markdown-file :deep(.markdown img) {
  max-width: 100%;
}
</style>
