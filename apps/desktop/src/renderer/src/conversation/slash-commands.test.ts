import type { AgentCommand } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  consumedAfterCursor,
  insertedCommand,
  localCommand,
  MAX_COMMANDS,
  matchCatalog,
  sideChatReason,
  slashCatalog,
  slashQuery,
} from './slash-commands';

const agentCommand = (name: string, description = '', argumentHint = '', builtin = true): AgentCommand => ({
  name,
  description,
  argumentHint,
  aliases: [],
  builtin,
});

describe('slashCatalog', () => {
  it('lists /plan and /model, then the built-in commands, and the skills apart sorted by name', () => {
    const catalog = slashCatalog([
      agentCommand('zeta-skill', 'A skill', '', false),
      agentCommand('compact', 'Clear history but keep a summary', '<instructions>'),
      agentCommand('model', 'The CLI model command'),
      agentCommand('alpha-skill', 'Another skill', '', false),
      agentCommand('review', 'Review a pull request'),
      agentCommand('compact', 'A second compact'),
    ]);
    expect(catalog.commands.map((command) => [command.name, command.local])).toEqual([
      ['side', true],
      ['btw', true],
      ['fork', true],
      ['plan', true],
      ['mcp', true],
      ['model', true],
      ['effort', true],
      ['compact', false],
      ['review', false],
      ['resume', true],
    ]);
    expect(catalog.skills.map((command) => command.name)).toEqual(['alpha-skill', 'zeta-skill']);
    const described = Object.fromEntries(catalog.commands.map((command) => [command.name, command]));
    expect(described.side).toMatchObject({
      description: 'Ask a side question in a fork beside this chat',
      argumentHint: '<question>',
    });
    expect(described.fork?.description).toBe('Fork this chat from its latest response');
    expect(described.mcp?.description).toBe('Manage MCP servers');
    expect(described.resume).toMatchObject({ description: 'Open Agent Session History', argumentHint: '[search]' });
    expect(described.compact?.argumentHint).toBe('<instructions>');
  });

  it('keeps at most 50 commands and cuts long texts', () => {
    const many = Array.from({ length: 80 }, (_, index) => agentCommand(`c${index}`, 'x'.repeat(300), 'y'.repeat(100)));
    const { commands } = slashCatalog(many);
    expect(commands).toHaveLength(MAX_COMMANDS);
    expect(commands.at(-1)?.name).toBe('resume');
    expect(commands[7]?.description).toHaveLength(240);
    expect(commands[7]?.argumentHint).toHaveLength(80);
  });
});

describe('slashQuery', () => {
  it('opens only for a slash at the start with no space before the cursor', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/com')).toBe('com');
    expect(slashQuery('/compact now')).toBeNull();
    expect(slashQuery('text /com')).toBeNull();
    expect(slashQuery('')).toBeNull();
  });
});

describe('matchCatalog', () => {
  it('ranks exact, prefix, substring, letters in order, then description matches', () => {
    const catalog = slashCatalog([
      agentCommand('rev', 'Exact'),
      agentCommand('review', 'Prefix'),
      agentCommand('prereview', 'Substring'),
      agentCommand('rebase-verify', 'In order'),
      agentCommand('summary', 'Mentions rev in the description'),
      agentCommand('other', 'Nothing'),
    ]);
    expect(matchCatalog(catalog, 'REV').commands.map((command) => command.name)).toEqual([
      'rev',
      'review',
      'prereview',
      'rebase-verify',
      'summary',
    ]);
    expect(matchCatalog(catalog, '').commands).toHaveLength(catalog.commands.length);
    expect(matchCatalog(catalog, 'zzz')).toEqual({ commands: [], skills: [], best: 0 });
  });

  it('selects the best match across commands and skills', () => {
    const catalog = slashCatalog([agentCommand('compactor', ''), agentCommand('compact', '', '', false)]);
    const found = matchCatalog(catalog, 'compact');
    expect(found.commands.map((command) => command.name)).toEqual(['compactor']);
    expect(found.skills.map((command) => command.name)).toEqual(['compact']);
    expect(found.best).toBe(1);
  });
});

describe('insertion', () => {
  it('inserts the name with a trailing space and swallows the rest of the word', () => {
    expect(insertedCommand('compact')).toBe('/compact ');
    expect(consumedAfterCursor('act and more')).toBe(4);
    expect(consumedAfterCursor('act')).toBe(3);
    expect(consumedAfterCursor(' later')).toBe(1);
    expect(consumedAfterCursor('')).toBe(0);
  });
});

describe('localCommand', () => {
  it('recognizes /model with or without a value and /plan with the rest of the text', () => {
    expect(localCommand('/model')).toEqual({ kind: 'model', value: null });
    expect(localCommand(' /model  Opus 5.5 ')).toEqual({ kind: 'model', value: 'Opus 5.5' });
    expect(localCommand('/plan')).toEqual({ kind: 'plan', rest: '' });
    expect(localCommand('/plan then refactor')).toEqual({ kind: 'plan', rest: 'then refactor' });
    expect(localCommand('/effort')).toEqual({ kind: 'effort', value: null });
    expect(localCommand('/Effort high')).toEqual({ kind: 'effort', value: 'high' });
    expect(localCommand('/resume  foo   bar ')).toEqual({ kind: 'resume', query: 'foo bar' });
    expect(localCommand('/Resume')).toEqual({ kind: 'resume', query: '' });
    expect(localCommand('/sessions')).toBeNull();
    expect(localCommand('/fork')).toEqual({ kind: 'fork', rest: '' });
    expect(localCommand('/fork and then')).toEqual({ kind: 'fork', rest: 'and then' });
    expect(localCommand('/mcp')).toEqual({ kind: 'mcp' });
    expect(localCommand('/mcp docs')).toBeNull();
    expect(localCommand('/btw why?')).toEqual({ kind: 'side', question: 'why?' });
    expect(localCommand('/side')).toEqual({ kind: 'side', question: '' });
    expect(localCommand('/models')).toBeNull();
    expect(localCommand('/compact')).toBeNull();
  });
});

describe('sideChatReason', () => {
  it('says why a side chat cannot start yet, like Orca', () => {
    expect(sideChatReason(true, false, false)).toBeNull();
    expect(sideChatReason(true, true, false)).toBeNull();
    expect(sideChatReason(false, false, false)).toBe('Available after the first reply.');
    expect(sideChatReason(false, true, false)).toBe('Available when this reply finishes.');
    expect(sideChatReason(true, false, true)).toBe('Side chats are not ready yet. Try again in a moment.');
  });

  it('shows the reason in place of the side chat description', () => {
    const { commands } = slashCatalog([], 'Available after the first reply.');
    expect(commands.slice(0, 2).map((command) => command.description)).toEqual([
      'Available after the first reply.',
      'Available after the first reply.',
    ]);
  });
});
