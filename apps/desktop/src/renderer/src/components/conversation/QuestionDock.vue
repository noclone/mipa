<script setup lang="ts">
import type { ConversationId, ConversationItem, Question, QuestionAnswers } from '@mipa/protocol';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import {
  collectAnswers,
  draftAnswer,
  EMPTY_DRAFT,
  nextStep,
  optionAtCode,
  progressFor,
  type QuestionDraft,
  type QuestionProgress,
  setOther,
  toggleOption,
  withDraft,
} from '../../conversation/question-draft';
import { useCore } from '../../core/connection';
import AppIcon from '../AppIcon.vue';
import MarkdownText from './MarkdownText.vue';

const ADVANCE_DELAY = 200;

const props = defineProps<{
  conversationId: ConversationId;
  item: Extract<ConversationItem, { kind: 'question' }>;
  active: boolean;
}>();
const core = useCore();
const root = useTemplateRef<HTMLElement>('root');

const saved = defineModel<QuestionProgress | null>('progress', { required: true });
const progress = computed(() => progressFor(saved.value, props.item.id));
const drafts = computed(() => progress.value.drafts);
const index = computed(() => progress.value.index);
const collapsed = computed({
  get: () => progress.value.collapsed,
  set: (value: boolean) => {
    saved.value = { ...progress.value, collapsed: value };
  },
});
const sending = ref(false);
let advanceTimer: ReturnType<typeof setTimeout> | undefined;

const draftOf = (question: Question): QuestionDraft => drafts.value.get(question.question) ?? EMPTY_DRAFT;
const saveDraft = (question: Question, draft: QuestionDraft): void => {
  saved.value = withDraft(progress.value, question.question, draft);
};
const count = computed(() => props.item.questions.length);
const current = computed(() => props.item.questions[index.value] ?? props.item.questions[0]);
const last = computed(() => index.value === count.value - 1);
const answered = computed(() => current.value !== undefined && draftAnswer(current.value, draftOf(current.value)) !== null);
const complete = computed(() => collectAnswers(props.item.questions, drafts.value) !== null);
const preview = computed(() => {
  if (current.value === undefined) {
    return null;
  }
  const [selected] = draftOf(current.value).selected;
  return current.value.options.find((option) => option.label === selected)?.preview ?? null;
});

const cancelAdvance = (): void => {
  clearTimeout(advanceTimer);
  advanceTimer = undefined;
};

const focusRoot = (): void => {
  root.value?.focus();
};

const send = (answer: { kind: 'answered'; answers: QuestionAnswers } | { kind: 'declined' }): void => {
  cancelAdvance();
  if (sending.value) {
    return;
  }
  sending.value = true;
  void core
    .request('conversation.answerQuestion', { conversationId: props.conversationId, requestId: props.item.id, answer })
    .catch(() => {
      sending.value = false;
    });
};

const goTo = (target: number): void => {
  cancelAdvance();
  saved.value = { ...progress.value, index: Math.max(0, Math.min(target, count.value - 1)) };
  void nextTick(focusRoot);
};

const proceed = (): void => {
  cancelAdvance();
  if (!answered.value || sending.value) {
    return;
  }
  const step = nextStep(props.item.questions, drafts.value, index.value);
  if (step.kind === 'submit') {
    send({ kind: 'answered', answers: step.answers });
  } else {
    goTo(step.index);
  }
};

const pick = (question: Question, label: string): void => {
  cancelAdvance();
  if (!question.multiSelect && draftOf(question).selected.includes(label)) {
    proceed();
    return;
  }
  saveDraft(question, toggleOption(question, draftOf(question), label));
  if (!question.multiSelect) {
    advanceTimer = setTimeout(proceed, ADVANCE_DELAY);
  }
};

const type = (question: Question, event: Event): void => {
  cancelAdvance();
  if (event.target instanceof HTMLInputElement) {
    saveDraft(question, setOther(question, draftOf(question), event.target.value));
  }
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.repeat) {
    return;
  }
  const question = current.value;
  if (event.key === 'Enter' && !event.shiftKey) {
    const onOption = event.target instanceof HTMLElement && event.target.classList.contains('option');
    if (event.target instanceof HTMLButtonElement && !(onOption && question?.multiSelect === true)) {
      return;
    }
    event.preventDefault();
    proceed();
    return;
  }
  if (event.target instanceof HTMLInputElement || question === undefined) {
    return;
  }
  const label = optionAtCode(question, event.code);
  if (label !== null) {
    event.preventDefault();
    pick(question, label);
  }
};

const focus = (): void => {
  if (props.active && root.value !== null && !root.value.contains(document.activeElement)) {
    focusRoot();
  }
};

