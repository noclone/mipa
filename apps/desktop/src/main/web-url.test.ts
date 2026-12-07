import { describe, expect, it } from 'vitest';
import { isWebUrl } from './web-url';

describe('isWebUrl', () => {
  it('accepts http and https URLs', () => {
    expect(isWebUrl('http://127.0.0.1:8000')).toBe(true);
    expect(isWebUrl('https://example.com/path?q=1#top')).toBe(true);
    expect(isWebUrl('HTTPS://EXAMPLE.COM')).toBe(true);
  });

  it('refuses other protocols', () => {
    expect(isWebUrl('file:///etc/passwd')).toBe(false);
    expect(isWebUrl('mailto:someone@example.com')).toBe(false);
    expect(isWebUrl('javascript:alert(1)')).toBe(false);
    expect(isWebUrl('vscode://file/tmp')).toBe(false);
  });

  it('refuses what is not a URL', () => {
    expect(isWebUrl('example.com')).toBe(false);
    expect(isWebUrl('')).toBe(false);
    expect(isWebUrl(42)).toBe(false);
    expect(isWebUrl(null)).toBe(false);
  });
});
