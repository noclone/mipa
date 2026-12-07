<script setup lang="ts">
import type { SequencerAction } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef } from 'vue';
import type { ProjectGit } from '../../git/git-store';
import { ABORT_ARM_MS, failureToast, type OperationRow, outcomeToast } from '../../git/operation-row';
import { useToasts } from '../../ui/toasts';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ row: OperationRow; state: ProjectGit }>();

const MENU_OFFSET = 4;

const toasts = useToasts();
const trigger = useTemplateRef<HTMLButtonElement>('trigger');
const menu = useTemplateRef<HTMLDivElement>('menu');
const item = useTemplateRef<HTMLButtonElement>('item');
const position = ref<{ readonly right: number; readonly top: number } | null>(null);
const armed = ref(false);
let disarmTimer: ReturnType<typeof setTimeout> | null = null;

const busy = computed(
  () => props.state.sequencing.value !== null || props.state.busy.value || props.state.rebase.value.continuing,
);
const abortUnavailable = computed(() => busy.value || props.row.abortBlockedReason !== null);

const disarm = (): void => {
  armed.value = false;
  if (disarmTimer !== null) {
    clearTimeout(disarmTimer);
    disarmTimer = null;
  }
};

const closeOutside = (event: PointerEvent): void => {
  if (
    event.target instanceof Node &&
    menu.value?.contains(event.target) !== true &&
    trigger.value?.contains(event.target) !== true
  ) {
    close(false);
  }
};

const close = (refocus: boolean): void => {
  position.value = null;
  disarm();
  window.removeEventListener('pointerdown', closeOutside, true);
  if (refocus) {
    trigger.value?.focus();
  }
};

const toggle = async (): Promise<void> => {
  if (position.value !== null) {
    close(false);
    return;
  }
  const rect = trigger.value?.getBoundingClientRect();
  if (rect === undefined) {
    return;
  }
  position.value = { right: window.innerWidth - rect.right, top: rect.bottom + MENU_OFFSET };
  window.addEventListener('pointerdown', closeOutside, true);
  await nextTick();
  menu.value?.focus();
};

const run = async (action: SequencerAction): Promise<void> => {
  const result = await props.state.sequencer(
    props.row.operation,
    action,
    action === 'abort' ? props.row.identity : null,
  );
  if (result.kind === 'failed') {
    toasts.show(failureToast(props.row.operation, action, result.message));
    return;
  }
  if (result.kind === 'finished') {
    const toast = outcomeToast(props.row.operation, result.outcome);
    if (toast !== null) {
      toasts.show(toast);
    }
  }
};

const press = async (): Promise<void> => {
  if (props.row.primary === 'retry') {
    props.state.retryRebaseInspect();
    return;
  }
  if (props.row.operation !== 'rebase') {
    await run('continue');
    return;
  }
  const toast = await props.state.continueRebase();
  if (toast !== null) {
    toasts.show(toast);
  }
};

const chooseAbort = (): void => {
  if (abortUnavailable.value) {
    return;
  }
  if (!armed.value) {
    armed.value = true;
    disarmTimer = setTimeout(disarm, ABORT_ARM_MS);
    return;
  }
  close(true);
  void run('abort');
};

const onMenuKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(true);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    item.value?.focus();
  } else if (event.key === 'Tab') {
    event.preventDefault();
    close(true);
  }
};

onBeforeUnmount(() => close(false));
</script>

<template>
  <div class="operation">
    <div class="row">
      <span class="summary" :title="row.tooltip">
        <span class="lines" aria-hidden="true">
          <span class="verb">{{ row.verb }}</span>
          <span v-if="(row.detail ?? row.branch) !== null" class="branch">{{ row.detail ?? row.branch }}</span>
        </span>
        <span class="sr-only" role="status" aria-live="polite">{{ row.tooltip.split('\n')[0] }}</span>
      </span>
      <span class="actions">
        <button
          v-if="row.primary !== null"
          type="button"
          class="primary"
          :disabled="busy || row.busy"
          :aria-busy="row.busy"
          :title="row.primary === 'retry' ? 'Retry checking the rebase step' : undefined"
          :aria-label="row.primary === 'retry' ? 'Retry checking the rebase step' : undefined"
          @click="press"
        >
          {{ row.primary === 'retry' ? 'Retry' : 'Continue' }}
        </button>
        <button
          ref="trigger"
          type="button"
          class="more"
          :class="{ open: position !== null }"
          title="More actions"
          aria-label="More actions"
          aria-haspopup="menu"
          :aria-expanded="position !== null"
          @click="toggle"
        >
          <AppIcon name="ellipsis" :size="14" />
        </button>
      </span>
    </div>
    <Teleport v-if="position !== null" to="body">
      <div
        ref="menu"
        class="operation-menu"
        role="menu"
        tabindex="-1"
        :style="{ right: `${position.right}px`, top: `${position.top}px` }"
        @keydown="onMenuKeydown"
      >
        <button
          ref="item"
          type="button"
          role="menuitem"
          class="item"
          :aria-disabled="abortUnavailable"
          @click="chooseAbort"
          @mousemove="($event.currentTarget as HTMLButtonElement).focus()"
        >
          <span v-if="armed" class="armed">Select again to abort</span>
          <template v-else>{{ row.abortLabel }}</template>
        </button>
        <p v-if="row.abortBlockedReason !== null" class="reason">{{ row.abortBlockedReason }}</p>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.operation {
  display: flex;
  flex: none;
  flex-direction: column;
  padding: 4px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 11px;
}

.row {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  min-height: 28px;
}

.summary {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
}

.lines {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.verb,
.branch {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.verb {
  color: var(--fg);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
}

.branch {
  font-size: 11px;
  line-height: 14px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.actions {
  display: flex;
  flex: none;
  gap: 2px;
  align-items: center;
}

.primary {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: rgb(229 229 229);
  color: rgb(23 23 23);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  cursor: pointer;
}

.primary:disabled {
  opacity: 0.5;
  cursor: default;
}

.primary:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.primary:hover:not(:disabled) {
  background: rgb(229 229 229 / 90%);
}

.more {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}

.more:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.more:hover,
.more.open {
  background: rgb(64 64 64 / 50%);
  color: var(--fg);
}

.operation-menu {
  position: fixed;
  z-index: 25;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-width: 176px;
  padding: 6px;
  border: 1px solid rgb(255 255 255 / 9%);
  border-radius: 12px;
  background: var(--bg-card);
  box-shadow: 0 12px 32px rgb(0 0 0 / 45%);
  color: var(--fg);
}

.operation-menu:focus {
  outline: none;
}

.item {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 5px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  line-height: 16px;
  text-align: left;
  cursor: default;
}

.item:focus {
  outline: none;
  background: rgb(255 255 255 / 14%);
}

.item[aria-disabled='true'] {
  opacity: 0.4;
  pointer-events: none;
}

.armed {
  font-weight: 500;
}

.reason {
  max-width: 240px;
  margin: 0;
  padding: 0 10px 6px;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}
</style>
