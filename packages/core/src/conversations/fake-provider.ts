import type { EffortLevel, McpServer, PermissionMode } from '@mipa/protocol';
import type {
  AgentProvider,
  FileRewind,
  Prompt,
  PromptDelivery,
  ProviderListener,
  ProviderSession,
  ProviderSessionOptions,
} from './provider';

export interface FakeSession {
  readonly options: ProviderSessionOptions;
  readonly listener: ProviderListener;
  readonly prompts: Prompt[];
  readonly messageIds: string[];
  readonly deliveries: PromptDelivery[];
  readonly calls: string[];
  closed: boolean;
}

export const FILES_REWOUND: FileRewind = {
  canRewind: true,
  error: null,
  filesChanged: ['/work/app/a.txt'],
  insertions: 1,
  deletions: 2,
};

export class FakeProvider implements AgentProvider {
  readonly sessions: FakeSession[] = [];
  history: AgentProvider['history'] = async () => ({ items: [], images: new Map() });
  forkPoint: AgentProvider['forkPoint'] = async () => null;
  latestForkPoint: AgentProvider['latestForkPoint'] = async () => null;
  mcp: McpServer[] = [];
  mcpSignInUrl: string | null = 'https://auth.example.com/authorize';
  listSessions: AgentProvider['listSessions'] = async () => [];
  listSessionsIn: AgentProvider['listSessionsIn'] = async () => [];
  sessionInfo: AgentProvider['sessionInfo'] = async () => null;
  fileRewind: FileRewind = FILES_REWOUND;

  open(options: ProviderSessionOptions, listener: ProviderListener): ProviderSession {
    const session: FakeSession = {
      options,
      listener,
      prompts: [],
      messageIds: [],
      deliveries: [],
      calls: [],
      closed: false,
    };
    this.sessions.push(session);
    return {
      prompt: (prompt, messageId, delivery) => {
        session.prompts.push(prompt);
        session.messageIds.push(messageId);
        session.deliveries.push(delivery);
      },
      rewindFiles: async (messageId, dryRun) => {
        session.calls.push(`${dryRun ? 'preview' : 'rewind'}:${messageId}`);
        return this.fileRewind;
      },
      interrupt: async () => {
        session.calls.push('interrupt');
      },
      setModel: async (model) => {
        session.calls.push(`model:${model}`);
      },
      setEffort: async (effort: EffortLevel | null) => {
        session.calls.push(`effort:${effort}`);
      },
      setPermissionMode: async (mode: PermissionMode) => {
        session.calls.push(`mode:${mode}`);
      },
      mcpServers: async () => this.mcp,
      toggleMcp: async (name, enabled) => {
        session.calls.push(`mcp:${name}:${enabled ? 'on' : 'off'}`);
      },
      reconnectMcp: async (name) => {
        session.calls.push(`mcp:${name}:reconnect`);
      },
      signInMcp: async (name) => {
        session.calls.push(`mcp:${name}:signIn`);
        return this.mcpSignInUrl;
      },
      close: () => {
        session.closed = true;
      },
    };
  }

  get last(): FakeSession {
    const session = this.sessions.at(-1);
    if (session === undefined) {
      throw new Error('no session was opened');
    }
    return session;
  }
}
