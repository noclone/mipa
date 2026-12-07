import { type InjectionKey, inject } from 'vue';

export interface DragHandlers {
  move(event: PointerEvent): void;
  drop(event: PointerEvent): void;
  cancel(): void;
}

export interface PointerDrags {
  start(event: PointerEvent, handlers: DragHandlers): void;
  dispose(): void;
}

const THRESHOLD_PX = 4;
const DRAGGING_CLASS = 'dragging-item';

const swallowNextClick = (): void => {
  const swallow = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
};

export const createPointerDrags = (): PointerDrags => {
  let abort: (() => void) | null = null;

  const onKeydown = (event: KeyboardEvent): void => {
    if (abort !== null && event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      abort();
    }
  };
  window.addEventListener('keydown', onKeydown, true);

  const start = (event: PointerEvent, handlers: DragHandlers): void => {
    const handle = event.currentTarget;
    if (event.button !== 0 || !(handle instanceof Element) || abort !== null) {
      return;
    }
    event.preventDefault();
    const origin = { x: event.clientX, y: event.clientY };
    const pointerId = event.pointerId;
    let dragging = false;

    const cleanUp = (): void => {
      abort = null;
      handle.removeEventListener('pointermove', move as EventListener);
      handle.removeEventListener('pointerup', release as EventListener);
      handle.removeEventListener('pointercancel', cancel);
      handle.removeEventListener('lostpointercapture', cancel);
      if (handle.hasPointerCapture(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
      document.documentElement.classList.remove(DRAGGING_CLASS);
    };
    const cancel = (): void => {
      cleanUp();
      if (dragging) {
        handlers.cancel();
      }
    };
    const move = (moved: PointerEvent): void => {
      if (!dragging) {
        if (Math.hypot(moved.clientX - origin.x, moved.clientY - origin.y) < THRESHOLD_PX) {
          return;
        }
        dragging = true;
        document.documentElement.classList.add(DRAGGING_CLASS);
      }
      handlers.move(moved);
    };
    const release = (released: PointerEvent): void => {
      cleanUp();
      if (dragging) {
        swallowNextClick();
        handlers.drop(released);
      }
    };

    handle.setPointerCapture(pointerId);
    handle.addEventListener('pointermove', move as EventListener);
    handle.addEventListener('pointerup', release as EventListener);
    handle.addEventListener('pointercancel', cancel);
    handle.addEventListener('lostpointercapture', cancel);
    abort = cancel;
  };

  return {
    start,
    dispose: () => {
      abort?.();
      window.removeEventListener('keydown', onKeydown, true);
    },
  };
};

export const PointerDragsKey: InjectionKey<PointerDrags> = Symbol('PointerDrags');

export const usePointerDrags = (): PointerDrags => {
  const drags = inject(PointerDragsKey);
  if (drags === undefined) {
    throw new Error('the pointer drags are not provided');
  }
  return drags;
};
