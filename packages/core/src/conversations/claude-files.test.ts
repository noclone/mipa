import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  claudeConfigDir,
  fullHistoryStore,
  placeSessionIn,
  projectDirectoryName,
  projectSessionsDirectory,
  readSubagentTranscripts,
  readTaskNotifications,
  sessionDirectoriesIn,
} from './claude-files';

let configDir: string;

beforeEach(async () => {
  configDir = await mkdtemp(path.join(tmpdir(), 'mipa-claude-files-'));
});

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true });
});

const lines = (entries: unknown[]): string => `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`;

describe('readSubagentTranscripts', () => {
  it('reads every entry of each subagent file in file order, attached to the tool call that started it', async () => {
    const directory = path.join(configDir, 'projects', '-work-app', 'session-1', 'subagents');
    await mkdir(directory, { recursive: true });
    await mkdir(path.join(configDir, 'projects', '-work-other'), { recursive: true });
    await writeFile(
      path.join(directory, 'agent-a1.jsonl'),
      lines([
        { type: 'user', uuid: 'x1', message: { content: 'Look' } },
        { type: 'attachment', uuid: 'x2' },
        { type: 'assistant', uuid: 'x3', parentUuid: 'x1', message: { id: 'm1', content: [] } },
        { type: 'assistant', uuid: 'x4', parentUuid: 'x3', message: { id: 'm1', content: [] } },
        { type: 'user', uuid: 'x5', parentUuid: 'x3', message: { content: [] } },
      ]).concat('{not json\n'),
    );
    await writeFile(
      path.join(directory, 'agent-a1.meta.json'),
      JSON.stringify({ toolUseId: 'agent-call', spawnDepth: 2 }),
    );
    await writeFile(path.join(directory, 'agent-a2.jsonl'), lines([{ type: 'user', uuid: 'y1', message: {} }]));
    await writeFile(path.join(directory, 'notes.txt'), 'ignored');

    const transcripts = await readSubagentTranscripts(configDir, 'session-1', '/work/app');
    const byTool = new Map(transcripts.map((transcript) => [transcript.toolUseId, transcript]));
    expect(transcripts).toHaveLength(2);
    expect(byTool.get('agent-call')?.depth).toBe(2);
    expect(byTool.get('agent-call')?.messages).toEqual([
      { type: 'user', uuid: 'x1', message: { content: 'Look' }, parent_tool_use_id: 'agent-call' },
      {
        type: 'assistant',
        uuid: 'x3',
        parentUuid: 'x1',
        message: { id: 'm1', content: [] },
        parent_tool_use_id: 'agent-call',
      },
      {
        type: 'assistant',
        uuid: 'x4',
        parentUuid: 'x3',
        message: { id: 'm1', content: [] },
        parent_tool_use_id: 'agent-call',
      },
      { type: 'user', uuid: 'x5', parentUuid: 'x3', message: { content: [] }, parent_tool_use_id: 'agent-call' },
    ]);
    expect(byTool.get(null)).toMatchObject({ depth: 1, messages: [{ uuid: 'y1', parent_tool_use_id: null }] });
  });

  it('finds nothing for a session without subagents or without a projects folder', async () => {
    expect(await readSubagentTranscripts(configDir, 'session-1', '/work/app')).toEqual([]);
    expect(await readSubagentTranscripts(path.join(configDir, 'missing'), 'session-1', '/work/app')).toEqual([]);
  });

  it('uses CLAUDE_CONFIG_DIR when it is set, like the CLI', () => {
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: '/custom/claude' })).toBe('/custom/claude');
    expect(claudeConfigDir({})).toMatch(/\.claude$/);
  });
});

const SESSION = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const user = (n: number, parent: number | null, content: string, extra: object = {}): object => ({
  type: 'user',
  uuid: uuid(n),
  parentUuid: parent === null ? null : uuid(parent),
  sessionId: SESSION,
  message: { role: 'user', content },
  ...extra,
});

const assistant = (n: number, parent: number, text: string): object => ({
  type: 'assistant',
  uuid: uuid(n),
  parentUuid: uuid(parent),
  sessionId: SESSION,
  message: { id: `msg-${n}`, role: 'assistant', content: [{ type: 'text', text }] },
});

const boundary = (n: number, logicalParent: number, preserved: number[], anchor: number): object => ({
  type: 'system',
  subtype: 'compact_boundary',
  uuid: uuid(n),
  parentUuid: null,
  logicalParentUuid: uuid(logicalParent),
  sessionId: SESSION,
  compactMetadata: {
    trigger: 'manual',
    preservedSegment: { headUuid: uuid(preserved[0] ?? 0), anchorUuid: uuid(anchor), tailUuid: uuid(logicalParent) },
    preservedMessages: { anchorUuid: uuid(anchor), uuids: preserved.map(uuid), allUuids: preserved.map(uuid) },
  },
});

