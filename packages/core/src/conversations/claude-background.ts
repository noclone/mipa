import type { BackgroundTask, BackgroundTaskKind } from '@mipa/protocol';
import type { ClaudeTranscript } from './claude-transcript';
import { finishedStatus } from './task-notifications';

export interface BackgroundListener {
  backgroundTasks(tasks: readonly BackgroundTask[]): void;
  turnStarted(): void;
}

interface KnownTask {
  readonly toolUseId: string | null;
  readonly parentTaskId: string | null;
  readonly agent: string | null;
}

const AGENT_ENDINGS = { completed: 'finished', failed: 'failed', stopped: 'was stopped' } as const;

interface LiveTask {
  readonly id: string;
  readonly kind: BackgroundTaskKind;
  readonly label: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const kindOf = (taskType: unknown): BackgroundTaskKind =>
  taskType === 'local_agent' ? 'agent' : taskType === 'local_bash' ? 'command' : 'other';

const isActivity = (message: Record<string, unknown>): boolean =>
  message.ambient !== true && message.skip_transcript !== true;

export class ClaudeBackground {
  readonly #transcript: ClaudeTranscript;
  readonly #listener: BackgroundListener;
  readonly #now: () => number;
  readonly #known = new Map<string, KnownTask>();
  #live: readonly LiveTask[] = [];
  #turnOpen = false;

  constructor(transcript: ClaudeTranscript, listener: BackgroundListener, now: () => number) {
    this.#transcript = transcript;
    this.#listener = listener;
    this.#now = now;
  }

  prompted(): void {
    this.#turnOpen = true;
  }

  turnEnded(): void {
    this.#turnOpen = false;
  }

  consume(message: unknown): boolean {
    if (!isRecord(message)) {
      return false;
    }
    if (message.type !== 'system') {
      if (!this.#turnOpen && (message.type === 'assistant' || message.type === 'stream_event')) {
        if (text(message.parent_tool_use_id) === null) {
          this.#turnOpen = true;
          this.#listener.turnStarted();
        }
      }
      return false;
    }
    switch (message.subtype) {
      case 'background_tasks_changed':
        this.#changed(message.tasks);
        return true;
      case 'task_started':
        this.#started(message);
        return true;
      case 'task_updated':
        this.#updated(message);
        return true;
      case 'task_notification':
        this.#notified(message);
        return true;
      case 'task_progress':
        return true;
      default:
        return false;
    }
  }

  closed(): void {
    this.#transcript.stopRunning();
    if (this.#live.length > 0) {
      this.#live = [];
      this.#emit();
    }
  }

  #changed(tasks: unknown): void {
    this.#live = (Array.isArray(tasks) ? tasks : []).flatMap((task): LiveTask[] => {
      const id = isRecord(task) ? text(task.task_id) : null;
      if (!isRecord(task) || id === null || task.ambient === true) {
        return [];
      }
      return [{ id, kind: kindOf(task.task_type), label: text(task.description) ?? '' }];
    });
    this.#emit();
  }

  #started(message: Record<string, unknown>): void {
    const taskId = text(message.task_id);
    if (taskId === null || !isActivity(message)) {
      return;
    }
    const toolUseId = text(message.tool_use_id);
    this.#known.set(taskId, {
      toolUseId,
      parentTaskId: text(message.parent_task_id),
      agent: message.task_type === 'local_agent' ? (text(message.description) ?? '') : null,
    });
    if (message.is_backgrounded === true && toolUseId !== null) {
      this.#transcript.backgrounded(toolUseId);
    }
    if (this.#live.some((task) => task.id === taskId)) {
      this.#emit();
    }
  }

  #updated(message: Record<string, unknown>): void {
    const toolUseId = this.#known.get(text(message.task_id) ?? '')?.toolUseId ?? null;
    if (toolUseId !== null && isRecord(message.patch) && message.patch.is_backgrounded === true) {
      this.#transcript.backgrounded(toolUseId);
    }
  }

  #notified(message: Record<string, unknown>): void {
    if (!isActivity(message)) {
      return;
    }
    const taskId = text(message.task_id);
    const known = taskId === null ? undefined : this.#known.get(taskId);
    const status = finishedStatus(String(message.status));
    const summary = typeof message.summary === 'string' ? message.summary : '';
    const agent = known?.agent ?? null;
    const notification = {
      taskId,
      toolUseId: text(message.tool_use_id) ?? known?.toolUseId ?? null,
      status,
      summary: agent === null ? summary : `Agent "${agent}" ${AGENT_ENDINGS[status]}`,
      result: agent === null || summary === '' ? null : summary,
    };
    this.#transcript.finished(notification);
    if (!this.#turnOpen && (known?.parentTaskId ?? null) === null) {
      this.#transcript.task(text(message.uuid) ?? `task:${taskId ?? this.#now()}`, notification, this.#now());
    }
  }

  #emit(): void {
    this.#listener.backgroundTasks(
      this.#live.map((task) => ({ ...task, toolUseId: this.#known.get(task.id)?.toolUseId ?? null })),
    );
  }
}
