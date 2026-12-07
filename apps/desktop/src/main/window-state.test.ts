import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { placeWindow, WindowStateStore, windowStatePath } from './window-state';

const laptop = { x: 0, y: 0, width: 1920, height: 1050 };
const external = { x: 1920, y: 0, width: 2560, height: 1410 };
const defaultSize = { width: 1280, height: 800 };

describe('window placement', () => {
  it('uses the default size without a saved state', () => {
    expect(placeWindow(null, [laptop], laptop, defaultSize)).toEqual({ bounds: defaultSize, maximized: false });
  });

  it('restores the saved bounds and maximized state on a connected display', () => {
    const bounds = { x: 2100, y: 100, width: 1600, height: 1000 };
    expect(placeWindow({ bounds, maximized: true }, [laptop, external], laptop, defaultSize)).toEqual({
      bounds,
      maximized: true,
    });
  });

  it('keeps a window partly off its display as long as enough of it is visible', () => {
    const bounds = { x: 1700, y: 900, width: 1280, height: 800 };
    expect(placeWindow({ bounds, maximized: false }, [laptop], laptop, defaultSize).bounds).toEqual(bounds);
  });

  it('centers the window on the primary display when its display is gone', () => {
    const bounds = { x: 2100, y: 100, width: 1600, height: 1000 };
    expect(placeWindow({ bounds, maximized: true }, [laptop], laptop, defaultSize)).toEqual({
      bounds: { x: 160, y: 25, width: 1600, height: 1000 },
      maximized: true,
    });
  });

  it('moves a window whose visible part is too small to grab', () => {
    const bounds = { x: 1850, y: 1020, width: 1280, height: 800 };
    expect(placeWindow({ bounds, maximized: false }, [laptop], laptop, defaultSize).bounds).toEqual({
      x: 320,
      y: 125,
      width: 1280,
      height: 800,
    });
  });

  it('shrinks a window larger than the display it lands on', () => {
    const bounds = { x: 2000, y: 0, width: 2500, height: 1400 };
    expect(placeWindow({ bounds, maximized: false }, [laptop], laptop, defaultSize).bounds).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1050,
    });
    expect(
      placeWindow({ bounds: { ...bounds, x: 0 }, maximized: false }, [laptop], laptop, defaultSize).bounds,
    ).toEqual({ x: 0, y: 0, width: 1920, height: 1050 });
  });
});

describe('window state store', () => {
  let directory: string;
  let filePath: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'mipa-window-state-'));
    filePath = windowStatePath(path.join(directory, 'mipa-dev'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('lives in the profile state directory', () => {
    expect(windowStatePath('/state/mipa-dev')).toBe('/state/mipa-dev/window-state.json');
  });

  it('has no state when the file is missing', async () => {
    expect(await new WindowStateStore(filePath).load()).toBeNull();
  });

  it('saves the state and reads it back', async () => {
    const state = { bounds: { x: -10, y: 20, width: 1400, height: 900 }, maximized: true };
    await new WindowStateStore(filePath).save(state);
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
      format: 'mipa-window-state',
      version: 1,
      ...state,
    });
    expect(await new WindowStateStore(filePath).load()).toEqual(state);
  });

  it('keeps the last of several saves', async () => {
    const store = new WindowStateStore(filePath);
    const first = store.save({ bounds: { x: 0, y: 0, width: 800, height: 600 }, maximized: false });
    const last = store.save({ bounds: { x: 5, y: 5, width: 900, height: 700 }, maximized: true });
    await Promise.all([first, last]);
    expect(await store.load()).toEqual({ bounds: { x: 5, y: 5, width: 900, height: 700 }, maximized: true });
  });

  it('ignores an invalid file', async () => {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, '{"format":"mipa-window-state","version":1,"bounds":{"x":0}}');
    expect(await new WindowStateStore(filePath).load()).toBeNull();
    await writeFile(filePath, 'not json');
    expect(await new WindowStateStore(filePath).load()).toBeNull();
  });

  it('ignores a file from a newer mipa and leaves it untouched', async () => {
    await mkdir(path.dirname(filePath), { recursive: true });
    const newer = '{"format":"mipa-window-state","version":2}';
    await writeFile(filePath, newer);
    const store = new WindowStateStore(filePath);
    expect(await store.load()).toBeNull();
    await store.save({ bounds: { x: 0, y: 0, width: 800, height: 600 }, maximized: false });
    expect(await readFile(filePath, 'utf8')).toBe(newer);
  });
});
