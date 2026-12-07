import { describe, expect, it } from 'vitest';
import { type CollapsedStorage, createCollapsedSections } from './collapsed-sections';

const memory = (initial: string | null): CollapsedStorage & { value: string | null } => {
  const storage = {
    value: initial,
    read: () => storage.value,
    write: (next: string) => {
      storage.value = next;
    },
  };
  return storage;
};

describe('createCollapsedSections', () => {
  it('starts with every section expanded, and ignores a saved value it cannot read', () => {
    for (const saved of [null, 'not json', '{"a":true}', '42']) {
      expect(createCollapsedSections(memory(saved)).keys.value.size).toBe(0);
    }
  });

  it('keeps only the string keys of a saved list', () => {
    const sections = createCollapsedSections(memory('["work", 3, null, "ungrouped"]'));
    expect([...sections.keys.value]).toEqual(['work', 'ungrouped']);
  });

  it('toggles a section and saves the collapsed ones', () => {
    const storage = memory(null);
    const sections = createCollapsedSections(storage);
    sections.toggle('work');
    sections.toggle('perso');
    expect([sections.isCollapsed('work'), sections.isCollapsed('perso')]).toEqual([true, true]);
    sections.toggle('work');
    expect(sections.isCollapsed('work')).toBe(false);
    expect(JSON.parse(storage.value ?? '')).toEqual(['perso']);
    expect(createCollapsedSections(storage).isCollapsed('perso')).toBe(true);
  });

  it('expands sections and saves only when one was collapsed', () => {
    const storage = memory('["pro","acme","perso"]');
    const sections = createCollapsedSections(storage);
    sections.expand(['pro', 'acme', 'unknown']);
    expect([...sections.keys.value]).toEqual(['perso']);
    expect(JSON.parse(storage.value ?? '')).toEqual(['perso']);
    storage.value = 'untouched';
    sections.expand(['pro']);
    expect(storage.value).toBe('untouched');
  });
});
