export type MessageSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'image'; readonly number: number };

const REFERENCE = /\[Image #(\d+)\]/g;

export const messageSegments = (text: string, imageCount: number): MessageSegment[] => {
  const segments: MessageSegment[] = [];
  let pending = '';
  let last = 0;
  for (const match of text.matchAll(REFERENCE)) {
    const number = Number(match[1]);
    pending += text.slice(last, match.index);
    last = match.index + match[0].length;
    if (number >= 1 && number <= imageCount) {
      if (pending !== '') {
        segments.push({ kind: 'text', text: pending });
      }
      segments.push({ kind: 'image', number });
      pending = '';
    } else {
      pending += match[0];
    }
  }
  pending += text.slice(last);
  if (pending !== '') {
    segments.push({ kind: 'text', text: pending });
  }
  return segments;
};
