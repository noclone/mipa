import type { ConversationItem, TokenUsage } from '@mipa/protocol';

type TurnItem = Extract<ConversationItem, { kind: 'turn' }>;

export const formatDuration = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ${seconds % 60}s`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${seconds % 60}s`;
};

const OUTCOME_LABELS = {
  completed: ['Worked', 'Worked for'],
  interrupted: ['Interrupted', 'Interrupted after'],
  failed: ['Failed', 'Failed after'],
} as const;

export const turnLabel = (turn: TurnItem): string => {
  const [alone, before] = OUTCOME_LABELS[turn.outcome];
  return turn.startedAt === null || turn.endedAt === null
    ? alone
    : `${before} ${formatDuration(turn.endedAt - turn.startedAt)}`;
};

export const totalTokens = (tokens: TokenUsage): number => tokens.input + tokens.output;

const compact = (value: number, unit: number, suffix: string): string =>
  `${(Math.round((value / unit) * 10) / 10).toString()}${suffix}`;

export const formatTokens = (count: number): string => {
  if (count < 1000) {
    return `${count} tokens`;
  }
  return `${count < 1_000_000 ? compact(count, 1000, 'k') : compact(count, 1_000_000, 'M')} tokens`;
};

const exact = new Intl.NumberFormat('en-US');

export const tokensDetail = (tokens: TokenUsage): string =>
  [
    `${exact.format(tokens.input)} input`,
    `${exact.format(tokens.cacheRead)} read from cache`,
    `${exact.format(tokens.cacheCreation)} written to cache`,
    `${exact.format(tokens.output)} output`,
  ].join(' · ');

const sameDay = (left: Date, right: Date): boolean => left.toDateString() === right.toDateString();

export const formatTime = (at: number, now: number, locale?: string): string => {
  const date = new Date(at);
  const today = new Date(now);
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  if (sameDay(date, today)) {
    return time;
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(date, yesterday)) {
    return `Yesterday ${time}`;
  }
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date);
};

export const formatFullTime = (at: number, locale?: string): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'long' }).format(new Date(at));
