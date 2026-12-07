import { describe, expect, it } from 'vitest';
import { toolDisplayName, toolSummary } from './tool-summary';

describe('toolSummary', () => {
  it('names the main argument of known tools', () => {
    expect(toolSummary('Bash', { command: 'npm test\n--watch' })).toBe('npm test');
    expect(toolSummary('Edit', { file_path: '/src/a.ts', old_string: 'x' })).toBe('/src/a.ts');
    expect(toolSummary('Grep', { pattern: 'TODO', path: 'src' })).toBe('TODO in src');
    expect(toolSummary('Grep', { pattern: 'TODO' })).toBe('TODO');
  });

  it('lists the questions the agent asks', () => {
    expect(
      toolSummary('AskUserQuestion', { questions: [{ question: 'Which colour?\nreally' }, { question: 'Size?' }, 3] }),
    ).toBe('Which colour? · Size?');
    expect(toolSummary('AskUserQuestion', { questions: 'odd' })).toBeNull();
  });

  it('shows paths inside the working directory relative to it', () => {
    expect(toolSummary('Write', { file_path: '/work/app/src/a.ts' }, '/work/app')).toBe('src/a.ts');
    expect(toolSummary('Grep', { pattern: '/work/app/x', path: '/work/app/src' }, '/work/app/')).toBe(
      '/work/app/x in src',
    );
    expect(toolSummary('Read', { file_path: '/etc/hosts' }, '/work/app')).toBe('/etc/hosts');
  });

  it('shortens long values', () => {
    expect(toolSummary('Bash', { command: 'x'.repeat(300) })).toHaveLength(120);
  });

  it('has nothing to say about unknown tools or odd input', () => {
    expect(toolSummary('mcp__thing', { a: 1 })).toBeNull();
    expect(toolSummary('Bash', null)).toBeNull();
    expect(toolSummary('Bash', { command: 42 })).toBeNull();
  });
});

describe('toolDisplayName', () => {
  it('names MCP tools after their server', () => {
    expect(toolDisplayName('mcp__mipa__open_terminal')).toBe('mipa: open_terminal');
    expect(toolDisplayName('mcp__claude_ai_Docs__read')).toBe('claude_ai_Docs: read');
    expect(toolDisplayName('Bash')).toBe('Bash');
  });
});
