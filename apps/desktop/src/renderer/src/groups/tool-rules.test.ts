import type { ConversationStatus } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { formatRules, knownModels, parseRules } from './tool-rules';

describe('group tool rules', () => {
  it('reads one rule per line, without blanks or repeats', () => {
    expect(parseRules(' Bash(npm test:*) \n\nWebFetch\nWebFetch\n')).toEqual(['Bash(npm test:*)', 'WebFetch']);
    expect(formatRules(['Bash(npm test:*)', 'WebFetch'])).toBe('Bash(npm test:*)\nWebFetch');
  });

  it('lists the models the running sessions offered, once each', () => {
    const status = (values: string[]): ConversationStatus =>
      ({
        agent: { models: values.map((value) => ({ value, resolved: `claude-${value}`, label: value })) },
      }) as unknown as ConversationStatus;
    expect(knownModels([status(['opus', 'haiku']), status(['haiku', 'sonnet'])]).map((model) => model.value)).toEqual([
      'opus',
      'haiku',
      'sonnet',
    ]);
  });
});
