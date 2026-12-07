import type { ConversationItem } from '@mipa/protocol';

export const HEADLINE_LENGTH = 200;

const plainText = (markdown: string): string =>
  markdown
    .replace(/^\s*(```|~~~).*$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`+)/g, '')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

const shortened = (text: string): string | null => {
  if (text.length === 0) {
    return null;
  }
  return text.length > HEADLINE_LENGTH ? `${text.slice(0, HEADLINE_LENGTH - 1)}…` : text;
};

const lastParagraph = (markdown: string): string => {
  const paragraphs = markdown
    .split(/\n\s*\n/)
    .map(plainText)
    .filter((paragraph) => paragraph.length > 0);
  return paragraphs.at(-1) ?? '';
};

export const finishedHeadline = (items: readonly ConversationItem[]): string | null => {
  for (let position = items.length - 1; position >= 0; position -= 1) {
    const item = items[position];
    if (item === undefined || item.kind === 'user' || item.kind === 'turn') {
      return null;
    }
    if (item.kind === 'assistant' && item.parentToolUseId === null) {
      const headline = shortened(lastParagraph(item.text));
      if (headline !== null) {
        return headline;
      }
    }
  }
  return null;
};

export const waitingHeadline = (item: ConversationItem): string | null => {
  if (item.kind === 'permission') {
    return shortened(plainText(item.title));
  }
  if (item.kind === 'question') {
    return shortened(plainText(item.questions[0]?.question ?? ''));
  }
  return null;
};

export const failedHeadline = (message: string): string | null => shortened(plainText(message));
