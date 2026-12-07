import { type InjectionKey, inject, type ShallowRef, shallowRef } from 'vue';

export interface ToastAction {
  readonly label: string;
  run(): void;
}

export type ToastKind = 'message' | 'success' | 'warning' | 'error';

export interface ToastInput {
  readonly kind?: ToastKind;
  readonly title: string;
  readonly description?: string | null;
  readonly action?: ToastAction | null;
  readonly durationMs?: number;
}

export interface Toast {
  readonly id: number;
  readonly kind: ToastKind;
  readonly title: string;
  readonly description: string | null;
  readonly action: ToastAction | null;
}

export interface Toasts {
  readonly items: Readonly<ShallowRef<readonly Toast[]>>;
  show(input: ToastInput): number;
  dismiss(id: number): void;
  pause(): void;
  resume(): void;
  dispose(): void;
}

export const TOAST_DURATION_MS = 4000;
export const MAX_TOASTS = 3;

interface Timer {
  handle: ReturnType<typeof setTimeout> | null;
  remaining: number;
  startedAt: number;
}

export const createToasts = (durationMs = TOAST_DURATION_MS): Toasts => {
  const items = shallowRef<readonly Toast[]>([]);
  const timers = new Map<number, Timer>();
  let nextId = 0;
  let paused = false;

  const stop = (id: number): void => {
    const timer = timers.get(id);
    if (timer !== undefined && timer.handle !== null) {
      clearTimeout(timer.handle);
    }
    timers.delete(id);
  };

  const dismiss = (id: number): void => {
    stop(id);
    items.value = items.value.filter((toast) => toast.id !== id);
  };

  const start = (id: number, timer: Timer): void => {
    timer.startedAt = Date.now();
    timer.handle = setTimeout(() => dismiss(id), timer.remaining);
  };

  return {
    items,
    show: (input) => {
      nextId += 1;
      const id = nextId;
      const toast: Toast = {
        id,
        kind: input.kind ?? 'message',
        title: input.title,
        description: input.description ?? null,
        action: input.action ?? null,
      };
      const kept = items.value.slice(-(MAX_TOASTS - 1));
      for (const dropped of items.value.filter((entry) => !kept.includes(entry))) {
        stop(dropped.id);
      }
      items.value = [...kept, toast];
      const timer: Timer = { handle: null, remaining: input.durationMs ?? durationMs, startedAt: 0 };
      timers.set(id, timer);
      if (!paused) {
        start(id, timer);
      }
      return id;
    },
    dismiss,
    pause: () => {
      if (paused) {
        return;
      }
      paused = true;
      const now = Date.now();
      for (const timer of timers.values()) {
        if (timer.handle !== null) {
          clearTimeout(timer.handle);
          timer.handle = null;
          timer.remaining = Math.max(0, timer.remaining - (now - timer.startedAt));
        }
      }
    },
    resume: () => {
      if (!paused) {
        return;
      }
      paused = false;
      for (const [id, timer] of timers) {
        start(id, timer);
      }
    },
    dispose: () => {
      for (const id of [...timers.keys()]) {
        stop(id);
      }
      items.value = [];
    },
  };
};

export const ToastsKey: InjectionKey<Toasts> = Symbol('toasts');

export const useToasts = (): Toasts => {
  const toasts = inject(ToastsKey);
  if (toasts === undefined) {
    throw new Error('the toasts are not provided');
  }
  return toasts;
};
