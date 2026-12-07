<script setup lang="ts">
import { computed } from 'vue';
import { useCore } from '../../core/connection';
import { flattenSections, groupPath, projectSections } from '../../core/selectors';
import type { PickerItem } from '../../ui/picker';
import { useUi } from '../../ui/ui-state';
import FuzzyPicker from './FuzzyPicker.vue';

const core = useCore();
const ui = useUi();

const items = computed((): PickerItem[] => {
  const state = core.workspace.value;
  if (state === null) {
    return [];
  }
  return flattenSections(projectSections(state)).flatMap((section) => {
    const title = section.group === null ? section.title : groupPath(state, section.group);
    return section.projects.map((project) => ({
      id: project.id,
      label: project.name,
      detail: title === null ? project.rootPath : `${title} · ${project.rootPath}`,
      current: project.id === state.activeProjectId,
    }));
  });
});

const choose = (id: string): void => {
  ui.close();
  const state = core.workspace.value;
  const project = state?.projects.find((candidate) => candidate.id === id);
  if (project !== undefined && project.id !== state?.activeProjectId) {
    void core.request('project.activate', { projectId: project.id }).catch(() => undefined);
  }
};
</script>

<template>
  <FuzzyPicker
    label="Go to project"
    placeholder="Go to project"
    empty="No matching project"
    :items="items"
    @choose="choose"
    @dismiss="ui.close()"
  />
</template>
