import { describe, expect, it } from 'vitest';
import type { DraftAttachment } from './attachments';
import {
  type Draft,
  draftAfterRewind,
  draftFromText,
  draftPromptText,
  imageLabel,
  imageNumber,
  isDraftBlank,
  sameDraft,
} from './draft';

const image = (id: string): DraftAttachment => ({
  id,
  kind: 'image',
  name: `${id}.png`,
  mediaType: 'image/png',
  data: 'AA==',
});
const file = (id: string): DraftAttachment => ({ id, kind: 'file', name: `${id}.ts`, path: `/work/${id}.ts` });

describe('image numbers', () => {
  it('numbers the images in the order they were attached, files left out', () => {
    const attachments = [image('a'), file('f'), image('b')];
    expect(imageNumber(attachments, 'a')).toBe(1);
    expect(imageNumber(attachments, 'b')).toBe(2);
    expect(imageNumber(attachments, 'f')).toBeNull();
    expect(imageLabel(attachments, 'b')).toBe('Image #2');
    expect(imageLabel(attachments, 'gone')).toBe('Image removed');
  });
});

describe('draftPromptText', () => {
  it('writes each image as its reference and leaves out the removed ones', () => {
    const draft: Draft = [
      { kind: 'text', text: '  compare ' },
      { kind: 'image', attachmentId: 'b' },
      { kind: 'text', text: ' with ' },
      { kind: 'image', attachmentId: 'a' },
      { kind: 'image', attachmentId: 'gone' },
      { kind: 'text', text: '\n' },
    ];
    expect(draftPromptText(draft, [image('a'), image('b')])).toBe('compare [Image #2] with [Image #1]');
  });
});

describe('isDraftBlank', () => {
  it('is blank with only white space, not with an image', () => {
    expect(isDraftBlank([])).toBe(true);
    expect(isDraftBlank(draftFromText(' \n '))).toBe(true);
    expect(isDraftBlank([{ kind: 'image', attachmentId: 'a' }])).toBe(false);
  });
});

describe('draftAfterRewind', () => {
  it('puts the rewound message back in the composer without losing a draft', () => {
    expect(draftAfterRewind('fix it', draftFromText('  '))).toEqual(draftFromText('fix it'));
    expect(draftAfterRewind('fix it', [{ kind: 'image', attachmentId: 'a' }])).toEqual([
      { kind: 'text', text: 'fix it\n\n' },
      { kind: 'image', attachmentId: 'a' },
    ]);
  });
});

describe('sameDraft', () => {
  it('compares the parts', () => {
    expect(sameDraft(draftFromText('a'), [{ kind: 'text', text: 'a' }])).toBe(true);
    expect(sameDraft(draftFromText('a'), draftFromText('b'))).toBe(false);
    expect(sameDraft([{ kind: 'image', attachmentId: 'a' }], draftFromText('a'))).toBe(false);
  });
});
