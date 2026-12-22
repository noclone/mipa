<script setup lang="ts">
import type { ConversationId, ConversationItem, PaneNode } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, useTemplateRef, watch } from 'vue';
import { type DraftAttachment, promptAttachments } from '../../conversation/attachments';
import { cardPath, isAwaitingBackground, waitingLabel, waitingTasks } from '../../conversation/background';
import { BottomFollow, scrollsByKey } from '../../conversation/bottom-follow';
import { CardReveal, CardRevealKey } from '../../conversation/card-reveal';
import { chatBlocks } from '../../conversation/chat-blocks';
import { type Draft, draftAfterRewind, draftPromptText, EMPTY_DRAFT, isDraftBlank } from '../../conversation/draft';
import { useConversationHosts } from '../../conversation/hosts';
import { headSteerable } from '../../conversation/queue';
import { REWIND_SCOPES, rewindableMessages, rewindChoices } from '../../conversation/rewind-choices';
import { threadItems } from '../../conversation/threads';
import { useCore } from '../../core/connection';
import { conversationById } from '../../core/selectors';
import { chordLabel } from '../../keyboard/chords';
import { commandTarget, useCommands } from '../../keyboard/commands';
import { useKeybindings } from '../../keyboard/keybindings';
import { useUi } from '../../ui/ui-state';
import { useWindowFocus } from '../../ui/window-focus';
import TextFindBar from '../TextFindBar.vue';
import BackgroundWaiting from './BackgroundWaiting.vue';
import ConversationItemView from './ConversationItemView.vue';
import MessageComposer from './MessageComposer.vue';
import MessageQueue from './MessageQueue.vue';
import QuestionDock from './QuestionDock.vue';
import ReminderCard from './ReminderCard.vue';
import RunningBlock from './RunningBlock.vue';
import TurnBlock from './TurnBlock.vue';
import UserMessage from './UserMessage.vue';

const props = defineProps<{ pane: PaneNode; conversationId: ConversationId; active: boolean }>();
const core = useCore();
const ui = useUi();
const commands = useCommands();
const windowFocus = useWindowFocus();
const keybindings = useKeybindings();
const host = useConversationHosts().acquire(props.conversationId);
const scroller = useTemplateRef<HTMLDivElement>('scroller');
const content = useTemplateRef<HTMLDivElement>('content');
const composer = useTemplateRef<InstanceType<typeof MessageComposer>>('composer');
const findBar = useTemplateRef<InstanceType<typeof TextFindBar>>('findBar');
const finding = ref(false);

const conversation = computed(() =>
  core.workspace.value === null ? null : conversationById(core.workspace.value, props.conversationId),
);
const status = computed(
  () =>
    core.conversationStatuses.value.get(props.conversationId) ?? {
      activity: 'idle' as const,
      attention: false,
      headline: null,
      context: null,
      agent: null,
      clipboard: null,
      reminder: null,
      suggestion: null,
      tokens: null,
      background: [],
      remoteControl: null,
      compactingSince: null,
    },
);
const threads = computed(() => threadItems(host.items));
const positions = computed(() => new Map(host.items.map((item, position) => [item.id, position])));
const busy = computed(() => status.value.activity !== 'idle');
const awaiting = computed(() => (isAwaitingBackground(status.value) ? waitingLabel(status.value.background) : null));
const awaitingTasks = computed(() => waitingTasks(status.value.background, host.items));
const rewindable = computed(() => rewindableMessages(host.items));
const blocks = computed(() =>
  chatBlocks(threads.value.roots, (id) => positions.value.get(id) ?? -1, host.newFrom.value, busy.value),
);
const pendingQuestion = computed(
  () =>
    host.items.find(
      (item): item is Extract<ConversationItem, { kind: 'question' }> =>
        item.kind === 'question' && item.decision === null,
    ) ?? null,
);
const rewinding = ref(false);
const rewindError = ref<string | null>(null);
const interruptKey = computed(() => {
  const chord = keybindings.keymap.value.chordsOf('conversation.interrupt')[0];
  return chord === undefined ? null : chordLabel(chord);
});

const bottom = new BottomFollow();
const reveal = new CardReveal();
provide(CardRevealKey, reveal);
let observer: ResizeObserver | null = null;

const onScroll = (): void => {
  if (scroller.value !== null) {
    bottom.scrolled(scroller.value, performance.now());
  }
};

const onUserScroll = (): void => {
  bottom.userInput(performance.now());
};

const onPointerDown = (): void => {
  bottom.hold(true, performance.now());
};

const onPointerUp = (): void => {
  bottom.hold(false, performance.now());
};

