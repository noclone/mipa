import type { ConversationItem } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { activitySegments, activitySummary, toolCategory } from './activity';

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;

const tool = (id: string, name: string, input: unknown = {}, status: ToolItem['status'] = 'completed'): ToolItem => ({
  kind: 'tool',
  id,
  parentToolUseId: null,
  name,
  input,
  status,
  output: null,
  images: [],
  background: null,
});
const said = (id: string): ConversationItem => ({ kind: 'assistant', id, parentToolUseId: null, text: id });
const thought = (id: string): ConversationItem => ({ kind: 'thinking', id, parentToolUseId: null, text: id });

describe('toolCategory', () => {
  it('sorts the Claude Code tools and MCP tools into the kinds of work they do', () => {
    expect(toolCategory('Bash')).toBe('command');
    expect(toolCategory('Read')).toBe('read');
    expect(toolCategory('Glob')).toBe('search');
    expect(toolCategory('MultiEdit')).toBe('fileChange');
    expect(toolCategory('Agent')).toBe('agent');
    expect(toolCategory('mcp__claude-in-chrome__computer')).toBe('browser');
    expect(toolCategory('mcp__mipa__get_workspace')).toBe('integration');
    expect(toolCategory('Skill')).toBe('other');
  });
});

describe('activitySummary', () => {
  it('names a lone settled command by the command itself', () => {
    expect(activitySummary([tool('t1', 'Bash', { command: 'npm test\nmore' })], false)).toEqual({
      label: 'npm test',
      detail: null,
      category: 'command',
    });
  });

  it('counts each kind of work in order of appearance', () => {
    const tools = [
      tool('t1', 'Bash', { command: 'ls' }),
      tool('t2', 'Read'),
      tool('t3', 'Bash', { command: 'pwd' }),
      tool('t4', 'Edit'),
      tool('t5', 'Read'),
    ];
    expect(activitySummary(tools, false)).toEqual({
      label: 'Ran 2 commands, read 2 files and edited 1 file',
      detail: null,
      category: 'mixed',
    });
    expect(activitySummary(tools.slice(0, 2), false).label).toBe('Ran 1 command and read 1 file');
    expect(activitySummary([tool('t2', 'Read')], false)).toMatchObject({ label: 'Read 1 file', category: 'read' });
  });

  it('describes running work in the present, with the call still running as detail', () => {
    const tools = [
      tool('t1', 'Read', { file_path: '/work/a.ts' }),
      tool('t2', 'Bash', { command: 'wc -l a.ts' }, 'running'),
    ];
    expect(activitySummary(tools, true, '/work')).toEqual({
      label: 'Reading 1 file and running 1 command',
      detail: 'wc -l a.ts',
      category: 'mixed',
    });
    expect(activitySummary([tool('t1', 'Read', { file_path: '/work/a.ts' })], true, '/work')).toEqual({
      label: 'Reading 1 file',
      detail: null,
      category: 'read',
    });
  });
});

describe('activitySegments', () => {
  it('groups consecutive tool calls with the thinking between them, and keeps texts apart', () => {
    const segments = activitySegments([
      thought('k0'),
      said('a1'),
      tool('t1', 'Bash'),
      thought('k1'),
      tool('t2', 'Read'),
      said('a2'),
      thought('k2'),
    ]);
    expect(
      segments.map((segment) =>
        segment.kind === 'tools' ? `tools(${segment.items.map((item) => item.id).join(',')})` : segment.id,
      ),
    ).toEqual(['k0', 'a1', 'tools(t1,k1,t2)', 'a2', 'k2']);
  });

  it('shows a tool that runs in the background on its own, out of the groups', () => {
    const background: ToolItem = { ...tool('b1', 'Bash'), background: { status: 'running', summary: null } };
    const segments = activitySegments([tool('t1', 'Read'), background, tool('t2', 'Read')]);
    expect(
      segments.map((segment) =>
        segment.kind === 'tools' ? `tools(${segment.items.map((item) => item.id).join(',')})` : segment.id,
      ),
    ).toEqual(['tools(t1)', 'b1', 'tools(t2)']);
  });
});
