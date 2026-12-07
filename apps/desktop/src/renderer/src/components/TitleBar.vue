<template>
  <header class="title-bar">
    <slot />
    <div class="drag-space" />
    <slot name="actions" />
  </header>
</template>

<style scoped>
.title-bar {
  display: flex;
  flex: none;
  align-items: stretch;
  height: 32px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--border);
  background: var(--bg-card);
  -webkit-app-region: drag;
}

.drag-space {
  flex: 1;
  min-width: 24px;
}
</style>
