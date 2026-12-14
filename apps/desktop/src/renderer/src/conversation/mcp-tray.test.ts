import type { McpServer } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  displayName,
  groupServers,
  needsPolling,
  nextPollDelay,
  POLL_MAX_MS,
  statusText,
  stillSigningIn,
  summarySegments,
} from './mcp-tray';

const server = (overrides: Partial<McpServer>): McpServer => ({
  name: 'docs',
  state: 'connected',
  error: null,
  toolCount: 3,
  source: 'user',
  ...overrides,
});

describe('summarySegments', () => {
  it('counts connected, sign-in and failed servers like Orca, leaving zero counts out', () => {
    expect(
      summarySegments([
        server({}),
        server({ name: 'a', state: 'needsAuth' }),
        server({ name: 'b', state: 'failed' }),
        server({ name: 'c', state: 'disabled' }),
      ]),
    ).toEqual([
      { text: '1 connected', tone: 'muted' },
      { text: '1 needs sign-in', tone: 'warning' },
      { text: '1 failed', tone: 'muted' },
    ]);
    expect(summarySegments([server({ state: 'needsAuth' }), server({ name: 'x', state: 'needsAuth' })])).toEqual([
      { text: '2 need sign-in', tone: 'warning' },
    ]);
    expect(summarySegments([])).toEqual([{ text: 'None set up for this chat', tone: 'muted' }]);
  });
});

describe('groupServers', () => {
  it('groups by source in first-seen order with Orca labels', () => {
    const groups = groupServers([
      server({ name: 'a', source: 'project' }),
      server({ name: 'b', source: 'claudeai' }),
      server({ name: 'c', source: 'project' }),
      server({ name: 'd', source: 'dynamic' }),
      server({ name: 'e', source: 'enterprise' }),
      server({ name: 'f', source: null }),
    ]);
    expect(groups.map((group) => [group.label, group.servers.map((entry) => entry.name)])).toEqual([
      ['Project', ['a', 'c']],
      ['claude.ai', ['b']],
      ['Session', ['d']],
      ['Enterprise', ['e']],
      [null, ['f']],
    ]);
  });
});

describe('statusText and displayName', () => {
  it('describes each state and strips the claude.ai prefix of connectors', () => {
    expect(statusText(server({ toolCount: 1 }))).toBe('1 tool');
    expect(statusText(server({ state: 'pending' }))).toBe('Connecting…');
    expect(statusText(server({ state: 'needsAuth' }))).toBe('Needs sign-in');
    expect(statusText(server({ state: 'needsAuth' }), new Set(['docs']))).toBe('Waiting for sign-in in your browser…');
    expect(statusText(server({ state: 'needsAuth' }), new Set(['other']))).toBe('Needs sign-in');
    expect(statusText(server({ state: 'failed', error: 'refused\nstack' }))).toBe('Failed: refused');
    expect(statusText(server({ state: 'failed', error: null }))).toBe('Failed');
    expect(statusText(server({ state: 'disabled' }))).toBe('Disabled');
    expect(displayName(server({ name: 'claude.ai Gmail', source: 'claudeai' }))).toBe('Gmail');
    expect(displayName(server({ name: 'claude.ai Gmail', source: 'user' }))).toBe('claude.ai Gmail');
  });
});

describe('polling', () => {
  it('polls while a server connects, backing off up to 15 s', () => {
    expect(needsPolling([server({ state: 'pending' })])).toBe(true);
    expect(needsPolling([server({})])).toBe(false);
    expect(nextPollDelay(null)).toBe(2000);
    expect(nextPollDelay(2000)).toBe(3000);
    expect(nextPollDelay(14000)).toBe(POLL_MAX_MS);
  });

  it('polls while a sign-in started from the tray waits for the browser', () => {
    expect(needsPolling([server({ state: 'needsAuth' })])).toBe(false);
    expect(needsPolling([server({ state: 'needsAuth' })], new Set(['docs']))).toBe(true);
    expect(needsPolling([server({})], new Set(['docs']))).toBe(false);
  });

  it('keeps waiting only for the servers that still need a sign-in', () => {
    expect(
      stillSigningIn(
        [
          server({ name: 'a', state: 'needsAuth' }),
          server({ name: 'b', state: 'connected' }),
          server({ name: 'c', state: 'needsAuth' }),
        ],
        new Set(['a', 'b', 'gone']),
      ),
    ).toEqual(new Set(['a']));
  });
});
