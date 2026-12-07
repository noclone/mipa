import type { Conversation, ConversationStatus } from '@mipa/protocol';

export type RemoteControlTone = 'off' | 'pending' | 'online' | 'problem';

export interface RemoteControlView {
  readonly enabled: boolean;
  readonly tone: RemoteControlTone;
  readonly label: string;
}

const OFF: RemoteControlView = {
  enabled: false,
  tone: 'off',
  label: 'Control this conversation from the Claude app on your phone',
};

export const remoteControlView = (conversation: Conversation | null, status: ConversationStatus): RemoteControlView => {
  if (conversation === null || conversation.remoteControlSessionId === null) {
    return status.remoteControl?.state === 'connecting'
      ? { enabled: false, tone: 'pending', label: 'Creating the session in the Claude app…' }
      : OFF;
  }
  const remote = status.remoteControl;
  const detail = remote?.error === null || remote?.error === undefined ? '' : `: ${remote.error}`;
  switch (remote?.state) {
    case 'online':
      return {
        enabled: true,
        tone: 'online',
        label: 'Open in the Claude app on your phone (Code tab). Click to stop.',
      };
    case 'needsLogin':
      return { enabled: true, tone: 'problem', label: `Waiting for a claude.ai login${detail}. Click to stop.` };
    case 'replaced':
      return { enabled: true, tone: 'problem', label: `Disconnected${detail}. Click to stop.` };
    case 'failed':
      return { enabled: true, tone: 'problem', label: `Remote control failed${detail}. Click to stop.` };
    default:
      return { enabled: true, tone: 'pending', label: `Connecting to the Claude app${detail}… Click to stop.` };
  }
};
