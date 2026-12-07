import { describe, expect, it } from 'vitest';
import { agentSettingsOf, commandsOf, contextUsageOf } from './claude-agent-settings';

const models = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', supportsEffort: true },
  {
    value: 'opus',
    resolvedModel: 'claude-opus-5-5',
    displayName: 'Opus 5.5',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    value: 'sonnet',
    resolvedModel: 'claude-sonnet-5-5',
    displayName: 'Sonnet 5.5',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'turbo'],
  },
  { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5', overflow: true },
  { value: 42 },
];

const contextUsage = (model: string) => ({ model, totalTokens: 13_212.4, maxTokens: 1_000_000 });

describe('agentSettingsOf', () => {
  it('names the applied model after its alias, lists the main models and the efforts it supports', () => {
    expect(
      agentSettingsOf({
        initialization: { models },
        settings: { applied: { effort: 'medium' } },
        contextUsage: contextUsage('claude-opus-5-5'),
      }),
    ).toEqual({
      model: 'claude-opus-5-5',
      label: 'Opus 5.5',
      effort: 'medium',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      models: [
        { value: 'opus', resolved: 'claude-opus-5-5', label: 'Opus 5.5' },
        { value: 'sonnet', resolved: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
      ],
      commands: [],
    });
  });

  it('keeps the known efforts and names an older model the menu does not list', () => {
    const sonnet = agentSettingsOf({
      initialization: { models },
      settings: { applied: { effort: 'turbo' } },
      contextUsage: contextUsage('claude-sonnet-5-5'),
    });
    expect(sonnet?.efforts).toEqual(['low', 'medium']);
    expect(sonnet?.effort).toBeNull();
    const haiku = agentSettingsOf({
      initialization: { models },
      settings: null,
      contextUsage: contextUsage('claude-haiku-4-5'),
    });
    expect(haiku).toMatchObject({ model: 'claude-haiku-4-5', label: 'Haiku 4.5', effort: null, efforts: [] });
  });

  it('falls back to the model id when the CLI lists no models, and gives nothing without a context reading', () => {
    expect(agentSettingsOf({ initialization: null, settings: null, contextUsage: contextUsage('claude-x') })).toEqual({
      model: 'claude-x',
      label: 'claude-x',
      effort: null,
      efforts: [],
      models: [],
      commands: [],
    });
    expect(agentSettingsOf({ initialization: { models }, settings: null, contextUsage: {} })).toBeNull();
  });
});

describe('commandsOf', () => {
  it('keeps the commands the CLI lists, with their hint and aliases', () => {
    expect(
      commandsOf({
        commands: [
          { name: 'compact', description: 'Clear history but keep a summary', argumentHint: '<instructions>' },
          { name: 'usage', description: 'Show usage', argumentHint: '', aliases: ['cost', 'stats'], builtin: true },
          { description: 'no name' },
        ],
      }),
    ).toEqual([
      {
        name: 'compact',
        description: 'Clear history but keep a summary',
        argumentHint: '<instructions>',
        aliases: [],
        builtin: false,
      },
      { name: 'usage', description: 'Show usage', argumentHint: '', aliases: ['cost', 'stats'], builtin: true },
    ]);
    expect(commandsOf(null)).toEqual([]);
  });
});

describe('contextUsageOf', () => {
  it('reads the tokens used out of the window', () => {
    expect(contextUsageOf(contextUsage('claude-opus-5-5'))).toEqual({ used: 13_212, window: 1_000_000 });
    expect(contextUsageOf({ model: 'm', totalTokens: 10, maxTokens: 0 })).toBeNull();
  });
});
