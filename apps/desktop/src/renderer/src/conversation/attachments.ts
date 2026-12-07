import {
  type ImageMediaType,
  ImageMediaType as ImageMediaTypeSchema,
  MAX_ATTACHMENTS_DATA_LENGTH,
  MAX_IMAGE_BYTES,
  type PromptAttachment,
} from '@mipa/protocol';
import type { PickedFile } from '../../../shared/bridge';

export type DraftAttachment =
  | {
      readonly id: string;
      readonly kind: 'image';
      readonly name: string;
      readonly mediaType: ImageMediaType;
      readonly data: string;
    }
  | { readonly id: string; readonly kind: 'file'; readonly name: string; readonly path: string };

const BASE64_CHUNK = 0x8000;

export const fromPicked = (picked: PickedFile, id: string): DraftAttachment =>
  picked.image === null
    ? { id, kind: 'file', name: picked.name, path: picked.path }
    : { id, kind: 'image', name: picked.name, mediaType: picked.image.mediaType, data: picked.image.data };

export const imageTypeOf = (mimeType: string): ImageMediaType | null => {
  const parsed = ImageMediaTypeSchema.safeParse(mimeType);
  return parsed.success ? parsed.data : null;
};

export const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(start, start + BASE64_CHUNK));
  }
  return btoa(binary);
};

export type ImageReading = { readonly attachment: DraftAttachment } | { readonly problem: string };

export const readImage = async (blob: Blob, name: string, id: string): Promise<ImageReading | null> => {
  const mediaType = imageTypeOf(blob.type);
  if (mediaType === null) {
    return null;
  }
  if (blob.size > MAX_IMAGE_BYTES) {
    return { problem: `${name} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB, too large to send as an image.` };
  }
  return {
    attachment: { id, kind: 'image', name, mediaType, data: toBase64(new Uint8Array(await blob.arrayBuffer())) },
  };
};

export const promptAttachments = (drafts: readonly DraftAttachment[]): PromptAttachment[] =>
  drafts.map((draft) =>
    draft.kind === 'image'
      ? { kind: 'image', name: draft.name, mediaType: draft.mediaType, data: draft.data }
      : { kind: 'file', path: draft.path },
  );

export const attachmentsProblem = (drafts: readonly DraftAttachment[]): string | null => {
  const total = drafts.reduce((sum, draft) => sum + (draft.kind === 'image' ? draft.data.length : 0), 0);
  return total > MAX_ATTACHMENTS_DATA_LENGTH ? 'The attached images are too large to send together.' : null;
};
