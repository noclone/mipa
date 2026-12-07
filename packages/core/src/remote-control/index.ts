import { unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { claudeConfigDir, fullHistoryStore } from '../conversations/claude-files';
import type { BridgeClient } from './bridge-client';
import { credentialsPath, readAccessToken } from './claude-login';
import { RemoteControl, type RemoteConversations } from './remote-control';
import { SdkBridgeClient } from './sdk-bridge-client';
import { FileSequenceStore } from './sequence-store';

export type { BridgeClient } from './bridge-client';
export { RemoteControl, type RemoteConversations } from './remote-control';

const LOGIN_POLL_MS = 5_000;

export interface RemoteControlSetup {
  readonly stateDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  conversations(): RemoteConversations;
  log(message: string): void;
  readonly client?: BridgeClient;
}

export const createRemoteControl = async (setup: RemoteControlSetup): Promise<RemoteControl> => {
  const configDir = claudeConfigDir(setup.env);
  const store = fullHistoryStore(configDir);
  const loginFile = credentialsPath(configDir);
  return new RemoteControl({
    client: setup.client ?? new SdkBridgeClient({ accessToken: () => readAccessToken(configDir) }),
    sequences: await FileSequenceStore.open(path.join(setup.stateDir, 'remote-control.json')),
    conversations: setup.conversations,
    transcript: (sessionId) => getSessionMessages(sessionId, { sessionStore: store }),
    watchLogin: (changed) => {
      const listener = (): void => changed();
      watchFile(loginFile, { interval: LOGIN_POLL_MS, persistent: false }, listener);
      return () => unwatchFile(loginFile, listener);
    },
    log: setup.log,
  });
};
