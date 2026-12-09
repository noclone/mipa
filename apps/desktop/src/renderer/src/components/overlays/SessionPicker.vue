<script setup lang="ts">
import { type ConversationId, type ExternalSession, layoutPanes } from '@mipa/protocol';
import { computed, onMounted, shallowRef } from 'vue';
import { externalSessionItems, externalSessionKey, resumeItems, sessionItems } from '../../conversation/sessions';
import { useCore } from '../../core/connection';
import { paneLocation } from '../../core/selectors';
import { commandTarget } from '../../keyboard/commands';
import { useUi } from '../../ui/ui-state';
import FuzzyPicker from './FuzzyPicker.vue';

const core = useCore();
const ui = useUi();
const external = shallowRef<readonly ExternalSession[]>([]);
const overlay = ui.overlay.value?.kind === 'sessions' ? ui.overlay.value : null;
const initialQuery = overlay?.query ?? '';
const resumeIn = overlay?.resumeIn ?? null;
const now = Date.now();

const resumeTarget = computed(() => {
  const state = core.workspace.value;
  if (state === null || resumeIn === null) {
    return null;
  }
  const location = paneLocation(state, resumeIn);
  if (location === null) {
    return null;
  }
  const pane = layoutPanes(location.tab.root).find((candidate) => candidate.id === resumeIn);
  const current = pane?.content.kind === 'conversation' ? pane.content.conversationId : null;
  return { projectId: location.project.id, current };
});

const items = computed(() => {
  const state = core.workspace.value;
  if (state === null) {
    return [];
  }
  const target = resumeTarget.value;
  if (target !== null) {
    return resumeItems(state, external.value, target.projectId, target.current, now);
  }
  const pane = commandTarget(state).pane;
  const current = pane?.content.kind === 'conversation' ? pane.content.conversationId : null;
  return [...sessionItems(state, core.conversationStatuses.value, current), ...externalSessionItems(state, external.value)];
});

onMounted(() => {
  void core.request('conversation.listExternal', {}).then(
    ({ sessions }) => {
      external.value = sessions;
    },
    () => undefined,
  );
});

const choose = (id: string): void => {
  ui.close();
  const session = external.value.find((candidate) => externalSessionKey(candidate) === id);
  const conversation = core.workspace.value?.conversations.find((candidate) => candidate.id === id);
  const projectId = session?.projectId ?? conversation?.projectId;
  const paneId = resumeTarget.value?.projectId === projectId ? resumeIn : null;
  const request =
    session !== undefined
      ? core.request('conversation.import', {
          projectId: session.projectId,
          sessionId: session.sessionId,
          ...(paneId === null ? {} : { paneId }),
        })
      : paneId !== null
        ? core.request('pane.switchConversation', { paneId, conversationId: id as ConversationId })
        : core.request('conversation.show', { conversationId: id as ConversationId });
  void request.catch(() => undefined);
};
</script>

<template>
  <FuzzyPicker
    :label="resumeTarget === null ? 'Go to conversation' : 'Resume a conversation'"
    :placeholder="resumeTarget === null ? 'Go to conversation' : 'Resume a conversation of this project'"
    empty="No matching conversation"
    :items="items"
    :initial-query="initialQuery"
    @choose="choose"
    @dismiss="ui.close()"
  />
</template>
