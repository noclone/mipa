import type { McpServer } from '@mipa/protocol';

export interface SummarySegment {
  readonly text: string;
  readonly tone: 'muted' | 'warning';
}

export const summarySegments = (servers: readonly McpServer[]): SummarySegment[] => {
  if (servers.length === 0) {
    return [{ text: 'None set up for this chat', tone: 'muted' }];
  }
  const count = (state: McpServer['state']): number => servers.filter((server) => server.state === state).length;
  const connected = count('connected');
  const needSignIn = count('needsAuth');
  const failed = count('failed');
  return [
    ...(connected === 0 ? [] : [{ text: `${connected} connected`, tone: 'muted' as const }]),
    ...(needSignIn === 0
      ? []
      : [{ text: `${needSignIn} ${needSignIn === 1 ? 'needs' : 'need'} sign-in`, tone: 'warning' as const }]),
    ...(failed === 0 ? [] : [{ text: `${failed} failed`, tone: 'muted' as const }]),
  ];
};

const SOURCE_LABELS: Record<string, string> = {
  claudeai: 'claude.ai',
  project: 'Project',
  local: 'Local',
  user: 'User',
  dynamic: 'Session',
  plugin: 'Plugin',
};

export const sourceLabel = (source: string | null): string | null => {
  if (source === null) {
    return null;
  }
  return SOURCE_LABELS[source] ?? `${source.charAt(0).toUpperCase()}${source.slice(1)}`;
};

export interface ServerGroup {
  readonly label: string | null;
  readonly servers: readonly McpServer[];
}

export const groupServers = (servers: readonly McpServer[]): ServerGroup[] => {
  const groups = new Map<string | null, McpServer[]>();
  for (const server of servers) {
    const list = groups.get(server.source) ?? [];
    list.push(server);
    groups.set(server.source, list);
  }
  return [...groups].map(([source, list]) => ({ label: sourceLabel(source), servers: list }));
};

export const displayName = (server: McpServer): string =>
  server.source === 'claudeai' && server.name.startsWith('claude.ai ')
    ? server.name.slice('claude.ai '.length)
    : server.name;

export const statusText = (server: McpServer, signingIn: ReadonlySet<string> = new Set()): string => {
  switch (server.state) {
    case 'connected':
      return server.toolCount === 1 ? '1 tool' : `${server.toolCount} tools`;
    case 'pending':
      return 'Connecting…';
    case 'needsAuth':
      return signingIn.has(server.name) ? 'Waiting for sign-in in your browser…' : 'Needs sign-in';
    case 'failed':
      return server.error === null || server.error === '' ? 'Failed' : `Failed: ${firstLine(server.error)}`;
    case 'disabled':
      return 'Disabled';
  }
};

const MAX_ERROR = 300;

const firstLine = (text: string): string => (text.split('\n')[0] ?? '').slice(0, MAX_ERROR);

export const POLL_FIRST_MS = 2000;
export const POLL_GROWTH = 1.5;
export const POLL_MAX_MS = 15000;
export const POLL_GIVE_UP_MS = 5 * 60 * 1000;

export const nextPollDelay = (previous: number | null): number =>
  previous === null ? POLL_FIRST_MS : Math.min(POLL_MAX_MS, previous * POLL_GROWTH);

export const needsPolling = (servers: readonly McpServer[], signingIn: ReadonlySet<string> = new Set()): boolean =>
  servers.some((server) => server.state === 'pending' || (server.state === 'needsAuth' && signingIn.has(server.name)));

export const stillSigningIn = (servers: readonly McpServer[], signingIn: ReadonlySet<string>): Set<string> =>
  new Set(
    servers.filter((server) => server.state === 'needsAuth' && signingIn.has(server.name)).map((server) => server.name),
  );
