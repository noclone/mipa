import type { ConversationItem } from '@mipa/protocol';
import { type DiffLine, toolDiff } from './diff';

type ToolItem = Extract<ConversationItem, { kind: 'tool' }>;

export type FileEditKind = 'added' | 'edited' | 'rewritten';

export interface FileEdit {
  readonly toolId: string;
  readonly kind: FileEditKind;
  readonly lines: readonly DiffLine[];
  readonly added: number;
  readonly removed: number;
}

export interface ChangedFile {
  readonly path: string;
  readonly edits: readonly FileEdit[];
  readonly added: number;
  readonly removed: number;
}

export interface TurnFiles {
  readonly files: readonly ChangedFile[];
  readonly added: number;
  readonly removed: number;
}

const CREATED_OUTPUT = 'File created successfully';

const filePath = (input: unknown): string | null =>
  typeof input === 'object' && input !== null && 'file_path' in input && typeof input.file_path === 'string'
    ? input.file_path
    : null;

const editKind = (tool: ToolItem): FileEditKind => {
  if (tool.name !== 'Write') {
    return 'edited';
  }
  return tool.output?.startsWith(CREATED_OUTPUT) === true ? 'added' : 'rewritten';
};

const count = (lines: readonly DiffLine[], kind: 'added' | 'removed'): number =>
  lines.filter((line) => line.kind === kind).length;

const fileEdit = (tool: ToolItem): { path: string; edit: FileEdit } | null => {
  const path = filePath(tool.input);
  const lines = tool.status === 'completed' ? toolDiff(tool.name, tool.input) : null;
  if (path === null || lines === null) {
    return null;
  }
  return {
    path,
    edit: {
      toolId: tool.id,
      kind: editKind(tool),
      lines,
      added: count(lines, 'added'),
      removed: count(lines, 'removed'),
    },
  };
};

export const turnFiles = (tools: readonly ToolItem[]): TurnFiles => {
  const byPath = new Map<string, FileEdit[]>();
  for (const tool of tools) {
    const change = fileEdit(tool);
    if (change !== null) {
      byPath.set(change.path, [...(byPath.get(change.path) ?? []), change.edit]);
    }
  }
  const files = [...byPath].map(
    ([path, edits]): ChangedFile => ({
      path,
      edits,
      added: edits.reduce((total, edit) => total + edit.added, 0),
      removed: edits.reduce((total, edit) => total + edit.removed, 0),
    }),
  );
  return {
    files,
    added: files.reduce((total, file) => total + file.added, 0),
    removed: files.reduce((total, file) => total + file.removed, 0),
  };
};

export const addedText = (lines: readonly DiffLine[]): string =>
  lines.flatMap((line) => (line.kind === 'added' ? [line.text] : [])).join('\n');

export const splitPath = (path: string, cwd: string | null): { name: string; directory: string } => {
  const base = cwd === null ? null : cwd.endsWith('/') ? cwd : `${cwd}/`;
  const shown = base !== null && path.startsWith(base) ? path.slice(base.length) : path;
  const slash = shown.lastIndexOf('/');
  return slash === -1
    ? { name: shown, directory: '' }
    : { name: shown.slice(slash + 1), directory: shown.slice(0, slash) };
};
