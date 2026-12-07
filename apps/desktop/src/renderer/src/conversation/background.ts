import type {
  BackgroundRun,
  BackgroundTask,
  BackgroundTaskKind,
  ConversationItem,
  ConversationStatus,
} from '@mipa/protocol';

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

export const TASK_STATUS_LABELS: Readonly<Record<BackgroundRun['status'], string>> = {
  running: 'Running',
  completed: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
};

const KIND_NAMES: Readonly<Record<BackgroundTaskKind, string>> = {
  agent: 'Agent',
  command: 'Command',
  other: 'Task',
};

export interface WaitingTask {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly status: BackgroundRun['status'];
  readonly toolUseId: string | null;
}

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;

const toolsById = (items: readonly ConversationItem[]): Map<string, ToolItem> =>
  new Map(items.flatMap((item) => (item.kind === 'tool' ? [[item.id, item] as const] : [])));

export const waitingTasks = (
  tasks: readonly BackgroundTask[],
  items: readonly ConversationItem[],
): readonly WaitingTask[] => {
  const tools = toolsById(items);
  return tasks.map((task) => {
    const tool = task.toolUseId === null ? undefined : tools.get(task.toolUseId);
    return {
      id: task.id,
      name: KIND_NAMES[task.kind],
      label: task.label,
      status: tool?.background?.status ?? 'running',
      toolUseId: tool === undefined ? null : tool.id,
    };
  });
};

export const cardPath = (items: readonly ConversationItem[], toolUseId: string): readonly string[] => {
  const tools = toolsById(items);
  const path: string[] = [];
  let current = tools.get(toolUseId);
  while (current !== undefined && !path.includes(current.id)) {
    path.unshift(current.id);
    current = current.parentToolUseId === null ? undefined : tools.get(current.parentToolUseId);
  }
  return path;
};
