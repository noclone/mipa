import { describe, expect, it } from 'vitest';
import { entryIconUrl } from './file-icon-urls';
import { entryIcon, FILE_ICONS, FOLDER_ICONS } from './file-icons';

describe('entryIcon', () => {
  it('picks a file icon from the extension, whatever its case', () => {
    expect(entryIcon('main.ts', 'file', false)).toBe('typeScript');
    expect(entryIcon('App.vue', 'file', false)).toBe('vue');
    expect(entryIcon('index.d.ts', 'file', false)).toBe('typeScript');
    expect(entryIcon('photo.JPG', 'file', false)).toBe('image');
    expect(entryIcon('lib.rs', 'file', false)).toBe('rust');
    expect(entryIcon('Taskfile.yml', 'file', false)).toBe('yaml');
  });

  it('prefers a well-known file name over its extension', () => {
    expect(entryIcon('Dockerfile', 'file', false)).toBe('docker');
    expect(entryIcon('Dockerfile.dev', 'file', false)).toBe('docker');
    expect(entryIcon('.gitignore', 'file', false)).toBe('gitignore');
    expect(entryIcon('.editorconfig', 'file', false)).toBe('editorConfig');
    expect(entryIcon('LICENSE', 'file', false)).toBe('text');
    expect(entryIcon('.env', 'file', false)).toBe('config');
    expect(entryIcon('.env.local', 'file', false)).toBe('config');
  });

  it('falls back to a plain file icon', () => {
    expect(entryIcon('data.unknownext', 'file', false)).toBe('anyType');
    expect(entryIcon('noextension', 'file', false)).toBe('anyType');
    expect(entryIcon('.hidden', 'file', false)).toBe('anyType');
  });

  it('keeps the file icon of an ignored file', () => {
    expect(entryIcon('bundle.js', 'file', true)).toBe('javaScript');
  });

  it('marks ignored folders as excluded, then special folders by name', () => {
    expect(entryIcon('node_modules', 'directory', true)).toBe('excludeRoot');
    expect(entryIcon('src', 'directory', true)).toBe('excludeRoot');
    expect(entryIcon('src', 'directory', false)).toBe('sourceRoot');
    expect(entryIcon('Tests', 'directory', false)).toBe('testRoot');
    expect(entryIcon('__tests__', 'directory', false)).toBe('testRoot');
    expect(entryIcon('.github', 'directory', false)).toBe('folderGithub');
    expect(entryIcon('logs', 'directory', false)).toBe('logFolder');
    expect(entryIcon('public', 'directory', false)).toBe('webFolder');
    expect(entryIcon('apps', 'directory', false)).toBe('folder');
  });
});

describe('entryIconUrl', () => {
  it('has an SVG for every icon, and every SVG is used', () => {
    const icons = [...FILE_ICONS, ...FOLDER_ICONS];
    for (const icon of icons) {
      expect(entryIconUrl(icon), icon).not.toBe('');
    }
    const files = Object.keys(import.meta.glob('./icons/*.svg'));
    expect(files.map((path) => path.slice('./icons/'.length, -'.svg'.length)).sort()).toEqual([...icons].sort());
  });
});
