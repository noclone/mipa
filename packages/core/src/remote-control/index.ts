import { unwatchFile, watchFile } from 'node:fs';
import path from 'node:path';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { claudeConfigDir, fullHistoryStore } from '../conversations/claude-files';
import type { BridgeClient } from './bridge-client';
import { credentialsPath, readAccessToken } from './claude-login';
import type { PhoneFiles } from './phone-files';
import { ClaudeAiFiles } from './phone-files';
import { RemoteControl, type RemoteConversations } from './remote-control';
import { BRIDGE_BASE_URL, SdkBridgeClient } from './sdk-bridge-client';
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
  readonly files?: PhoneFiles;
}

export const createRemoteControl = async (setup: RemoteControlSetup): Promise<RemoteControl> => {
  const configDir = claudeConfigDir(setup.env);
  const loginFile = credentialsPath(configDir);
  const accessToken = (): Promise<string | null> => readAccessToken(configDir);
  return new RemoteControl({
    client: setup.client ?? new SdkBridgeClient({ accessToken }),
    files: setup.files ?? new ClaudeAiFiles({ accessToken, baseUrl: BRIDGE_BASE_URL }),
    sequences: await FileSequenceStore.open(path.join(setup.stateDir, 'remote-control.json')),
    conversations: setup.conversations,
    transcript: ({ sessionId, directory }) =>
      getSessionMessages(sessionId, { sessionStore: fullHistoryStore(configDir, directory) }),
    watchLogin: (changed) => {
      const listener = (): void => changed();
      watchFile(loginFile, { interval: LOGIN_POLL_MS, persistent: false }, listener);
      return () => unwatchFile(loginFile, listener);
    },
    log: setup.log,
  });
};
