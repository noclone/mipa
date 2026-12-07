<script setup lang="ts">
import type { ConversationId, RestartAgent } from '@mipa/protocol';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useCore } from '../../core/connection';
import { relativeAge } from '../../git/branch-picker';
import { FINISHED_HIDE_MS, restartToast } from '../../ui/restart-toast';
import { STATE_LABELS, toastPhase, toastTitle } from '../../ui/status-bar';
import { useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';

const core = useCore();
const ui = useUi();
const report = computed(() => core.restart.value);
const phase = computed(() => toastPhase(report.value));
const title = computed(() => toastTitle(report.value));
const pending = computed(() =>
  report.value.agents.filter((agent) => agent.state === 'stopped' || agent.state === 'needsYou'),
);
const hovered = ref(false);
const now = ref(Date.now());
let hideTimer: ReturnType<typeof setTimeout> | null = null;

const everythingResumed = computed(
  () => report.value.agents.length > 0 && report.value.agents.every((agent) => agent.state === 'resumed'),
);

const scheduleHide = (): void => {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (restartToast.shown.value && everythingResumed.value && !restartToast.details.value && !hovered.value) {
    hideTimer = setTimeout(() => restartToast.close(), FINISHED_HIDE_MS);
  }
};

watch([everythingResumed, restartToast.shown, restartToast.details, hovered], scheduleHide, { immediate: true });

onBeforeUnmount(() => {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
  }
});

const resume = (conversationIds: readonly ConversationId[]): void => {
  if (conversationIds.length > 0) {
    void core.request('restart.resume', { conversationIds: [...conversationIds] }).catch(() => undefined);
  }
};

const dismiss = (conversationIds: readonly ConversationId[]): void => {
  if (conversationIds.length > 0) {
    void core.request('restart.dismiss', { conversationIds: [...conversationIds] }).catch(() => undefined);
  }
};

const open = (agent: RestartAgent): void => {
  void core.request('conversation.show', { conversationId: agent.conversationId }).catch(() => undefined);
};

const toggleDetails = (): void => {
  now.value = Date.now();
  restartToast.details.value = !restartToast.details.value;
};

const openSettings = (): void => {
  ui.open({ kind: 'settings' });
};

const summary = (agent: RestartAgent): string =>
  [...agent.activity, ...(agent.failure === null ? [] : [agent.failure])].join(' · ');
</script>

<template>
  <div
    v-if="restartToast.shown.value && report.agents.length > 0"
    class="toast"
    role="status"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
  >
    <button type="button" class="close" aria-label="Close" @click="restartToast.close()">
      <AppIcon name="cross" :size="12" />
    </button>
    <div class="head">
      <AppIcon v-if="phase === 'resuming'" name="loader" :size="16" class="kind spinner" />
      <AppIcon v-else-if="phase === 'offer'" name="rotateCcw" :size="16" class="kind" />
      <AppIcon v-else-if="everythingResumed" name="circleCheck" :size="16" class="kind success" />
      <AppIcon v-else name="circleAlert" :size="16" class="kind warning" />
      <div class="content">
        <p class="title">{{ title }}</p>
        <p v-if="phase === 'offer'" class="description">Resuming won’t send your prompts again.</p>
      </div>
      <button v-if="phase === 'offer'" type="button" class="action" @click="resume(pending.map((agent) => agent.conversationId))">
        Resume
      </button>
      <button type="button" class="ghost" :aria-expanded="restartToast.details.value" @click="toggleDetails">
        Details
      </button>
    </div>
    <ul v-if="restartToast.details.value" class="rows" aria-label="Agents">
      <li v-for="agent in report.agents" :key="agent.conversationId" class="row">
        <div class="row-text">
          <div class="row-head">
            <span class="name">{{ agent.name }}</span>
            <span class="age">{{ relativeAge(agent.stoppedAt, now) }}</span>
          </div>
          <div class="row-detail">
            <span class="state" :class="agent.state">{{ STATE_LABELS[agent.state] }}</span>
            <span v-if="summary(agent) !== ''"> · {{ summary(agent) }}</span>
          </div>
        </div>
        <div class="row-actions">
          <button
            v-if="agent.state === 'stopped' || agent.state === 'needsYou'"
            type="button"
            class="small"
            @click="resume([agent.conversationId])"
          >
            Resume
          </button>
          <button v-if="agent.state === 'failed'" type="button" class="small" @click="resume([agent.conversationId])">
            Retry
          </button>
          <button type="button" class="small" @click="open(agent)">Open</button>
          <button type="button" class="small" @click="dismiss([agent.conversationId])">Dismiss</button>
        </div>
      </li>
    </ul>
    <div class="footer">
      <template v-if="report.automatic">
        <span>Resumed automatically.</span>
        <button type="button" class="link" @click="openSettings">Change in Settings</button>
      </template>
      <button
        type="button"
        class="link dismiss-all"
        @click="dismiss(report.agents.map((agent) => agent.conversationId))"
      >
        Dismiss all
      </button>
    </div>
  </div>
</template>

<style scoped>
.toast {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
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
}

.head {
  display: flex;
  gap: 10px;
  align-items: center;
}

.kind {
  flex: none;
}

.kind.success {
  color: var(--success);
}

.kind.warning {
  color: rgb(234 179 8);
}

.spinner {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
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

.ghost,
.small {
  flex: none;
  height: 24px;
  padding: 0 8px;
  border: 1px solid rgb(240 240 240 / 22%);
  border-radius: 4px;
  background: transparent;
  color: rgb(240 240 240);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.small {
  height: 22px;
  padding: 0 6px;
}

.rows {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  max-height: 240px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.row-text {
  min-width: 0;
}

.row-head {
  display: flex;
  gap: 6px;
  align-items: baseline;
}

.name {
  min-width: 0;
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.age,
.row-detail {
  color: rgb(240 240 240 / 70%);
  font-size: 12px;
}

.row-detail {
  overflow-wrap: anywhere;
}

.state.resumed {
  color: var(--success);
}

.state.failed,
.state.needsYou {
  color: rgb(234 179 8);
}

.row-actions {
  display: flex;
  flex: none;
  gap: 4px;
}

.footer {
  display: flex;
  gap: 8px;
  align-items: center;
  color: rgb(240 240 240 / 70%);
  font-size: 12px;
}

.link {
  padding: 0;
  border: 0;
  background: transparent;
  color: rgb(240 240 240);
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
}

.dismiss-all {
  margin-left: auto;
}
</style>
