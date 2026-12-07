import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });

const defaultLinkOpen =
  markdown.renderer.rules.link_open ??
  ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));

markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  const token = tokens[index];
  token?.attrSet('target', '_blank');
  token?.attrSet('rel', 'noopener noreferrer');
  return defaultLinkOpen(tokens, index, options, env, self);
};

const ICON_ATTRIBUTES =
  'class="code-copy-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

const COPY_BUTTON =
  '<button type="button" class="icon-button code-copy" title="Copy the code" aria-label="Copy the code">' +
  `<svg ${ICON_ATTRIBUTES} data-icon="copy" stroke-width="2"><rect x="9" y="9" width="12" height="12" rx="2"/>` +
  '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
  `<svg ${ICON_ATTRIBUTES} data-icon="check" stroke-width="2.4"><path d="M5 12l5 5 9-10"/></svg>` +
  '</button>';

for (const rule of ['fence', 'code_block'] as const) {
  const render = markdown.renderer.rules[rule];
  if (render !== undefined) {
    markdown.renderer.rules[rule] = (tokens, index, options, env, self) =>
      `<div class="code-block">${render(tokens, index, options, env, self)}${COPY_BUTTON}</div>\n`;
  }
}

export const CODE_COPY_SELECTOR = 'button.code-copy';

export const copiedCodeOf = (button: Element): string | null => {
  const text = button.closest('.code-block')?.querySelector('pre code')?.textContent;
  return text === undefined || text === null ? null : text.replace(/\n$/, '');
};

export const renderMarkdown = (text: string): string => markdown.render(text);
