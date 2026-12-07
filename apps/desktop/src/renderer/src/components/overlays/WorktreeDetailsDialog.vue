<script setup lang="ts">
import type { ProjectId } from '@mipa/protocol';
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import { useCore } from '../../core/connection';
import { useUi } from '../../ui/ui-state';
import DialogShell from './DialogShell.vue';

const props = defineProps<{ projectId: ProjectId }>();
const core = useCore();
const ui = useUi();
const nameInput = useTemplateRef<HTMLInputElement>('nameInput');

const project = computed(() => core.workspace.value?.projects.find((candidate) => candidate.id === props.projectId) ?? null);
const name = ref(project.value?.name ?? '');
const note = ref(project.value?.worktree?.note ?? '');
const error = ref<string | null>(null);
const saving = ref(false);

onMounted(() => nameInput.value?.focus());

const save = async (): Promise<void> => {
  const current = project.value;
  if (current === null || saving.value) {
    return;
  }
  saving.value = true;
  error.value = null;
  try {
    const trimmed = name.value.trim();
    if (trimmed !== '' && trimmed !== current.name) {
      await core.requestQuietly('project.rename', { projectId: current.id, name: trimmed });
    }
    if (note.value.trim() !== (current.worktree?.note ?? '')) {
      await core.requestQuietly('worktree.setNote', { projectId: current.id, note: note.value.trim() });
    }
    ui.close();
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <DialogShell title-id="worktree-details-title" title="Edit Details" @close="ui.close()">
    <label class="form-field">
      <span class="field-label">Display Name</span>
      <input
        ref="nameInput"
        v-model="name"
        class="input"
        placeholder="Custom display name..."
        spellcheck="false"
        @keydown.enter.prevent="save"
      />
      <span class="hint">Shown in the sidebar. The folder name stays the same.</span>
    </label>
    <label class="form-field">
      <span class="field-label">Notes</span>
      <textarea v-model="note" class="textarea" placeholder="Notes about this worktree..." />
    </label>
    <p v-if="error !== null" class="error" role="alert">{{ error }}</p>
    <template #footer>
      <button type="button" class="outline" @click="ui.close()">Cancel</button>
      <button type="button" class="primary" :disabled="saving" @click="save">Save</button>
    </template>
  </DialogShell>
</template>
