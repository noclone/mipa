<script setup lang="ts">
import type { ConversationId, ConversationItem } from '@mipa/protocol';
import { computed } from 'vue';
import { RUN_LABELS } from '../../conversation/background';
import { toolDiff } from '../../conversation/diff';
import type { Threads } from '../../conversation/threads';
import { toolDisplayName, toolInputText, toolSummary } from '../../conversation/tool-summary';
import AppIcon from '../AppIcon.vue';
import ConversationItemView from './ConversationItemView.vue';
import ToolDiff from './ToolDiff.vue';

const props = defineProps<{
  conversationId: ConversationId;
  item: Extract<ConversationItem, { kind: 'tool' }>;
  cwd: string | null;
  threads: Threads;
  nested?: boolean;
}>();

const summary = computed(() => toolSummary(props.item.name, props.item.input, props.cwd));
const diff = computed(() => toolDiff(props.item.name, props.item.input));
const inputText = computed(() => toolInputText(props.item.input));
const children = computed(() => props.threads.childrenOf(props.item.id));
const steps = computed(() => children.value.filter((child) => child.kind === 'tool').length);
const grouped = computed(() => children.value.length > 0);
const STATUS_LABELS = { running: 'Running', completed: 'Completed', failed: 'Failed', stopped: 'Stopped' } as const;
const state = computed(() => props.item.background?.status ?? props.item.status);
</script>

<template>
  <details class="tool" :class="[state, { grouped, nested }]">
    <summary>
      <AppIcon v-if="grouped" name="chevronRight" :size="12" class="chevron" />
      <AppIcon
        v-if="!grouped && !nested && state === 'completed'"
        name="check"
        :size="13"
        class="mark"
        role="img"
        :aria-label="STATUS_LABELS[state]"
      />
      <AppIcon
        v-else-if="!grouped && !nested && state === 'failed'"
        name="cross"
        :size="13"
        class="mark"
        role="img"
        :aria-label="STATUS_LABELS[state]"
      />
      <span v-else class="dot" role="img" :aria-label="STATUS_LABELS[state]" />
      <span class="name">{{ toolDisplayName(item.name) }}</span>
      <span v-if="summary !== null" class="summary">{{ summary }}</span>
      <span v-if="item.background !== null" class="run" :class="item.background.status">
        <span v-if="item.background.status === 'running'" class="run-spinner" aria-hidden="true" />
        {{ RUN_LABELS[item.background.status] }}
      </span>
      <span v-if="steps > 0" class="steps">{{ steps === 1 ? '1 step' : `${steps} steps` }}</span>
    </summary>
    <div class="body">
      <ToolDiff v-if="diff !== null" :lines="diff" />
      <pre v-else class="input" v-text="inputText" />
      <div v-if="grouped" class="children">
        <ConversationItemView
          v-for="child in children"
          :key="child.id"
          :conversation-id="conversationId"
          :item="child"
          :cwd="cwd"
          :threads="threads"
          nested
        />
      </div>
      <pre v-if="item.output !== null && item.output !== ''" class="output" v-text="item.output" />
      <pre v-if="item.background?.summary" class="output" v-text="item.background.summary" />
    </div>
  </details>
</template>

<style scoped>
summary {
  display: flex;
  gap: 8px;
  align-items: center;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  color: var(--fg-muted);
  cursor: pointer;
  list-style: none;
}

summary::-webkit-details-marker {
  display: none;
}

summary:hover {
  background: var(--bg-hover);
}

summary:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.mark {
  color: var(--success);
}

.failed .mark {
  color: var(--danger);
}

.dot {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 13px;
}

.dot::before {
  content: '';
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--fg-dim);
}

.running > summary .dot::before {
  background: var(--running);
  animation: pulse 1s ease-in-out infinite alternate;
}

.completed > summary .dot::before {
  background: var(--success);
}

.failed > summary .dot::before {
  background: var(--danger);
}

@keyframes pulse {
  to {
    opacity: 0.35;
  }
}

.name {
  flex: none;
  color: #e6e6e6;
  font-weight: 500;
}

.summary {
  min-width: 0;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run {
  display: flex;
  flex: none;
  gap: 5px;
  align-items: center;
  margin-left: auto;
  padding: 1px 7px;
  border: 1px solid color-mix(in srgb, var(--background-work) 45%, transparent);
  border-radius: 999px;
  color: var(--background-work);
  font-size: 11px;
  line-height: 1.45;
  white-space: nowrap;
}

.run.completed {
  border-color: rgb(255 255 255 / 10%);
  color: var(--success);
}

.run.failed {
  border-color: var(--danger-border);
  color: var(--danger-fg);
}

.run.stopped {
  border-color: rgb(255 255 255 / 10%);
  color: var(--fg-faint);
}

.run-spinner {
  box-sizing: border-box;
  width: 9px;
  height: 9px;
  border: 1.5px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: spin 0.9s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.steps {
  flex: none;
  margin-left: auto;
  padding: 1px 7px;
  border: 1px solid rgb(255 255 255 / 10%);
  border-radius: 999px;
  color: var(--fg-faint);
  font-size: 11px;
  line-height: 1.45;
}

.run + .steps {
  margin-left: 0;
}

.body {
  margin: 2px 0 6px 29px;
  border: 1px solid rgb(255 255 255 / 8%);
  border-radius: var(--radius);
  background: var(--bg-card);
  overflow: hidden;
}

.grouped {
  border: 1px solid rgb(255 255 255 / 8%);
  border-radius: var(--radius);
  background: var(--bg-card);
  overflow: hidden;
}

.grouped > summary {
  height: 34px;
  padding: 0 10px;
  border-radius: 0;
  color: var(--fg-muted);
}

.grouped > summary .name {
  color: var(--fg);
}

.chevron {
  color: var(--fg-muted);
  transition: transform 0.1s;
}

.grouped[open] > summary .chevron {
  transform: rotate(90deg);
}

.grouped .dot {
  width: 7px;
}

.grouped > .body {
  margin: 0;
  border: 0;
  border-top: 1px solid rgb(255 255 255 / 6%);
  border-radius: 0;
  background: transparent;
}

.nested > summary {
  height: 24px;
  padding: 0 6px;
}

.nested > summary .dot {
  width: 6px;
}

.nested > summary .dot::before {
  width: 6px;
  height: 6px;
}

.nested > summary .name {
  color: var(--fg-soft);
  font-weight: 400;
}

.nested > .body {
  margin-left: 20px;
}

.children {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px 10px 30px;
  border-top: 1px solid rgb(255 255 255 / 6%);
}

pre {
  max-height: 320px;
  margin: 0;
  padding: 8px 12px;
  overflow: auto;
  color: var(--fg-soft);
  font-family: var(--font-mono);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.output {
  border-top: 1px solid rgb(255 255 255 / 6%);
  color: var(--fg-muted);
}

.failed > .body > .output {
  color: #ffa1a6;
}
</style>
