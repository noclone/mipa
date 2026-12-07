import { describe, expect, it } from 'vitest';
import { encodeMessage, FrameTooLargeError, LineDecoder } from './framing';

describe('LineDecoder', () => {
  it('returns complete lines and keeps the remainder for the next chunk', () => {
    const decoder = new LineDecoder();
    expect(decoder.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(decoder.push(':2}\n')).toEqual(['{"b":2}']);
    expect(decoder.push('')).toEqual([]);
  });

  it('returns several lines from one chunk and skips empty lines', () => {
    const decoder = new LineDecoder();
    expect(decoder.push('x\n\ny\n')).toEqual(['x', 'y']);
  });

  it('round-trips encoded messages, including newlines inside strings', () => {
    const decoder = new LineDecoder();
    const message = { text: 'one\ntwo', nested: { emoji: '🙂' } };
    const lines = decoder.push(encodeMessage(message) + encodeMessage(1));
    expect(lines.map((line) => JSON.parse(line))).toEqual([message, 1]);
  });

  it('rejects a line longer than the limit and recovers afterwards', () => {
    const decoder = new LineDecoder(8);
    expect(() => decoder.push('123456789')).toThrow(FrameTooLargeError);
    expect(decoder.push('ok\n')).toEqual(['ok']);
  });
});
