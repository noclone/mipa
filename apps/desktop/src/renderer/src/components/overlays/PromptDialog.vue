<script setup lang="ts">
import { onMounted, ref, useId, useTemplateRef } from 'vue';
import { type Prompt, useUi } from '../../ui/ui-state';
import OverlayFrame from './OverlayFrame.vue';

const props = defineProps<{ prompt: Prompt }>();
const ui = useUi();
const value = ref(props.prompt.initial);
const input = useTemplateRef<HTMLInputElement>('input');
const inputId = useId();

onMounted(() => input.value?.select());

const submit = (): void => {
  const trimmed = value.value.trim();
  ui.close();
  if ((trimmed !== '' || props.prompt.whenEmpty !== undefined) && trimmed !== props.prompt.initial) {
    void props.prompt.submit(trimmed);
  }
};
</script>

<template>
  <OverlayFrame :label="prompt.title" @dismiss="ui.close()">
    <form class="form" @submit.prevent="submit">
      <label class="title" :for="inputId">{{ prompt.title }}</label>
      <input
        :id="inputId"
        ref="input"
        v-model="value"
        class="field"
        type="text"
        spellcheck="false"
        maxlength="200"
        :placeholder="prompt.whenEmpty?.placeholder"
      />
      <p v-if="prompt.whenEmpty !== undefined" class="help">{{ prompt.whenEmpty.help }}</p>
      <p class="help"><kbd>Enter</kbd> to {{ prompt.submitLabel.toLowerCase() }}, <kbd>Esc</kbd> to cancel</p>
    </form>
  </OverlayFrame>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
}

.title {
  font-weight: 600;
}

.help {
  margin: 0;
  color: var(--fg-muted);
  font-size: 12px;
}
</style>
