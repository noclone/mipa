<script setup lang="ts">
import type { ConversationId, ConversationItem } from '@mipa/protocol';
import type { Threads } from '../../conversation/threads';
import AppIcon from '../AppIcon.vue';
import ClipboardRow from './ClipboardRow.vue';
import InterruptedNotice from './InterruptedNotice.vue';
import MarkdownText from './MarkdownText.vue';
import PermissionCard from './PermissionCard.vue';
import QuestionCard from './QuestionCard.vue';
import ToolCard from './ToolCard.vue';

defineProps<{
  conversationId: ConversationId;
  item: ConversationItem;
  cwd: string | null;
  threads: Threads;
  nested?: boolean;
}>();
</script>

<template>
  <MarkdownText v-if="item.kind === 'assistant'" class="assistant" :text="item.text" />
  <details v-else-if="item.kind === 'thinking' && item.text.trim() !== ''" class="thinking">
    <summary>Thinking</summary>
    <div class="thinking-text">{{ item.text }}</div>
  </details>
  <ToolCard
    v-else-if="item.kind === 'tool'"
    :conversation-id="conversationId"
    :item="item"
    :cwd="cwd"
    :threads="threads"
    :nested="nested"
  />
  <PermissionCard v-else-if="item.kind === 'permission'" :conversation-id="conversationId" :item="item" />
  <QuestionCard v-else-if="item.kind === 'question'" :item="item" />
  <div v-else-if="item.kind === 'notice'" class="notice" :class="item.level">{{ item.text }}</div>
  <InterruptedNotice v-else-if="item.kind === 'interrupted'" :conversation-id="conversationId" :item="item" />
  <ClipboardRow v-else-if="item.kind === 'clipboard'" :conversation-id="conversationId" :item="item" />
  <div v-else-if="item.kind === 'task'" class="task" :class="item.status">
    <AppIcon :name="item.status === 'completed' ? 'check' : 'cross'" :size="12" />
    <span class="task-summary" :title="item.summary">{{ item.summary || 'A background task ended' }}</span>
  </div>
  <div v-else-if="item.kind === 'compaction'" class="compaction">
    <AppIcon name="minimize" :size="12" />
    <span>Context compacted</span>
  </div>
</template>

<style scoped>
.assistant {
  color: #e6e6e6;
  line-height: 1.55;
  word-break: break-word;
}

.thinking summary {
  width: fit-content;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  color: var(--fg-faint);
  line-height: 28px;
  cursor: pointer;
}

.thinking summary:hover {
  background: var(--bg-hover);
  color: var(--fg-muted);
}

.thinking-text {
  margin: 4px 0 0 8px;
  padding-left: 12px;
  border-left: 2px solid var(--border-strong);
  color: var(--fg-muted);
  white-space: pre-wrap;
}

.compaction {
  display: flex;
  gap: 8px;
  align-items: center;
  color: var(--fg-faint);
  font-size: 12px;
}

.compaction::before,
.compaction::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border);
}

.task {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  color: var(--fg-faint);
  font-size: 12px;
}

.task.completed svg {
  color: var(--success);
}

.task.failed svg {
  color: var(--danger);
}

.task-summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.notice {
  color: var(--fg-faint);
  font-size: 12px;
  text-align: center;
}

.notice.status {
  font-size: 13px;
  text-align: left;
}

.notice.error {
  padding: 8px 12px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius);
  background: var(--danger-bg);
  color: #ffa1a6;
  font-size: 13px;
  text-align: left;
  white-space: pre-wrap;
}
</style>
