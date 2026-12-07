<script setup lang="ts">
import type { ConversationId, SessionReminder } from '@mipa/protocol';
import { computed } from 'vue';
import { reminderLines } from '../../conversation/reminder-lines';
import { useCore } from '../../core/connection';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ conversationId: ConversationId; reminder: SessionReminder }>();
const core = useCore();

const lines = computed(() => reminderLines(props.reminder.text));

const dismiss = (): void => {
  void core.requestQuietly('conversation.dismissReminder', { conversationId: props.conversationId }).catch(() => undefined);
};
</script>

<template>
  <section class="reminder" aria-labelledby="reminder-title">
    <div class="icon" aria-hidden="true"><AppIcon name="lightbulb" :size="16" /></div>
    <div class="body">
      <h3 id="reminder-title" class="title">Reminders</h3>
      <ul class="lines">
        <li v-for="(line, index) in lines" :key="index" :class="line.kind">
          <template v-for="(part, partIndex) in line.parts" :key="partIndex">
            <code v-if="part.command" class="command">{{ part.text }}</code>
            <template v-else>{{ part.text }}</template>
          </template>
        </li>
      </ul>
    </div>
    <button type="button" class="dismiss" title="Hide these reminders for this conversation" @click="dismiss">
      Got it
    </button>
  </section>
</template>

<style scoped>
.reminder {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  box-sizing: border-box;
  max-width: 736px;
  margin: 0 auto 10px;
  padding: 12px 14px;
  border: 1px solid rgb(84 162 255 / 35%);
  border-radius: 12px;
  background: linear-gradient(135deg, rgb(84 162 255 / 14%), rgb(84 162 255 / 5%));
  box-shadow: 0 6px 20px rgb(0 0 0 / 25%);
}

.icon {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: rgb(84 162 255 / 20%);
  color: var(--finished);
}

.body {
  flex: 1;
  min-width: 0;
}

.title {
  margin: 0 0 4px;
  color: var(--fg-strong);
  font-size: 13px;
  font-weight: 600;
}

.lines {
  margin: 0;
  padding: 0;
  color: var(--fg-soft);
  font-size: 13px;
  line-height: 1.5;
  list-style: none;
}

.lines .heading {
  margin-top: 4px;
  color: var(--fg);
  font-weight: 500;
}

.lines .heading:first-child {
  margin-top: 0;
}

.lines .item {
  position: relative;
  padding-left: 14px;
  color: var(--fg-muted);
}

.lines .item::before {
  position: absolute;
  top: 0.65em;
  left: 3px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--finished);
  content: '';
}

.command {
  padding: 1px 5px;
  border-radius: 5px;
  background: rgb(255 255 255 / 8%);
  color: var(--fg);
  font-family: var(--font-mono);
  font-size: 12px;
}

.dismiss {
  flex: none;
  height: 26px;
  padding: 0 10px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 7px;
  background: rgb(255 255 255 / 5%);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.dismiss:hover {
  background: rgb(255 255 255 / 10%);
}

.dismiss:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
</style>
