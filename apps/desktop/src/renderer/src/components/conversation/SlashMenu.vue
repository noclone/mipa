<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';
import type { SlashCommand } from '../../conversation/slash-commands';

const props = defineProps<{
  commands: readonly SlashCommand[];
  skills: readonly SlashCommand[];
  active: number;
  position: { readonly left: number; readonly bottom: number; readonly width: number; readonly maxHeight: number };
  anchor: HTMLElement | null;
}>();
const emit = defineEmits<{ pick: [command: SlashCommand]; dismiss: [] }>();

const list = useTemplateRef<HTMLDivElement>('list');

const sections = computed(() => [
  { title: 'Commands', items: props.commands, offset: 0 },
  { title: 'Skills', items: props.skills, offset: props.commands.length },
]);

watch(
  () => props.active,
  async (index) => {
    await nextTick();
    list.value?.querySelectorAll<HTMLElement>('.item')[index]?.scrollIntoView({ block: 'nearest' });
  },
);

const dismissOutside = (event: PointerEvent): void => {
  const target = event.target;
  if (!(target instanceof Node) || list.value?.contains(target) || props.anchor?.contains(target)) {
    return;
  }
  emit('dismiss');
};

onMounted(() => document.addEventListener('pointerdown', dismissOutside, true));
onBeforeUnmount(() => document.removeEventListener('pointerdown', dismissOutside, true));

const choose = (event: PointerEvent, command: SlashCommand): void => {
  if (event.button !== 0) {
    return;
  }
  event.preventDefault();
  emit('pick', command);
};
</script>

<template>
  <Teleport to="body">
    <div
      ref="list"
      class="slash-menu"
      role="listbox"
      aria-label="Commands"
      :style="{
        left: `${position.left}px`,
        bottom: `${position.bottom}px`,
        width: `${position.width}px`,
        maxHeight: `${position.maxHeight}px`,
      }"
    >
      <p v-if="commands.length === 0 && skills.length === 0" class="empty">No matching commands or skills</p>
      <template v-for="section in sections" :key="section.title">
        <div v-if="section.items.length > 0" class="heading">{{ section.title }}</div>
        <div
          v-for="(command, index) in section.items"
          :key="command.name"
          class="item"
          :class="{ active: section.offset + index === active }"
          role="option"
          tabindex="-1"
          :aria-selected="section.offset + index === active"
          @pointerdown="choose($event, command)"
        >
          <span class="lines">
            <span class="first">
              <span class="name">/{{ command.name }}</span>
              <span v-if="command.argumentHint !== ''" class="hint">{{ command.argumentHint }}</span>
            </span>
            <span v-if="command.description !== ''" class="description">{{ command.description }}</span>
          </span>
        </div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.slash-menu {
  position: fixed;
  z-index: 50;
  box-sizing: border-box;
  padding: 4px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-card);
  box-shadow: 0 10px 24px rgb(0 0 0 / 18%);
  color: var(--fg);
  scrollbar-color: rgb(172 172 172 / 28%) transparent;
  scrollbar-width: thin;
}

.heading {
  padding: 6px 8px 4px;
  color: var(--fg-muted);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.empty {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 0;
  padding: 6px 8px;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
}

.item {
  --item-muted: var(--fg-muted);

  display: flex;
  gap: 8px;
  align-items: flex-start;
  box-sizing: border-box;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  font-size: 14px;
  text-align: left;
  cursor: default;
}

.item:hover,
.item.active {
  --item-muted: var(--fg);

  background: rgb(64 64 64);
}

.item.active {
  border-color: var(--border);
}

.lines {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.first {
  display: flex;
  gap: 6px;
  align-items: baseline;
  min-width: 0;
}

.name,
.hint,
.description {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.name {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
}

.hint {
  color: var(--item-muted);
  font-family: var(--font-mono);
  font-size: 11px;
}

.description {
  color: var(--item-muted);
  font-size: 12px;
  line-height: 16px;
}
</style>
