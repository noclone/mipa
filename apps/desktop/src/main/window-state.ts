import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeAtomically } from '@mipa/core/atomic-file';
import { z } from 'zod';

export const WINDOW_STATE_FORMAT = 'mipa-window-state';
export const WINDOW_STATE_FORMAT_VERSION = 1;

const MIN_VISIBLE_WIDTH = 160;
const MIN_VISIBLE_HEIGHT = 40;

export interface Rectangle {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface WindowState {
  readonly bounds: Rectangle;
  readonly maximized: boolean;
}

export interface WindowPlacement {
  readonly bounds: Rectangle | Size;
  readonly maximized: boolean;
}

const Bounds = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const WindowStateFile = z.object({
  format: z.literal(WINDOW_STATE_FORMAT),
  version: z.literal(WINDOW_STATE_FORMAT_VERSION),
  bounds: Bounds,
  maximized: z.boolean(),
});

const VersionProbe = z.object({ format: z.literal(WINDOW_STATE_FORMAT), version: z.number().int() });

export const windowStatePath = (stateDir: string): string => path.join(stateDir, 'window-state.json');

const overlap = (a: Rectangle, b: Rectangle): Size => ({
  width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
  height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
});

const isVisibleOn = (bounds: Rectangle, workArea: Rectangle): boolean => {
  const visible = overlap(bounds, workArea);
  return (
    visible.width >= Math.min(MIN_VISIBLE_WIDTH, bounds.width) &&
    visible.height >= Math.min(MIN_VISIBLE_HEIGHT, bounds.height)
  );
};

const fit = (size: Size, workArea: Rectangle): Size => ({
  width: Math.min(size.width, workArea.width),
  height: Math.min(size.height, workArea.height),
});

const centerOn = (size: Size, workArea: Rectangle): Rectangle => {
  const fitted = fit(size, workArea);
  return {
    x: workArea.x + Math.round((workArea.width - fitted.width) / 2),
    y: workArea.y + Math.round((workArea.height - fitted.height) / 2),
    ...fitted,
  };
};

export const placeWindow = (
  saved: WindowState | null,
  workAreas: readonly Rectangle[],
  primaryWorkArea: Rectangle,
  defaultSize: Size,
): WindowPlacement => {
  if (saved === null) {
    return { bounds: defaultSize, maximized: false };
  }
  const home = workAreas.find((workArea) => isVisibleOn(saved.bounds, workArea));
  if (home === undefined) {
    return { bounds: centerOn(saved.bounds, primaryWorkArea), maximized: saved.maximized };
  }
  return { bounds: { x: saved.bounds.x, y: saved.bounds.y, ...fit(saved.bounds, home) }, maximized: saved.maximized };
};

export class WindowStateStore {
  readonly #filePath: string;
  #writable = true;
  #writing: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.#filePath = filePath;
  }

  async load(): Promise<WindowState | null> {
    let content: string;
    try {
      content = await readFile(this.#filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch {
      return null;
    }
    const probe = VersionProbe.safeParse(data);
    if (probe.success && probe.data.version > WINDOW_STATE_FORMAT_VERSION) {
      this.#writable = false;
      return null;
    }
    const parsed = WindowStateFile.safeParse(data);
    return parsed.success ? { bounds: parsed.data.bounds, maximized: parsed.data.maximized } : null;
  }

  save(state: WindowState): Promise<void> {
    if (!this.#writable) {
      return this.#writing;
    }
    const file = {
      format: WINDOW_STATE_FORMAT,
      version: WINDOW_STATE_FORMAT_VERSION,
      bounds: Bounds.parse(state.bounds),
      maximized: state.maximized,
    };
    const content = `${JSON.stringify(file, null, 2)}\n`;
    this.#writing = this.#writing.catch(() => undefined).then(() => writeAtomically(this.#filePath, content));
    return this.#writing;
  }
}
