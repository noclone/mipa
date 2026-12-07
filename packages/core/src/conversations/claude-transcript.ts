import { type ConversationItem, MAX_TOOL_OUTPUT_LENGTH, type UserAttachment } from '@mipa/protocol';
import { imageBytes, imageOf, readPromptContent } from './prompt-content';
import type { ItemImage, ProviderUpdate } from './provider';
import { parseTaskNotification, type TaskNotification } from './task-notifications';

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;

export interface TranscriptOptions {
  readonly source: 'live' | 'history';
  newId(): string;
}

export const INTERRUPTED_MARKER = '[Request interrupted by user';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const truncate = (value: string): string =>
  value.length > MAX_TOOL_OUTPUT_LENGTH ? `${value.slice(0, MAX_TOOL_OUTPUT_LENGTH - 1)}…` : value;

const toolOutput = (content: unknown): string => {
  if (typeof content === 'string') {
    return truncate(content);
  }
  if (Array.isArray(content)) {
    return truncate(
      content
        .flatMap((part) => {
          if (isRecord(part) && part.type === 'text') {
            return [text(part.text) ?? ''];
          }
          return imageOf(part) === null ? ['[non-text output]'] : [];
        })
        .join('\n'),
    );
  }
  return '';
};

const toolImages = (content: unknown): ItemImage[] =>
  Array.isArray(content) ? content.flatMap((part) => imageOf(part) ?? []) : [];

export const timestampOf = (message: unknown): number | null => {
  if (!isRecord(message)) {
    return null;
  }
  const value = message.timestamp;
  const parsed = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
};

const promptText = (message: Record<string, unknown>): string | null => {
  const body = message.message;
  if (!isRecord(body)) {
    return null;
  }
  if (typeof body.content === 'string') {
    return body.content;
  }
  if (!Array.isArray(body.content)) {
    return null;
  }
  const texts = body.content.flatMap((block) =>
    isRecord(block) && block.type === 'text' ? [text(block.text) ?? ''] : [],
  );
  return texts.length === 0 ? null : texts.join('\n');
};

const isTaskNotification = (message: Record<string, unknown>): boolean =>
  isRecord(message.origin) && message.origin.kind === 'task-notification';

export const isInterruptedMarker = (message: unknown): boolean =>
  isRecord(message) &&
  message.type === 'user' &&
  text(message.parent_tool_use_id) === null &&
  (promptText(message)?.startsWith(INTERRUPTED_MARKER) ?? false);

const isLocalCommand = (value: string): boolean =>
  value.startsWith('<command-name>') || value.startsWith('<local-command-') || value.startsWith('<command-message>');

export class ClaudeTranscript {
  readonly #emit: (update: ProviderUpdate) => void;
  readonly #options: TranscriptOptions;
  readonly #tools = new Map<string, ToolItem>();
  readonly #backgroundedEarly = new Set<string>();
  readonly #blockCounts = new Map<string, number>();
  readonly #streamed = new Map<string, Extract<ConversationItem, { kind: 'assistant' | 'thinking' }>>();
  #streamMessageId: string | null = null;
  #compacted = false;

  constructor(emit: (update: ProviderUpdate) => void, options: TranscriptOptions) {
    this.#emit = emit;
    this.#options = options;
  }

  consume(message: unknown): void {
    if (!isRecord(message)) {
      return;
    }
    const parent = text(message.parent_tool_use_id);
    if (message.type === 'stream_event') {
      if (parent === null) {
        this.#streamEvent(message.event);
      }
    } else if (message.type === 'assistant') {
      this.#assistant(message, parent);
    } else if (message.type === 'user') {
      this.#user(message, parent);
    } else if (message.type === 'system' && message.subtype === 'compact_boundary' && parent === null) {
      this.#compaction(text(message.uuid) ?? this.#options.newId());
      this.#compacted = true;
    }
  }

