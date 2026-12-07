import type { ConversationId, MethodParams, MethodResult } from '@mipa/protocol';
import { IMAGE_CACHE_SIZE, ImageSourceCache } from '../ui/image-sources';

type ImageParams = MethodParams<'conversation.image'>;
type FetchImage = (params: ImageParams) => Promise<MethodResult<'conversation.image'>>;

export class ItemImageCache {
  readonly #cache: ImageSourceCache<ImageParams>;

  constructor(fetch: FetchImage, limit = IMAGE_CACHE_SIZE) {
    this.#cache = new ImageSourceCache(
      fetch,
      ({ conversationId, itemId, index }) => `${conversationId}\u0000${itemId}\u0000${index}`,
      limit,
    );
  }

  source(conversationId: ConversationId, itemId: string, index: number): Promise<string> {
    return this.#cache.source({ conversationId, itemId, index });
  }
}

const caches = new WeakMap<object, ItemImageCache>();

export const sharedItemImageCache = (owner: object, fetch: FetchImage): ItemImageCache => {
  const existing = caches.get(owner);
  if (existing !== undefined) {
    return existing;
  }
  const created = new ItemImageCache(fetch);
  caches.set(owner, created);
  return created;
};
