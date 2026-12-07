import { describe, expect, it } from 'vitest';
import { buildHistory as buildAll, ForkPointMissingError } from './claude-history';

const buildHistory = (...args: Parameters<typeof buildAll>) => buildAll(...args).items;

const at = (seconds: number): string => new Date(Date.UTC(2026, 11, 5, 10, 0, seconds)).toISOString();
const ms = (seconds: number): number => Date.UTC(2026, 11, 5, 10, 0, seconds);

const prompt = (uuid: string, text: string, seconds: number) => ({
  type: 'user',
  uuid,
  parent_tool_use_id: null,
  timestamp: at(seconds),
  message: { role: 'user', content: text },
});

const reply = (
  uuid: string,
  messageId: string,
  block: unknown,
  seconds: number,
  usage: object = {},
  parent: string | null = null,
) => ({
  type: 'assistant',
  uuid,
  parent_tool_use_id: parent,
  timestamp: at(seconds),
  message: { id: messageId, content: [block], usage },
});

const toolResult = (uuid: string, toolUseId: string, seconds: number, parent: string | null = null) => ({
  type: 'user',
  uuid,
  parent_tool_use_id: parent,
  timestamp: at(seconds),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'done' }] },
});

const options = { upTo: null, newId: () => 'gen' };

describe('buildHistory', () => {
  it('closes each turn with its duration and the tokens of its API messages, counted once', () => {
    const items = buildHistory(
      [
        prompt('u1', 'First', 0),
        reply('a1', 'm1', { type: 'text', text: 'One' }, 4, { input_tokens: 2, output_tokens: 5 }),
        reply('a2', 'm1', { type: 'text', text: 'Two' }, 6, { input_tokens: 2, output_tokens: 9 }),
        prompt('u2', 'Second', 60),
        reply('a3', 'm2', { type: 'text', text: 'Three' }, 75, { cache_read_input_tokens: 40, output_tokens: 1 }),
      ],
      [],
      options,
    );
    expect(items.filter((item) => item.kind === 'turn')).toEqual([
      {
        kind: 'turn',
        id: 'turn:u1',
        outcome: 'completed',
        startedAt: ms(0),
        endedAt: ms(6),
        tokens: { input: 2, cacheCreation: 0, cacheRead: 0, output: 9 },
      },
      {
        kind: 'turn',
        id: 'turn:u2',
        outcome: 'completed',
        startedAt: ms(60),
        endedAt: ms(75),
        tokens: { input: 0, cacheCreation: 0, cacheRead: 40, output: 1 },
      },
    ]);
    expect(items.map((item) => item.id)).toEqual(['u1', 'm1:0', 'm1:1', 'turn:u1', 'u2', 'm2:0', 'turn:u2']);
  });

  it('ends a turn before the compaction that follows it', () => {
    const items = buildHistory(
      [
        prompt('u1', 'First', 0),
        reply('a1', 'm1', { type: 'text', text: 'One' }, 4, { output_tokens: 5 }),
        {
          type: 'user',
          uuid: 's1',
          parent_tool_use_id: null,
          isCompactSummary: true,
          timestamp: at(30),
          message: { role: 'user', content: 'Summary of the conversation' },
        },
        prompt('c1', '<command-name>/compact</command-name>', 31),
        prompt('u2', 'Second', 60),
        reply('a2', 'm2', { type: 'text', text: 'Two' }, 65),
      ],
      [],
      options,
    );
    expect(items.map((item) => item.id)).toEqual(['u1', 'm1:0', 'turn:u1', 's1', 'u2', 'm2:0', 'turn:u2']);
    expect(items[2]).toMatchObject({ endedAt: ms(4), tokens: { output: 5 } });
  });

  it('keeps a compaction that happened while Claude worked inside the turn', () => {
    const items = buildHistory(
      [
        prompt('u1', 'First', 0),
        reply('a1', 'm1', { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }, 2),
        toolResult('r1', 't1', 3),
        {
          type: 'user',
          uuid: 's1',
          parent_tool_use_id: null,
          isCompactSummary: true,
          timestamp: at(30),
          message: { role: 'user', content: 'Summary of the conversation' },
        },
        reply('a2', 'm2', { type: 'text', text: 'Done' }, 40, { output_tokens: 3 }),
      ],
      [],
      options,
    );
    expect(items.map((item) => item.id)).toEqual(['u1', 't1', 's1', 'm2:0', 'turn:u1']);
    expect(items.at(-1)).toMatchObject({ endedAt: ms(40), tokens: { output: 3 } });
  });

  it('marks a turn the user interrupted', () => {
    const items = buildHistory(
      [
        prompt('u1', 'Count to 300', 0),
        reply('a1', 'm1', { type: 'text', text: '1, 2' }, 2),
        {
          type: 'user',
          uuid: 'u2',
          parent_tool_use_id: null,
          timestamp: at(3),
          message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
        },
      ],
      [],
      options,
    );
    expect(items.at(-1)).toMatchObject({ kind: 'turn', outcome: 'interrupted', endedAt: ms(3) });
  });

  it('keeps the messages up to the fork point and refuses a fork point that is not there', () => {
    const main = [
      prompt('u1', 'First', 0),
      reply('a1', 'm1', { type: 'text', text: 'One' }, 1),
      prompt('u2', 'Second', 2),
    ];
    expect(buildHistory(main, [], { ...options, upTo: 'a1' }).map((item) => item.id)).toEqual([
      'u1',
      'm1:0',
      'turn:u1',
    ]);
    expect(() => buildHistory(main, [], { ...options, upTo: 'gone' })).toThrow(ForkPointMissingError);
  });

  it('adds the subagents under their tool call, nested ones too, and counts their tokens in the turn', () => {
    const items = buildHistory(
      [
        prompt('u1', 'Explore', 0),
        reply('a1', 'm1', { type: 'tool_use', id: 'agent-1', name: 'Agent', input: {} }, 1, { output_tokens: 1 }),
        toolResult('r1', 'agent-1', 30),
      ],
      [
        {
          toolUseId: 'agent-2',
          depth: 2,
          messages: [reply('c1', 'm3', { type: 'text', text: 'Deep' }, 12, { output_tokens: 100 }, 'agent-2')],
        },
        {
          toolUseId: 'agent-1',
          depth: 1,
          messages: [
            reply('b1', 'm2', { type: 'tool_use', id: 'agent-2', name: 'Agent', input: {} }, 10, {}, 'agent-1'),
            reply('b2', 'm2', { type: 'tool_use', id: 'grep-1', name: 'Grep', input: {} }, 10, {}, 'agent-1'),
            toolResult('b3', 'grep-1', 11, 'agent-1'),
            toolResult('b4', 'agent-2', 20, 'agent-1'),
          ],
        },
        { toolUseId: 'elsewhere', depth: 1, messages: [reply('d1', 'm4', { type: 'text', text: 'Lost' }, 5)] },
        { toolUseId: null, depth: 1, messages: [reply('e1', 'm5', { type: 'text', text: 'Background' }, 5)] },
      ],
      options,
    );
    expect(items.map((item) => item.id)).toEqual(['u1', 'agent-1', 'turn:u1', 'agent-2', 'grep-1', 'm3:0']);
    expect(items.find((item) => item.id === 'grep-1')).toMatchObject({
      parentToolUseId: 'agent-1',
      status: 'completed',
    });
    expect(items.find((item) => item.id === 'm3:0')).toMatchObject({ parentToolUseId: 'agent-2', text: 'Deep' });
    expect(items.find((item) => item.kind === 'turn')).toMatchObject({
      endedAt: ms(30),
      tokens: { output: 101 },
    });
  });

  it('keeps the images of the tool results, keyed by their tool call', () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } };
    const history = buildAll(
      [
        prompt('u1', 'Look', 0),
        reply('a1', 'm1', { type: 'tool_use', id: 'read-1', name: 'Read', input: {} }, 1, {}),
        {
          type: 'user',
          uuid: 'r1',
          parent_tool_use_id: null,
          timestamp: ms(2),
          message: { content: [{ type: 'tool_result', tool_use_id: 'read-1', content: [image] }] },
        },
      ],
      [],
      options,
    );
    expect(history.images).toEqual(new Map([['read-1', [{ mediaType: 'image/jpeg', data: 'AAAA' }]]]));
    expect(history.items.find((item) => item.id === 'read-1')).toMatchObject({
      images: [{ mediaType: 'image/jpeg', bytes: 3 }],
    });
  });

  it('follows background tasks to their end, opens a turn on a notification and stops the unfinished ones', () => {
    const notification = (toolUseId: string, status: string, summary: string) =>
      `<task-notification>\n<task-id>t-${toolUseId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;
    const built = buildAll(
      [
        prompt('u1', 'Build it', 0),
        reply('a1', 'm1', { type: 'tool_use', id: 'bash', name: 'Bash', input: { run_in_background: true } }, 1),
        toolResult('r1', 'bash', 1),
        reply('a2', 'm2', { type: 'tool_use', id: 'test', name: 'Bash', input: { run_in_background: true } }, 2),
        toolResult('r2', 'test', 2),
        reply('a3', 'm3', { type: 'tool_use', id: 'agent', name: 'Agent', input: { run_in_background: true } }, 3),
        toolResult('r3', 'agent', 3),
        reply('a4', 'm4', { type: 'text', text: 'Waiting.' }, 4),
        {
          type: 'user',
          uuid: 'n1',
          parent_tool_use_id: null,
          timestamp: at(30),
          origin: { kind: 'task-notification' },
          message: { role: 'user', content: notification('bash', 'completed', 'Build &amp; test done') },
        },
        reply('a5', 'm5', { type: 'text', text: 'Built.' }, 32),
      ],
      [],
      {
        ...options,
        notifications: [
          { taskId: 't-test', toolUseId: 'test', status: 'failed', summary: 'exit code 1', result: null },
        ],
      },
    );
    const items = built.items;
    expect(items.map((item) => item.id)).toEqual([
      'u1',
      'bash',
      'test',
      'agent',
      'm4:0',
      'turn:u1',
      'n1',
      'm5:0',
      'turn:n1',
    ]);
    const backgroundOf = (id: string) => {
      const item = items.find((candidate) => candidate.id === id);
      return item?.kind === 'tool' ? item.background : undefined;
    };
    expect(backgroundOf('bash')).toEqual({ status: 'completed', summary: 'Build & test done' });
    expect(backgroundOf('test')).toEqual({ status: 'failed', summary: 'exit code 1' });
    expect(backgroundOf('agent')).toEqual({ status: 'stopped', summary: null });
    expect(items.find((item) => item.id === 'n1')).toEqual({
      kind: 'task',
      id: 'n1',
      toolUseId: 'bash',
      status: 'completed',
      summary: 'Build & test done',
      at: ms(30),
    });
    expect(items.find((item) => item.id === 'turn:n1')).toMatchObject({ startedAt: ms(30), endedAt: ms(32) });
  });

  it('leaves the background state off a tool whose launch failed', () => {
    const items = buildHistory(
      [
        prompt('u1', 'Run it', 0),
        reply('a1', 'm1', { type: 'tool_use', id: 'bash', name: 'Bash', input: { run_in_background: true } }, 1),
        {
          type: 'user',
          uuid: 'r1',
          parent_tool_use_id: null,
          timestamp: at(1),
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'bash', is_error: true, content: 'no' }],
          },
        },
      ],
      [],
      options,
    );
    expect(items.find((item) => item.id === 'bash')).toMatchObject({ status: 'failed', background: null });
  });
});
