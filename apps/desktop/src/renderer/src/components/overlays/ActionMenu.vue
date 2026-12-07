<script setup lang="ts">
import { nextTick, onMounted, ref, useTemplateRef } from 'vue';
import { type ActionMenu, type ActionMenuItem, useUi } from '../../ui/ui-state';

const props = defineProps<{ menu: ActionMenu }>();
const ui = useUi();
const panel = useTemplateRef<HTMLDivElement>('panel');
const position = ref({ left: props.menu.right - props.menu.width, top: props.menu.top });

const MARGIN = 8;

const items = (): HTMLElement[] => [
  ...(panel.value?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? []),
];

onMounted(async () => {
  await nextTick();
  const element = panel.value;
  if (element === null) {
    return;
  }
  const rect = element.getBoundingClientRect();
  position.value = {
    left: Math.max(MARGIN, Math.min(props.menu.right - rect.width, window.innerWidth - rect.width - MARGIN)),
    top: Math.max(MARGIN, Math.min(props.menu.top, window.innerHeight - rect.height - MARGIN)),
  };
  ((props.menu.focusFirst ? items()[0] : undefined) ?? element).focus();
});

const moveFocus = (delta: number): void => {
  const entries = items();
  if (entries.length === 0) {
    return;
  }
  const current = entries.indexOf(document.activeElement as HTMLElement);
  const next = current === -1 ? (delta > 0 ? 0 : entries.length - 1) : (current + delta + entries.length) % entries.length;
  entries[next]?.focus();
};

const choose = (item: ActionMenuItem): void => {
  if (!item.enabled) {
    return;
  }
  ui.close();
  item.run();
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveFocus(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveFocus(-1);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    ui.close();
  } else if (event.key === 'Tab') {
    event.preventDefault();
    moveFocus(event.shiftKey ? -1 : 1);
  }
};

</script>

<template>
  <div class="layer">
    <button
      type="button"
      class="backdrop"
      tabindex="-1"
      aria-label="Close the menu"
      @mousedown.prevent="ui.close()"
      @contextmenu.prevent="ui.close()"
    />
    <div
      ref="panel"
      class="menu"
      role="menu"
      tabindex="-1"
      :style="{ left: `${position.left}px`, top: `${position.top}px`, width: `${menu.width}px` }"
      @keydown="onKeydown"
      @contextmenu.prevent
    >
      <template v-for="(entry, index) in menu.entries" :key="index">
        <hr v-if="entry === 'separator'" class="separator" />
        <button
          v-else
          type="button"
          class="item"
          role="menuitem"
          tabindex="-1"
          :aria-disabled="!entry.enabled"
          :aria-description="entry.description"
          @click="choose(entry)"
          @mousemove="entry.enabled && ($event.currentTarget as HTMLElement).focus()"
        >
          <span class="label">{{ entry.label }}</span>
          <span v-if="entry.status !== null" class="status" :class="entry.tone">{{ entry.status }}</span>
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.layer {
  position: fixed;
  inset: 0;
  z-index: 20;
}

.backdrop {
  position: absolute;
  inset: 0;
  border: 0;
  background: transparent;
  cursor: default;
}

.menu {
  position: absolute;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  max-width: calc(100vw - 16px);
  padding: 6px;
  overflow-x: hidden;
  overflow-y: auto;
  border: 1px solid rgb(255 255 255 / 9%);
  border-radius: 12px;
  background: rgb(23 23 23);
  color: var(--fg);
  box-shadow: 0 12px 32px rgb(0 0 0 / 45%);
}

.menu:focus {
  outline: none;
}

.item {
  display: flex;
  flex: none;
  gap: 8px;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  min-height: 28px;
  padding: 5px 10px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 16px;
  cursor: default;
  user-select: none;
}

.item:focus {
  outline: none;
  background: rgb(255 255 255 / 14%);
}

.item[aria-disabled='true'] {
  opacity: 0.4;
  pointer-events: none;
}

.label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status {
  flex: none;
  margin-left: auto;
  padding-left: 12px;
  color: var(--fg-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
  white-space: nowrap;
}

.status.active {
  color: var(--fg);
}

.status.warning {
  color: rgb(234 179 8);
}

.separator {
  flex: none;
  height: 1px;
  margin: 6px -6px;
  border: 0;
  background: rgb(255 255 255 / 10%);
}
</style>