const onKeyDown = (event: KeyboardEvent): void => {
  const target = event.target;
  const editing =
    target instanceof HTMLElement &&
    (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement);
  if (scrollsByKey(event.key, editing)) {
    bottom.userInput(performance.now());
  }
};

const revealCard = async (toolUseId: string): Promise<void> => {
  const path = cardPath(host.items, toolUseId);
  reveal.start(path);
  let card: Element | null = null;
  for (let depth = 0; depth <= path.length && card === null; depth++) {
    await nextTick();
    card = content.value?.querySelector(`[data-tool-id="${CSS.escape(toolUseId)}"]`) ?? null;
  }
  reveal.end();
  if (card !== null) {
    bottom.release();
    card.scrollIntoView({ block: 'start' });
  }
};

const focusInput = (): void => {
  if (props.active && ui.overlay.value === null && composer.value !== null && !composer.value.isFocused()) {
    composer.value.focus();
  }
};

const runCommand = (commandId: string): void => {
  const command = commands.find((candidate) => candidate.commandId === commandId);
  const target = commandTarget(core.workspace.value, { pane: props.pane });
  if (command?.available(target)) {
    void Promise.resolve(command.run(target)).catch(() => undefined);
  }
};

const send = (draft: Draft, attachments: readonly DraftAttachment[], steer: boolean): void => {
  host.draft.value = EMPTY_DRAFT;
  host.attachments.value = [];
  host.clearNew();
  rewindError.value = null;
  bottom.follow(scroller.value);
  void core
    .request('conversation.prompt', {
      conversationId: props.conversationId,
      text: draftPromptText(draft, attachments),
      attachments: promptAttachments(attachments),
      steer,
    })
    .catch(() => {
      if (isDraftBlank(host.draft.value) && host.attachments.value.length === 0) {
        host.draft.value = draft;
        host.attachments.value = attachments;
      }
    });
};

const steerQueued = (): void => {
  const head = headSteerable(host.queue.value, busy.value);
  if (head !== null) {
    void core
      .request('conversation.queueSend', { conversationId: props.conversationId, messageId: head.id })
      .catch(() => undefined);
  }
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const applyRewind = async (item: Extract<ConversationItem, { kind: 'user' }>, choice: string): Promise<void> => {
  const scope = REWIND_SCOPES[choice];
  if (scope === undefined) {
    return;
  }
  try {
    const { text } = await core.request('conversation.rewind', {
      conversationId: props.conversationId,
      messageId: item.id,
      ...scope,
    });
    if (text !== null) {
      host.draft.value = draftAfterRewind(text, host.draft.value);
      bottom.follow(scroller.value);
    }
  } catch (error) {
    rewindError.value = `The rewind failed: ${messageOf(error)}`;
  }
  void nextTick(focusInput);
};

const rewind = async (item: Extract<ConversationItem, { kind: 'user' }>): Promise<void> => {
  if (rewinding.value) {
    return;
  }
  rewinding.value = true;
  rewindError.value = null;
  try {
    const { files } = await core.request('conversation.rewindPreview', {
      conversationId: props.conversationId,
      messageId: item.id,
    });
    ui.open({
      kind: 'choice',
      choice: {
        label: 'Rewind',
        placeholder: 'Go back to before this message',
        items: rewindChoices(files),
        choose: (choice) => applyRewind(item, choice),
      },
    });
  } catch (error) {
    rewindError.value = `The rewind failed: ${messageOf(error)}`;
  } finally {
    rewinding.value = false;
  }
};

onMounted(() => {
  observer = new ResizeObserver(() => bottom.keep(scroller.value));
  for (const element of [content.value, scroller.value]) {
    if (element !== null) {
      observer.observe(element);
    }
  }
  bottom.keep(scroller.value);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerUp, true);
  focusInput();
});

onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('pointerup', onPointerUp, true);
  window.removeEventListener('pointercancel', onPointerUp, true);
  host.stopReading();
});

watch(
  [windowFocus.focused, () => host.items.length, host.load],
  ([focused, , load]) => {
    if (focused && load === 'ready') {
      host.read();
    } else {
      host.stopReading();
    }
  },
  { immediate: true },
);

watch([() => props.active, ui.focusRequest], () => void nextTick(focusInput));

watch(host.findRequest, async () => {
  finding.value = true;
  await nextTick();
  findBar.value?.focus();
});

const closeFind = (): void => {
  finding.value = false;
  void nextTick(focusInput);
};

