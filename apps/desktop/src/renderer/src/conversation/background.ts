import type { BackgroundRun, BackgroundTask, BackgroundTaskKind, ConversationStatus } from '@mipa/protocol';

export const isAwaitingBackground = (status: ConversationStatus | undefined): boolean =>
  status?.activity === 'idle' && status.background.length > 0;

const NOUNS: Readonly<Record<BackgroundTaskKind, readonly [string, string]>> = {
  agent: ['agent', 'agents'],
  command: ['command', 'commands'],
  other: ['task', 'tasks'],
};

const KIND_ORDER: readonly BackgroundTaskKind[] = ['agent', 'command', 'other'];

const noun = (count: number, kind: BackgroundTaskKind): string => NOUNS[kind][count === 1 ? 0 : 1];

export const waitingLabel = (tasks: readonly BackgroundTask[]): string => {
  const counts = KIND_ORDER.flatMap((kind) => {
    const count = tasks.filter((task) => task.kind === kind).length;
    return count === 0 ? [] : [{ kind, count }];
  });
  const [only] = counts;
  if (counts.length === 1 && only !== undefined) {
    return `Waiting on ${only.count} background ${noun(only.count, only.kind)}`;
  }
  const detail = counts.map(({ kind, count }) => `${count} ${noun(count, kind)}`).join(', ');
  return `Waiting on ${tasks.length} background tasks (${detail})`;
};

export const RUN_LABELS: Readonly<Record<BackgroundRun['status'], string>> = {
  running: 'Running in background',
  completed: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
};
