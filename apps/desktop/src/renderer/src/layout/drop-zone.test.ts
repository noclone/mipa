import { describe, expect, it } from 'vitest';
import { dropSide, dropZone, edgeSide } from './drop-zone';

const box = { left: 100, top: 50, width: 400, height: 200 };

describe('dropSide', () => {
  it('picks the center away from the edges', () => {
    expect(dropSide(box, 300, 150)).toBe('center');
    expect(dropSide(box, 210, 110)).toBe('center');
  });

  it('picks the nearest edge within a quarter of the pane', () => {
    expect(dropSide(box, 110, 150)).toBe('left');
    expect(dropSide(box, 490, 150)).toBe('right');
    expect(dropSide(box, 300, 55)).toBe('up');
    expect(dropSide(box, 300, 245)).toBe('down');
  });

  it('compares edges relative to the size of the pane', () => {
    expect(dropSide(box, 140, 60)).toBe('up');
    expect(dropSide(box, 120, 80)).toBe('left');
  });
});

describe('edgeSide', () => {
  it('always picks an edge, the right one at the exact center', () => {
    expect(edgeSide(box, 300, 150)).toBe('right');
    expect(edgeSide(box, 220, 150)).toBe('left');
    expect(edgeSide(box, 300, 120)).toBe('up');
    expect(edgeSide(box, 300, 180)).toBe('down');
  });
});

describe('dropZone', () => {
  it('covers the half of the pane on the drop side, or all of it on the center', () => {
    expect(dropZone(box, 'left')).toEqual({ left: 100, top: 50, width: 200, height: 200 });
    expect(dropZone(box, 'right')).toEqual({ left: 300, top: 50, width: 200, height: 200 });
    expect(dropZone(box, 'up')).toEqual({ left: 100, top: 50, width: 400, height: 100 });
    expect(dropZone(box, 'down')).toEqual({ left: 100, top: 150, width: 400, height: 100 });
    expect(dropZone(box, 'center')).toEqual(box);
  });
});
