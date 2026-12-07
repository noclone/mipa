import { describe, expect, it } from 'vitest';
import { contextFraction, contextLabel } from './context-usage';

describe('context usage', () => {
  it('says how much of the window the context fills', () => {
    expect(contextLabel({ used: 84_321, window: 200_000 })).toBe('84k / 200k tokens of context used (42%)');
    expect(contextLabel({ used: 250_000, window: 1_000_000 })).toBe('250k / 1M tokens of context used (25%)');
  });

  it('never fills the ring past full', () => {
    expect(contextFraction({ used: 300, window: 200 })).toBe(1);
  });
});
