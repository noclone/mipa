import type { ConversationItem, TokenUsage } from '@mipa/protocol';
import { ClaudeTranscript, isInterruptedMarker, timestampOf } from './claude-transcript';
import type { ItemImage, ProviderHistory } from './provider';
import type { TaskNotification } from './task-notifications';
import { TokenMeter } from './token-meter';

export interface SubagentTranscript {
  readonly toolUseId: string | null;
  readonly depth: number;
  readonly messages: readonly unknown[];
}

export interface HistoryOptions {
  readonly upTo: string | null;
  readonly notifications?: readonly TaskNotification[];
  newId(): string;
}

interface Turn {
  readonly userId: string;
  readonly startedAt: number | null;
  endedAt: number | null;
  interrupted: boolean;
  readonly meter: TokenMeter;
}

type Slot = { readonly item: ConversationItem } | { readonly turn: Turn };

const uuidOf = (message: unknown): string | null =>
  typeof message === 'object' && message !== null && 'uuid' in message && typeof message.uuid === 'string'
    ? message.uuid
    : null;

export class ForkPointMissingError extends Error {
  override readonly name = 'ForkPointMissingError';
}

const keptMessages = (messages: readonly unknown[], upTo: string | null): readonly unknown[] => {
  if (upTo === null) {
    return messages;
  }
  const last = messages.findIndex((message) => uuidOf(message) === upTo);
  if (last === -1) {
    throw new ForkPointMissingError(`the message ${upTo} is not in this session`);
  }
  return messages.slice(0, last + 1);
};

const isCompaction = (slot: Slot | undefined): boolean =>
  slot !== undefined && 'item' in slot && slot.item.kind === 'compaction';

const turnItem = (turn: Turn): ConversationItem => {
  const tokens: TokenUsage = turn.meter.total();
  return {
    kind: 'turn',
    id: `turn:${turn.userId}`,
    outcome: turn.interrupted ? 'interrupted' : 'completed',
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    tokens,
  };
};

export const buildHistory = (
  main: readonly unknown[],
  subagents: readonly SubagentTranscript[],
  options: HistoryOptions,
): ProviderHistory => {
  const slots: Slot[] = [];
  const images = new Map<string, readonly ItemImage[]>();
  const positions = new Map<string, number>();
  const toolTurns = new Map<string, Turn>();
  const cursor: { turn: Turn | null; context: Turn | null; timestamp: number | null; worked: boolean } = {
    turn: null,
    context: null,
    timestamp: null,
    worked: false,
  };

  const closeTurn = (turn: Turn): void => {
    let at = slots.length;
    while (at > 0 && isCompaction(slots[at - 1])) {
      at -= 1;
    }
    slots.splice(at, 0, { turn });
    for (const [index, slot] of slots.slice(at + 1).entries()) {
      if ('item' in slot) {
        positions.set(slot.item.id, at + 1 + index);
      }
    }
  };

  const transcript = new ClaudeTranscript(
    (update) => {
      if (update.type === 'images') {
        images.set(update.itemId, update.images);
        return;
      }
      if (update.type !== 'item') {
        return;
      }
      const { item } = update;
      cursor.worked ||= item.kind !== 'compaction';
      const position = positions.get(item.id);
      if (position !== undefined) {
        slots[position] = { item };
        return;
      }
      if ((item.kind === 'user' || item.kind === 'task') && cursor.context === cursor.turn) {
        if (cursor.turn !== null) {
          closeTurn(cursor.turn);
        }
        cursor.turn = {
          userId: item.id,
          startedAt: cursor.timestamp,
          endedAt: cursor.timestamp,
          interrupted: false,
          meter: new TokenMeter(),
        };
        cursor.context = cursor.turn;
      }
      if (item.kind === 'tool' && cursor.context !== null) {
        toolTurns.set(item.id, cursor.context);
      }
      positions.set(item.id, slots.length);
      slots.push({ item });
    },
    { source: 'history', newId: options.newId },
  );

  for (const message of keptMessages(main, options.upTo)) {
    cursor.timestamp = timestampOf(message);
    cursor.worked = false;
    const interrupted = isInterruptedMarker(message);
    if (cursor.turn !== null && interrupted) {
      cursor.turn.interrupted = true;
    }
    transcript.consume(message);
    if (cursor.turn !== null) {
      cursor.turn.meter.add(message);
      if (cursor.timestamp !== null && (cursor.worked || interrupted)) {
        cursor.turn.endedAt = cursor.timestamp;
      }
    }
  }
  if (cursor.turn !== null) {
    closeTurn(cursor.turn);
  }

  for (const subagent of [...subagents].sort((left, right) => left.depth - right.depth)) {
    const owner = subagent.toolUseId === null ? undefined : toolTurns.get(subagent.toolUseId);
    if (owner === undefined) {
      continue;
    }
    cursor.context = owner;
    for (const message of subagent.messages) {
      cursor.timestamp = timestampOf(message);
      transcript.consume(message);
      owner.meter.add(message);
    }
  }

  for (const notification of options.notifications ?? []) {
    transcript.finished(notification);
  }
  transcript.stopRunning();

  return { items: slots.map((slot) => ('item' in slot ? slot.item : turnItem(slot.turn))), images };
};
