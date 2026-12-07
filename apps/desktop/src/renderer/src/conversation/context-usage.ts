import type { ContextUsage } from '@mipa/protocol';

const thousands = (tokens: number): string =>
  tokens >= 1_000_000 ? `${Number((tokens / 1_000_000).toFixed(1))}M` : `${Math.round(tokens / 1000)}k`;

export const contextFraction = ({ used, window }: ContextUsage): number => Math.min(1, used / window);

export const contextLabel = (context: ContextUsage): string =>
  `${thousands(context.used)} / ${thousands(context.window)} tokens of context used (${Math.round(contextFraction(context) * 100)}%)`;
