import type { ClaudeUsage, RestartAgent, RestartReport, UsageWindow } from '@mipa/protocol';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const untilReset = (resetsAt: number, now: number): string => {
  const left = resetsAt - now;
  if (left <= 0) {
    return 'now';
  }
  if (left < HOUR) {
    return `${Math.max(1, Math.round(left / MINUTE))}m`;
  }
  if (left < DAY) {
    const hours = Math.floor(left / HOUR);
    const minutes = Math.round((left - hours * HOUR) / MINUTE);
    return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  }
  const days = Math.floor(left / DAY);
  const hours = Math.round((left - days * DAY) / HOUR);
  return hours === 0 ? `${days}d` : `${days}d ${hours}h`;
};

export const roundedPercent = (value: number): number => Math.round(Math.min(100, Math.max(0, value)));

export const headlineWindow = (usage: ClaudeUsage): UsageWindow | null =>
  usage.windows.reduce<UsageWindow | null>(
    (highest, window) => (highest === null || window.usedPercent > highest.usedPercent ? window : highest),
    null,
  );

export const WINDOW_LABELS: Record<UsageWindow['kind'], string> = { session: '5h', weekly: 'Weekly' };

export const windowOrder = (usage: ClaudeUsage): UsageWindow[] =>
  [...usage.windows].sort((left, right) => (left.kind === right.kind ? 0 : left.kind === 'session' ? -1 : 1));

export type UsageTone = 'healthy' | 'warning' | 'urgent';

export const usageTone = (percent: number): UsageTone =>
  percent >= 90 ? 'urgent' : percent >= 80 ? 'warning' : 'healthy';

export const headlineTitle = (window: UsageWindow, now: number): string =>
  `Claude${window.resetsAt === null ? '' : ` ${untilReset(window.resetsAt, now)}`} ${roundedPercent(window.usedPercent)}% used`;

export const updatedText = (updatedAt: number, now: number): string => {
  const elapsed = now - updatedAt;
  if (elapsed < MINUTE) {
    return 'Updated just now';
  }
  if (elapsed < HOUR) {
    return `Updated ${Math.floor(elapsed / MINUTE)}m ago`;
  }
  return `Updated ${Math.floor(elapsed / HOUR)}h ago`;
};

export type AttentionKind = 'resume' | 'resuming' | 'failed' | 'resumed';

export interface Attention {
  readonly kind: AttentionKind;
  readonly count: string;
  readonly label: string;
  readonly dot: boolean;
}

const agents = (count: number): string => (count === 1 ? `${count} agent` : `${count} agents`);

const isPending = (agent: RestartAgent): boolean => agent.state === 'stopped' || agent.state === 'needsYou';

export const attentionOf = (report: RestartReport): Attention | null => {
  const pending = report.agents.filter(isPending).length;
  const resuming = report.agents.filter((agent) => agent.state === 'resuming').length;
  const failed = report.agents.filter((agent) => agent.state === 'failed').length;
  const resumed = report.agents.filter((agent) => agent.state === 'resumed').length;
  const withDot = (attention: Omit<Attention, 'dot'>, dot: boolean): Attention => ({
    ...attention,
    dot,
    label: dot ? `${attention.label}, more waiting` : attention.label,
  });
  if (pending > 0) {
    return withDot({ kind: 'resume', count: String(pending), label: `${agents(pending)} to resume` }, failed > 0);
  }
  if (resuming > 0) {
    const total = resuming + resumed + failed;
    const done = resumed + failed;
    return withDot(
      { kind: 'resuming', count: `${done}/${total}`, label: `Resuming agents ${done}/${total}` },
      failed > 0,
    );
  }
  if (failed > 0) {
    return withDot({ kind: 'failed', count: String(failed), label: `${agents(failed)} failed to resume` }, false);
  }
  if (resumed > 0) {
    return withDot({ kind: 'resumed', count: String(resumed), label: `${agents(resumed)} resumed` }, false);
  }
  return null;
};

export const hostStatus = (report: RestartReport): string => {
  const attention = attentionOf(report);
  if (attention === null) {
    return '';
  }
  switch (attention.kind) {
    case 'resume':
      return attention.count;
    case 'resuming':
      return `Resuming ${attention.count}`;
    case 'failed':
      return `${attention.count} failed`;
    case 'resumed':
      return `${attention.count} resumed`;
  }
};

export type RestartToastPhase = 'offer' | 'resuming' | 'finished';

export const toastPhase = (report: RestartReport): RestartToastPhase => {
  if (report.agents.some((agent) => agent.state === 'resuming')) {
    return 'resuming';
  }
  return report.agents.some(isPending) ? 'offer' : 'finished';
};

const CAUSES: Record<RestartAgent['cause'], string> = {
  quit: 'when mipa closed',
  crash: 'when mipa stopped unexpectedly',
  reboot: 'when your computer restarted',
};

export const toastTitle = (report: RestartReport): string => {
  const total = report.agents.length;
  const phase = toastPhase(report);
  const pending = report.agents.filter(isPending);
  if (phase === 'offer') {
    const cause = pending[0]?.cause ?? 'quit';
    return `${agents(pending.length)} stopped ${CAUSES[cause]}.`;
  }
  if (phase === 'resuming') {
    const running = report.agents.filter((agent) => agent.state === 'resuming');
    return running.length === 1 && running[0] !== undefined
      ? `Resuming ${running[0].name}…`
      : `Resuming ${agents(running.length)}…`;
  }
  const failed = report.agents.filter((agent) => agent.state === 'failed');
  if (failed.length > 0) {
    return failed.length === 1 && total === 1 && failed[0] !== undefined
      ? `Couldn’t resume ${failed[0].name}`
      : `Couldn’t resume ${failed.length} of ${total}`;
  }
  const only = report.agents[0];
  return total === 1 && only !== undefined ? `Resumed ${only.name}` : `Resumed ${agents(total)}`;
};

export const STATE_LABELS: Record<RestartAgent['state'], string> = {
  stopped: 'Stopped',
  resuming: 'Resuming',
  resumed: 'Resumed',
  needsYou: 'Needs you',
  failed: 'Couldn’t resume',
};
