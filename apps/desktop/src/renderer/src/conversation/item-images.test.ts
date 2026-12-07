import type { ConversationId } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { ItemImageCache } from './item-images';

const conversation = 'c1' as ConversationId;

describe('ItemImageCache', () => {
  it('fetches each image once as a data URL and forgets the least recently used ones', async () => {
    const fetched: string[] = [];
    const cache = new ItemImageCache(async ({ itemId, index }) => {
      fetched.push(`${itemId}/${index}`);
      return { mediaType: 'image/png', data: `${itemId}${index}` };
    }, 2);
    expect(await cache.source(conversation, 't1', 0)).toBe('data:image/png;base64,t10');
    await cache.source(conversation, 't1', 1);
    await cache.source(conversation, 't1', 0);
    await cache.source(conversation, 't2', 0);
    await cache.source(conversation, 't1', 0);
    await cache.source(conversation, 't1', 1);
    expect(fetched).toEqual(['t1/0', 't1/1', 't2/0', 't1/1']);
  });

  it('tries again after a failed fetch', async () => {
    let attempts = 0;
    const cache = new ItemImageCache(async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error('not found');
      }
      return { mediaType: 'image/jpeg', data: 'AAAA' };
    });
    await expect(cache.source(conversation, 't1', 0)).rejects.toThrow('not found');
    expect(await cache.source(conversation, 't1', 0)).toBe('data:image/jpeg;base64,AAAA');
  });
});
