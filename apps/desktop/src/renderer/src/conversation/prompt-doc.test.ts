import { describe, expect, it } from 'vitest';
import type { Draft } from './draft';
import { docToDraft, draftToDoc } from './prompt-doc';

describe('prompt documents', () => {
  it('turns a draft into paragraphs with image nodes and back', () => {
    const draft: Draft = [
      { kind: 'text', text: 'look at ' },
      { kind: 'image', attachmentId: 'a' },
      { kind: 'text', text: '\n\nthen ' },
      { kind: 'image', attachmentId: 'b' },
    ];
    const doc = draftToDoc(draft);
    expect(doc.childCount).toBe(3);
    expect(doc.child(1).content.size).toBe(0);
    expect(docToDraft(doc)).toEqual(draft);
  });

  it('keeps an empty draft as one empty paragraph', () => {
    const doc = draftToDoc([]);
    expect(doc.childCount).toBe(1);
    expect(docToDraft(doc)).toEqual([]);
  });

  it('merges neighbouring text', () => {
    expect(
      docToDraft(
        draftToDoc([
          { kind: 'text', text: 'one' },
          { kind: 'text', text: ' two' },
        ]),
      ),
    ).toEqual([{ kind: 'text', text: 'one two' }]);
  });
});
