<script setup lang="ts">
import type { GitRef } from '@mipa/protocol';
import { computed, onBeforeUnmount, ref } from 'vue';
import { shownRefs } from '../../git/graph-lanes';

const props = defineProps<{ refs: readonly GitRef[]; currentRefId: string | null }>();
const emit = defineEmits<{ menu: [event: MouseEvent, ref: GitRef] }>();

const split = computed(() => shownRefs(props.refs, props.currentRefId));
const popover = ref<{ readonly left: number; readonly top: number } | null>(null);

const close = (): void => {
  popover.value = null;
  window.removeEventListener('pointerdown', closeOutside, true);
};

const closeOutside = (event: PointerEvent): void => {
  if (!(event.target instanceof Element) || event.target.closest('.ref-popover') === null) {
    close();
  }
};

const toggle = (event: MouseEvent): void => {
  if (popover.value !== null) {
    close();
    return;
  }
  if (!(event.currentTarget instanceof HTMLElement)) {
    return;
  }
  const rect = event.currentTarget.getBoundingClientRect();
  popover.value = { left: rect.left, top: rect.bottom + 4 };
  window.addEventListener('pointerdown', closeOutside, true);
};

const openMenu = (event: MouseEvent, entry: GitRef): void => {
  close();
  emit('menu', event, entry);
};

onBeforeUnmount(close);
</script>

<template>
  <div class="ref-pills">
    <button
      v-for="entry in split.shown"
      :key="entry.id"
      type="button"
      class="pill"
      tabindex="-1"
      :class="{ current: entry.id === currentRefId }"
      :title="entry.name"
      @contextmenu.stop.prevent="openMenu($event, entry)"
    >
      <span class="name">{{ entry.name }}</span>
    </button>
    <button v-if="split.hidden.length > 0" type="button" class="more" @click.stop="toggle">
      +{{ split.hidden.length }}
    </button>
    <Teleport v-if="popover !== null" to="body">
      <div class="ref-popover" :style="{ left: `${popover.left}px`, top: `${popover.top}px` }">
        <button
          v-for="entry in split.hidden"
          :key="entry.id"
          type="button"
          class="pill"
          :title="entry.name"
          @contextmenu.stop.prevent="openMenu($event, entry)"
        >
          <span class="name">{{ entry.name }}</span>
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.ref-pills {
  display: flex;
  gap: 4px;
  width: 100%;
  min-width: 0;
}

.pill {
  display: inline-flex;
  flex-shrink: 1;
  align-items: center;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 9999px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 11px;
  line-height: 16px;
  cursor: default;
}

.pill.current {
  background: var(--graph-selected);
  color: var(--fg);
  font-weight: 500;
}

.name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.more {
  flex: none;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  font-size: 11px;
  cursor: pointer;
}

.ref-popover {
  position: fixed;
  z-index: 25;
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: flex-start;
  max-height: 288px;
  padding: 12px;
  overflow: auto;
  border: 1px solid rgb(255 255 255 / 9%);
  border-radius: 12px;
  background: var(--bg-card);
  box-shadow: 0 12px 32px rgb(0 0 0 / 45%);
}
</style>
