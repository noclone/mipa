import { describe, expect, it } from 'vitest';
import { ClaudeTranscript, isInterruptedMarker } from './claude-transcript';
import type { ProviderUpdate } from './provider';

const run = (source: 'live' | 'history', messages: unknown[]): ProviderUpdate[] => {
  const updates: ProviderUpdate[] = [];
  let counter = 0;
  const transcript = new ClaudeTranscript((update) => updates.push(update), {
    source,
    newId: () => `gen-${++counter}`,
  });
  for (const message of messages) {
    transcript.consume(message);
  }
  return updates;
};

const assistant = (id: string, block: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'assistant',
  uuid: `u-${id}`,
  parent_tool_use_id: null,
  message: { id, content: [block] },
  ...extra,
});
const user = (uuid: string, content: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  uuid,
  parent_tool_use_id: null,
  message: { role: 'user', content },
  ...extra,
});
const stream = (event: unknown) => ({ type: 'stream_event', parent_tool_use_id: null, event });

describe('ClaudeTranscript, live', () => {
  it('streams text deltas into an item, then settles it with the complete block', () => {
    const updates = run('live', [
      stream({ type: 'message_start', message: { id: 'm1' } }),
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } }),
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }),
      assistant('m1', { type: 'text', text: 'Hello' }),
    ]);
    expect(updates).toEqual([
      { type: 'item', item: { kind: 'assistant', id: 'm1:0', parentToolUseId: null, text: '' } },
      { type: 'textDelta', itemId: 'm1:0', text: 'Hel' },
      { type: 'textDelta', itemId: 'm1:0', text: 'lo' },
      { type: 'item', item: { kind: 'assistant', id: 'm1:0', parentToolUseId: null, text: 'Hello' } },
    ]);
  });

  it('numbers the blocks of one message in order, as the stream does', () => {
    const updates = run('live', [
      assistant('m1', { type: 'thinking', thinking: 'plan' }),
      assistant('m1', { type: 'tool_use', id: 'tool-1', name: 'Write', input: { file_path: '/a' } }),
      user('u1', [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'written' }]),
      assistant('m2', { type: 'text', text: 'Done' }),
    ]);
    expect(updates.map((update) => (update.type === 'item' ? update.item : update))).toEqual([
      { kind: 'thinking', id: 'm1:0', parentToolUseId: null, text: 'plan' },
      {
        kind: 'tool',
        id: 'tool-1',
        parentToolUseId: null,
        name: 'Write',
        input: { file_path: '/a' },
        status: 'running',
        output: null,
        images: [],
        background: null,
      },
      {
        kind: 'tool',
        id: 'tool-1',
        parentToolUseId: null,
        name: 'Write',
        input: { file_path: '/a' },
        status: 'completed',
        output: 'written',
        images: [],
        background: null,
      },
      { kind: 'assistant', id: 'm2:0', parentToolUseId: null, text: 'Done' },
    ]);
  });

  it('marks a failed tool, joins text outputs, and truncates long ones', () => {
    const updates = run('live', [
      assistant('m1', { type: 'tool_use', id: 't1', name: 'Bash', input: {} }),
      user('u1', [
        {
          type: 'tool_result',
          tool_use_id: 't1',
          is_error: true,
          content: [{ type: 'text', text: 'a' }, { type: 'image' }],
        },
      ]),
      assistant('m2', { type: 'tool_use', id: 't2', name: 'Read', input: {} }),
      user('u2', [{ type: 'tool_result', tool_use_id: 't2', content: 'x'.repeat(30_000) }]),
    ]);
    const tools = updates.flatMap((update) =>
      update.type === 'item' && update.item.kind === 'tool' ? [update.item] : [],
    );
    expect(tools[1]).toMatchObject({ status: 'failed', output: 'a\n[non-text output]' });
    expect(tools[3]?.output).toHaveLength(20_000);
  });

  it('keeps the images of a tool result apart, and lists them on the tool call', () => {
    const png = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } };
    const svg = { type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: 'PHN2Zz4=' } };
    const updates = run('live', [
      assistant('m1', { type: 'tool_use', id: 't1', name: 'Read', input: {} }),
      user('u1', [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'shot' }, png, svg] }]),
    ]);
    expect(updates.slice(1)).toEqual([
      { type: 'images', itemId: 't1', images: [{ mediaType: 'image/png', data: 'aGVsbG8=' }] },
      {
        type: 'item',
        item: expect.objectContaining({
          id: 't1',
          output: 'shot\n[non-text output]',
          images: [{ mediaType: 'image/png', bytes: 5 }],
        }),
      },
    ]);
  });

  it('marks a compaction once, whether the CLI sends its boundary, its summary or both', () => {
    const boundary = { type: 'system', subtype: 'compact_boundary', uuid: 'b1', parent_tool_use_id: null };
    const summary = user('s1', 'This session is being continued', { isCompactSummary: true });
    const items = (messages: unknown[]) =>
      run('history', messages).flatMap((update) => (update.type === 'item' ? [update.item] : []));
    expect(items([boundary, summary, user('u1', 'Next')])).toEqual([
      { kind: 'compaction', id: 'b1' },
      { kind: 'user', id: 'u1', text: 'Next', at: null, attachments: [] },
    ]);
    expect(items([summary])).toEqual([{ kind: 'compaction', id: 's1' }]);
    expect(items([boundary])).toEqual([{ kind: 'compaction', id: 'b1' }]);
  });

  it('leaves user text to the caller and skips empty thinking', () => {
    const updates = run('live', [user('u1', 'hello'), assistant('m2', { type: 'thinking', thinking: '' })]);
    expect(updates).toEqual([]);
  });

  it('attaches subagent messages to the tool call that started them, without streaming them', () => {
    const inside = { parent_tool_use_id: 'agent-1' };
    const updates = run('live', [
      { ...stream({ type: 'message_start', message: { id: 's1' } }), ...inside },
      { ...stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }), ...inside },
      assistant('s1', { type: 'text', text: 'Looking' }, inside),
      assistant('s1', { type: 'tool_use', id: 'tool-9', name: 'Grep', input: {} }, inside),
      user('u1', [{ type: 'tool_result', tool_use_id: 'tool-9', content: 'match' }], inside),
    ]);
    expect(updates.map((update) => (update.type === 'item' ? update.item : update))).toEqual([
      { kind: 'assistant', id: 's1:0', parentToolUseId: 'agent-1', text: 'Looking' },
      {
        kind: 'tool',
        id: 'tool-9',
        parentToolUseId: 'agent-1',
        name: 'Grep',
        input: {},
        status: 'running',
        output: null,
        images: [],
        background: null,
      },
      {
        kind: 'tool',
        id: 'tool-9',
        parentToolUseId: 'agent-1',
        name: 'Grep',
        input: {},
        status: 'completed',
        output: 'match',
        images: [],
        background: null,
      },
    ]);
  });
});

