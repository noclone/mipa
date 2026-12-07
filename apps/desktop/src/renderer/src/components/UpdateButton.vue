<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { UpdateState } from '../../../shared/bridge';
import { useCore } from '../core/connection';
import { useToasts } from '../ui/toasts';
import { useUi } from '../ui/ui-state';
import { updateMessage, workingAgents } from '../ui/update';
import AppIcon from './AppIcon.vue';

const core = useCore();
const ui = useUi();
const toasts = useToasts();
const state = ref<UpdateState>({ current: null, available: null });
let unsubscribe: (() => void) | null = null;

onMounted(() => {
  unsubscribe = window.mipa.updates.onChange((next) => {
    state.value = next;
  });
  void window.mipa.updates.state().then((next) => {
    state.value = next;
  });
});

onBeforeUnmount(() => unsubscribe?.());

const confirm = (): void => {
  const version = state.value.available;
  if (version === null) {
    return;
  }
  ui.open({
    kind: 'confirm',
    confirmation: {
      title: 'Update mipa?',
      message: updateMessage(version, workingAgents(core.conversationStatuses.value)),
      confirmLabel: 'Update and restart',
      confirm: () =>
        window.mipa.updates.apply().catch((error: unknown) => {
          toasts.show({
            kind: 'error',
            title: "Couldn't update mipa",
            description: error instanceof Error ? error.message : String(error),
          });
        }),
    },
  });
};
</script>

<template>
  <button
    v-if="state.available !== null"
    type="button"
    class="update"
    :title="`Version ${state.available} is ready (running ${state.current})`"
    @click="confirm"
  >
    <AppIcon name="arrowUp" :size="12" />
    <span>Update</span>
  </button>
</template>

<style scoped>
.update {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 18px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: linear-gradient(135deg, #ffb35c, #ff6a3d);
  color: #1a1a1c;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.update:hover {
  filter: brightness(1.08);
}

.update:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
</style>
