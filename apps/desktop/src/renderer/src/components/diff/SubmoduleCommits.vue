<script setup lang="ts">
import type { SubmoduleMove } from '@mipa/protocol';
import { computed } from 'vue';
import { submoduleSummary } from '../../diff/submodule-move';

const props = defineProps<{ move: SubmoduleMove }>();

const summary = computed(() => submoduleSummary(props.move));
</script>

<template>
  <div class="submodule">
    <div class="title">{{ summary.title }}</div>
    <ul v-if="summary.lines.length > 0" class="commits">
      <li v-for="line in summary.lines" :key="`${line.sign}${line.hash}`" class="commit" :class="line.sign === '+' ? 'added' : 'removed'">
        <span class="sign">{{ line.sign }}</span>
        <span class="hash">{{ line.hash }}</span>
        <span class="subject" :title="line.subject">{{ line.subject }}</span>
      </li>
    </ul>
    <p v-if="summary.note !== null" class="note">{{ summary.note }}</p>
  </div>
</template>

<style scoped>
.submodule {
  flex: none;
  max-height: 40%;
  overflow-y: auto;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
  font-size: 12px;
}

.title {
  color: var(--fg);
  font-weight: 600;
  line-height: 20px;
}

.commits {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
}

.commit {
  display: flex;
  gap: 8px;
  min-width: 0;
  line-height: 20px;
}

.sign,
.hash {
  flex: none;
  font-family: var(--font-mono);
}

.added .sign {
  color: var(--git-added);
}

.removed .sign {
  color: var(--git-deleted);
}

.hash {
  color: var(--fg-muted);
}

.subject {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-soft);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.note {
  margin: 6px 0 0;
  color: var(--fg-muted);
}
</style>
