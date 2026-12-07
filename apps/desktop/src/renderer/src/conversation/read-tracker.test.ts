import { describe, expect, it } from 'vitest';
import { ReadTracker } from './read-tracker';

describe('ReadTracker', () => {
  it('counts the loaded history as read and marks nothing new while the user watches', () => {
    const tracker = new ReadTracker();
    tracker.loaded(4);
    tracker.read(4);
    tracker.read(9);
    expect(tracker.newFrom).toBeNull();
  });

  it('marks where the unseen items start when the user comes back', () => {
    const tracker = new ReadTracker();
    tracker.loaded(4);
    tracker.read(4);
    tracker.stopReading();
    tracker.read(7);
    expect(tracker.newFrom).toBe(4);
    tracker.read(9);
    expect(tracker.newFrom).toBe(4);
    tracker.stopReading();
    tracker.read(9);
    expect(tracker.newFrom).toBe(4);
    tracker.stopReading();
    tracker.read(12);
    expect(tracker.newFrom).toBe(9);
  });

  it('forgets the mark once the user sends a message or rewinds', () => {
    const tracker = new ReadTracker();
    tracker.loaded(2);
    tracker.read(5);
    tracker.stopReading();
    tracker.read(8);
    tracker.clearNew();
    expect(tracker.newFrom).toBeNull();
    tracker.stopReading();
    tracker.reset(3);
    expect(tracker.newFrom).toBeNull();
    tracker.read(4);
    expect(tracker.newFrom).toBe(3);
  });

  it('keeps what was seen before a reload of the same conversation', () => {
    const tracker = new ReadTracker();
    tracker.loaded(3);
    tracker.loaded(6);
    tracker.read(6);
    expect(tracker.newFrom).toBe(3);
  });
});
