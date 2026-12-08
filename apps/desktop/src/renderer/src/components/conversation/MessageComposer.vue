<script setup lang="ts">
import type { Conversation, ConversationStatus } from '@mipa/protocol';
import { computed, h, onBeforeUnmount, onMounted, ref, render, useTemplateRef, watch } from 'vue';
import {
  attachmentsProblem,
  type DraftAttachment,
  fromPicked,
  readImage,
} from '../../conversation/attachments';
import { COPIED_MS, copyAgain } from '../../conversation/copy-again';
import { type Draft, draftFromText, imageLabel, imageNumber, isDraftBlank, sameDraft } from '../../conversation/draft';
import { useConversationHosts } from '../../conversation/hosts';
import { agentLabel, effortChoices } from '../../conversation/model-effort';
import { type CursorText, createPromptEditor, type PromptEditor } from '../../conversation/prompt-editor';
import { offeredSuggestion, takesSuggestion } from '../../conversation/prompt-suggestion';
import { remoteControlView } from '../../conversation/remote-control';
import { paneOfConversation } from '../../conversation/sessions';
import {
  consumedAfterCursor,
  insertedCommand,
  localCommand,
  matchCatalog,
  type SlashCommand,
  sideChatReason,
  slashCatalog,
  slashQuery,
} from '../../conversation/slash-commands';
import { useCore } from '../../core/connection';
import { useToasts } from '../../ui/toasts';
import { type MenuEntry, useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';
import ContextRing from './ContextRing.vue';
import ImagePill from './ImagePill.vue';
import McpTray from './McpTray.vue';
import SlashMenu from './SlashMenu.vue';

const props = defineProps<{
  conversation: Conversation | null;
  status: ConversationStatus;
  interruptLabel: string;
  replied: boolean;
}>();
const emit = defineEmits<{
  send: [draft: Draft, attachments: readonly DraftAttachment[], steer: boolean];
  steerQueued: [];
  interrupt: [];
}>();
const clipboardCopied = ref(false);
let clipboardTimer: ReturnType<typeof setTimeout> | null = null;

const remoteControl = computed(() => remoteControlView(props.conversation, props.status));
const remoteControlBusy = ref(false);

const toggleRemoteControl = async (): Promise<void> => {
  const conversation = props.conversation;
  if (conversation === null || remoteControlBusy.value) {
    return;
  }
  const enabled = !remoteControl.value.enabled;
  remoteControlBusy.value = true;
  try {
    await core.request('conversation.setRemoteControl', { conversationId: conversation.id, enabled });
  } catch (error) {
    toasts.show({
      kind: 'error',
      title: enabled ? 'Couldn’t open this conversation in the Claude app.' : 'Couldn’t stop remote control.',
      description: error instanceof Error ? error.message : null,
    });
  } finally {
    remoteControlBusy.value = false;
  }
};

const copyLastAgain = async (): Promise<void> => {
  const latest = props.status.clipboard;
  if (latest === null || props.conversation === null) {
    return;
  }
  try {
    if (!(await copyAgain(core, props.conversation.id, latest.id))) {
      toasts.show({ kind: 'error', title: 'That copy is no longer kept.' });
      return;
    }
  } catch {
    toasts.show({ kind: 'error', title: 'Couldn’t copy it again.' });
    return;
  }
  clipboardCopied.value = true;
  if (clipboardTimer !== null) {
    clearTimeout(clipboardTimer);
  }
  clipboardTimer = setTimeout(() => {
    clipboardCopied.value = false;
    clipboardTimer = null;
  }, COPIED_MS);
};
const draft = defineModel<Draft>('draft', { required: true });
const attachments = defineModel<readonly DraftAttachment[]>('attachments', { required: true });
const core = useCore();
const ui = useUi();
const toasts = useToasts();
const hosts = useConversationHosts();
const editorHost = useTemplateRef<HTMLDivElement>('editorHost');
const composerElement = useTemplateRef<HTMLDivElement>('composerElement');
const modelButton = useTemplateRef<HTMLButtonElement>('modelButton');
const problem = ref<string | null>(null);
const cursor = ref<CursorText | null>(null);
const dismissed = ref(false);
const active = ref(0);
const forking = ref(false);
const sideMode = ref(false);
const mcpOpen = ref(false);
let editor: PromptEditor | null = null;
let shown: Draft = draft.value;

const busy = computed(() => props.status.activity !== 'idle');
const tooLarge = computed(() => attachmentsProblem(attachments.value));
const empty = computed(() => isDraftBlank(draft.value) && attachments.value.length === 0);
const suggestion = computed(() =>
  offeredSuggestion({
    status: props.status,
    draft: draft.value,
    attachments: attachments.value,
    sideMode: sideMode.value,
  }),
);
const placeholder = computed(() => suggestion.value ?? (sideMode.value ? 'Ask a side question' : 'Message Claude'));
const modelText = computed(() => (props.status.agent === null ? 'Model' : agentLabel(props.status.agent)));

const ignore = (): undefined => undefined;

const MENU_GAP = 4;
const MENU_MARGIN = 8;
const MENU_MAX_HEIGHT = 288;

const query = computed(() => (cursor.value === null ? null : slashQuery(cursor.value.before)));
const sideReason = computed(() => sideChatReason(props.replied, busy.value, forking.value));
const catalog = computed(() => slashCatalog(props.status.agent?.commands ?? [], sideReason.value));
const found = computed(() => matchCatalog(catalog.value, query.value ?? ''));
const matches = computed(() => (query.value === null ? [] : [...found.value.commands, ...found.value.skills]));
const menuOpen = computed(() => query.value !== null && !dismissed.value && props.conversation !== null);
const menuPosition = ref({ left: 0, bottom: 0, width: 0, maxHeight: MENU_MAX_HEIGHT });

const placeMenu = (): void => {
  const rect = composerElement.value?.getBoundingClientRect();
  if (rect === undefined) {
    return;
  }
  const left = Math.max(MENU_MARGIN, rect.left);
  menuPosition.value = {
    left,
    bottom: window.innerHeight - rect.top + MENU_GAP,
    width: Math.min(rect.width, window.innerWidth - left - MENU_MARGIN),
    maxHeight: Math.max(0, Math.min(MENU_MAX_HEIGHT, rect.top - MENU_GAP - MENU_MARGIN)),
  };
};

watch(query, () => {
  active.value = found.value.best;
});

watch(menuOpen, (open) => {
  if (open) {
    placeMenu();
  }
});

const imageIds = (added: readonly DraftAttachment[]): string[] =>
  added.flatMap((attachment) => (attachment.kind === 'image' ? [attachment.id] : []));

const add = (added: readonly DraftAttachment[]): void => {
  attachments.value = [...attachments.value, ...added];
  editor?.insertImages(imageIds(added));
};

const remove = (id: string): void => {
  attachments.value = attachments.value.filter((attachment) => attachment.id !== id);
  editor?.focus();
};

const pickFiles = async (): Promise<void> => {
  const picked = await window.mipa.pickFiles(props.conversation?.cwd ?? null);
  add(picked.map((file) => fromPicked(file, crypto.randomUUID())));
  editor?.focus();
};

const imageFiles = (files: readonly File[]): File[] => files.filter((file) => file.type.startsWith('image/'));

const addImages = async (files: readonly File[]): Promise<void> => {
  const readings = await Promise.all(
    files.map((file) => readImage(file, file.name === '' ? 'Pasted image' : file.name, crypto.randomUUID())),
  );
  const found = readings.filter((reading) => reading !== null);
  add(found.flatMap((reading) => ('attachment' in reading ? [reading.attachment] : [])));
  const refused = found.flatMap((reading) => ('problem' in reading ? [reading.problem] : []));
  problem.value = refused.length === 0 ? null : refused.join(' ');
};

const takeImages = (files: readonly File[]): boolean => {
  const images = imageFiles(files);
  if (images.length === 0) {
    return false;
  }
  void addImages(images);
  return true;
};

const draftText = (): string | null =>
  draft.value.every((part) => part.kind === 'text')
    ? draft.value.map((part) => (part.kind === 'text' ? part.text : '')).join('')
    : null;

const enterPlanMode = (): void => {
  const conversation = props.conversation;
  if (conversation !== null) {
    void core
      .request('conversation.setPermissionMode', { conversationId: conversation.id, mode: 'plan' })
      .then(ignore, ignore);
  }
};

const NO_RESPONSE_TO_FORK = 'There’s no response to fork yet.';
const FORK_WHILE_REPLYING = 'Can’t fork while Claude is replying. Run /fork again when it finishes.';
const FORKING = 'Forking this chat…';
const SIDE_CHAT_TEXT_ONLY = 'Side chats take text only. Remove attachments, then send it again.';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const forkNotice = (message: string): string | null =>
  message === NO_RESPONSE_TO_FORK || message === FORK_WHILE_REPLYING ? message : null;

const setSideMode = (on: boolean): void => {
  sideMode.value = on;
};

const fork = async (): Promise<void> => {
  const conversation = props.conversation;
  if (conversation === null) {
    return;
  }
  if (forking.value) {
    problem.value = FORKING;
    return;
  }
  forking.value = true;
  try {
    await core.requestQuietly('conversation.fork', {
      conversationId: conversation.id,
      placement: 'tab',
      prompt: null,
    });
    problem.value = null;
  } catch (error) {
    const notice = forkNotice(messageOf(error));
    if (notice === null) {
      toasts.show({ kind: 'error', title: "Claude couldn't fork this chat", description: 'Your chat is unchanged. Try again.' });
    } else {
      problem.value = notice;
    }
  } finally {
    forking.value = false;
  }
};

const askAside = async (question: string): Promise<void> => {
  const conversation = props.conversation;
  if (conversation === null) {
    return;
  }
  if (sideReason.value !== null) {
    problem.value = sideReason.value;
    return;
  }
  const asked = draft.value;
  forking.value = true;
  try {
    await core.requestQuietly('conversation.fork', {
      conversationId: conversation.id,
      placement: 'right',
      prompt: question === '' ? null : question,
    });
    problem.value = null;
    setSideMode(false);
    const host = hosts.acquire(conversation.id);
    if (sameDraft(host.draft.value, asked)) {
      host.draft.value = draftFromText('');
    }
  } catch (error) {
    const notice = forkNotice(messageOf(error));
    if (notice === null) {
      toasts.show({
        kind: 'error',
        title: "Claude didn't get your question",
        description: 'Your question is still in this chat. Send /btw again to retry.',
      });
    } else {
      problem.value = notice;
    }
  } finally {
    forking.value = false;
  }
};

const sendAside = (): void => {
  const text = draftText();
  if (text === null || attachments.value.length > 0) {
    problem.value = SIDE_CHAT_TEXT_ONLY;
    return;
  }
  void askAside(text.trim());
};

const runLocal = (text: string): boolean => {
  const command = localCommand(text);
  if (command === null) {
    return false;
  }
  if (command.kind === 'plan') {
    draft.value = draftFromText(command.rest);
    enterPlanMode();
    return true;
  }
  if (command.kind === 'resume') {
    draft.value = draftFromText('');
    const state = core.workspace.value;
    const paneId = state === null || props.conversation === null ? null : paneOfConversation(state, props.conversation.id);
    ui.open({ kind: 'sessions', query: command.query, ...(paneId === null ? {} : { resumeIn: paneId }) });
    return true;
  }
  if (command.kind === 'fork') {
    if (command.rest !== '') {
      problem.value = 'Send /fork on its own, then write in the new chat.';
      return true;
    }
    draft.value = draftFromText('');
    void fork();
    return true;
  }
  if (command.kind === 'mcp') {
    draft.value = draftFromText('');
    mcpOpen.value = true;
    return true;
  }
  if (command.kind === 'side') {
    if (attachments.value.length > 0) {
      problem.value = SIDE_CHAT_TEXT_ONLY;
      return true;
    }
    if (command.question === '') {
      if (sideReason.value === null) {
        draft.value = draftFromText('');
        setSideMode(true);
      } else {
        problem.value = sideReason.value;
      }
      return true;
    }
    void askAside(command.question);
    return true;
  }
  const agent = props.status.agent;
  const conversation = props.conversation;
  if (command.value === null) {
    if (modelButton.value === null || !openModelMenu(modelButton.value)) {
      problem.value = 'Could not open the model picker.';
      return true;
    }
    draft.value = draftFromText('');
    return true;
  }
  const wanted = command.value.toLowerCase();
  if (agent === null || conversation === null) {
    return false;
  }
  const conversationId = conversation.id;
  if (command.kind === 'effort') {
    const effort = effortChoices(agent).find(
      (candidate) => candidate.effort === wanted || candidate.label.toLowerCase() === wanted,
    );
    if (effort === undefined) {
      return false;
    }
    draft.value = draftFromText('');
    void core.request('conversation.setEffort', { conversationId, effort: effort.effort }).then(ignore, ignore);
    return true;
  }
  const choice = agent.models.find(
    (candidate) => candidate.value.toLowerCase() === wanted || candidate.label.toLowerCase() === wanted,
  );
  if (choice === undefined) {
    return false;
  }
  draft.value = draftFromText('');
  void core.request('conversation.setModel', { conversationId, model: choice.value }).then(ignore, ignore);
  return true;
};

const send = (steer = false): void => {
  if (sideMode.value) {
    sendAside();
    return;
  }
  if (empty.value || tooLarge.value !== null) {
    return;
  }
  problem.value = null;
  const text = draftText();
  if (text !== null && runLocal(text)) {
    return;
  }
  emit('send', draft.value, attachments.value, steer);
};

const steer = (): boolean => {
  if (!busy.value || sideMode.value) {
    return false;
  }
  send(true);
  return true;
};

const steerQueued = (): boolean => {
  if (!busy.value) {
    return false;
  }
  emit('steerQueued');
  return true;
};

const stops = computed(() => busy.value && empty.value);

const removeCommandText = (): void => {
  editor?.replaceStartOfFirstLine('', consumedAfterCursor(cursor.value?.after ?? ''));
};

const isSideCommand = (command: SlashCommand): boolean =>
  command.local && (command.name === 'side' || command.name === 'btw');

const insertCommand = (command: SlashCommand): void => {
  if (command.local && command.name === 'plan') {
    removeCommandText();
    enterPlanMode();
    return;
  }
  if (isSideCommand(command)) {
    if (sideReason.value === null) {
      removeCommandText();
      setSideMode(true);
    }
    return;
  }
  editor?.replaceStartOfFirstLine(insertedCommand(command.name), consumedAfterCursor(cursor.value?.after ?? ''));
};

const sendCommand = (command: SlashCommand): void => {
  if (command.local) {
    if (command.name === 'plan' || isSideCommand(command)) {
      insertCommand(command);
    } else {
      removeCommandText();
      runLocal(`/${command.name}`);
    }
    return;
  }
  problem.value = null;
  emit('send', draftFromText(`/${command.name}`), attachments.value, false);
};

const closeMcp = (): void => {
  mcpOpen.value = false;
  editor?.focus();
};

const pickCommand = (command: SlashCommand): void => {
  if (command.local && ['resume', 'fork', 'mcp', 'model', 'effort'].includes(command.name)) {
    sendCommand(command);
    return;
  }
  insertCommand(command);
};

const onKey = (event: KeyboardEvent): boolean => {
  if (sideMode.value && event.key === 'Backspace' && draftText() === '' && attachments.value.length === 0) {
    setSideMode(false);
    return true;
  }
  if (suggestion.value !== null && takesSuggestion(event)) {
    editor?.fill(suggestion.value);
    return true;
  }
  if (!menuOpen.value) {
    return false;
  }
  const count = matches.value.length;
  if (event.key === 'Escape') {
    dismissed.value = true;
    return true;
  }
  if (count === 0) {
    return false;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    active.value = (active.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
    return true;
  }
  const chosen = matches.value[active.value];
  if (chosen === undefined) {
    return false;
  }
  if (event.key === 'Tab' && !event.shiftKey) {
    insertCommand(chosen);
    return true;
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    sendCommand(chosen);
    return true;
  }
  return false;
};

onMounted(() => {
  const host = editorHost.value;
  if (host === null) {
    return;
  }
  editor = createPromptEditor(host, {
    initial: draft.value,
    placeholder: placeholder.value,
    label: 'Message',
    renderPill: (container, attachmentId) => {
      render(
        h(ImagePill, {
          label: imageLabel(attachments.value, attachmentId),
          missing: imageNumber(attachments.value, attachmentId) === null,
        }),
        container,
      );
    },
    clearPill: (container) => render(null, container),
    changed: (next) => {
      shown = next;
      draft.value = next;
      dismissed.value = false;
    },
    selectionChanged: () => {
      cursor.value = editor?.firstLineAroundCursor() ?? null;
    },
    handleKey: onKey,
    submit: () => send(),
    submitAlternate: steer,
    steerQueued,
    pasteFiles: takeImages,
    dropFiles: takeImages,
  });
});

onBeforeUnmount(() => {
  if (clipboardTimer !== null) {
    clearTimeout(clipboardTimer);
  }
  editor?.destroy();
  editor = null;
});

watch(draft, (next) => {
  if (!sameDraft(next, shown)) {
    shown = next;
    editor?.setDraft(next);
  }
});

watch(attachments, () => editor?.refreshLabels());

watch(placeholder, (text) => editor?.setPlaceholder(text));

const openModelMenu = (anchor: HTMLElement): boolean => {
  const conversation = props.conversation;
  const agent = props.status.agent;
  if (conversation === null || agent === null) {
    return false;
  }
  const rect = anchor.getBoundingClientRect();
  const conversationId = conversation.id;
  const entries: MenuEntry[] = [
    { heading: 'Model' },
    ...agent.models.map((choice) => ({
      label: choice.label,
      hint: null,
      enabled: true,
      destructive: false,
      checked: choice.resolved === agent.model,
      run: () => void core.request('conversation.setModel', { conversationId, model: choice.value }).then(ignore, ignore),
    })),
    ...(agent.efforts.length === 0 ? [] : (['separator', { heading: 'Effort' }] as const)),
    ...effortChoices(agent).map((choice) => ({
      label: choice.label,
      hint: null,
      enabled: true,
      destructive: false,
      checked: choice.effort === agent.effort,
      run: () =>
        void core.request('conversation.setEffort', { conversationId, effort: choice.effort }).then(ignore, ignore),
    })),
  ];
  ui.open({ kind: 'contextMenu', menu: { x: rect.left, y: rect.top - 6, above: true, entries } });
  return true;
};

const onModelClick = (event: MouseEvent): void => {
  if (event.currentTarget instanceof HTMLElement) {
    openModelMenu(event.currentTarget);
  }
};

const imageSource = (attachment: Extract<DraftAttachment, { kind: 'image' }>): string =>
  `data:${attachment.mediaType};base64,${attachment.data}`;

const imageTitle = (attachment: DraftAttachment): string => {
  const number = imageNumber(attachments.value, attachment.id);
  return number === null ? attachment.name : `Image #${number}`;
};

const view = (attachment: Extract<DraftAttachment, { kind: 'image' }>): void => {
  ui.open({ kind: 'image', image: { src: imageSource(attachment), label: imageTitle(attachment) } });
};

defineExpose({
  focus: () => editor?.focus(),
  isFocused: () => editor?.hasFocus() ?? false,
});
</script>

<template>
  <McpTray
    v-if="mcpOpen && conversation !== null"
    :conversation-id="conversation.id"
    @close="closeMcp"
  />
  <div v-if="problem !== null || tooLarge !== null" class="composer-error" role="alert">
    {{ tooLarge ?? problem }}
  </div>
  <div ref="composerElement" class="composer">
    <ul v-if="attachments.length > 0" class="attachments" aria-label="Attachments">
      <li
        v-for="attachment in attachments"
        :key="attachment.id"
        class="attachment"
        :class="{ image: attachment.kind === 'image' }"
        :title="attachment.kind === 'file' ? attachment.path : imageTitle(attachment)"
      >
        <button
          v-if="attachment.kind === 'image'"
          type="button"
          class="thumb"
          :aria-label="`Open ${imageTitle(attachment)}`"
          @click="view(attachment)"
        >
          <img :src="imageSource(attachment)" :alt="imageTitle(attachment)" />
          <span class="badge">#{{ imageNumber(attachments, attachment.id) }}</span>
        </button>
        <template v-else>
          <AppIcon name="file" :size="14" />
          <span class="name">{{ attachment.name }}</span>
        </template>
        <button
          type="button"
          class="remove"
          :class="{ corner: attachment.kind === 'image' }"
          :aria-label="`Remove ${attachment.kind === 'image' ? imageTitle(attachment) : attachment.name}`"
          @click="remove(attachment.id)"
        >
          <AppIcon name="cross" :size="11" />
        </button>
      </li>
    </ul>
    <div class="editor-row">
      <span v-if="sideMode" class="side-pill" title="Side chat">
        <AppIcon name="gitFork" :size="12" />
        Side chat
      </span>
      <div ref="editorHost" class="editor" :data-local-keys="menuOpen ? '' : undefined" />
    </div>
    <SlashMenu
      v-if="menuOpen"
      :commands="found.commands"
      :skills="found.skills"
      :active="active"
      :position="menuPosition"
      :anchor="composerElement"
      @pick="pickCommand"
      @dismiss="dismissed = true"
    />
    <div class="status">
      <button type="button" class="icon-action" title="Attach files" aria-label="Attach files" @click="pickFiles">
        <AppIcon name="plus" :size="17" />
      </button>
      <button
        v-if="status.clipboard !== null && conversation !== null"
        type="button"
        class="icon-action"
        :title="clipboardCopied ? 'Copied' : `Copy again what the agent copied: ${status.clipboard.preview}`"
        aria-label="Copy again what the agent copied"
        @click="copyLastAgain"
      >
        <AppIcon :name="clipboardCopied ? 'check' : 'clipboard'" :size="16" />
      </button>
      <button
        v-if="conversation !== null"
        type="button"
        class="icon-action remote-control"
        :class="remoteControl.tone"
        :title="remoteControl.label"
        :aria-label="remoteControl.label"
        :aria-pressed="remoteControl.enabled"
        :disabled="remoteControlBusy"
        @click="toggleRemoteControl"
      >
        <AppIcon name="smartphone" :size="16" />
      </button>
      <span class="spacer" />
      <button
        ref="modelButton"
        type="button"
        class="model"
        title="Change the model and the effort"
        :disabled="status.agent === null"
        @click="onModelClick"
      >
        <span class="model-label">{{ modelText }}</span>
        <AppIcon name="chevronDown" :size="13" />
      </button>
      <ContextRing v-if="status.context !== null" :context="status.context" />
      <button
        v-if="stops"
        type="button"
        class="round stop"
        :title="interruptLabel"
        aria-label="Interrupt"
        @click="emit('interrupt')"
      >
        <span class="stop-square" />
      </button>
      <button
        v-else
        type="button"
        class="round send"
        :title="busy && !sideMode ? 'Ctrl+Enter to steer' : 'Send'"
        aria-label="Send"
        :disabled="empty || tooLarge !== null"
        @click="send()"
      >
        <AppIcon name="arrowUp" :size="16" />
      </button>
    </div>
  </div>
</template>

<style scoped>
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

.composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  max-width: 736px;
  margin: 0 auto;
  padding: 10px 10px 8px 12px;
  border: 1px solid rgb(255 255 255 / 10%);
  border-radius: var(--radius-lg);
  background: var(--bg-input);
}

.composer:focus-within {
  border-color: var(--border-focus);
}

.attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.attachment {
  position: relative;
  display: inline-flex;
  gap: 6px;
  align-items: center;
  max-width: 220px;
  height: 40px;
  padding: 0 26px 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-chip);
  color: var(--fg-soft);
  font-size: 12px;
}

