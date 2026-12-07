import { type InjectionKey, inject, type Ref, readonly, ref } from 'vue';

export interface WindowFocus {
  readonly focused: Readonly<Ref<boolean>>;
  dispose(): void;
}

export const createWindowFocus = (): WindowFocus => {
  const focused = ref(document.hasFocus());
  const update = (): void => {
    focused.value = document.hasFocus();
  };
  window.addEventListener('focus', update);
  window.addEventListener('blur', update);
  return {
    focused: readonly(focused),
    dispose: () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    },
  };
};

export const WindowFocusKey: InjectionKey<WindowFocus> = Symbol('WindowFocus');

export const useWindowFocus = (): WindowFocus => {
  const focus = inject(WindowFocusKey);
  if (focus === undefined) {
    throw new Error('the window focus is not provided');
  }
  return focus;
};
