import type { AgentSettings } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { agentLabel, effortChoices } from './model-effort';

const agent: AgentSettings = {
  model: 'claude-opus-5-5',
  label: 'Opus 5.5',
  effort: 'medium',
  efforts: ['high', 'low', 'medium'],
  models: [],
  commands: [],
};

describe('agentLabel', () => {
  it('names the model with its version, followed by the effort when one applies', () => {
    expect(agentLabel(agent)).toBe('Opus 5.5 Med');
    expect(agentLabel({ ...agent, effort: 'xhigh' })).toBe('Opus 5.5 XHigh');
    expect(agentLabel({ ...agent, effort: null })).toBe('Opus 5.5');
  });
});

describe('effortChoices', () => {
  it('lists the efforts the model supports, from the lowest', () => {
    expect(effortChoices(agent).map((choice) => choice.label)).toEqual(['Low', 'Medium', 'High']);
    expect(effortChoices({ ...agent, efforts: [] })).toEqual([]);
  });
});