.attachment.image {
  width: 52px;
  height: 52px;
  padding: 0;
  border: 0;
  background: transparent;
}

.thumb {
  position: relative;
  width: 52px;
  height: 52px;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-chip);
  cursor: zoom-in;
}

.thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.thumb:hover {
  border-color: var(--border-focus);
}

.badge {
  position: absolute;
  bottom: 3px;
  left: 3px;
  padding: 0 4px;
  border-radius: 4px;
  background: rgb(0 0 0 / 75%);
  color: var(--fg);
  font-size: 10px;
  font-weight: 600;
  line-height: 15px;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.remove {
  position: absolute;
  top: 3px;
  right: 3px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgb(0 0 0 / 60%);
  color: var(--fg);
  cursor: pointer;
}

.remove.corner {
  top: -5px;
  right: -5px;
  border: 1px solid var(--border);
  background: var(--bg-input);
}

.remove:hover {
  background: rgb(0 0 0 / 85%);
}

.editor-row {
  display: flex;
  gap: 4px;
  align-items: flex-start;
  min-width: 0;
}

.editor-row .editor {
  flex: 1;
  min-width: 0;
}

.side-pill {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
  margin-top: 1px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 9999px;
  background: var(--bg-selected);
  color: var(--fg-muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  white-space: nowrap;
  user-select: none;
}

.editor :deep(.input) {
  box-sizing: border-box;
  min-height: 38px;
  max-height: 240px;
  overflow-y: auto;
  color: var(--fg);
  outline: none;
  white-space: pre-wrap;
  word-break: break-word;
}

.editor :deep(.input p) {
  margin: 0;
}

.editor :deep(.placeholder) {
  position: relative;
}

.editor :deep(.placeholder::before) {
  content: attr(data-placeholder);
  position: absolute;
  inset: 0 0 auto;
  overflow: hidden;
  color: var(--fg-dim);
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
}

.editor :deep(.ProseMirror-selectednode) {
  outline: none;
}

.editor :deep(.ProseMirror-selectednode .pill) {
  border-color: var(--border-focus);
}

.status {
  display: flex;
  gap: 8px;
  align-items: center;
  color: var(--fg-muted);
  font-size: 12px;
}

.icon-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-left: -6px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}

.icon-action:hover {
  background: var(--bg-chip);
  color: var(--fg);
}

.remote-control.online {
  color: var(--success);
}

.remote-control.pending {
  color: var(--waiting);
}

.remote-control.problem {
  color: var(--danger);
}

.model {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 28px;
  padding: 0 6px 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-soft);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.model-label {
  translate: 0 2px;
}

.model:disabled {
  color: var(--fg-dim);
  cursor: default;
}

.model:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.model:hover:not(:disabled) {
  background: var(--bg-chip);
  color: var(--fg);
}

.spacer {
  flex: 1;
}

.round {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--accent);
  color: var(--accent-fg);
  cursor: pointer;
}

.icon-action:focus-visible,
.round:focus-visible,
.remove:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.round:hover:not(:disabled) {
  background: #ffffff;
}

.send:disabled {
  background: rgb(255 255 255 / 12%);
  color: var(--fg-dim);
  cursor: default;
}

.stop-square {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: var(--accent-fg);
}
</style>