onMounted(focus);
onBeforeUnmount(cancelAdvance);
watch(
  () => props.active,
  () => void nextTick(focus),
);
</script>

<template>
  <section ref="root" class="dock" tabindex="-1" :aria-label="current?.question ?? ''" @keydown="onKeydown">
    <header class="head">
      <AppIcon name="question" :size="15" class="head-icon" />
      <span class="title" :class="{ collapsed }">{{ current?.question }}</span>
      <span v-if="count > 1" class="step">{{ index + 1 }} of {{ count }}</span>
      <button
        type="button"
        class="icon-button"
        :aria-label="collapsed ? 'Show the question' : 'Hide the question'"
        :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        <AppIcon name="chevronDown" :size="14" class="collapse" :class="{ collapsed }" />
      </button>
      <button type="button" class="icon-button" aria-label="Skip the question" @click="send({ kind: 'declined' })">
        <AppIcon name="cross" :size="13" />
      </button>
    </header>
    <div v-if="!collapsed && current !== undefined" class="body">
      <span v-if="current.multiSelect" class="hint">Several answers allowed</span>
      <div class="options">
        <button
          v-for="(option, position) in current.options"
          :key="option.label"
          type="button"
          class="option"
          :class="{ selected: draftOf(current).selected.includes(option.label) }"
          :aria-pressed="draftOf(current).selected.includes(option.label)"
          :disabled="sending"
          @click="pick(current, option.label)"
        >
          <span class="number">{{ position + 1 }}</span>
          <span class="option-text">
            <span class="label">{{ option.label }}</span>
            <span v-if="option.description !== ''" class="description">{{ option.description }}</span>
          </span>
        </button>
      </div>
      <div class="other">
        <AppIcon name="pencil" :size="13" class="other-icon" />
        <input
          :key="current.question"
          type="text"
          :value="draftOf(current).other"
          placeholder="Type your answer"
          :aria-label="`Your own answer to ${current.question}`"
          :disabled="sending"
          @input="type(current, $event)"
        />
      </div>
      <MarkdownText v-if="preview !== null" class="preview" :text="preview" />
      <div class="actions">
        <button v-if="index > 0" type="button" class="button" :disabled="sending" @click="goTo(index - 1)">
          Previous
        </button>
        <span class="spacer" />
        <button type="button" class="button" :disabled="sending" @click="send({ kind: 'declined' })">Skip</button>
        <button type="button" class="button primary" :disabled="!answered || sending" @click="proceed">
          {{ last && complete ? 'Submit' : 'Next' }}
          <span v-if="answered" class="enter" aria-hidden="true">↵</span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.dock {
  box-sizing: border-box;
  max-width: 736px;
  margin: 0 auto;
  border: 1px solid rgb(255 255 255 / 10%);
  border-radius: var(--radius-lg);
  background: var(--bg-input);
  outline: none;
}

.dock:focus-visible,
.dock:focus-within {
  border-color: var(--border-focus);
}

.head {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 8px 8px 8px 14px;
}

.head-icon {
  color: var(--fg-muted);
}

.title {
  flex: 1;
  min-width: 0;
  color: var(--fg);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.title.collapsed {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collapse {
  transition: transform 120ms ease;
}

.collapse.collapsed {
  transform: rotate(180deg);
}

.body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 14px 14px;
}





.hint {
  color: var(--fg-faint);
  font-size: 12px;
}

.options {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.option,
.other {
  display: flex;
  gap: 12px;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: rgb(255 255 255 / 3%);
  text-align: left;
}

.option {
  cursor: pointer;
}

.option:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}

.option.selected {
  border-color: rgb(255 255 255 / 35%);
  background: rgb(255 255 255 / 7%);
}

.option:disabled {
  cursor: default;
}

.option:hover:not(:disabled) {
  background: rgb(255 255 255 / 6%);
}

.number {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  color: var(--fg-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.option-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.label {
  color: var(--fg);
}

.description {
  color: var(--fg-faint);
  font-size: 12px;
}

.other {
  margin-top: 2px;
  padding-block: 0;
}

.other:focus-within {
  border-color: var(--border-focus);
}

.other-icon {
  flex: none;
  width: 22px;
  color: var(--fg-faint);
}

.other input {
  flex: 1;
  min-width: 0;
  padding: 10px 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  outline: none;
}

.other input::placeholder {
  color: var(--fg-faint);
}

.preview {
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-field);
}

.actions {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}

.spacer {
  flex: 1;
}

.step {
  flex: none;
  color: var(--fg-faint);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.enter {
  margin-left: 4px;
  opacity: 0.7;
}
</style>
