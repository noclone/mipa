<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ text: string; label: string }>();

const COPIED_MS = 1500;
const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;

const copy = async (): Promise<void> => {
  try {
    await navigator.clipboard.writeText(props.text);
  } catch {
    return;
  }
  copied.value = true;
  if (timer !== null) {
    clearTimeout(timer);
  }
  timer = setTimeout(() => {
    copied.value = false;
    timer = null;
  }, COPIED_MS);
};

onBeforeUnmount(() => {
  if (timer !== null) {
    clearTimeout(timer);
  }
});
</script>

<template>
  <button type="button" class="icon-button action" :title="copied ? 'Copied' : label" :aria-label="label" @click="copy">
    <AppIcon :name="copied ? 'check' : 'copy'" :size="13" />
  </button>
</template>

<style scoped>
.action {
  width: 24px;
  height: 24px;
  color: var(--fg-faint);
}
</style>
