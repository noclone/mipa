<script setup lang="ts">
import type { ConversationId } from '@mipa/protocol';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useCore } from '../core/connection';
import { restartToast } from '../ui/restart-toast';
import {
  attentionOf,
  headlineTitle,
  headlineWindow,
  hostStatus,
  roundedPercent,
  untilReset,
  updatedText,
  usageTone,
  WINDOW_LABELS,
  windowOrder,
} from '../ui/status-bar';
import AppIcon from './AppIcon.vue';
import UpdateButton from './UpdateButton.vue';

const CLOCK_MS = 30_000;
const UNAVAILABLE = 'Usage appears when a Claude session runs.';

const core = useCore();
const now = ref(Date.now());
const usageOpen = ref(false);
const agentsOpen = ref(false);
let clock: ReturnType<typeof setInterval> | null = null;

watch(() => core.restart.value, (report) => restartToast.follow(report), { immediate: true });

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && (usageOpen.value || agentsOpen.value)) {
    event.preventDefault();
    closePopovers();
  }
};

onMounted(() => {
  clock = setInterval(() => {
    now.value = Date.now();
  }, CLOCK_MS);
  window.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  if (clock !== null) {
    clearInterval(clock);
  }
  window.removeEventListener('keydown', onKeydown);
});

const windows = computed(() =>
  windowOrder(core.usage.value).filter((window) => window.resetsAt === null || window.resetsAt > now.value),
);
const headline = computed(() => headlineWindow({ windows: windows.value }));
const lastUpdate = computed(() => Math.max(0, ...windows.value.map((window) => window.updatedAt)));
const attention = computed(() => attentionOf(core.restart.value));
const pendingIds = computed(() =>
  core.restart.value.agents
    .filter((agent) => agent.state === 'stopped' || agent.state === 'needsYou')
    .map((agent) => agent.conversationId),
);
const failedIds = computed(() =>
  core.restart.value.agents.filter((agent) => agent.state === 'failed').map((agent) => agent.conversationId),
);

const toggleUsage = (): void => {
  now.value = Date.now();
  usageOpen.value = !usageOpen.value;
  agentsOpen.value = false;
};

const toggleAgents = (): void => {
  agentsOpen.value = !agentsOpen.value;
  usageOpen.value = false;
};

const closePopovers = (): void => {
  usageOpen.value = false;
  agentsOpen.value = false;
};

const showAgents = (): void => {
  closePopovers();
  restartToast.open();
};

const resume = (conversationIds: readonly ConversationId[]): void => {
  closePopovers();
  if (conversationIds.length > 0) {
    void core.request('restart.resume', { conversationIds: [...conversationIds] }).catch(() => undefined);
  }
};

</script>

<template>
  <footer class="status-bar">
    <div class="usage-area">
      <button
        v-if="headline !== null"
        type="button"
        class="usage-trigger"
        aria-label="Usage"
        :title="headlineTitle(headline, now)"
        :data-state="usageOpen ? 'open' : 'closed'"
        @click="toggleUsage"
      >
        <span class="unit">Used<span class="divider" aria-hidden="true" /></span>
        <span class="chip">
          <AppIcon name="claude" :size="12" class="claude" />
          <span class="percent">{{ roundedPercent(headline.usedPercent) }}<span class="sign">%</span></span>
        </span>
      </button>
      <span v-else class="chip unavailable" :title="UNAVAILABLE" :aria-label="`Claude: ${UNAVAILABLE}`">
        <AppIcon name="claude" :size="12" class="claude" />
        <span>--</span>
      </span>
    </div>
    <UpdateButton />
    <button
      v-if="attention !== null"
      type="button"
      class="attention"
      title="Agents"
      :aria-label="attention.label"
      :data-state="agentsOpen ? 'open' : 'closed'"
      @click="toggleAgents"
    >
      <span class="attention-icon">
        <AppIcon v-if="attention.kind === 'resume'" name="rotateCcw" :size="12" />
        <AppIcon v-else-if="attention.kind === 'resuming'" name="loader" :size="12" class="spinner" />
        <AppIcon v-else-if="attention.kind === 'failed'" name="circleAlert" :size="12" class="warning" />
        <AppIcon v-else name="circleCheck" :size="12" class="success" />
        <span v-if="attention.dot" class="dot" aria-hidden="true" />
      </span>
      <span class="count">{{ attention.count }}</span>
    </button>
    <template v-if="usageOpen || agentsOpen">
      <button type="button" class="backdrop" tabindex="-1" aria-label="Close" @mousedown.prevent="closePopovers" />
      <section v-if="usageOpen && headline !== null" class="popover usage-card" aria-label="Claude usage">
        <div class="card-head">
          <span class="card-title"><AppIcon name="claude" :size="14" /> Claude</span>
          <span class="updated">{{ updatedText(lastUpdate, now) }}</span>
        </div>
        <div v-for="window in windows" :key="window.kind" class="window" data-usage-window>
          <div class="window-line">
            <span>
              <span class="window-name">{{ WINDOW_LABELS[window.kind] }}</span>
              <span v-if="window.resetsAt !== null" class="muted"> · resets in {{ untilReset(window.resetsAt, now) }}</span>
            </span>
            <span class="window-percent">{{ roundedPercent(window.usedPercent) }}% used</span>
          </div>
          <div class="track">
            <div class="fill" :class="usageTone(window.usedPercent)" :style="{ width: `${roundedPercent(window.usedPercent)}%` }" />
          </div>
        </div>
      </section>
      <section v-if="agentsOpen && attention !== null" class="popover agents" aria-label="Agents">
        <div class="agents-head">Agents</div>
        <div class="host-row">
          <AppIcon v-if="attention.kind === 'resume'" name="rotateCcw" :size="14" class="muted" />
          <AppIcon v-else-if="attention.kind === 'resuming'" name="loader" :size="14" class="spinner" />
          <AppIcon v-else-if="attention.kind === 'failed'" name="circleAlert" :size="14" class="warning" />
          <AppIcon v-else name="circleCheck" :size="14" class="success" />
          <button type="button" class="host-name" aria-label="Show agents, This computer" @click="showAgents">
            This computer
          </button>
          <span class="host-status">{{ hostStatus(core.restart.value) }}</span>
          <button v-if="pendingIds.length > 0" type="button" class="outline-xs" @click="resume(pendingIds)">Resume</button>
          <button v-else-if="failedIds.length > 0" type="button" class="outline-xs" @click="resume(failedIds)">Retry</button>
        </div>
      </section>
    </template>
  </footer>
