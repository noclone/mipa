import { describe, expect, it } from 'vitest';
import { renderMarkdown, renderMarkdownDocument } from './markdown';

describe('renderMarkdown', () => {
  it('renders common markdown', () => {
    expect(renderMarkdown('**bold** and `code`')).toBe('<p><strong>bold</strong> and <code>code</code></p>\n');
  });

  it('keeps single line breaks', () => {
    expect(renderMarkdown('1\n2')).toBe('<p>1<br>\n2</p>\n');
  });

  it('escapes raw HTML instead of rendering it', () => {
    expect(renderMarkdown('<img src=x onerror=alert(1)>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>\n');
  });

  it('opens links outside the window and refuses script links', () => {
    expect(renderMarkdown('[docs](https://example.com)')).toBe(
      '<p><a href="https://example.com" target="_blank" rel="noopener noreferrer">docs</a></p>\n',
    );
    expect(renderMarkdown('[x](javascript:alert(1))')).not.toContain('href');
  });

  it('adds a copy button to every code block, nested ones included', () => {
    const html = renderMarkdown('```sh\nls -la\n```\n\n1. run:\n\n       echo <hi>\n');
    expect(html.match(/<div class="code-block">/g)).toHaveLength(2);
    expect(html.match(/class="icon-button code-copy"/g)).toHaveLength(2);
  });
});

describe('renderMarkdownDocument', () => {
  it('joins the lines of a paragraph', () => {
    expect(renderMarkdownDocument('1\n2')).toBe('<p>1\n2</p>\n');
  });

  it('escapes raw HTML and keeps links and code blocks as in the chat', () => {
    expect(renderMarkdownDocument('<b>x</b>')).toBe('<p>&lt;b&gt;x&lt;/b&gt;</p>\n');
    expect(renderMarkdownDocument('[docs](https://example.com)')).toContain('target="_blank"');
    expect(renderMarkdownDocument('```\nls\n```')).toContain('code-copy');
  });

  it('shows the front matter as a code block, not as a heading', () => {
    const html = renderMarkdownDocument('---\nname: demo\n---\n\n# Title\n');
    expect(html).toContain('<code class="language-yaml">name: demo\n</code>');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).not.toContain('<h2>');
  });

  it('leaves a rule further down alone', () => {
    expect(renderMarkdownDocument('a\n\n---\n\nb\n\n---\n').match(/<hr>/g)).toHaveLength(2);
  });
});
