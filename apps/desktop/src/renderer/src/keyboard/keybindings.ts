import { type ComputedRef, computed, type InjectionKey, inject, type Ref, readonly, ref, shallowRef } from 'vue';
import type { KeybindingsBridge } from '../../../shared/bridge';
import { type BindingSpec, buildKeymap, type Keymap, type Overrides } from './keymap';

export interface Keybindings {
  readonly overrides: Readonly<Ref<Overrides>>;
  readonly keymap: ComputedRef<Keymap>;
  readonly loadProblem: Readonly<Ref<string | null>>;
  readonly saveError: Readonly<Ref<string | null>>;
  update(overrides: Overrides): void;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const createKeybindings = (bridge: KeybindingsBridge, specs: readonly BindingSpec[]): Keybindings => {
  const overrides = shallowRef<Overrides>({});
  const loadProblem = ref<string | null>(null);
  const saveError = ref<string | null>(null);
  let saving: Promise<void> = Promise.resolve();

  void bridge.load().then(
    (loaded) => {
      overrides.value = loaded.overrides;
      loadProblem.value = loaded.problem;
    },
    (error: unknown) => {
      loadProblem.value = `cannot read the keyboard shortcuts: ${messageOf(error)}`;
    },
  );

  return {
    overrides,
    keymap: computed(() => buildKeymap(specs, overrides.value)),
    loadProblem: readonly(loadProblem),
    saveError: readonly(saveError),
    update: (next) => {
      overrides.value = next;
      saving = saving.then(() =>
        bridge.save(next).then(
          () => {
            saveError.value = null;
          },
          (error: unknown) => {
            saveError.value = `cannot save the keyboard shortcuts: ${messageOf(error)}`;
          },
        ),
      );
    },
  };
};

export const KeybindingsKey: InjectionKey<Keybindings> = Symbol('Keybindings');

export const useKeybindings = (): Keybindings => {
  const keybindings = inject(KeybindingsKey);
  if (keybindings === undefined) {
    throw new Error('the keybindings are not provided');
  }
  return keybindings;
};
