<script setup lang="ts">
import { nextTick, onMounted, ref, useTemplateRef } from 'vue';
import { type Menu, type MenuItem, useUi } from '../../ui/ui-state';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ menu: Menu }>();
const ui = useUi();
const panel = useTemplateRef<HTMLDivElement>('panel');
const position = ref({ left: props.menu.x, top: props.menu.y });
const hasChecks = props.menu.entries.some((entry) => typeof entry === 'object' && 'run' in entry && entry.checked !== undefined);

const MARGIN = 4;

const items = (): HTMLButtonElement[] =>
  [...(panel.value?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]') ?? [])].filter(
    (button) => !button.disabled,
  );

onMounted(async () => {
  await nextTick();
  const element = panel.value;
  if (element === null) {
    return;
  }
  const rect = element.getBoundingClientRect();
  position.value = {
    left: Math.max(MARGIN, Math.min(props.menu.x, window.innerWidth - rect.width - MARGIN)),
    top: Math.max(
      MARGIN,
      Math.min(props.menu.above === true ? props.menu.y - rect.height : props.menu.y, window.innerHeight - rect.height - MARGIN),
    ),
  };
  (items()[0] ?? element).focus();
});

const moveFocus = (delta: number): void => {
  const buttons = items();
  if (buttons.length === 0) {
    return;
  }
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = current === -1 ? (delta > 0 ? 0 : buttons.length - 1) : (current + delta + buttons.length) % buttons.length;
  buttons[next]?.focus();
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

const choose = (item: MenuItem): void => {
  ui.close();
  item.run();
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
      :style="{ left: `${position.left}px`, top: `${position.top}px` }"
      @keydown="onKeydown"
      @contextmenu.prevent
    >
      <template v-for="(entry, index) in menu.entries" :key="index">
        <hr v-if="entry === 'separator'" class="divider" />
        <div v-else-if="'heading' in entry" class="heading">{{ entry.heading }}</div>
        <p v-else-if="'note' in entry" class="note">{{ entry.note }}</p>
        <button
          v-else
          type="button"
          :role="entry.checked === undefined ? 'menuitem' : 'menuitemradio'"
          :aria-checked="entry.checked"
          class="item"
          :class="{ destructive: entry.destructive }"
          :disabled="!entry.enabled"
          @click="choose(entry)"
          @mousemove="($event.currentTarget as HTMLButtonElement).focus()"
        >
          <span v-if="hasChecks" class="mark">
            <AppIcon v-if="entry.checked === true" name="check" :size="13" />
          </span>
          <AppIcon v-if="entry.icon !== undefined" :name="entry.icon" :size="14" class="icon" />
          <span class="label">{{ entry.label }}</span>
          <kbd v-if="entry.hint !== null" class="hint">{{ entry.hint }}</kbd>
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
  min-width: 250px;
  max-width: 360px;
  padding: 5px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--bg-card);
  box-shadow: var(--shadow-menu);
}

.menu:focus {
  outline: none;
}

.item {
  display: flex;
  flex: none;
  gap: 16px;
  align-items: center;
  justify-content: space-between;
  height: 28px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.item:focus {
  outline: none;
  background: var(--bg-selected);
}

.item.destructive {
  color: var(--danger-fg);
}

.item:disabled {
  color: var(--fg-dim);
  cursor: default;
}

.heading {
  flex: none;
  padding: 6px 9px 2px;
  color: var(--fg-faint);
  font-size: 11px;
}

.note {
  flex: none;
  margin: 0;
  padding: 4px 9px;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.icon {
  flex: none;
  margin-right: -8px;
}

.mark {
  display: inline-flex;
  flex: none;
  width: 13px;
  margin-right: -8px;
}

.label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.divider {
  flex: none;
  margin: 4px 6px;
  border: 0;
  border-top: 1px solid rgb(255 255 255 / 8%);
}
</style>
