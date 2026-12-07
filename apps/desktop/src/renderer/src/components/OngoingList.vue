<script setup lang="ts">
import type { ConversationId } from '@mipa/protocol';
import { ONGOING_LABELS, type OngoingAgent, type OngoingRow } from '../conversation/ongoing';
import { useCore } from '../core/connection';
import { useContextMenus } from '../ui/context-menus';
import AppIcon from './AppIcon.vue';
import ConversationStatusIcon from './ConversationStatusIcon.vue';

withDefaults(defineProps<{ conversations: readonly OngoingRow[]; indent?: number }>(), { indent: 30 });

const AGENT_INDENT = 16;
const core = useCore();
const menus = useContextMenus();

const show = (conversationId: ConversationId): void => {
  void core.request('conversation.show', { conversationId }).catch(() => undefined);
};

const openWorktreeMenu = (event: MouseEvent, agent: OngoingAgent): void => {
  const projectId = agent.worktree?.id;
  const project = core.workspace.value?.projects.find((candidate) => candidate.id === projectId);
  if (project !== undefined) {
    event.stopPropagation();
    menus.openForProject(event, project);
  }
};
</script>

<template>
  <ul v-if="conversations.length > 0" class="ongoing">
    <li v-for="conversation in conversations" :key="conversation.id">
      <button
        type="button"
        class="conversation"
        :class="{ current: conversation.current }"
        :style="{ width: `calc(100% - ${indent}px)`, marginLeft: `${indent}px` }"
        :title="`${conversation.title} · ${ONGOING_LABELS[conversation.state]}`"
        @click="show(conversation.id)"
      >
        <AppIcon name="claude" :size="13" class="claude" />
        <span class="conversation-title">{{ conversation.title }}</span>
        <ConversationStatusIcon :state="conversation.state" :label="ONGOING_LABELS[conversation.state]" />
      </button>
      <ul v-if="conversation.agents.length > 0" class="ongoing agents">
        <li v-for="agent in conversation.agents" :key="agent.id">
          <button
            type="button"
            class="conversation"
            :class="{ current: agent.current, 'in-worktree': agent.worktree !== null }"
            :style="{
              width: `calc(100% - ${indent + AGENT_INDENT}px)`,
              marginLeft: `${indent + AGENT_INDENT}px`,
            }"
            :title="`${agent.title}${agent.worktree === null ? '' : ` · ${agent.worktree.name}`} · ${ONGOING_LABELS[agent.state]}`"
            @click="show(agent.id)"
            @contextmenu="openWorktreeMenu($event, agent)"
          >
            <AppIcon name="claude" :size="13" class="claude" />
            <span v-if="agent.worktree !== null" class="agent-text">
              <span class="conversation-title">{{ agent.title }}</span>
              <span class="worktree-badge">
                <AppIcon name="gitBranch" :size="10" />
                <span class="worktree-badge-name">{{ agent.worktree.name }}</span>
              </span>
            </span>
            <span v-else class="conversation-title">{{ agent.title }}</span>
            <ConversationStatusIcon :state="agent.state" :label="ONGOING_LABELS[agent.state]" />
          </button>
        </li>
      </ul>
    </li>
  </ul>
</template>

<style scoped>
.ongoing {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 2px 0 4px;
  padding: 0;
  list-style: none;
}

.agents {
  margin: 1px 0 0;
}

.conversation {
  display: flex;
  gap: 8px;
  align-items: center;
  box-sizing: border-box;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-muted);
  text-align: left;
  cursor: pointer;
}

.conversation:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.conversation:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.conversation.current {
  background: rgb(255 255 255 / 6%);
  color: var(--fg);
}

.claude {
  color: var(--claude);
}

.conversation-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.conversation.in-worktree {
  height: auto;
  min-height: 28px;
  padding-top: 3px;
  padding-bottom: 3px;
}

.agent-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  min-width: 0;
}

.agent-text .conversation-title {
  max-width: 100%;
}

.worktree-badge {
  display: flex;
  gap: 3px;
  align-items: center;
  max-width: 100%;
  box-sizing: border-box;
  padding: 0 5px;
  border-radius: 4px;
  background: rgb(255 255 255 / 6%);
  color: var(--fg-muted);
  font-size: 10px;
  line-height: 15px;
}

.worktree-badge-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
