<script setup lang="ts">
import type { ConversationId, ConversationItem } from '@mipa/protocol';
import { onBeforeUnmount, ref } from 'vue';
import { COPIED_MS, copyAgain, copyLength } from '../../conversation/copy-again';
import { useCore } from '../../core/connection';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{
  conversationId: ConversationId;
  item: Extract<ConversationItem, { kind: 'clipboard' }>;
}>();

const core = useCore();
const state = ref<'idle' | 'copied' | 'gone'>('idle');
let timer: ReturnType<typeof setTimeout> | null = null;

const copy = async (): Promise<void> => {
  try {
    state.value = (await copyAgain(core, props.conversationId, props.item.entryId)) ? 'copied' : 'gone';
  } catch {
    state.value = 'gone';
  }
  if (timer !== null) {
    clearTimeout(timer);
  }
  timer = setTimeout(() => {
    if (state.value === 'copied') {
      state.value = 'idle';
    }
    timer = null;
  }, COPIED_MS);
};

onBeforeUnmount(() => {
  if (timer !== null) {
    clearTimeout(timer);
  }
});
</script>

<template>
  <div class="clipboard-row">
    <AppIcon name="clipboard" :size="14" class="icon" />
    <span class="label">Copied to your clipboard</span>
    <code class="preview" :title="item.preview">{{ item.preview }}</code>
    <span class="size">{{ copyLength(item.length) }}</span>
    <button type="button" class="again" :disabled="state === 'gone'" @click="copy">
      <AppIcon :name="state === 'copied' ? 'check' : 'copy'" :size="12" />
      {{ state === 'copied' ? 'Copied' : state === 'gone' ? 'No longer kept' : 'Copy again' }}
    </button>
  </div>
</template>

<style scoped>
.clipboard-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  align-items: center;
  min-width: 0;
  color: var(--fg-faint);
  font-size: 13px;
}

.icon {
  flex: none;
}

.label {
  flex: none;
}

.preview {
  flex: 1 1 140px;
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.size {
  flex: none;
  font-size: 12px;
}

.again {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.again:disabled {
  opacity: 0.5;
  cursor: default;
}

.again:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.again:hover:not(:disabled) {
  background: rgb(255 255 255 / 7.5%);
}
</style>
