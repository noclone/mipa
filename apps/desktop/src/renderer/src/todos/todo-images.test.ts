import { MAX_IMAGE_BYTES } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { imageUploads, pastedImageFiles, pastedImageSource, readPastedImages } from './todo-images';

const ids = (): (() => string) => {
  let counter = 0;
  return () => `paste-${++counter}`;
};

describe('pasted TODO images', () => {
  it('keeps only the image files of a paste', () => {
    const image = new File(['png'], 'shot.png', { type: 'image/png' });
    const text = new File(['notes'], 'notes.txt', { type: 'text/plain' });
    expect(pastedImageFiles({ files: [image, text] } as unknown as DataTransfer)).toEqual([image]);
    expect(pastedImageFiles(null)).toEqual([]);
  });

  it('reads supported images and explains the refused ones', async () => {
    const pasted = await readPastedImages(
      [
        new File(['png'], '', { type: 'image/png' }),
        new File(['bmp'], 'old.bmp', { type: 'image/bmp' }),
        new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], 'huge.jpg', { type: 'image/jpeg' }),
      ],
      ids(),
    );
    expect(pasted.images).toEqual([{ id: 'paste-1', mediaType: 'image/png', data: btoa('png') }]);
    expect(pasted.problems).toEqual([
      'old.bmp is not a PNG, JPEG, GIF or WebP image.',
      'huge.jpg is larger than 5 MB, too large to send as an image.',
    ]);
    expect(imageUploads(pasted.images)).toEqual([{ mediaType: 'image/png', data: btoa('png') }]);
    expect(pasted.images[0] && pastedImageSource(pasted.images[0])).toBe(`data:image/png;base64,${btoa('png')}`);
  });
});