describe('ClaudeTranscript, history', () => {
  it('rebuilds user prompts with their time, and skips interruption markers and local commands', () => {
    const updates = run('history', [
      user('u1', 'Count to 300', { timestamp: '2026-12-05T10:00:00.000Z' }),
      user('u2', [{ type: 'text', text: '[Request interrupted by user]' }]),
      user('u3', '<command-name>/model</command-name>', { isCompletedLocalCommand: true }),
      user('u4', '<local-command-stdout>Set model</local-command-stdout>'),
      user('u5', 'Say hi', { timestamp: 'not a date' }),
    ]);
    expect(updates.map((update) => (update.type === 'item' ? update.item : update))).toEqual([
      { kind: 'user', id: 'u1', text: 'Count to 300', at: Date.parse('2026-12-05T10:00:00.000Z'), attachments: [] },
      { kind: 'user', id: 'u5', text: 'Say hi', at: null, attachments: [] },
    ]);
  });

  it('rebuilds the attachments of a prompt and keeps its images apart', () => {
    const updates = run('history', [
      user('u1', [
        { type: 'text', text: 'what is this' },
        { type: 'text', text: '<attached_files>\n/work/a.ts\n</attached_files>' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
      ]),
    ]);
    expect(updates).toEqual([
      { type: 'images', itemId: 'u1', images: [{ mediaType: 'image/png', data: 'aGVsbG8=' }] },
      {
        type: 'item',
        item: {
          kind: 'user',
          id: 'u1',
          text: 'what is this',
          at: null,
          attachments: [
            { kind: 'file', path: '/work/a.ts' },
            { kind: 'image', name: null, mediaType: 'image/png', bytes: 5 },
          ],
        },
      },
    ]);
  });

  it('recognises the marker the CLI writes when a turn is interrupted', () => {
    expect(
      isInterruptedMarker(user('u2', [{ type: 'text', text: '[Request interrupted by user for tool use]' }])),
    ).toBe(true);
    expect(isInterruptedMarker(user('u2', '[Request interrupted by user]'))).toBe(true);
    expect(isInterruptedMarker(user('u2', 'Say hi'))).toBe(false);
    expect(isInterruptedMarker(user('u2', '[Request interrupted by user]', { parent_tool_use_id: 'agent-1' }))).toBe(
      false,
    );
  });

  it('leaves out the prompt a subagent received, which its tool call already shows', () => {
    const inside = { parent_tool_use_id: 'agent-1' };
    const updates = run('history', [
      user('u1', 'Explore the code', inside),
      user('u2', [{ type: 'text', text: 'and report' }], inside),
    ]);
    expect(updates).toEqual([]);
  });
});
