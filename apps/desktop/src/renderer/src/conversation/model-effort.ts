import type { AgentSettings, EffortLevel } from '@mipa/protocol';

export interface EffortChoice {
  readonly effort: EffortLevel;
  readonly label: string;
  readonly short: string;
}

export const EFFORTS: readonly EffortChoice[] = [
  { effort: 'low', label: 'Low', short: 'Low' },
  { effort: 'medium', label: 'Medium', short: 'Med' },
  { effort: 'high', label: 'High', short: 'High' },
  { effort: 'xhigh', label: 'Extra high', short: 'XHigh' },
  { effort: 'max', label: 'Max', short: 'Max' },
];

export const effortChoices = (agent: AgentSettings): EffortChoice[] =>
  EFFORTS.filter((choice) => agent.efforts.includes(choice.effort));

export const agentLabel = (agent: AgentSettings): string => {
  const short = EFFORTS.find((choice) => choice.effort === agent.effort)?.short ?? null;
  return short === null ? agent.label : `${agent.label} ${short}`;
};
