import { MAX_ATTACHMENTS_DATA_LENGTH, MAX_IMAGE_BYTES } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { attachmentsProblem, fromPicked, promptAttachments, readImage, toBase64 } from './attachments';

describe('attachments', () => {
  it('attaches a picked image inline and any other picked file by its path', () => {
    expect(
      fromPicked({ path: '/a/shot.png', name: 'shot.png', image: { mediaType: 'image/png', data: 'aGk=' } }, 'i1'),
    ).toEqual({ id: 'i1', kind: 'image', name: 'shot.png', mediaType: 'image/png', data: 'aGk=' });
    expect(fromPicked({ path: '/a/notes.md', name: 'notes.md', image: null }, 'f1')).toEqual({
      id: 'f1',
      kind: 'file',
      name: 'notes.md',
      path: '/a/notes.md',
    });
  });

  it('encodes bytes as base64, across chunks', () => {
    expect(toBase64(new TextEncoder().encode('hello'))).toBe('aGVsbG8=');
    const big = new Uint8Array(70_000).fill(65);
    expect(atob(toBase64(big))).toHaveLength(70_000);
  });

  it('reads a pasted image, refuses one too large and ignores what is not an image', async () => {
    expect(await readImage(new Blob(['hello'], { type: 'image/png' }), 'image.png', 'p1')).toEqual({
      attachment: { id: 'p1', kind: 'image', name: 'image.png', mediaType: 'image/png', data: 'aGVsbG8=' },
    });
    expect(
      await readImage(new Blob([new Uint8Array(MAX_IMAGE_BYTES + 1)], { type: 'image/jpeg' }), 'big.jpg', 'p2'),
    ).toEqual({ problem: 'big.jpg is larger than 5 MB, too large to send as an image.' });
    expect(await readImage(new Blob(['x'], { type: 'text/plain' }), 'a.txt', 'p3')).toBeNull();
  });

  it('sends the drafts as prompt attachments and refuses images too large together', () => {
    const image = { id: 'i1', kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'aGk=' } as const;
    const file = { id: 'f1', kind: 'file', name: 'b.md', path: '/b.md' } as const;
    expect(promptAttachments([image, file])).toEqual([
      { kind: 'image', name: 'a.png', mediaType: 'image/png', data: 'aGk=' },
      { kind: 'file', path: '/b.md' },
    ]);
    expect(attachmentsProblem([image, file])).toBeNull();
    const huge = { ...image, data: 'a'.repeat(MAX_ATTACHMENTS_DATA_LENGTH + 1) };
    expect(attachmentsProblem([huge])).toBe('The attached images are too large to send together.');
  });
});
