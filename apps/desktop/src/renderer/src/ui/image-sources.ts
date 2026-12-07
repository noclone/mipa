export interface FetchedImage {
  readonly mediaType: string;
  readonly data: string;
}

export const IMAGE_CACHE_SIZE = 64;

export class ImageSourceCache<P> {
  readonly #fetch: (params: P) => Promise<FetchedImage>;
  readonly #key: (params: P) => string;
  readonly #limit: number;
  readonly #sources = new Map<string, Promise<string>>();

  constructor(fetch: (params: P) => Promise<FetchedImage>, key: (params: P) => string, limit = IMAGE_CACHE_SIZE) {
    this.#fetch = fetch;
    this.#key = key;
    this.#limit = limit;
  }

  source(params: P): Promise<string> {
    const key = this.#key(params);
    const cached = this.#sources.get(key);
    if (cached !== undefined) {
      this.#sources.delete(key);
      this.#sources.set(key, cached);
      return cached;
    }
    const loading = this.#fetch(params).then(({ mediaType, data }) => `data:${mediaType};base64,${data}`);
    loading.catch(() => {
      if (this.#sources.get(key) === loading) {
        this.#sources.delete(key);
      }
    });
    this.#sources.set(key, loading);
    for (const oldest of this.#sources.keys()) {
      if (this.#sources.size <= this.#limit) {
        break;
      }
      this.#sources.delete(oldest);
    }
    return loading;
  }
}
