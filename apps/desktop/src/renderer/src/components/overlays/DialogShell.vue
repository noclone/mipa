<script setup lang="ts">
import AppIcon from '../AppIcon.vue';

defineProps<{ title: string; description?: string; titleId: string; wide?: boolean }>();
const emit = defineEmits<{ close: [] }>();

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && !event.defaultPrevented) {
    event.preventDefault();
    emit('close');
  }
};
</script>

<template>
  <div class="layer">
    <button type="button" class="backdrop" tabindex="-1" aria-label="Close" @mousedown.prevent="emit('close')" />
    <div class="dialog" :class="{ wide }" role="dialog" aria-modal="true" :aria-labelledby="titleId" @keydown="onKeydown">
      <div class="header">
        <h2 :id="titleId" class="title">{{ title }}</h2>
        <p v-if="description !== undefined" class="description">{{ description }}</p>
      </div>
      <div class="body">
        <slot />
      </div>
      <div v-if="$slots.footer" class="footer">
        <slot name="footer" />
      </div>
      <button type="button" class="close" aria-label="Close" @click="emit('close')">
        <AppIcon name="cross" :size="16" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.layer {
  position: fixed;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.backdrop {
  position: absolute;
  inset: 0;
  border: 0;
  background: rgb(0 0 0 / 55%);
  cursor: default;
}

.dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
  box-sizing: border-box;
  width: min(512px, calc(100vw - 32px));
  max-height: min(85vh, 40rem);
  padding: 24px;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 10px;
  background: rgb(23 23 23 / 96%);
  color: var(--fg);
  box-shadow:
    0 24px 72px rgb(0 0 0 / 55%),
    inset 0 1px 0 rgb(255 255 255 / 6%);
}

.dialog.wide {
  width: min(880px, calc(100vw - 32px));
  max-height: calc(100vh - 64px);
}

.header {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 8px;
}

.title {
  margin: 0;
  padding-right: 32px;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.description {
  margin: 0;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  margin: -4px;
  padding: 4px;
  overflow-y: auto;
}

.footer {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  justify-content: flex-end;
}

.close {
  position: absolute;
  top: 16px;
  right: 16px;
  display: flex;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: var(--fg);
  opacity: 0.7;
  cursor: pointer;
}

.close:hover {
  opacity: 1;
}

.close:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.body :deep(.form-field) {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.body :deep(.field-label) {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 12px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.body :deep(.optional) {
  color: rgb(163 163 163 / 70%);
  font-weight: 400;
}

.body :deep(.input),
.body :deep(.textarea),
.body :deep(.select) {
  box-sizing: border-box;
  width: 100%;
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  outline: none;
}

.body :deep(.select option) {
  background: var(--bg-card);
  color: var(--fg);
}

.body :deep(.textarea) {
  min-height: 64px;
  resize: vertical;
}

.body :deep(.input::placeholder),
.body :deep(.textarea::placeholder) {
  color: var(--fg-muted);
}

.body :deep(.input:focus-visible),
.body :deep(.textarea:focus-visible),
.body :deep(.select:focus-visible) {
  border-color: var(--ring);
  box-shadow: 0 0 0 3px rgb(115 115 115 / 50%);
}

.body :deep(.hint) {
  margin: 0;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.body :deep(.error) {
  margin: 0;
  color: var(--danger-fg);
  font-size: 12px;
  line-height: 16px;
}

:deep(.outline),
:deep(.primary),
:deep(.destructive) {
  flex: none;
  height: 32px;
  padding: 0 12px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
}

:deep(.primary) {
  border-color: transparent;
  background: rgb(229 229 229);
  color: rgb(23 23 23);
}

:deep(.destructive) {
  border-color: transparent;
  background: rgb(220 38 38 / 85%);
  color: #fff;
}

:deep(.outline:hover:not(:disabled)) {
  background: rgb(255 255 255 / 7.5%);
}

:deep(.primary:hover:not(:disabled)) {
  background: rgb(212 212 212);
}

:deep(.destructive:hover:not(:disabled)) {
  background: rgb(220 38 38);
}

:deep(.outline:disabled),
:deep(.primary:disabled),
:deep(.destructive:disabled) {
  opacity: 0.5;
  cursor: default;
}

:deep(.outline:focus-visible),
:deep(.primary:focus-visible),
:deep(.destructive:focus-visible) {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
</style>
