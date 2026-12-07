import { describe, expect, it } from 'vitest';
import { promptAttachments, promptContent, readPromptContent } from './prompt-content';

const image = { kind: 'image', name: 'shot.png', mediaType: 'image/png', data: 'aGVsbG8=' } as const;
const file = { kind: 'file', path: '/work/app/notes.md' } as const;

describe('prompt content', () => {
  it('sends a prompt without attachments as plain text', () => {
    expect(promptContent({ text: 'hello', attachments: [] })).toBe('hello');
  });

  it('reads back the text, the attached files and the images of a prompt it built', () => {
    const content = promptContent({ text: 'look at these', attachments: [image, file] });
    expect(readPromptContent(content)).toEqual({
      text: 'look at these',
      attachments: [file, { kind: 'image', name: null, mediaType: 'image/png', bytes: 5 }],
      images: [{ mediaType: 'image/png', data: 'aGVsbG8=' }],
    });
  });

  it('leaves out the text block of a prompt made of attachments only', () => {
    expect(promptContent({ text: '  ', attachments: [file] })).toEqual([
      { type: 'text', text: '<attached_files>\n/work/app/notes.md\n</attached_files>' },
    ]);
    expect(readPromptContent(promptContent({ text: '', attachments: [file] }))).toMatchObject({ text: '' });
  });

  it('lists the attachments of a prompt files first, then images, as the history reads them', () => {
    expect(promptAttachments({ text: 'x', attachments: [image, file] })).toEqual([
      file,
      { kind: 'image', name: 'shot.png', mediaType: 'image/png', bytes: 5 },
    ]);
  });

  it('finds no prompt in content without text or attachments', () => {
    expect(readPromptContent([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }])).toBeNull();
    expect(readPromptContent(undefined)).toBeNull();
  });
});