  #compaction(id: string): void {
    this.#emit({ type: 'item', item: { kind: 'compaction', id } });
  }

  #streamEvent(event: unknown): void {
    if (!isRecord(event)) {
      return;
    }
    if (event.type === 'message_start' && isRecord(event.message)) {
      this.#streamMessageId = text(event.message.id);
      return;
    }
    const messageId = this.#streamMessageId;
    if (messageId === null || typeof event.index !== 'number') {
      return;
    }
    const id = `${messageId}:${event.index}`;
    if (event.type === 'content_block_start' && isRecord(event.content_block)) {
      const kind =
        event.content_block.type === 'text' ? 'assistant' : event.content_block.type === 'thinking' ? 'thinking' : null;
      if (kind !== null) {
        const item = { kind, id, parentToolUseId: null, text: '' } as const;
        this.#streamed.set(id, item);
        this.#emit({ type: 'item', item });
      }
      return;
    }
    if (event.type === 'content_block_delta' && isRecord(event.delta) && this.#streamed.has(id)) {
      const delta = text(event.delta.text) ?? text(event.delta.thinking);
      if (delta !== null && delta !== '') {
        this.#emit({ type: 'textDelta', itemId: id, text: delta });
      }
    }
  }

  #assistant(message: Record<string, unknown>, parent: string | null): void {
    const body = message.message;
    if (!isRecord(body) || !Array.isArray(body.content)) {
      return;
    }
    const messageId = text(body.id) ?? text(message.uuid) ?? this.#options.newId();
    for (const block of body.content) {
      const ordinal = this.#blockCounts.get(messageId) ?? 0;
      this.#blockCounts.set(messageId, ordinal + 1);
      if (!isRecord(block)) {
        continue;
      }
      const id = `${messageId}:${ordinal}`;
      if (block.type === 'text') {
        this.#emit({
          type: 'item',
          item: { kind: 'assistant', id, parentToolUseId: parent, text: text(block.text) ?? '' },
        });
      } else if (block.type === 'thinking') {
        const thinking = text(block.thinking) ?? '';
        if (thinking !== '' || this.#streamed.has(id)) {
          this.#emit({ type: 'item', item: { kind: 'thinking', id, parentToolUseId: parent, text: thinking } });
        }
      } else if (block.type === 'tool_use') {
        const toolId = text(block.id);
        const name = text(block.name);
        if (toolId !== null && name !== null) {
          const item: ToolItem = {
            kind: 'tool',
            id: toolId,
            parentToolUseId: parent,
            name,
            input: block.input ?? null,
            status: 'running',
            output: null,
            images: [],
            background:
              this.#backgroundedEarly.delete(toolId) ||
              (this.#options.source === 'history' && isRecord(block.input) && block.input.run_in_background === true)
                ? { status: 'running', summary: null }
                : null,
          };
          this.#tools.set(toolId, item);
          this.#emit({ type: 'item', item });
        }
      }
      this.#streamed.delete(id);
    }
  }

  #user(message: Record<string, unknown>, parent: string | null): void {
    const body = message.message;
    if (!isRecord(body) || message.isCompletedLocalCommand === true || message.isSynthetic === true) {
      return;
    }
    const id = text(message.uuid) ?? this.#options.newId();
    if (isTaskNotification(message)) {
      const notification = parseTaskNotification(promptText(message) ?? '');
      if (notification !== null) {
        this.finished(notification);
        if (parent === null && this.#options.source === 'history') {
          this.task(id, notification, timestampOf(message));
        }
      }
      return;
    }
    if (message.isCompactSummary === true) {
      if (!this.#compacted) {
        this.#compaction(id);
      }
      this.#compacted = false;
      return;
    }
    if (Array.isArray(body.content)) {
      for (const block of body.content) {
        if (isRecord(block) && block.type === 'tool_result') {
          this.#toolResult(block);
        }
      }
    }
    const prompt = parent === null ? readPromptContent(body.content) : null;
    if (prompt !== null) {
      this.#userPrompt(id, prompt.text, prompt.attachments, prompt.images, timestampOf(message));
    }
  }

  #toolResult(block: Record<string, unknown>): void {
    const tool = this.#tools.get(text(block.tool_use_id) ?? '');
    if (tool === undefined) {
      return;
    }
    const images = toolImages(block.content);
    if (images.length > 0) {
      this.#emit({ type: 'images', itemId: tool.id, images });
    }
    const failed = block.is_error === true;
    const done: ToolItem = {
      ...tool,
      status: failed ? 'failed' : 'completed',
      background: failed ? null : tool.background,
      output: toolOutput(block.content),
      images: images.map((image) => ({ mediaType: image.mediaType, bytes: imageBytes(image) })),
    };
    this.#tools.set(tool.id, done);
    this.#emit({ type: 'item', item: done });
  }

  backgrounded(toolUseId: string): void {
    const tool = this.#tools.get(toolUseId);
    if (tool === undefined) {
      this.#backgroundedEarly.add(toolUseId);
    } else if (tool.background?.status !== 'running') {
      this.#updateTool({ ...tool, background: { status: 'running', summary: null } });
    }
  }

  finished(notification: TaskNotification): void {
    const tool = this.#tools.get(notification.toolUseId ?? '');
    if (tool?.background != null) {
      this.#updateTool({
        ...tool,
        background: { status: notification.status, summary: notification.result ?? (notification.summary || null) },
      });
    }
  }

  stopRunning(): void {
    for (const tool of [...this.#tools.values()]) {
      if (tool.background?.status === 'running') {
        this.#updateTool({ ...tool, background: { status: 'stopped', summary: null } });
      }
    }
  }

  task(id: string, notification: TaskNotification, at: number | null): void {
    this.#emit({
      type: 'item',
      item: {
        kind: 'task',
        id,
        toolUseId: notification.toolUseId,
        status: notification.status,
        summary: notification.summary,
        at,
      },
    });
  }

  #updateTool(tool: ToolItem): void {
    this.#tools.set(tool.id, tool);
    this.#emit({ type: 'item', item: tool });
  }

  #userPrompt(
    id: string,
    value: string,
    attachments: readonly UserAttachment[],
    images: readonly ItemImage[],
    at: number | null,
  ): void {
    if (this.#options.source === 'live' || value.startsWith(INTERRUPTED_MARKER) || isLocalCommand(value)) {
      return;
    }
    if (images.length > 0) {
      this.#emit({ type: 'images', itemId: id, images });
    }
    this.#emit({ type: 'item', item: { kind: 'user', id, text: value, at, attachments: [...attachments] } });
  }
}
