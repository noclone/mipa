import type { ConversationStatus, ModelChoice } from '@mipa/protocol';

export const parseRules = (text: string): string[] => [
  ...new Set(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== ''),
  ),
];

export const formatRules = (rules: readonly string[]): string => rules.join('\n');

export const knownModels = (statuses: Iterable<ConversationStatus>): ModelChoice[] => {
  const byValue = new Map<string, ModelChoice>();
  for (const status of statuses) {
    for (const model of status.agent?.models ?? []) {
      byValue.set(model.value, model);
    }
  }
  return [...byValue.values()];
};
