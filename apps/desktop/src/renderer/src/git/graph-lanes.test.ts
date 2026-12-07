import type { GitCommit, GitRef } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildGraphRows,
  circleColor,
  circleIndex,
  drawGraphRow,
  graphWidthLimit,
  refColors,
  shownRefs,
  sortRefs,
} from './graph-lanes';

const hash = (name: string): string => name.padEnd(40, '0');

const ref = (id: string, revision: string): GitRef => ({
  id,
  name: id.replace(/^refs\/(heads|remotes|tags)\//, ''),
  kind: id.startsWith('refs/tags/') ? 'tag' : id.startsWith('refs/remotes/') ? 'remote' : 'branch',
  revision,
});

const commit = (name: string, parents: string[], refs: string[] = []): GitCommit => ({
  hash: hash(name),
  parents: parents.map(hash),
  subject: name,
  message: name,
  authorName: 'a',
  authorEmail: 'a@example.com',
  authoredAt: 0,
  refs: refs.map((id) => ref(id, hash(name))),
});

const HISTORY: GitCommit[] = [
  commit('h', ['i'], ['refs/heads/hotfix']),
  commit('d', ['m'], ['refs/heads/main']),
  commit('t', ['m'], ['refs/heads/experiment']),
  commit('m', ['b', 'v'], ['refs/tags/v1.0']),
  commit('v', ['l'], ['refs/heads/feature/login']),
  commit('l', ['a']),
  commit('b', ['a']),
  commit('a', ['i']),
  commit('i', []),
];

const head = { revision: hash('d'), branch: 'main' };
const rows = buildGraphRows(HISTORY, head, refColors(head, null));
const row = (name: string) => {
  const found = rows.find((entry) => entry.commit.subject === name);
  if (found === undefined) {
    throw new Error(`no row ${name}`);
  }
  return found;
};

describe('buildGraphRows', () => {
  it('places each commit on the lane and colour Orca draws for the same history', () => {
    expect(rows.map((entry) => [entry.commit.subject, circleIndex(entry), circleColor(entry), entry.kind])).toEqual([
      ['h', 0, 'lane1', 'node'],
      ['d', 1, 'ref', 'head'],
      ['t', 2, 'lane2', 'node'],
      ['m', 1, 'ref', 'node'],
      ['v', 2, 'lane3', 'node'],
      ['l', 2, 'lane3', 'node'],
      ['b', 1, 'ref', 'node'],
      ['a', 1, 'ref', 'node'],
      ['i', 0, 'lane1', 'node'],
    ]);
  });

  it('colours the upstream lane with the remote colour', () => {
    const upstream = ref('refs/remotes/origin/main', hash('b'));
    const history = [commit('d', ['b'], ['refs/heads/main']), commit('b', [], ['refs/remotes/origin/main'])];
    const colored = buildGraphRows(history, head, refColors(head, upstream));
    expect(colored.map(circleColor)).toEqual(['ref', 'ref']);
    expect(colored[0]?.outputs).toEqual([{ id: hash('b'), color: 'ref' }]);
  });
});

describe('drawGraphRow', () => {
  it('draws the HEAD commit with a straight lane through and a lane to its parent', () => {
    expect(drawGraphRow(row('d'))).toEqual({
      width: 33,
      paths: [
        { color: 'lane1', d: 'M 11 0 V 24' },
        { color: 'ref', d: 'M 22 12 V 24' },
      ],
      circle: { kind: 'head', x: 22, color: 'ref' },
    });
  });

  it('joins a second lane of the same commit with an arc and draws the merged parent', () => {
    expect(drawGraphRow(row('m'))).toEqual({
      width: 44,
      paths: [
        { color: 'lane1', d: 'M 11 0 V 24' },
        { color: 'lane2', d: 'M 33 0 A 11 11 0 0 1 22 12 H 22' },
        { color: 'lane3', d: 'M 22 12 A 11 11 0 0 1 33 24 M 22 12 H 22' },
        { color: 'ref', d: 'M 22 0 V 12' },
        { color: 'ref', d: 'M 22 12 V 24' },
      ],
      circle: { kind: 'merge', x: 22, color: 'ref' },
    });
  });

  it('ends the root commit and joins the other lane into it', () => {
    expect(drawGraphRow(row('i'))).toEqual({
      width: 33,
      paths: [
        { color: 'ref', d: 'M 22 0 A 11 11 0 0 1 11 12 H 11' },
        { color: 'lane1', d: 'M 11 0 V 12' },
      ],
      circle: { kind: 'node', x: 11, color: 'lane1' },
    });
  });

  it('shifts a lane left when an earlier lane ends', () => {
    const history = [commit('x', ['p']), commit('y', ['q']), commit('p', []), commit('q', [])];
    const shifted = buildGraphRows(history, null, refColors(null, null));
    const drawing = drawGraphRow(shifted[2] ?? row('i'));
    expect(drawing.paths).toContainEqual({
      color: 'lane2',
      d: 'M 22 0 V 6 A 5 5 0 0 1 17 12 H 16 A 5 5 0 0 0 11 17 V 24',
    });
  });

  it('leaves out what lies beyond the visible width', () => {
    const drawing = drawGraphRow(row('t'), 20);
    expect(drawing.circle).toBeNull();
    expect(drawing.paths.map((path) => path.d)).toEqual(['M 11 0 V 24']);
  });
});

describe('graphWidthLimit', () => {
  it('is at least the default width', () => {
    expect(graphWidthLimit(rows)).toBe(132);
  });
});

describe('refs on a row', () => {
  const refs = [ref('refs/heads/a', hash('x')), ref('refs/heads/main', hash('x')), ref('refs/tags/v1', hash('x'))];

  it('puts the current branch first and shows two refs at most', () => {
    const sorted = sortRefs(refs, head, null);
    expect(sorted.map((entry) => entry.name)).toEqual(['main', 'a', 'v1']);
    const { shown, hidden } = shownRefs(sorted, 'refs/heads/main');
    expect(shown.map((entry) => entry.name)).toEqual(['main', 'a']);
    expect(hidden.map((entry) => entry.name)).toEqual(['v1']);
  });
});
