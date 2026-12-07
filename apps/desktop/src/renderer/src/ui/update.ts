import type { ConversationId, ConversationStatus } from '@mipa/protocol';

export const workingAgents = (statuses: ReadonlyMap<ConversationId, ConversationStatus>): number =>
  [...statuses.values()].filter((status) => status.activity !== 'idle').length;

export const updateMessage = (version: string, working: number): string => {
  const restart = `mipa restarts on version ${version}.`;
  if (working === 0) {
    return restart;
  }
  const agents = working === 1 ? '1 agent is working' : `${working} agents are working`;
  return `${restart} ${agents}: ${working === 1 ? 'it is' : 'they are'} stopped and resumed automatically after the restart.`;
};
