<script setup lang="ts">
import { computed } from 'vue';
import { useCore } from '../../core/connection';
import { restartToast } from '../../ui/restart-toast';
import { type Toast, useToasts } from '../../ui/toasts';
import AppIcon from '../AppIcon.vue';
import RestartToast from './RestartToast.vue';

const toasts = useToasts();
const core = useCore();
const restartShown = computed(() => restartToast.shown.value && core.restart.value.agents.length > 0);

const runAction = (toast: Toast): void => {
  toasts.dismiss(toast.id);
  toast.action?.run();
};
</script>

<template>
  <section
    v-if="toasts.items.value.length > 0 || restartShown"
    class="toasts"
    aria-label="Notifications"
    aria-live="polite"
    @mouseenter="toasts.pause()"
    @mouseleave="toasts.resume()"
  >
    <RestartToast />
    <div v-for="toast in toasts.items.value" :key="toast.id" class="toast" role="status">
      <button type="button" class="close" aria-label="Close notification" @click="toasts.dismiss(toast.id)">
        <AppIcon name="cross" :size="12" />
      </button>
      <AppIcon v-if="toast.kind === 'success'" name="check" :size="16" class="kind success" />
      <AppIcon v-else-if="toast.kind === 'error'" name="alert" :size="16" class="kind error" />
      <AppIcon v-else-if="toast.kind === 'warning'" name="alert" :size="16" class="kind" />
      <div class="content">
        <p class="title">{{ toast.title }}</p>
        <p v-if="toast.description !== null" class="description">{{ toast.description }}</p>
      </div>
      <button v-if="toast.action !== null" type="button" class="action" @click="runAction(toast)">
        {{ toast.action.label }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.toasts {
  position: fixed;
  right: 16px;
  bottom: 40px;
  z-index: 30;
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 416px;
  max-width: calc(100vw - 32px);
}

.toast {
  position: relative;
  display: flex;
  gap: 10px;
  align-items: center;
  box-sizing: border-box;
  padding: 14px 16px;
  border: 1px solid rgb(240 240 240 / 22%);
  border-radius: 10px;
  background: rgb(56 56 56);
  box-shadow:
    rgb(0 0 0 / 70%) 0 18px 48px -8px,
    rgb(0 0 0 / 35%) 0 4px 12px 0,
    rgb(255 255 255 / 8%) 0 1px 0 0 inset;
  color: rgb(240 240 240);
  font-size: 13px;
  animation: toast-in 0.4s ease;
}

.kind {
  flex: none;
}

.kind.success {
  color: var(--success);
}

.kind.error {
  color: var(--danger-fg);
}

.content {
  flex: 1;
  min-width: 0;
}

.title {
  margin: 0;
  font-weight: 500;
  line-height: 17.55px;
  overflow-wrap: anywhere;
}

.description {
  margin: 2px 0 0;
  color: rgb(240 240 240 / 70%);
  line-height: 17.55px;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.close {
  position: absolute;
  top: -9px;
  right: -9px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid rgb(240 240 240 / 22%);
  border-radius: 50%;
  background: rgb(56 56 56);
  color: rgb(240 240 240 / 80%);
  cursor: pointer;
}

.close:hover {
  color: rgb(240 240 240);
}

.action {
  flex: none;
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 4px;
  background: rgb(240 240 240);
  color: rgb(23 23 23);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

@keyframes toast-in {
  from {
    opacity: 0;
    transform: translateY(100%);
  }

  to {
    opacity: 1;
    transform: none;
  }
}
</style>
