import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'electron-vite';

const entry = (relativePath: string): string => fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: entry('./src/main/index.ts'),
          core: entry('../../packages/core/src/main.ts'),
          mcp: entry('../../packages/mcp/src/main.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    plugins: [vue()],
    server: {
      port: 5313,
      strictPort: true,
    },
  },
});
