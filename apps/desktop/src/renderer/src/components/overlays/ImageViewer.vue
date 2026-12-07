<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue';
import { type ImagePreview, useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';

defineProps<{ image: ImagePreview }>();
const ui = useUi();
const frame = useTemplateRef<HTMLElement>('frame');

onMounted(() => frame.value?.focus());

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && !event.defaultPrevented) {
    event.preventDefault();
    ui.close();
  }
};
</script>

<template>
  <div
    ref="frame"
    class="viewer"
    role="dialog"
    aria-modal="true"
    :aria-label="image.label"
    tabindex="-1"
    @keydown="onKeydown"
    @mousedown.self.prevent="ui.close()"
  >
    <img :src="image.src" :alt="image.label" />
    <button type="button" class="close" aria-label="Close" @click="ui.close()">
      <AppIcon name="cross" :size="16" />
    </button>
  </div>
</template>

<style scoped>
.viewer {
  position: fixed;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 80px 48px 48px;
  background: rgb(0 0 0 / 78%);
  outline: none;
}

img {
  max-width: 100%;
  max-height: 100%;
  border-radius: var(--radius);
  box-shadow: var(--shadow-overlay);
  object-fit: contain;
}

.close {
  position: absolute;
  top: 44px;
  right: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: rgb(255 255 255 / 10%);
  color: var(--fg);
  cursor: pointer;
}

.close:hover {
  background: rgb(255 255 255 / 18%);
}
</style>
