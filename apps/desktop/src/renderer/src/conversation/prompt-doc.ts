import { type Node as ProseNode, Schema } from 'prosemirror-model';
import type { Draft, DraftPart } from './draft';

export const IMAGE_ATTRIBUTE = 'data-attachment-id';

export const promptSchema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: {
      content: 'inline*',
      parseDOM: [{ tag: 'p' }, { tag: 'div' }],
      toDOM: () => ['p', 0],
    },
    text: { group: 'inline' },
    image: {
      group: 'inline',
      inline: true,
      atom: true,
      selectable: true,
      attrs: { attachmentId: { validate: 'string' } },
      parseDOM: [
        {
          tag: `span[${IMAGE_ATTRIBUTE}]`,
          getAttrs: (dom) => {
            const attachmentId = dom.getAttribute(IMAGE_ATTRIBUTE);
            return attachmentId === null || attachmentId === '' ? false : { attachmentId };
          },
        },
      ],
      toDOM: (node) => ['span', { [IMAGE_ATTRIBUTE]: String(node.attrs.attachmentId) }],
    },
  },
});

const appendText = (parts: DraftPart[], text: string): void => {
  const last = parts.at(-1);
  if (last?.kind === 'text') {
    parts[parts.length - 1] = { kind: 'text', text: last.text + text };
  } else if (text !== '') {
    parts.push({ kind: 'text', text });
  }
};

export const docToDraft = (doc: ProseNode): Draft => {
  const parts: DraftPart[] = [];
  doc.forEach((paragraph, _offset, index) => {
    if (index > 0) {
      appendText(parts, '\n');
    }
    paragraph.forEach((child) => {
      if (child.isText) {
        appendText(parts, child.text ?? '');
      } else if (child.type === promptSchema.nodes.image) {
        parts.push({ kind: 'image', attachmentId: String(child.attrs.attachmentId) });
      }
    });
  });
  return parts;
};

const inlineNodes = (part: DraftPart): ProseNode[][] => {
  if (part.kind === 'image') {
    return [[promptSchema.node('image', { attachmentId: part.attachmentId })]];
  }
  return part.text.split('\n').map((line) => (line === '' ? [] : [promptSchema.text(line)]));
};

export const draftToDoc = (draft: Draft): ProseNode => {
  const paragraphs: ProseNode[][] = [[]];
  for (const part of draft) {
    const [first = [], ...rest] = inlineNodes(part);
    paragraphs[paragraphs.length - 1]?.push(...first);
    paragraphs.push(...rest);
  }
  return promptSchema.node(
    'doc',
    null,
    paragraphs.map((content) => promptSchema.node('paragraph', null, content)),
  );
};
