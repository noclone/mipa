<script setup lang="ts">
import { type Choice, useUi } from '../../ui/ui-state';
import FuzzyPicker from './FuzzyPicker.vue';

const props = defineProps<{ choice: Choice }>();
const ui = useUi();

const choose = (id: string): void => {
  ui.close();
  void props.choice.choose(id);
};
</script>

<template>
  <FuzzyPicker
    :label="choice.label"
    :placeholder="choice.placeholder"
    empty="Nothing matches"
    :items="choice.items"
    @choose="choose"
    @dismiss="ui.close()"
  />
</template>
