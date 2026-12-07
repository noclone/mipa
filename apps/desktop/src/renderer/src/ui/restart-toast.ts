import type { RestartReport } from '@mipa/protocol';
import { type Ref, ref } from 'vue';

export const FINISHED_HIDE_MS = 8000;

export const reportKey = (report: RestartReport): string =>
  report.agents
    .map((agent) => `${agent.conversationId}:${agent.stoppedAt}`)
    .sort()
    .join('|');

export interface RestartToastState {
  readonly shown: Ref<boolean>;
  readonly details: Ref<boolean>;
  follow(report: RestartReport): void;
  open(): void;
  close(): void;
}

export const createRestartToastState = (): RestartToastState => {
  const shown = ref(false);
  const details = ref(false);
  let seen = '';
  return {
    shown,
    details,
    follow: (report) => {
      const key = reportKey(report);
      if (key === '') {
        shown.value = false;
      } else if (key !== seen) {
        shown.value = true;
        details.value = false;
      }
      seen = key;
    },
    open: () => {
      shown.value = true;
    },
    close: () => {
      shown.value = false;
    },
  };
};

export const restartToast = createRestartToastState();
