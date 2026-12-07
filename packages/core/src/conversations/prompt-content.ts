import { ImageMediaType, type UserAttachment } from '@mipa/protocol';
import type { ItemImage, Prompt } from './provider';

const FILES_OPEN = '<attached_files>';
const FILES_CLOSE = '</attached_files>';

export type ContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image';
      readonly source: { readonly type: 'base64'; readonly media_type: ImageMediaType; readonly data: string };
    };

export interface PromptParts {
  readonly text: string;
  readonly attachments: readonly UserAttachment[];
  readonly images: readonly ItemImage[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const filesBlock = (paths: readonly string[]): string => [FILES_OPEN, ...paths, FILES_CLOSE].join('\n');

const filesIn = (value: string): string[] | null => {
  if (!value.startsWith(`${FILES_OPEN}\n`) || !value.endsWith(`\n${FILES_CLOSE}`)) {
    return null;
  }
  return value
    .slice(FILES_OPEN.length + 1, -(FILES_CLOSE.length + 1))
    .split('\n')
    .filter((path) => path !== '');
};

export const imageBytes = (image: ItemImage): number => Buffer.byteLength(image.data, 'base64');

export const imageOf = (block: unknown): ItemImage | null => {
  if (!isRecord(block) || block.type !== 'image' || !isRecord(block.source) || block.source.type !== 'base64') {
    return null;
  }
  const mediaType = ImageMediaType.safeParse(block.source.media_type);
  const data = typeof block.source.data === 'string' ? block.source.data : '';
  return mediaType.success && data !== '' ? { mediaType: mediaType.data, data } : null;
};

export const promptContent = ({ text, attachments }: Prompt): string | ContentBlock[] => {
  if (attachments.length === 0) {
    return text;
  }
  const paths = attachments.flatMap((attachment) => (attachment.kind === 'file' ? [attachment.path] : []));
  return [
    ...(text.trim() === '' ? [] : [{ type: 'text', text } as const]),
    ...(paths.length === 0 ? [] : [{ type: 'text', text: filesBlock(paths) } as const]),
    ...attachments.flatMap((attachment): ContentBlock[] =>
      attachment.kind === 'image'
        ? [{ type: 'image', source: { type: 'base64', media_type: attachment.mediaType, data: attachment.data } }]
        : [],
    ),
  ];
};

export const promptAttachments = (prompt: Prompt): UserAttachment[] => [
  ...prompt.attachments.flatMap((attachment): UserAttachment[] => (attachment.kind === 'file' ? [attachment] : [])),
  ...prompt.attachments.flatMap((attachment): UserAttachment[] =>
    attachment.kind === 'image'
      ? [{ kind: 'image', name: attachment.name, mediaType: attachment.mediaType, bytes: imageBytes(attachment) }]
      : [],
  ),
];

export const readPromptContent = (content: unknown): PromptParts | null => {
  if (typeof content === 'string') {
    return { text: content, attachments: [], images: [] };
  }
  if (!Array.isArray(content)) {
    return null;
  }
  const texts: string[] = [];
  const attachments: UserAttachment[] = [];
  const images: ItemImage[] = [];
  for (const block of content) {
    const image = imageOf(block);
    if (image !== null) {
      images.push(image);
      attachments.push({ kind: 'image', name: null, mediaType: image.mediaType, bytes: imageBytes(image) });
    } else if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      const paths = filesIn(block.text);
      if (paths === null) {
        texts.push(block.text);
      } else {
        attachments.push(...paths.map((path): UserAttachment => ({ kind: 'file', path })));
      }
    }
  }
  if (texts.length === 0 && attachments.length === 0) {
    return null;
  }
  return { text: texts.join('\n'), attachments, images };
};
