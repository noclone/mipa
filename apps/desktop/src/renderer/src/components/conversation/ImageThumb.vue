<script setup lang="ts">
import type { ConversationId } from '@mipa/protocol';
import { onMounted, ref } from 'vue';
import { sharedItemImageCache } from '../../conversation/item-images';
import { useCore } from '../../core/connection';
import { useUi } from '../../ui/ui-state';

const props = defineProps<{ conversationId: ConversationId; itemId: string; index: number; label: string }>();
const core = useCore();
const ui = useUi();
const source = ref<string | null>(null);
const failed = ref(false);

onMounted(() => {
  sharedItemImageCache(core, (params) => core.requestQuietly('conversation.image', params))
    .source(props.conversationId, props.itemId, props.index)
    .then(
      (loaded) => {
        source.value = loaded;
      },
      () => {
        failed.value = true;
      },
    );
});

const open = (): void => {
  if (source.value !== null) {
    ui.open({ kind: 'image', image: { src: source.value, label: props.label } });
  }
};
</script>

<template>
  <button
    type="button"
    class="thumb"
    :class="{ failed }"
    :disabled="source === null"
    :aria-label="`Open ${label}`"
    :title="failed ? 'This image is no longer available' : label"
    @click="open"
  >
    <img v-if="source !== null" :src="source" :alt="label" />
  </button>
</template>

<style scoped>
.thumb {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 88px;
  height: 64px;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-card);
  cursor: zoom-in;
}

.thumb:disabled {
  cursor: default;
}

.thumb:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.thumb:hover:not(:disabled) {
  border-color: var(--border-strong);
}

.failed {
  border-style: dashed;
}

img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
