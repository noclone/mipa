<script setup lang="ts">
import type { TerminalId } from '@mipa/protocol';
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { type TerminalHost, useTerminalHosts } from '../core/terminal-hosts';
import { useUi } from '../ui/ui-state';
import TerminalFindBar from './TerminalFindBar.vue';

const props = defineProps<{ terminalId: TerminalId; active: boolean }>();
const hosts = useTerminalHosts();
const ui = useUi();
const container = useTemplateRef<HTMLDivElement>('container');
const findBar = useTemplateRef<InstanceType<typeof TerminalFindBar>>('findBar');
const shown = shallowRef<TerminalHost | null>(null);
const finding = ref(false);
let host: TerminalHost | null = null;
let observer: ResizeObserver | null = null;

onMounted(() => {
  const element = container.value;
  if (element === null) {
    return;
  }
  const mounted = hosts.acquire(props.terminalId);
  host = mounted;
  shown.value = mounted;
  mounted.mount(element);
  observer = new ResizeObserver(() => mounted.fit());
  observer.observe(element);
  if (props.active && ui.overlay.value === null) {
    mounted.focus();
  }
});

watch([() => props.active, ui.focusRequest], ([active]) => {
  if (active && ui.overlay.value === null) {
    host?.focus();
  }
});

watch(
  () => shown.value?.findRequest.value,
  async (request) => {
    if (request === undefined || request === 0) {
      return;
    }
    finding.value = true;
    await nextTick();
    findBar.value?.focus();
  },
);

const closeFind = (): void => {
  finding.value = false;
  host?.focus();
};

onBeforeUnmount(() => {
  observer?.disconnect();
  if (host !== null && container.value !== null) {
    host.unmount(container.value);
  }
  host = null;
  shown.value = null;
});
</script>

<template>
  <div class="terminal-view">
    <div ref="container" class="terminal" />
    <TerminalFindBar v-if="finding && shown !== null" ref="findBar" :host="shown" @close="closeFind" />
  </div>
</template>

<style scoped>
.terminal-view {
  position: relative;
  height: 100%;
}

.terminal {
  box-sizing: border-box;
  height: 100%;
  padding: 4px 2px 2px 6px;
}
</style>
