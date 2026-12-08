import type { MessageQueue, QueuedMessage } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  cardLine,
  droppedBefore,
  headSteerable,
  imageCount,
  movedBefore,
  queuedAction,
  queueTitle,
  sendAllBlock,
} from './queue';

const message = (id: string, text = `text ${id}`): QueuedMessage => ({ id, text, attachments: [], at: 0 });

const queueOf = (messages: QueuedMessage[], change: Partial<MessageQueue> = {}): MessageQueue => ({
  messages,
  pause: null,
  editing: null,
  ...change,
});

describe('the queue view', () => {
  it('steers a card while the agent works, sends it when idle, and leaves slash commands for later', () => {
    expect(queuedAction(message('a'), true)).toBe('steer');
    expect(queuedAction(message('a'), false)).toBe('send');
    expect(queuedAction(message('a', '  /compact'), true)).toBeNull();
    expect(queuedAction(message('a', '/compact'), false)).toBe('send');
  });

  it('offers the head card to Ctrl+Shift+Enter only while it can steer', () => {
    const queue = queueOf([message('a'), message('b')]);
    expect(headSteerable(queue, true)?.id).toBe('a');
    expect(headSteerable(queue, false)).toBeNull();
    expect(headSteerable({ ...queue, editing: 'a' }, true)).toBeNull();
    expect(headSteerable(queueOf([message('a', '/clear')]), true)).toBeNull();
  });

  it('explains why Send all is not available', () => {
    const queue = queueOf([message('a'), message('b')]);
    expect(sendAllBlock(queue, true)).toBe('Wait for the agent to finish before sending the queue.');
    expect(sendAllBlock({ ...queue, editing: 'b' }, false)).toBe(
      'Finish editing the queued message before sending the queue.',
    );
    expect(sendAllBlock(queueOf([message('a'), message('b', '/compact')]), false)).toBe(
      'Queued slash commands must be sent on their own.',
    );
    expect(sendAllBlock(queue, false)).toBeNull();
  });

  it('titles the queue, with its count and pause once folded', () => {
    const queue = queueOf([message('a'), message('b')]);
    expect(queueTitle(queue, true)).toEqual({ state: null, label: 'Queued' });
    expect(queueTitle({ ...queue, pause: 'stopped' }, true)).toEqual({ state: null, label: 'Paused' });
    expect(queueTitle(queue, false)).toEqual({ state: null, label: '2 queued' });
    expect(queueTitle({ ...queue, pause: 'restarted' }, false)).toEqual({ state: 'Paused', label: '2 queued' });
  });

  it('shows a card on one line and counts its images', () => {
    expect(cardLine(message('a', 'first\n\n  second '))).toBe('first second');
    expect(
      imageCount({
        ...message('a'),
        attachments: [
          { kind: 'image', name: null, mediaType: 'image/png', bytes: 3 },
          { kind: 'file', path: '/a' },
        ],
      }),
    ).toBe(1);
  });

  it('moves a card up or down with the arrow keys', () => {
    const ids = ['a', 'b', 'c'];
    expect(movedBefore(ids, 'b', -1)).toBe('a');
    expect(movedBefore(ids, 'b', 1)).toBeNull();
    expect(movedBefore(ids, 'a', 1)).toBe('c');
    expect(movedBefore(ids, 'a', -1)).toBeUndefined();
    expect(movedBefore(ids, 'c', 1)).toBeUndefined();
  });

  it('turns a drop on a card into the card it goes before, and ignores drops that change nothing', () => {
    const ids = ['a', 'b', 'c'];
    expect(droppedBefore(ids, 'c', 'a', false)).toBe('a');
    expect(droppedBefore(ids, 'a', 'c', true)).toBeNull();
    expect(droppedBefore(ids, 'a', 'b', true)).toBe('c');
    expect(droppedBefore(ids, 'a', 'b', false)).toBeUndefined();
    expect(droppedBefore(ids, 'b', 'a', true)).toBeUndefined();
    expect(droppedBefore(ids, 'b', 'b', false)).toBeUndefined();
  });
});
