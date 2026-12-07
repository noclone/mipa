import { describe, expect, it, vi } from 'vitest';
import { openOnCtrlClick } from './terminal-links';

describe('openOnCtrlClick', () => {
  it('opens the link on a Ctrl+click', () => {
    const open = vi.fn();
    openOnCtrlClick(open)({ ctrlKey: true }, 'http://127.0.0.1:8000');
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:8000');
  });

  it('ignores a plain click', () => {
    const open = vi.fn();
    openOnCtrlClick(open)({ ctrlKey: false }, 'http://127.0.0.1:8000');
    expect(open).not.toHaveBeenCalled();
  });
});
