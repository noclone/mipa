<script setup lang="ts">
import type { ConversationId, ConversationItem } from '@mipa/protocol';
import { computed } from 'vue';
import { activitySegments } from '../../conversation/activity';
import type { Threads } from '../../conversation/threads';
import ActivityGroup from './ActivityGroup.vue';
import ConversationItemView from './ConversationItemView.vue';

const props = defineProps<{
  conversationId: ConversationId;
  items: readonly ConversationItem[];
  cwd: string | null;
  threads: Threads;
  live: boolean;
}>();

const segments = computed(() => activitySegments(props.items));
</script>

<template>
  <template v-for="(segment, position) in segments" :key="segment.id">
    <ActivityGroup
      v-if="segment.kind === 'tools'"
      :conversation-id="conversationId"
      :segment="segment"
      :cwd="cwd"
      :threads="threads"
      :live="live && position === segments.length - 1"
    />
    <ConversationItemView
      v-else
      :conversation-id="conversationId"
      :item="segment.item"
      :cwd="cwd"
      :threads="threads"
    />
  </template>
</template>
