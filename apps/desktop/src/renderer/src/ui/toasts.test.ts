import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createToasts, MAX_TOASTS } from './toasts';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createToasts', () => {
  it('shows a toast and dismisses it after the duration', () => {
    const toasts = createToasts(1000);
    toasts.show({ title: 'Now at 1a2b3c4 on main' });
    expect(toasts.items.value.map((toast) => [toast.title, toast.description, toast.action])).toEqual([
      ['Now at 1a2b3c4 on main', null, null],
    ]);
    vi.advanceTimersByTime(999);
    expect(toasts.items.value).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(toasts.items.value).toEqual([]);
  });

  it('keeps the remaining time while paused', () => {
    const toasts = createToasts(1000);
    toasts.show({ title: 'a' });
    vi.advanceTimersByTime(600);
    toasts.pause();
    vi.advanceTimersByTime(5000);
    expect(toasts.items.value).toHaveLength(1);
    toasts.resume();
    vi.advanceTimersByTime(399);
    expect(toasts.items.value).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(toasts.items.value).toEqual([]);
  });

  it('keeps only the newest toasts and dismisses one on demand', () => {
    const toasts = createToasts(1000);
    const ids = Array.from({ length: MAX_TOASTS + 1 }, (_, index) => toasts.show({ title: `t${index}` }));
    expect(toasts.items.value.map((toast) => toast.title)).toEqual(['t1', 't2', 't3']);
    toasts.dismiss(ids[2] ?? 0);
    expect(toasts.items.value.map((toast) => toast.title)).toEqual(['t1', 't3']);
  });
});
