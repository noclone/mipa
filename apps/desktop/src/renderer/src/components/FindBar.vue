<script setup lang="ts">
import { useTemplateRef } from 'vue';
import AppIcon from './AppIcon.vue';

export interface FindToggles {
  readonly caseSensitive: boolean;
  readonly regex: boolean;
}

const props = defineProps<{
  placeholder: string;
  counter: string | null;
  canStep: boolean;
  toggles?: FindToggles;
}>();
const query = defineModel<string>('query', { required: true });
const emit = defineEmits<{ next: []; previous: []; close: []; toggles: [FindToggles] }>();

const input = useTemplateRef<HTMLInputElement>('input');

const focus = (): void => {
  input.value?.focus();
  input.value?.select();
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (event.shiftKey) {
      emit('previous');
    } else {
      emit('next');
    }
  } else if (event.key === 'Escape') {
    event.preventDefault();
    emit('close');
  } else if (event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    input.value?.select();
  }
};

const onInput = (event: Event): void => {
  if (event.target instanceof HTMLInputElement) {
    query.value = event.target.value;
  }
};

const flip = (key: keyof FindToggles): void => {
  if (props.toggles !== undefined) {
    emit('toggles', { ...props.toggles, [key]: !props.toggles[key] });
  }
};

defineExpose({ focus });
</script>

<template>
  <div class="find-bar" data-local-keys>
    <input
      ref="input"
      :value="query"
      type="text"
      :placeholder="placeholder"
      :aria-label="placeholder"
      spellcheck="false"
      @input="onInput"
      @keydown="onKeydown"
    />
    <template v-if="toggles !== undefined">
      <button
        type="button"
        class="icon-button toggle"
        :class="{ on: toggles.caseSensitive }"
        title="Case sensitive"
        aria-label="Case sensitive"
        :aria-pressed="toggles.caseSensitive"
        @click="flip('caseSensitive')"
      >
        <AppIcon name="caseSensitive" :size="15" />
      </button>
      <button
        type="button"
        class="icon-button toggle"
        :class="{ on: toggles.regex }"
        title="Regex"
        aria-label="Regex"
        :aria-pressed="toggles.regex"
        @click="flip('regex')"
      >
        <AppIcon name="regex" :size="14" />
      </button>
    </template>
    <span v-if="counter !== null" class="counter" aria-live="polite">{{ counter }}</span>
    <span class="divider" />
    <button
      type="button"
      class="icon-button"
      title="Previous match (Shift+Enter)"
      aria-label="Previous match"
      :disabled="!canStep"
      @click="emit('previous')"
    >
      <AppIcon name="chevronUp" :size="14" />
    </button>
    <button
      type="button"
      class="icon-button"
      title="Next match (Enter)"
      aria-label="Next match"
      :disabled="!canStep"
      @click="emit('next')"
    >
      <AppIcon name="chevronDown" :size="14" />
    </button>
    <span class="divider" />
    <button type="button" class="icon-button" title="Close (Esc)" aria-label="Close" @click="emit('close')">
      <AppIcon name="cross" :size="13" />
    </button>
  </div>
</template>

<style scoped>
.find-bar {
  position: absolute;
  top: 8px;
  right: var(--pane-overlay-right, 16px);
  z-index: 20;
  display: flex;
  gap: 4px;
  align-items: center;
  box-sizing: border-box;
  width: 340px;
  max-width: calc(100% - var(--pane-overlay-right, 16px) - 16px);
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--bg-card) 95%, transparent);
  box-shadow: var(--shadow-menu);
  backdrop-filter: blur(4px);
}

input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  outline: none;
}

input::placeholder {
  color: var(--fg-faint);
}

.counter {
  flex: none;
  max-width: 55%;
  padding: 0 4px;
  color: var(--fg-faint);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.divider {
  flex: none;
  width: 1px;
  height: 16px;
  margin: 0 2px;
  background: var(--border-strong);
}

.icon-button {
  width: 24px;
  height: 24px;
}

.icon-button:disabled {
  color: var(--fg-dim);
  background: transparent;
  cursor: default;
}

.toggle.on {
  background: var(--bg-selected);
  color: var(--fg);
}
</style>
