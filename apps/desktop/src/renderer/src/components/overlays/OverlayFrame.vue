<script setup lang="ts">
defineProps<{ label: string; wide?: boolean }>();
const emit = defineEmits<{ dismiss: [] }>();

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && !event.defaultPrevented) {
    event.preventDefault();
    emit('dismiss');
  }
};
</script>

<template>
  <div class="layer">
    <button type="button" class="backdrop" tabindex="-1" aria-label="Close" @mousedown.prevent="emit('dismiss')" />
    <div class="panel" :class="{ wide }" role="dialog" aria-modal="true" :aria-label="label" @keydown="onKeydown">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.layer {
  position: fixed;
  inset: 0;
  z-index: 10;
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 16px;
}

.backdrop {
  position: absolute;
  inset: 0;
  border: 0;
  background: var(--backdrop);
  cursor: default;
}

.panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(560px, calc(100vw - 32px));
  max-height: 70vh;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: var(--radius-lg);
  background: var(--bg-card);
  box-shadow: var(--shadow-overlay);
  overflow: hidden;
}

.panel.wide {
  width: min(760px, calc(100vw - 32px));
  max-height: 80vh;
}
</style>
