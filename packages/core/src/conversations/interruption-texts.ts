import type { StopCause, Waiting } from './interruptions';

export const machineLabel = (platform: NodeJS.Platform): string => {
  switch (platform) {
    case 'linux':
      return 'Local Linux';
    case 'darwin':
      return 'Local Mac';
    case 'win32':
      return 'Local Windows';
    default:
      return 'This computer';
  }
};

export const stopNotice = (cause: StopCause, machine: string): string => {
  switch (cause) {
    case 'quit':
      return `mipa on ${machine} was closed while this response was in progress.`;
    case 'crash':
      return `mipa on ${machine} stopped unexpectedly while this response was in progress.`;
    case 'reboot':
      return `${machine} restarted while this response was in progress.`;
  }
};

const RESUME =
  "mipa restarted. Resume the original unfinished user task with existing commitments and authorization. Check what's completed or still running before repeating actions. Recover needed interrupted work, re-ask only necessary unanswered questions, and continue until done or genuinely blocked.";

const UNANSWERED_QUESTION =
  "Your question to the user was still waiting for an answer when mipa stopped. A tool result saying the user doesn't want to proceed came from that shutdown, not from the user. Treat the question as unanswered and ask it again if you still need the answer.";

export const continuationPrompt = (waiting: Waiting | null): string =>
  waiting?.kind === 'question' ? `${RESUME}\n\n${UNANSWERED_QUESTION}` : RESUME;

export const CONTINUED = 'mipa asked this agent to continue after a restart. Your own prompt was not re-sent.';

export const CONTINUE_REFUSED = "mipa couldn't continue this chat after the restart. Send a message to continue it.";

export const CONTINUE_FAILED = "Couldn't continue this chat. Try again, or send a message.";

export const NOT_INTERRUPTED = 'This chat has nothing left to continue.';
