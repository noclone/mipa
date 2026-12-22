import type { FocusDirection, PaneDropSide } from '@mipa/protocol';

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const EDGE_FRACTION = 0.25;

const nearestEdge = (box: Box, x: number, y: number): { side: FocusDirection; distance: number } => {
  const right = (box.left + box.width - x) / box.width;
  const others: readonly { side: FocusDirection; distance: number }[] = [
    { side: 'left', distance: (x - box.left) / box.width },
    { side: 'up', distance: (y - box.top) / box.height },
    { side: 'down', distance: (box.top + box.height - y) / box.height },
  ];
  return others.reduce((nearest, edge) => (edge.distance < nearest.distance ? edge : nearest), {
    side: 'right',
    distance: right,
  });
};

export const edgeSide = (box: Box, x: number, y: number): FocusDirection => nearestEdge(box, x, y).side;

export const dropSide = (box: Box, x: number, y: number): PaneDropSide => {
  const { side, distance } = nearestEdge(box, x, y);
  return distance < EDGE_FRACTION ? side : 'center';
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
