import pluginVue from 'eslint-plugin-vue';
import tseslint from 'typescript-eslint';

const vueLayoutRulesOff = Object.fromEntries(
  Object.entries(pluginVue.rules)
    .filter(([, rule]) => rule.meta?.type === 'layout')
    .map(([name]) => [`vue/${name}`, 'off']),
);

export default [
  { ignores: ['**/node_modules/**', '**/out/**', '**/dist/**', 'spikes/**'] },
  ...pluginVue.configs['flat/recommended'].map((config) => ({ ...config, files: ['**/*.vue'] })),
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: { parser: tseslint.parser },
    },
    rules: vueLayoutRulesOff,
  },
  {
    files: ['apps/desktop/src/renderer/src/components/conversation/MarkdownText.vue'],
    rules: { 'vue/no-v-html': 'off' },
  },
];
