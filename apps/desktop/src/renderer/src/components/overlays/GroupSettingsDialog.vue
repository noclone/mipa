<script setup lang="ts">
import { DEFAULT_SETTINGS, type GroupId, type PermissionMode, parentGroup } from '@mipa/protocol';
import { computed, onMounted, ref, useTemplateRef } from 'vue';
import { useCore } from '../../core/connection';
import { formatEnv, parseEnv } from '../../groups/env-text';
import { formatRules, knownModels, parseRules } from '../../groups/tool-rules';
import { PERMISSION_MODES } from '../../keyboard/conversation-commands';
import { useUi } from '../../ui/ui-state';
import DialogShell from './DialogShell.vue';

const props = defineProps<{ groupId: GroupId }>();
const core = useCore();
const ui = useUi();
const promptInput = useTemplateRef<HTMLTextAreaElement>('promptInput');

const group = computed(() => core.workspace.value?.groups.find((candidate) => candidate.id === props.groupId) ?? null);
const parent = computed(() => {
  const state = core.workspace.value;
  return state === null || group.value === null ? null : parentGroup(state, group.value);
});
const globalMode = computed(() => core.workspace.value?.settings.defaultPermissionMode ?? DEFAULT_SETTINGS.defaultPermissionMode);
const inheritedMode = computed(() => parent.value?.agent.permissionMode ?? null);
const GLOBAL = 'global';

const systemPrompt = ref(group.value?.agent.systemPrompt ?? '');
const envText = ref(formatEnv(group.value?.agent.env ?? {}));
const permissionMode = ref<PermissionMode | typeof GLOBAL>(group.value?.agent.permissionMode ?? GLOBAL);
const model = ref(group.value?.agent.model ?? '');
const allowedText = ref(formatRules(group.value?.agent.allowedTools ?? []));
const deniedText = ref(formatRules(group.value?.agent.deniedTools ?? []));
const models = computed(() => knownModels(core.conversationStatuses.value.values()));
const error = ref<string | null>(null);
const saving = ref(false);

const parsed = computed(() => parseEnv(envText.value));
const modeLabel = (mode: PermissionMode): string =>
  PERMISSION_MODES.find((choice) => choice.mode === mode)?.label ?? mode;
const inheritLabel = computed(() =>
  parent.value !== null && inheritedMode.value !== null
    ? `Same as ${parent.value.name} (${modeLabel(inheritedMode.value)})`
    : `Same as Settings (${modeLabel(globalMode.value)})`,
);
const modelPlaceholder = computed(() => {
  const inherited = parent.value?.agent.model ?? null;
  return parent.value === null || inherited === null ? 'Claude Code default' : `${inherited} (from ${parent.value.name})`;
});
const description = computed(() =>
  parent.value === null
    ? "Applied to the agents of this group's projects and their worktrees, from their next session."
    : `Added to the settings of ${parent.value.name} for the agents of this subgroup's projects and their worktrees, from their next session. Its instructions come after ${parent.value.name}'s; on the same variable, model or permission mode, this subgroup wins.`,
);

onMounted(() => promptInput.value?.focus());

const save = async (): Promise<void> => {
  const env = parsed.value;
  if (group.value === null || saving.value || env.kind === 'error') {
    return;
  }
  saving.value = true;
  error.value = null;
  try {
    await core.requestQuietly('group.setAgent', {
      groupId: group.value.id,
      agent: {
        systemPrompt: systemPrompt.value.trim(),
        env: env.env,
        permissionMode: permissionMode.value === GLOBAL ? null : permissionMode.value,
        model: model.value.trim() === '' ? null : model.value.trim(),
        allowedTools: parseRules(allowedText.value),
        deniedTools: parseRules(deniedText.value),
      },
    });
    ui.close();
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught);
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <DialogShell
    title-id="group-settings-title"
    :title="`${group?.name ?? 'Group'} settings`"
    wide
    :description="description"
    @close="ui.close()"
  >
    <label class="form-field">
      <span class="field-label">Instructions for the agents</span>
      <span class="hint">Given to Claude as its system prompt in every conversation of this group.</span>
      <textarea
        ref="promptInput"
        v-model="systemPrompt"
        class="textarea tall"
        placeholder="e.g. This is a personal project: you may commit and push yourself."
      />
    </label>
    <label class="form-field">
      <span class="field-label">Environment variables</span>
      <span class="hint">One NAME=value per line, set for the agents and the commands they run.</span>
      <textarea
        v-model="envText"
        class="textarea mono"
        spellcheck="false"
        placeholder="MY_VARIABLE=value"
      />
      <span v-if="parsed.kind === 'error'" class="error" role="alert">{{ parsed.message }}</span>
    </label>
    <label class="form-field">
      <span class="field-label">Permission mode of new conversations</span>
      <select v-model="permissionMode" class="select">
        <option :value="GLOBAL">{{ inheritLabel }}</option>
        <option v-for="choice in PERMISSION_MODES" :key="choice.mode" :value="choice.mode">
          {{ choice.label }} — {{ choice.detail }}
        </option>
      </select>
    </label>
    <label class="form-field">
      <span class="field-label">Model of new conversations</span>
      <input
        v-model="model"
        class="input"
        list="group-models"
        :placeholder="modelPlaceholder"
        spellcheck="false"
        autocomplete="off"
      />
      <datalist id="group-models">
        <option v-for="choice in models" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
      </datalist>
      <span class="hint">A model name or alias, such as opus, sonnet or haiku.</span>
    </label>
    <label class="form-field">
      <span class="field-label">Tools allowed without asking</span>
      <span class="hint">One permission rule per line, such as Bash(npm test:*) or WebFetch.</span>
      <textarea v-model="allowedText" class="textarea mono" spellcheck="false" placeholder="Bash(npm test:*)" />
    </label>
    <label class="form-field">
      <span class="field-label">Denied tools</span>
      <span class="hint">One rule per line; the agents cannot use these at all.</span>
      <textarea v-model="deniedText" class="textarea mono" spellcheck="false" placeholder="WebFetch" />
    </label>
    <p v-if="error !== null" class="error" role="alert">{{ error }}</p>
    <template #footer>
      <button type="button" class="outline" @click="ui.close()">Cancel</button>
      <button type="button" class="primary" :disabled="saving || parsed.kind === 'error'" @click="save">Save</button>
    </template>
  </DialogShell>
</template>

<style scoped>
.form-field .textarea.tall {
  min-height: 240px;
}

.mono {
  font-family: var(--font-mono);
  font-size: 12px;
}
</style>
