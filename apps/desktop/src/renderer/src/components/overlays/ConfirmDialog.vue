<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue';
import { type Confirmation, useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';
import OverlayFrame from './OverlayFrame.vue';

const props = defineProps<{ confirmation: Confirmation }>();
const ui = useUi();
const confirmButton = useTemplateRef<HTMLButtonElement>('confirmButton');

onMounted(() => confirmButton.value?.focus());

const confirm = (): void => {
  ui.close();
  void props.confirmation.confirm();
};
</script>

<template>
  <OverlayFrame :label="confirmation.title" @dismiss="ui.close()">
    <div class="body">
      <h2 class="title">{{ confirmation.title }}</h2>
      <p class="message">{{ confirmation.message }}</p>
      <p v-if="confirmation.subject !== undefined" class="subject">{{ confirmation.subject }}</p>
      <div class="actions">
        <button type="button" class="button" @click="ui.close()">Cancel</button>
        <button ref="confirmButton" type="button" class="button danger" @click="confirm">
          <AppIcon v-if="confirmation.confirmIcon !== undefined" :name="confirmation.confirmIcon" :size="14" />
          {{ confirmation.confirmLabel }}
        </button>
      </div>
    </div>
  </OverlayFrame>
</template>

<style scoped>
.body {
  padding: 16px;
}

.title {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 600;
}

.message {
  margin: 0 0 16px;
  color: var(--fg-muted);
}

.subject {
  margin: 0 0 16px;
  padding: 8px 12px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-input);
  color: var(--fg);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.button:focus {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
</style>