watch(
  [() => status.value.attention, windowFocus.focused],
  ([attention, focused]) => {
    if (attention && focused) {
      void core.requestQuietly('conversation.markSeen', { conversationId: props.conversationId }).catch(() => undefined);
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="conversation">
    <TextFindBar
      v-if="finding"
      ref="findBar"
      :owner="pane.id"
      placeholder="Find in chat"
      :root="content"
      :scroller="scroller"
      @reveal="onUserScroll"
      @close="closeFind"
    />
    <div
      ref="scroller"
      class="scroller"
      @scroll="onScroll"
      @wheel.passive="onUserScroll"
      @touchmove.passive="onUserScroll"
      @pointerdown="onPointerDown"
    >
      <div ref="content" class="items">
        <div v-if="host.load.value === 'loading'" class="placeholder">Loading the conversation…</div>
        <div v-else-if="host.load.value === 'failed'" class="placeholder error">The conversation could not be loaded.</div>
        <div v-else-if="host.items.length === 0" class="placeholder">
          <div>Ask Claude anything.</div>
          <div v-if="conversation !== null" class="cwd">{{ conversation.cwd }}</div>
        </div>
        <template v-for="block in blocks" :key="block.id">
          <div v-if="block.kind === 'new'" class="new" title="New since you last looked">
            <span>New</span>
          </div>
          <UserMessage
            v-else-if="block.kind === 'user'"
            :conversation-id="conversationId"
            :item="block.item"
            :can-rewind="!busy && !rewinding"
            :rewindable="rewindable.has(block.item.id)"
            @rewind="rewind(block.item)"
          />
          <RunningBlock
            v-else-if="block.kind === 'running'"
            :conversation-id="conversationId"
            :block="block"
            :cwd="conversation?.cwd ?? null"
            :threads="threads"
            :waiting="status.activity === 'waiting'"
            :tokens="status.tokens"
            :compacting-since="status.compactingSince"
          />
          <TurnBlock
            v-else-if="block.kind === 'turn'"
            :conversation-id="conversationId"
            :block="block"
            :cwd="conversation?.cwd ?? null"
            :threads="threads"
          />
          <ConversationItemView
            v-else
            :conversation-id="conversationId"
            :item="block.item"
            :cwd="conversation?.cwd ?? null"
            :threads="threads"
          />
        </template>
        <BackgroundWaiting
          v-if="awaiting !== null"
          :label="awaiting"
          :tasks="awaitingTasks"
          @reveal="(toolUseId) => void revealCard(toolUseId)"
        />
      </div>
    </div>
    <div class="composer-area">
      <div v-if="rewindError !== null" class="composer-error" role="alert">{{ rewindError }}</div>
      <ReminderCard v-if="status.reminder !== null" :conversation-id="conversationId" :reminder="status.reminder" />
      <MessageQueue
        :conversation-id="conversationId"
        :queue="host.queue.value"
        :working="busy"
        @done="focusInput"
      />
      <QuestionDock
        v-if="pendingQuestion !== null"
        :key="pendingQuestion.id"
        v-model:progress="host.question.value"
        :conversation-id="conversationId"
        :item="pendingQuestion"
        :active="active"
      />
      <MessageComposer
        v-else
        ref="composer"
        v-model:draft="host.draft.value"
        v-model:attachments="host.attachments.value"
        :conversation="conversation"
        :status="status"
        :replied="host.items.some((item) => item.kind === 'turn')"
        :interrupt-label="interruptKey === null ? 'Interrupt' : `Interrupt (${interruptKey})`"
        @send="send"
        @steer-queued="steerQueued"
        @interrupt="runCommand('conversation.interrupt')"
      />
    </div>
  </div>
</template>

<style scoped>
.conversation {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
}

.scroller {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.items {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 736px;
  margin: 0 auto;
  padding: 22px 24px 8px;
}

.placeholder {
  margin-top: 24px;
  color: var(--fg-muted);
  text-align: center;
}

.placeholder.error {
  color: #ffa1a6;
}

.cwd {
  margin-top: 4px;
  color: var(--fg-faint);
  font-family: var(--font-mono);
  font-size: 12px;
}

.composer-area {
  padding: 6px 24px 14px;
}

.composer-error {
  box-sizing: border-box;
  max-width: 736px;
  margin: 0 auto 8px;
  padding: 6px 12px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius);
  background: var(--danger-bg);
  color: var(--danger-fg);
  font-size: 12px;
}

.new {
  display: flex;
  gap: 10px;
  align-items: center;
  color: var(--finished);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.new::before,
.new::after {
  content: '';
  flex: 1;
  height: 1px;
  background: color-mix(in srgb, var(--finished) 45%, transparent);
}
</style>
