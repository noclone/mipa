import { type Ref, ref } from 'vue';
import { localValueStorage, type ValueStorage } from './local-value-storage';

export interface MarkdownPreview {
  readonly shown: Readonly<Ref<boolean>>;
  toggle(): void;
}

const PREVIEW = 'preview';
const SOURCE = 'source';

export const localMarkdownPreviewStorage = localValueStorage('mipa.explorerTab.markdown');

export const isMarkdownPath = (path: string): boolean => /\.(md|markdown)$/i.test(path);

export const createMarkdownPreview = (storage: ValueStorage, path: string): MarkdownPreview => {
  const shown = ref(isMarkdownPath(path) && storage.read() === PREVIEW);
  return {
    shown,
    toggle: () => {
      shown.value = !shown.value;
      storage.write(shown.value ? PREVIEW : SOURCE);
    },
  };
};
