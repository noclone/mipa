<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef } from 'vue';

const bridge = window.mipa.window;
const maximized = shallowRef(false);
let unsubscribe: (() => void) | null = null;

onMounted(() => {
  unsubscribe = bridge.onMaximizedChange((value) => {
    maximized.value = value;
  });
  void bridge.isMaximized().then((value) => {
    maximized.value = value;
  });
});

onBeforeUnmount(() => unsubscribe?.());
</script>

<template>
  <div class="window-controls">
    <button type="button" class="control" title="Minimize" aria-label="Minimize" @click="bridge.minimize()">
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M2 6.5h8" stroke="currentColor" stroke-width="1.2" />
      </svg>
    </button>
    <button
      type="button"
      class="control"
      :title="maximized ? 'Restore' : 'Maximize'"
      :aria-label="maximized ? 'Restore' : 'Maximize'"
      @click="bridge.toggleMaximize()"
    >
      <svg v-if="maximized" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <rect x="2" y="4" width="6" height="6" rx="1" stroke="currentColor" stroke-width="1.2" />
        <path d="M4 4V3a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H8" stroke="currentColor" stroke-width="1.2" />
      </svg>
      <svg v-else width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="8" height="8" rx="1" stroke="currentColor" stroke-width="1.2" />
      </svg>
    </button>
    <button type="button" class="control close" title="Close" aria-label="Close" @click="bridge.close()">
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.window-controls {
  display: flex;
  flex: none;
  align-items: stretch;
  -webkit-app-region: no-drag;
}

.control {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  cursor: default;
}

.control:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.control.close:hover {
  background: #c42b1c;
  color: #ffffff;
}

.control:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
</style>
