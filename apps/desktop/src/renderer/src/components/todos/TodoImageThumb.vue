<script setup lang="ts">
import { useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ source: string | null; label: string; failed?: boolean }>();
const emit = defineEmits<{ remove: [] }>();
const ui = useUi();

const open = (): void => {
  if (props.source !== null) {
    ui.open({ kind: 'image', image: { src: props.source, label: props.label } });
  }
};
</script>

<template>
  <li class="todo-thumb" :class="{ failed }">
    <button
      type="button"
      class="preview"
      :disabled="source === null"
      :aria-label="`Open ${label}`"
      :title="failed ? 'This image is no longer available' : label"
      @click="open"
    >
      <img v-if="source !== null" :src="source" :alt="label" />
    </button>
    <button type="button" class="remove" :aria-label="`Remove ${label}`" title="Remove the image" @click="emit('remove')">
      <AppIcon name="cross" :size="10" />
    </button>
  </li>
</template>

<style scoped>
.todo-thumb {
  position: relative;
  flex: none;
  width: 64px;
  height: 48px;
}

img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.preview {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-card);
  cursor: zoom-in;
}

.preview:disabled {
  cursor: default;
}

.preview:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.failed .preview {
  border-style: dashed;
}

.preview:hover:not(:disabled) {
  border-color: var(--border-strong);
}

.remove {
  position: absolute;
  top: -5px;
  right: -5px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: 999px;
  background: var(--bg-field);
  color: var(--fg-muted);
  opacity: 0;
  cursor: pointer;
}

.remove:hover {
  color: var(--fg);
}

.remove:focus-visible,
.todo-thumb:hover .remove {
  opacity: 1;
}
</style>
