import type { PaneContent } from '@mipa/protocol';
import { type Chord, isGlobalChord, parseChord } from './chords';

export type BindingScope = 'global' | 'launcher' | 'terminal' | 'agent' | 'diff' | 'graph';

export type ContentScope = Exclude<BindingScope, 'global'>;

const CONTENT_SCOPES: Readonly<Record<PaneContent['kind'], ContentScope>> = {
  launcher: 'launcher',
  terminal: 'terminal',
  conversation: 'agent',
  diff: 'diff',
  graph: 'graph',
  merge: 'diff',
  explorer: 'diff',
};

export const contentScope = (kind: PaneContent['kind']): ContentScope => CONTENT_SCOPES[kind];

const AGENT_BARE_CHORDS: readonly Chord[] = ['Escape'];

export interface BindingSpec {
  readonly commandId: string;
  readonly scope: BindingScope;
  readonly defaults: readonly Chord[];
}

export type Overrides = Readonly<Record<string, readonly string[]>>;

export interface KeymapProblem {
  readonly commandId: string;
  readonly message: string;
}

export interface Keymap {
  lookup(scope: BindingScope, chord: Chord): string | null;
  conflictingCommand(scope: BindingScope, chord: Chord): string | null;
  chordsOf(commandId: string): readonly Chord[];
  isDefault(commandId: string): boolean;
  readonly problems: readonly KeymapProblem[];
}

export const isChordAllowed = (scope: BindingScope, chord: Chord): boolean =>
  scope === 'launcher' || isGlobalChord(chord) || (scope === 'agent' && AGENT_BARE_CHORDS.includes(chord));

export const chordRequirement = (scope: BindingScope): string =>
  scope === 'agent' ? 'needs Ctrl, Alt or Meta, or must be Escape' : 'needs Ctrl, Alt or Meta';

const sameChords = (left: readonly Chord[], right: readonly Chord[]): boolean =>
  left.length === right.length && left.every((chord, index) => chord === right[index]);

export const buildKeymap = (specs: readonly BindingSpec[], overrides: Overrides): Keymap => {
  const problems: KeymapProblem[] = [];
  const chordsByCommand = new Map<string, Chord[]>();
  const defaultCommands = new Set<string>();
  const tables: Record<BindingScope, Map<Chord, string>> = {
    global: new Map(),
    launcher: new Map(),
    terminal: new Map(),
    agent: new Map(),
    diff: new Map(),
    graph: new Map(),
  };

  for (const spec of specs) {
    const override = Object.hasOwn(overrides, spec.commandId) ? overrides[spec.commandId] : undefined;
    const chords: Chord[] = [];
    for (const text of override ?? spec.defaults) {
      const chord = parseChord(text);
      if (chord === null) {
        problems.push({ commandId: spec.commandId, message: `"${text}" is not a valid shortcut` });
      } else if (!isChordAllowed(spec.scope, chord)) {
        problems.push({ commandId: spec.commandId, message: `${chord} ${chordRequirement(spec.scope)}` });
      } else if (!chords.includes(chord)) {
        chords.push(chord);
      }
    }
    const kept: Chord[] = [];
    for (const chord of chords) {
      const owner = tables[spec.scope].get(chord);
      if (owner === undefined) {
        tables[spec.scope].set(chord, spec.commandId);
        kept.push(chord);
      } else {
        problems.push({ commandId: spec.commandId, message: `${chord} is already used by ${owner}` });
      }
    }
    chordsByCommand.set(spec.commandId, kept);
    if (override === undefined || sameChords(chords, [...spec.defaults])) {
      defaultCommands.add(spec.commandId);
    }
  }

  for (const scope of ['launcher', 'terminal', 'agent', 'diff', 'graph'] as const) {
    for (const [chord, commandId] of tables[scope]) {
      const shadowing = tables.global.get(chord);
      if (shadowing !== undefined) {
        problems.push({ commandId, message: `${chord} is hidden by ${shadowing}, which works everywhere` });
      }
    }
  }

  return {
    lookup: (scope, chord) => tables[scope].get(chord) ?? null,
    conflictingCommand: (scope, chord) =>
      tables[scope].get(chord) ??
      (scope === 'global'
        ? (tables.launcher.get(chord) ?? tables.terminal.get(chord) ?? tables.agent.get(chord))
        : tables.global.get(chord)) ??
      null,
    chordsOf: (commandId) => chordsByCommand.get(commandId) ?? [],
    isDefault: (commandId) => defaultCommands.has(commandId),
    problems,
  };
};

export const withBinding = (
  specs: readonly BindingSpec[],
  overrides: Overrides,
  commandId: string,
  chords: readonly Chord[],
): Overrides => {
  const spec = specs.find((candidate) => candidate.commandId === commandId);
  const next: Record<string, readonly string[]> = { ...overrides };
  if (spec !== undefined && sameChords(chords, spec.defaults)) {
    delete next[commandId];
  } else {
    next[commandId] = [...chords];
  }
  return next;
};

export const withoutOverride = (overrides: Overrides, commandId: string): Overrides => {
  const next: Record<string, readonly string[]> = { ...overrides };
  delete next[commandId];
  return next;
};
