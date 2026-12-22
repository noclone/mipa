import { computed, type Ref, ref } from 'vue';
import { localValueStorage, type ValueStorage } from './local-value-storage';

export interface TreeVisibility {
  readonly shown: Readonly<Ref<boolean>>;
  toggle(): void;
  fileOpened(): void;
}

const HIDDEN = 'hidden';
const SHOWN = 'shown';

export const localTreeVisibilityStorage = localValueStorage('mipa.explorerTab.tree');

export const createTreeVisibility = (storage: ValueStorage, hasFile: boolean): TreeVisibility => {
  const hidden = ref(storage.read() === HIDDEN);
  const choosingFile = ref(!hasFile);
  const shown = computed(() => !hidden.value || choosingFile.value);
  return {
    shown,
    toggle: () => {
      hidden.value = shown.value;
      choosingFile.value = false;
      storage.write(hidden.value ? HIDDEN : SHOWN);
    },
    fileOpened: () => {
      choosingFile.value = false;
    },
  };
};
