import type { Conversation, RestartAgent, RestartAgentState, RestartReport } from '@mipa/protocol';
import type { Interrupted } from './interruptions';

export const UNTITLED_AGENT = 'Untitled agent';
export const RESUME_FAILED = 'Couldn’t resume.';

const labelOf = (label: string): string => (label.trim() === '' ? 'unnamed' : label.trim());

export const activityOf = (entry: Interrupted): string[] => [
  ...(entry.replying ? ['Was mid-reply'] : []),
  ...(entry.waiting === null
    ? []
    : [
        entry.waiting.kind === 'permission'
          ? `Waiting for your approval: ${labelOf(entry.waiting.label)}`
          : `Waiting for your answer: ${labelOf(entry.waiting.label)}`,
      ]),
  ...(entry.background.length === 1
    ? [`Monitoring: ${labelOf(entry.background[0] ?? '')}`]
    : entry.background.length > 1
      ? [`Monitoring ${entry.background.length} background tasks`]
      : []),
];

export const needsPerson = (entry: Interrupted): boolean => entry.waiting !== null && entry.background.length === 0;

export const restartAgent = (
  entry: Interrupted,
  conversation: Conversation,
  state: RestartAgentState,
): RestartAgent => ({
  conversationId: conversation.id,
  name: conversation.name ?? conversation.summary ?? UNTITLED_AGENT,
  cause: entry.cause,
  stoppedAt: entry.startedAt,
  state,
  activity: activityOf(entry),
  failure: null,
});

export const withAgent = (
  report: RestartReport,
  conversationId: string,
  change: (agent: RestartAgent) => RestartAgent | null,
): RestartReport => ({
  ...report,
  agents: report.agents.flatMap((agent) => {
    if (agent.conversationId !== conversationId) {
      return [agent];
    }
    const next = change(agent);
    return next === null ? [] : [next];
  }),
});
