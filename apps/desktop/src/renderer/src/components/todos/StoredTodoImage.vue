<script setup lang="ts">
import type { ProjectId, TodoId, TodoImage } from '@mipa/protocol';
import { onMounted, ref } from 'vue';
import { useCore } from '../../core/connection';
import { sharedTodoImageCache } from '../../todos/todo-images';
import TodoImageThumb from './TodoImageThumb.vue';

const props = defineProps<{ projectId: ProjectId; todoId: TodoId; image: TodoImage; label: string }>();
const emit = defineEmits<{ remove: [] }>();
const core = useCore();
const source = ref<string | null>(null);
const failed = ref(false);

onMounted(() => {
  sharedTodoImageCache(core, (params) => core.requestQuietly('todoImage.read', params))
    .source({ projectId: props.projectId, todoId: props.todoId, imageId: props.image.id })
    .then(
      (loaded) => {
        source.value = loaded;
      },
      () => {
        failed.value = true;
      },
    );
});
</script>

<template>
  <TodoImageThumb :source="source" :label="label" :failed="failed" @remove="emit('remove')" />
</template>
