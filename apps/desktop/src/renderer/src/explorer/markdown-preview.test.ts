import { describe, expect, it } from 'vitest';
import type { ValueStorage } from './local-value-storage';
import { createMarkdownPreview, isMarkdownPath } from './markdown-preview';

const memory = (): ValueStorage => {
  let saved: string | null = null;
  return {
    read: () => saved,
    write: (value) => {
      saved = value;
    },
  };
};

describe('markdown preview of the explorer tab', () => {
  it('recognizes Markdown files by their extension', () => {
    expect(isMarkdownPath('docs/README.md')).toBe(true);
    expect(isMarkdownPath('NOTES.MARKDOWN')).toBe(true);
    expect(isMarkdownPath('docs/md')).toBe(false);
    expect(isMarkdownPath('src/readme.md.ts')).toBe(false);
  });

  it('shows the source first, and keeps the choice for the next Markdown files', () => {
    const storage = memory();
    const preview = createMarkdownPreview(storage, 'README.md');
    expect(preview.shown.value).toBe(false);
    preview.toggle();
    expect(preview.shown.value).toBe(true);
    expect(createMarkdownPreview(storage, 'docs/guide.md').shown.value).toBe(true);
    preview.toggle();
    expect(createMarkdownPreview(storage, 'docs/guide.md').shown.value).toBe(false);
  });

  it('never previews another kind of file', () => {
    const storage = memory();
    createMarkdownPreview(storage, 'README.md').toggle();
    expect(createMarkdownPreview(storage, 'src/main.ts').shown.value).toBe(false);
  });
});
