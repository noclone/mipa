import type { BackgroundRunStatus } from '@mipa/protocol';

export type FinishedStatus = Exclude<BackgroundRunStatus, 'running'>;

export interface TaskNotification {
  readonly taskId: string | null;
  readonly toolUseId: string | null;
  readonly status: FinishedStatus;
  readonly summary: string;
  readonly result: string | null;
}

const OPENING = '<task-notification>';

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decodeEntities = (value: string): string =>
  value.replace(/&(amp|lt|gt|quot|apos);/g, (_match, name: string) => ENTITIES[name] ?? '');

const tag = (text: string, name: string): string | null => {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  return match?.[1] === undefined ? null : decodeEntities(match[1].trim());
};

export const finishedStatus = (value: string): FinishedStatus =>
  value === 'completed' ? 'completed' : value === 'failed' ? 'failed' : 'stopped';

export const parseTaskNotification = (text: string): TaskNotification | null => {
  const start = text.indexOf(OPENING);
  if (start === -1) {
    return null;
  }
  const body = text.slice(start);
  const status = tag(body, 'status');
  if (status === null) {
    return null;
  }
  return {
    taskId: tag(body, 'task-id'),
    toolUseId: tag(body, 'tool-use-id'),
    status: finishedStatus(status),
    summary: tag(body, 'summary') ?? '',
    result: tag(body, 'result'),
  };
};