</template>

<style scoped>
.status-bar {
  position: relative;
  display: flex;
  flex: none;
  gap: 16px;
  align-items: center;
  box-sizing: border-box;
  height: 24px;
  min-height: 24px;
  padding: 0 12px;
  border-top: 1px solid var(--border);
  background: var(--bg-card);
  color: var(--fg-muted);
  font-size: 12px;
  white-space: nowrap;
  user-select: none;
}

.usage-area {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
  font-size: 11px;
}

.usage-trigger {
  display: inline-flex;
  gap: 14px;
  align-items: center;
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.unit {
  display: inline-flex;
  gap: 14px;
  align-items: center;
  color: var(--fg-muted);
}

.divider {
  width: 1px;
  height: 12px;
  background: rgb(172 172 172 / 60%);
}

.chip {
  display: inline-flex;
  gap: 5px;
  align-items: center;
}

.chip.unavailable {
  gap: 4px;
  color: rgb(172 172 172 / 50%);
}

.claude {
  color: var(--claude);
}

.percent {
  color: var(--fg);
  font-variant-numeric: tabular-nums;
}

.sign {
  font-size: 0.82em;
  opacity: 0.7;
}

.attention {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
  height: 18px;
  margin-inline-start: -4px;
  padding: 0 6px;
  border: 0;
  border-radius: 9999px;
  background: rgb(240 240 240 / 6%);
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}

.attention:hover,
.attention[data-state='open'] {
  background: rgb(240 240 240 / 10%);
  color: var(--fg);
}

.attention:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--ring);
}

.attention-icon {
  position: relative;
  display: inline-flex;
}

.dot {
  position: absolute;
  top: -2px;
  right: -2px;
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: rgb(234 179 8);
  box-shadow: 0 0 0 1px var(--bg-card);
}

.count {
  color: var(--fg);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.warning {
  color: rgb(234 179 8);
}

.success {
  color: rgb(134 239 172);
}

.muted {
  color: var(--fg-muted);
}

.spinner {
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.backdrop {
  position: fixed;
  inset: 0;
  z-index: 25;
  border: 0;
  background: transparent;
  cursor: default;
}

.popover {
  position: absolute;
  bottom: calc(100% + 8px);
  z-index: 26;
  box-sizing: border-box;
  border: 1px solid rgb(255 255 255 / 9%);
  border-radius: 12px;
  background: rgb(23 23 23);
  color: var(--fg);
  box-shadow: 0 12px 32px rgb(0 0 0 / 45%);
  white-space: normal;
}

.usage-card {
  left: 8px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 280px;
  padding: 12px;
  font-size: 12px;
}

.card-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 10px;
  border-bottom: 1px solid rgb(255 255 255 / 5%);
}

.card-title {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  font-size: 13px;
  font-weight: 500;
}

.updated {
  color: rgb(172 172 172 / 80%);
}

.window {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.window-line {
  display: flex;
  gap: 8px;
  align-items: baseline;
  justify-content: space-between;
}

.window-name,
.window-percent {
  font-weight: 600;
}

.track {
  height: 6px;
  overflow: hidden;
  border-radius: 9999px;
  background: rgb(38 38 38);
}

.fill {
  height: 100%;
  border-radius: 9999px;
  transition: width 0.3s;
}

.fill.healthy {
  background: rgb(16 185 129);
}

.fill.warning {
  background: rgb(234 179 8);
}

.fill.urgent {
  background: rgb(239 68 68);
}

.agents {
  right: 8px;
  display: flex;
  flex-direction: column;
  width: 320px;
  max-width: calc(100vw - 16px);
  padding: 4px;
}

.agents-head {
  display: flex;
  align-items: center;
  min-height: 28px;
  padding: 0 4px 0 8px;
  color: var(--fg-muted);
  font-size: 11px;
  font-weight: 500;
}

.host-row {
  display: flex;
  gap: 8px;
  align-items: center;
  height: 36px;
  padding: 0 4px 0 8px;
  border-radius: 6px;
}

.host-name {
  flex: 1;
  min-width: 0;
  margin: 0 -4px;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  text-align: start;
  cursor: pointer;
}

.host-name:hover {
  background: rgb(64 64 64);
}

.host-status {
  max-width: 45%;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
}

.outline-xs {
  flex: none;
  height: 24px;
  padding: 0 8px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 8px;
  background: rgb(255 255 255 / 4.5%);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.outline-xs:hover {
  background: rgb(255 255 255 / 7.5%);
}
</style>
