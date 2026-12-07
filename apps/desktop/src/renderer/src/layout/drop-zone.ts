import type { PaneDropSide } from '@mipa/protocol';

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const EDGE_FRACTION = 0.25;

export const dropSide = (box: Box, x: number, y: number): PaneDropSide => {
  const distances: readonly (readonly [PaneDropSide, number])[] = [
    ['left', (x - box.left) / box.width],
    ['right', (box.left + box.width - x) / box.width],
    ['up', (y - box.top) / box.height],
    ['down', (box.top + box.height - y) / box.height],
  ];
  let nearest: readonly [PaneDropSide, number] = ['center', EDGE_FRACTION];
  for (const candidate of distances) {
    if (candidate[1] < nearest[1]) {
      nearest = candidate;
    }
  }
  return nearest[0];
};

export const dropZone = (box: Box, side: PaneDropSide): Box => {
  switch (side) {
    case 'left':
      return { ...box, width: box.width / 2 };
    case 'right':
      return { ...box, left: box.left + box.width / 2, width: box.width / 2 };
    case 'up':
      return { ...box, height: box.height / 2 };
    case 'down':
      return { ...box, top: box.top + box.height / 2, height: box.height / 2 };
    case 'center':
      return box;
  }
};
