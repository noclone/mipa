import { describe, expect, it } from 'vitest';
import { ClaudeCompaction } from './claude-compaction';
import type { ProviderUpdate } from './provider';

const setup = () => {
  const states: boolean[] = [];
  const updates: ProviderUpdate[] = [];
  const compaction = new ClaudeCompaction(
    { compacting: (active) => states.push(active), update: (update) => updates.push(update) },
    () => 'n1',
  );
  return { states, updates, compaction };
};

const compacting = { type: 'system', subtype: 'status', status: 'compacting' };
const ended = (result: 'success' | 'failed', error?: string) => ({
  type: 'system',
  subtype: 'status',
  status: null,
  compact_result: result,
  compact_error: error,
});
const assistant = (model: string) => ({ type: 'assistant', parent_tool_use_id: null, message: { model, content: [] } });
const result = { type: 'result', subtype: 'success' };

const notice = {
  type: 'item',
  item: { kind: 'notice', id: 'n1', level: 'error', text: 'The conversation could not be compacted: API Error' },
};

describe('ClaudeCompaction', () => {
  it('reports the start and the end of a compaction once', () => {
    const { states, updates, compaction } = setup();
    for (const message of [compacting, ended('success'), { type: 'system', subtype: 'compact_boundary' }, result]) {
      compaction.consume(message, false);
    }
    expect(states).toEqual([true, false]);
    expect(updates).toEqual([]);
  });

  it('keeps compacting through a status message about something else', () => {
    const { states, compaction } = setup();
    compaction.consume(compacting, false);
    compaction.consume({ type: 'system', subtype: 'status', status: null, permissionMode: 'plan' }, false);
    expect(states).toEqual([true]);
  });

  it('ends with the boundary or the turn when no result is sent', () => {
    for (const end of [{ type: 'system', subtype: 'compact_boundary' }, result]) {
      const { states, compaction } = setup();
      compaction.consume(compacting, false);
      compaction.consume(end, false);
      expect(states).toEqual([true, false]);
    }
  });

  it('leaves a failure that Claude Code explains itself to its message', () => {
    const { states, updates, compaction } = setup();
    for (const message of [compacting, ended('failed', 'API Error'), assistant('<synthetic>'), result]) {
      compaction.consume(message, false);
    }
    expect(states).toEqual([true, false]);
    expect(updates).toEqual([]);
  });

  it('says why a compaction failed when the agent goes on or stops without a word', () => {
    for (const next of [assistant('claude-haiku-5-5'), result]) {
      const { updates, compaction } = setup();
      for (const message of [compacting, ended('failed', 'API Error'), next, result]) {
        compaction.consume(message, false);
      }
      expect(updates).toEqual([notice]);
    }
  });

  it('shows no failure for a compaction the user interrupted', () => {
    const { states, updates, compaction } = setup();
    compaction.consume(compacting, false);
    compaction.consume(ended('failed', 'API Error: Request was aborted.'), true);
    compaction.consume(result, true);
    expect(states).toEqual([true, false]);
    expect(updates).toEqual([]);
  });
});
