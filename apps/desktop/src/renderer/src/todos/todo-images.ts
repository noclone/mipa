import type { ImageMediaType, MethodParams, MethodResult, TodoImageUpload } from '@mipa/protocol';
import { readImage } from '../conversation/attachments';
import { ImageSourceCache } from '../ui/image-sources';

export interface PastedImage {
  readonly id: string;
  readonly mediaType: ImageMediaType;
  readonly data: string;
}

export interface PastedImages {
  readonly images: readonly PastedImage[];
  readonly problems: readonly string[];
}

export const pastedImageFiles = (data: DataTransfer | null): File[] =>
  Array.from(data?.files ?? []).filter((file) => file.type.startsWith('image/'));

export const readPastedImages = async (files: readonly File[], newId: () => string): Promise<PastedImages> => {
  const readings = await Promise.all(
    files.map(async (file) => {
      const name = file.name === '' ? 'The pasted image' : file.name;
      const reading = await readImage(file, name, newId());
      if (reading === null) {
        return { problem: `${name} is not a PNG, JPEG, GIF or WebP image.` };
      }
      return reading;
    }),
  );
  return {
    images: readings.flatMap((reading) =>
      'attachment' in reading && reading.attachment.kind === 'image'
        ? [{ id: reading.attachment.id, mediaType: reading.attachment.mediaType, data: reading.attachment.data }]
        : [],
    ),
    problems: readings.flatMap((reading) => ('problem' in reading ? [reading.problem] : [])),
  };
};

export const imageUploads = (images: readonly PastedImage[]): TodoImageUpload[] =>
  images.map(({ mediaType, data }) => ({ mediaType, data }));

export const pastedImageSource = (image: PastedImage): string => `data:${image.mediaType};base64,${image.data}`;

type ReadParams = MethodParams<'todoImage.read'>;
type ReadImage = (params: ReadParams) => Promise<MethodResult<'todoImage.read'>>;

const caches = new WeakMap<object, ImageSourceCache<ReadParams>>();

export const sharedTodoImageCache = (owner: object, read: ReadImage): ImageSourceCache<ReadParams> => {
  const existing = caches.get(owner);
  if (existing !== undefined) {
    return existing;
  }
  const created = new ImageSourceCache(read, ({ imageId }) => imageId);
  caches.set(owner, created);
  return created;
};
