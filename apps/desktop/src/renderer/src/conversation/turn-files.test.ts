import type { ConversationItem } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { addedText, splitPath, turnFiles } from './turn-files';

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;

const tool = (
  id: string,
  name: string,
  input: unknown,
  output: string | null = 'ok',
  status: ToolItem['status'] = 'completed',
): ToolItem => ({ kind: 'tool', id, parentToolUseId: null, name, input, status, output, images: [], background: null });

describe('turnFiles', () => {
  it('gathers the edits of each file in order, with their added and removed lines', () => {
    const result = turnFiles([
      tool(
        'w1',
        'Write',
        { file_path: '/work/new.ts', content: 'a\nb\n' },
        'File created successfully at: /work/new.ts',
      ),
      tool('e1', 'Edit', { file_path: '/work/old.ts', old_string: 'x\ny', new_string: 'x\nz' }),
      tool('b1', 'Bash', { command: 'ls' }),
      tool('e2', 'Edit', { file_path: '/work/new.ts', old_string: 'a', new_string: 'c' }),
      tool('w2', 'Write', { file_path: '/work/old.ts', content: 'q' }, 'The file /work/old.ts has been updated.'),
      tool('e3', 'Edit', { file_path: '/work/failed.ts', old_string: 'a', new_string: 'b' }, 'error', 'failed'),
    ]);
    expect(
      result.files.map((file) => [file.path, file.edits.map((edit) => edit.kind), file.added, file.removed]),
    ).toEqual([
      ['/work/new.ts', ['added', 'edited'], 3, 1],
      ['/work/old.ts', ['edited', 'rewritten'], 2, 1],
    ]);
    expect([result.added, result.removed]).toEqual([5, 2]);
  });

  it('finds nothing in a turn without file edits', () => {
    expect(turnFiles([tool('b1', 'Bash', { command: 'ls' })])).toEqual({ files: [], added: 0, removed: 0 });
  });
});

describe('addedText', () => {
  it('keeps only the added lines of a diff', () => {
    expect(
      addedText([
        { kind: 'context', text: 'a' },
        { kind: 'removed', text: 'b' },
        { kind: 'added', text: 'c' },
        { kind: 'skipped', count: 2 },
        { kind: 'added', text: 'd' },
      ]),
    ).toBe('c\nd');
  });
});

describe('splitPath', () => {
  it('shows a path relative to the working directory, name apart from its folder', () => {
    expect(splitPath('/work/src/a.ts', '/work')).toEqual({ name: 'a.ts', directory: 'src' });
    expect(splitPath('/work/a.ts', '/work/')).toEqual({ name: 'a.ts', directory: '' });
    expect(splitPath('/elsewhere/b.ts', '/work')).toEqual({ name: 'b.ts', directory: '/elsewhere' });
  });
});
