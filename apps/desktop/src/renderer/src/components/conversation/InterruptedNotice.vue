<script setup lang="ts">
import type { ConversationId, ConversationItem } from '@mipa/protocol';
import { ref } from 'vue';
import { useCore } from '../../core/connection';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{
  conversationId: ConversationId;
  item: Extract<ConversationItem, { kind: 'interrupted' }>;
}>();

const CONTINUE_HINT = 'Continue, and the agent first checks whether its last step finished.';
const CONTINUE_FAILED = "Couldn't continue this chat. Try again, or send a message.";

const core = useCore();
const continuing = ref(false);
const failed = ref(false);

const resume = async (): Promise<void> => {
  if (continuing.value) {
    return;
  }
  continuing.value = true;
  failed.value = false;
  try {
    await core.requestQuietly('conversation.continueInterrupted', { conversationId: props.conversationId });
  } catch {
    failed.value = true;
  } finally {
    continuing.value = false;
  }
};
</script>

<template>
  <div class="interrupted" role="status">
    <AppIcon name="info" :size="16" class="icon" />
    <span class="text">{{ item.text }}</span>
    <button
      v-if="item.continuable"
      type="button"
      class="continue"
      :title="CONTINUE_HINT"
      :disabled="continuing"
      @click="resume"
    >
      <AppIcon name="play" :size="12" />
      Continue
      <span class="sr-only">{{ CONTINUE_HINT }}</span>
    </button>
  </div>
  <div v-if="failed" class="failure" role="alert">
    <span>{{ CONTINUE_FAILED }}</span>
    <button type="button" class="dismiss" aria-label="Dismiss" title="Dismiss" @click="failed = false">
      <AppIcon name="cross" :size="12" />
    </button>
  </div>
</template>

<style scoped>
.interrupted {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: rgb(38 38 38 / 20%);
  color: var(--fg-faint);
  font-size: 13px;
  line-height: 20px;
}

.icon {
  flex: none;
  margin-top: 2px;
}

.text {
  flex: 1;
  min-width: 0;
}

.continue {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.continue:disabled {
  opacity: 0.5;
  cursor: default;
}

.continue:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.failure {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
  padding: 8px 12px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius);
  background: var(--danger-bg);
  color: #ffa1a6;
  font-size: 13px;
}

.failure span {
  flex: 1;
}

.dismiss {
  display: flex;
  padding: 2px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.dismiss:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.continue:hover:not(:disabled) {
  background: rgb(255 255 255 / 7.5%);
}
</style>