const writeSession = async (entries: object[]): Promise<void> => {
  const directory = path.join(configDir, 'projects', '-work-app');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${SESSION}.jsonl`), lines(entries));
};

const historyUuids = async (): Promise<string[]> =>
  (await getSessionMessages(SESSION, { sessionStore: fullHistoryStore(configDir, '/work/app') })).map(
    (message) => message.uuid,
  );

describe('fullHistoryStore', () => {
  it('keeps the conversation from before a compaction, in the order it happened', async () => {
    await writeSession([
      user(1, null, 'first'),
      assistant(2, 1, 'one'),
      user(3, 2, 'second'),
      assistant(4, 3, 'two'),
      boundary(5, 4, [3, 4], 6),
      user(6, 5, 'summary', { isCompactSummary: true }),
      user(7, 6, 'third'),
      assistant(8, 7, 'three'),
    ]);
    expect(await historyUuids()).toEqual([1, 2, 3, 4, 6, 7, 8].map(uuid));
  });

  it('links a compaction to the last message written before it when its logical parent comes later', async () => {
    await writeSession([
      user(1, null, 'first'),
      assistant(2, 1, 'one'),
      boundary(5, 7, [1, 2, 7], 6),
      user(6, 5, 'summary', { isCompactSummary: true }),
      { type: 'attachment', uuid: uuid(7), parentUuid: uuid(6), sessionId: SESSION, attachment: { type: 'date' } },
      user(8, 7, 'second'),
      assistant(9, 8, 'two'),
    ]);
    expect(await historyUuids()).toEqual([1, 2, 6, 8, 9].map(uuid));
  });

  it('finds no session that is not on disk, and refuses writes', async () => {
    const store = fullHistoryStore(configDir, '/work/app');
    expect(await store.load({ projectKey: 'work', sessionId: SESSION })).toBeNull();
    await expect(store.append({ projectKey: 'work', sessionId: SESSION }, [])).rejects.toThrow('read-only');
  });
});

describe('a session copied into another project', () => {
  const place = async (folder: string, entries: object[], agent: string): Promise<void> => {
    const directory = path.join(configDir, 'projects', folder);
    await mkdir(path.join(directory, SESSION, 'subagents'), { recursive: true });
    await writeFile(path.join(directory, `${SESSION}.jsonl`), lines(entries));
    await writeFile(
      path.join(directory, SESSION, 'subagents', `agent-${agent}.jsonl`),
      lines([{ type: 'user', uuid: agent, message: {} }]),
    );
  };

  beforeEach(async () => {
    await place('-work-app', [user(1, null, 'first'), assistant(2, 1, 'one')], 'old');
    await place(
      '-work-moved',
      [user(1, null, 'first'), assistant(2, 1, 'one'), user(3, 2, 'second'), assistant(4, 3, 'two')],
      'new',
    );
  });

  it("reads the copy in the conversation's own folder, not the one it was moved from", async () => {
    const messages = await getSessionMessages(SESSION, { sessionStore: fullHistoryStore(configDir, '/work/moved') });
    expect(messages.map((message) => message.uuid)).toEqual([1, 2, 3, 4].map(uuid));
    const subagents = await readSubagentTranscripts(configDir, SESSION, '/work/moved');
    expect(subagents.map((transcript) => transcript.messages[0])).toMatchObject([{ uuid: 'new' }]);
  });

  it('falls back on another folder when its own folder has no copy', async () => {
    const messages = await getSessionMessages(SESSION, {
      sessionStore: fullHistoryStore(configDir, '/work/elsewhere'),
    });
    expect(messages.length).toBeGreaterThan(0);
    expect(await readSubagentTranscripts(configDir, SESSION, '/work/elsewhere')).toHaveLength(1);
  });
});

describe('readTaskNotifications', () => {
  const notification = (toolUseId: string, status: string) =>
    `<task-notification>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>${toolUseId} ${status}</summary>\n</task-notification>`;

  it('reads the notifications that opened a turn and those queued into a running one, in file order', async () => {
    await writeSession([
      user(1, null, 'first'),
      {
        type: 'attachment',
        uuid: uuid(2),
        parentUuid: uuid(1),
        sessionId: SESSION,
        attachment: {
          type: 'queued_command',
          prompt: notification('bash', 'failed'),
          origin: { kind: 'task-notification' },
        },
      },
      {
        type: 'attachment',
        uuid: uuid(3),
        parentUuid: uuid(2),
        sessionId: SESSION,
        attachment: { type: 'queued_command', prompt: 'a message the user queued' },
      },
      user(4, 3, notification('agent', 'completed'), { origin: { kind: 'task-notification' } }),
      user(5, 4, notification('fake', 'completed')),
    ]);
    expect(await readTaskNotifications(configDir, SESSION, '/work/app')).toEqual([
      { taskId: null, toolUseId: 'bash', status: 'failed', summary: 'bash failed', result: null },
      { taskId: null, toolUseId: 'agent', status: 'completed', summary: 'agent completed', result: null },
    ]);
  });

  it('finds none for a session that is not on disk', async () => {
    expect(await readTaskNotifications(configDir, SESSION, '/work/app')).toEqual([]);
  });
});

describe('projectDirectoryName', () => {
  it("names a project's session folder like Claude Code", () => {
    expect(projectDirectoryName('/home/me/dev/mipa')).toBe('-home-me-dev-mipa');
    expect(projectDirectoryName('/home/me/été/projet')).toBe('-home-me--t--projet');
    const long = projectDirectoryName(`/tmp/x/${'very-long-folder-name/'.repeat(12)}end`);
    expect(long).toHaveLength(207);
    expect(long.endsWith('-bo36h5')).toBe(true);
  });
});

describe('placeSessionIn', () => {
  it("copies a session and its companion folder into the project's session folder, once", async () => {
    const scratch = path.join(configDir, 'work', 'scratch');
    const target = path.join(configDir, 'work', 'project');
    await mkdir(scratch, { recursive: true });
    await mkdir(target, { recursive: true });
    const source = projectSessionsDirectory(configDir, scratch);
    await mkdir(path.join(source, 'session-1', 'subagents'), { recursive: true });
    await writeFile(path.join(source, 'session-1.jsonl'), 'transcript\n');
    await writeFile(path.join(source, 'session-1', 'subagents', 'agent-a.jsonl'), 'sub\n');

    expect(placeSessionIn(configDir, 'session-1', target)).toBe('copied');
    const placed = projectSessionsDirectory(configDir, target);
    expect(await readFile(path.join(placed, 'session-1.jsonl'), 'utf8')).toBe('transcript\n');
    expect(await readFile(path.join(placed, 'session-1', 'subagents', 'agent-a.jsonl'), 'utf8')).toBe('sub\n');
    expect(await readFile(path.join(source, 'session-1.jsonl'), 'utf8')).toBe('transcript\n');

    await writeFile(path.join(placed, 'session-1.jsonl'), 'continued\n');
    expect(placeSessionIn(configDir, 'session-1', target)).toBe('present');
    expect(await readFile(path.join(placed, 'session-1.jsonl'), 'utf8')).toBe('continued\n');
    expect(placeSessionIn(configDir, 'session-1', scratch)).toBe('present');
    expect(placeSessionIn(configDir, 'unknown', target)).toBe('missing');
  });
});

describe('sessionDirectoriesIn', () => {
  it('finds the working directories of the sessions kept for the folders right inside a folder', async () => {
    const folder = path.join(configDir, 'trees', 'app');
    const write = async (directory: string, entries: unknown[]): Promise<void> => {
      const sessions = projectSessionsDirectory(configDir, directory);
      await mkdir(sessions, { recursive: true });
      await writeFile(path.join(sessions, 'session.jsonl'), lines(entries));
    };
    await write(path.join(folder, 'krill'), [{ type: 'mode' }, { type: 'user', cwd: path.join(folder, 'krill') }]);
    await write(path.join(folder, 'capelin'), [{ type: 'user', cwd: path.join(folder, 'capelin') }]);
    await write(path.join(folder, 'capelin', 'docs'), [{ type: 'user', cwd: path.join(folder, 'capelin', 'docs') }]);
    await write(`${folder}-history`, [{ type: 'user', cwd: `${folder}-history` }]);
    await write(path.join(`${folder}-history`, 'prawn'), [
      { type: 'user', cwd: path.join(`${folder}-history`, 'prawn') },
    ]);
    await write(path.join(folder, 'empty'), [{ type: 'mode' }]);

    expect(await sessionDirectoriesIn(configDir, folder)).toEqual([
      path.join(folder, 'capelin'),
      path.join(folder, 'krill'),
    ]);
    expect(await sessionDirectoriesIn(configDir, path.join(configDir, 'nowhere'))).toEqual([]);
  });
});
