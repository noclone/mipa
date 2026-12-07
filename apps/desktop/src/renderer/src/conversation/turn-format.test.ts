import { describe, expect, it } from 'vitest';
import { formatDuration, formatTime, formatTokens, totalTokens, turnLabel } from './turn-format';

const turn = (outcome: 'completed' | 'interrupted' | 'failed', startedAt: number | null, endedAt: number | null) => ({
  kind: 'turn' as const,
  id: 't',
  outcome,
  startedAt,
  endedAt,
  tokens: { input: 1, cacheCreation: 2, cacheRead: 3, output: 4 },
});

describe('turn formatting', () => {
  it('writes durations in seconds, minutes and hours', () => {
    expect(formatDuration(999)).toBe('0s');
    expect(formatDuration(59_500)).toBe('59s');
    expect(formatDuration(72_000)).toBe('1m 12s');
    expect(formatDuration(3_723_000)).toBe('1h 2m 3s');
  });

  it('names the turn after how it ended', () => {
    expect(turnLabel(turn('completed', 0, 72_000))).toBe('Worked for 1m 12s');
    expect(turnLabel(turn('interrupted', 0, 5000))).toBe('Interrupted after 5s');
    expect(turnLabel(turn('failed', 0, 1000))).toBe('Failed after 1s');
    expect(turnLabel(turn('completed', null, 1000))).toBe('Worked');
  });

  it('counts the input and output tokens, without the cache, and writes large counts short', () => {
    expect(totalTokens(turn('completed', 0, 0).tokens)).toBe(5);
    expect(formatTokens(950)).toBe('950 tokens');
    expect(formatTokens(18_440)).toBe('18.4k tokens');
    expect(formatTokens(2_000)).toBe('2k tokens');
    expect(formatTokens(1_250_000)).toBe('1.3M tokens');
  });

  it('writes the time alone today and adds the day otherwise', () => {
    const now = new Date(2026, 11, 5, 15, 0).getTime();
    expect(formatTime(new Date(2026, 11, 5, 9, 7).getTime(), now, 'en-GB')).toBe('9:07');
    expect(formatTime(new Date(2026, 11, 4, 23, 30).getTime(), now, 'en-GB')).toBe('Yesterday 23:30');
    expect(formatTime(new Date(2026, 10, 2, 8, 0).getTime(), now, 'en-GB')).toBe('2 Nov, 8:00');
    expect(formatTime(new Date(2025, 10, 2, 8, 0).getTime(), now, 'en-GB')).toBe('2 Nov 2025, 8:00');
  });
});
