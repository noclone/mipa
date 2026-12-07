import { describe, expect, it } from 'vitest';
import { messageSegments } from './image-references';

describe('messageSegments', () => {
  it('turns the references to attached images into image segments', () => {
    expect(messageSegments('Compare [Image #2] with [Image #1].', 2)).toEqual([
      { kind: 'text', text: 'Compare ' },
      { kind: 'image', number: 2 },
      { kind: 'text', text: ' with ' },
      { kind: 'image', number: 1 },
      { kind: 'text', text: '.' },
    ]);
  });

  it('keeps as text a reference to an image the message does not have', () => {
    expect(messageSegments('see [Image #3] and [Image #0]', 2)).toEqual([
      { kind: 'text', text: 'see [Image #3] and [Image #0]' },
    ]);
    expect(messageSegments('[Image #1]', 0)).toEqual([{ kind: 'text', text: '[Image #1]' }]);
  });

  it('gives nothing for an empty text and a lone segment for plain text', () => {
    expect(messageSegments('', 1)).toEqual([]);
    expect(messageSegments('hello', 1)).toEqual([{ kind: 'text', text: 'hello' }]);
    expect(messageSegments('[Image #1]', 1)).toEqual([{ kind: 'image', number: 1 }]);
  });
});
