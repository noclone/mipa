import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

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
