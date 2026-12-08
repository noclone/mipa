import type { MessageQueue, QueuedMessage } from '@mipa/protocol';

export type QueuedAction = 'steer' | 'send';

export const isSlashCommand = (text: string): boolean => /^\/\S/.test(text.trimStart());

export const queuedAction = (message: QueuedMessage, working: boolean): QueuedAction | null => {
  if (!working) {
    return 'send';
  }
  return isSlashCommand(message.text) ? null : 'steer';
};

export const QUEUED_ACTIONS: Record<QueuedAction, { readonly label: string; readonly hint: string }> = {
  steer: { label: 'Steer', hint: 'Send now, while the agent keeps working' },
  send: { label: 'Send', hint: 'Send this message now' },
};

export const headSteerable = (queue: MessageQueue, working: boolean): QueuedMessage | null => {
  const head = queue.messages[0];
  return working && head !== undefined && head.id !== queue.editing && queuedAction(head, working) === 'steer'
    ? head
    : null;
};

export const sendAllBlock = (queue: MessageQueue, working: boolean): string | null => {
  if (working) {
    return 'Wait for the agent to finish before sending the queue.';
  }
  if (queue.editing !== null) {
    return 'Finish editing the queued message before sending the queue.';
  }
  if (queue.messages.some((message) => isSlashCommand(message.text))) {
    return 'Queued slash commands must be sent on their own.';
  }
  return null;
};

export const queueTitle = (
  queue: MessageQueue,
  expanded: boolean,
): { readonly state: string | null; readonly label: string } => {
  const state = queue.pause === null ? 'Queued' : 'Paused';
  if (expanded) {
    return { state: null, label: state };
  }
  return { state: queue.pause === null ? null : state, label: `${queue.messages.length} queued` };
};

export const cardLine = (message: QueuedMessage): string => message.text.replace(/\s+/g, ' ').trim();

export const imageCount = (message: QueuedMessage): number =>
  message.attachments.filter((attachment) => attachment.kind === 'image').length;

export const movedBefore = (ids: readonly string[], id: string, direction: -1 | 1): string | null | undefined => {
  const position = ids.indexOf(id);
  const target = position + direction;
  if (position === -1 || target < 0 || target >= ids.length) {
    return undefined;
  }
  return direction === -1 ? (ids[target] ?? null) : (ids[target + 1] ?? null);
};

export const droppedBefore = (
  ids: readonly string[],
  dragged: string,
  over: string,
  after: boolean,
): string | null | undefined => {
  if (dragged === over) {
    return undefined;
  }
  const position = ids.indexOf(over);
  if (position === -1) {
    return undefined;
  }
  const before = after ? (ids[position + 1] ?? null) : over;
  if (before === dragged) {
    return undefined;
  }
  const current = ids.indexOf(dragged);
  return (ids[current + 1] ?? null) === before ? undefined : before;
};
