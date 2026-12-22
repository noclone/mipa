import type { Project } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { absolutePath, createFileActions, pathInProject } from './file-actions';

const PROJECT = { id: 'p', rootPath: '/code/mipa' } as unknown as Project;

const setup = (openResult: string | null | Error = null, clipboardFails = false, editFails = false) => {
  const opened: string[] = [];
  const edited: [string, string, string][] = [];
  const editor = (name: string) => async (projectId: string, target: string) => {
    if (editFails) {
      throw new Error('no core');
    }
    edited.push([name, projectId, target]);
  };
  const revealed: string[] = [];
  const copied: string[] = [];
  const actions = createFileActions(
    {
      open: async (target) => {
        opened.push(target);
        if (openResult instanceof Error) {
          throw openResult;
        }
        return openResult;
      },
      showInFolder: (target) => revealed.push(target),
    },
    {
      writeText: async (text) => {
        if (clipboardFails) {
          throw new Error('denied');
        }
        copied.push(text);
      },
    },
    { filesTab: editor('filesTab'), nvim: editor('nvim') },
  );
  return { actions, opened, revealed, copied, edited };
};

describe('absolutePath', () => {
  it('joins a project path to its root', () => {
    expect(absolutePath('/code/mipa', 'src/main.ts')).toBe('/code/mipa/src/main.ts');
    expect(absolutePath('/code/mipa/', 'a')).toBe('/code/mipa/a');
    expect(absolutePath('/code/mipa', '')).toBe('/code/mipa');
  });
});

describe('pathInProject', () => {
  it('gives the path relative to the root, or null outside the project', () => {
    expect(pathInProject('/code/mipa', '/code/mipa/src/main.ts')).toBe('src/main.ts');
    expect(pathInProject('/code/mipa/', '/code/mipa/a')).toBe('a');
    expect(pathInProject('/code/mipa', '/code/mipa-old/a')).toBeNull();
    expect(pathInProject('/code/mipa', '/code/mipa/../other/a')).toBeNull();
    expect(pathInProject('/code/mipa', '/code/mipa')).toBeNull();
  });
});

describe('createFileActions', () => {
  it('opens files in the Files tab or in nvim, and reports a failure', async () => {
    const { actions, edited } = setup();
    await actions.edit(PROJECT, 'src/main.ts');
    await actions.editInNvim(PROJECT, 'src/main.ts');
    expect(edited).toEqual([
      ['filesTab', 'p', 'src/main.ts'],
      ['nvim', 'p', '/code/mipa/src/main.ts'],
    ]);
    const failing = setup(null, false, true);
    await failing.actions.edit(PROJECT, 'a.md');
    expect(failing.actions.notice.value).toBe('Could not open a.md: no core');
  });

  it('opens an absolute path in the Files tab inside the project, in nvim outside, and returns a failure', async () => {
    const { actions, edited } = setup();
    expect(await actions.editAbsolute(PROJECT, '/code/mipa/docs/plan.md')).toBeNull();
    expect(await actions.editAbsolute(PROJECT, '/elsewhere/notes.md')).toBeNull();
    expect(edited).toEqual([
      ['filesTab', 'p', 'docs/plan.md'],
      ['nvim', 'p', '/elsewhere/notes.md'],
    ]);
    const failing = setup(null, false, true);
    expect(await failing.actions.editAbsolute(PROJECT, '/elsewhere/notes.md')).toBe('no core');
    expect(failing.actions.notice.value).toBeNull();
  });

  it('opens, reveals and copies with absolute or relative paths', async () => {
    const { actions, opened, revealed, copied } = setup();
    await actions.open('/code/mipa', 'README.md');
    actions.showInFolder('/code/mipa', 'src');
    await actions.copyAbsolutePath('/code/mipa', 'src/main.ts');
    await actions.copyRelativePath('src/main.ts');
    expect(opened).toEqual(['/code/mipa/README.md']);
    expect(revealed).toEqual(['/code/mipa/src']);
    expect(copied).toEqual(['/code/mipa/src/main.ts', 'src/main.ts']);
    expect(actions.notice.value).toBeNull();
  });

  it('reports a file the system could not open until the next action', async () => {
    const { actions } = setup('No application is registered');
    await actions.open('/code/mipa', 'data.bin');
    expect(actions.notice.value).toBe('Could not open data.bin: No application is registered');
    actions.dismissNotice();
    expect(actions.notice.value).toBeNull();

    const failing = setup(new Error('bridge gone')).actions;
    await failing.open('/code/mipa', 'a.txt');
    expect(failing.notice.value).toBe('Could not open a.txt: bridge gone');
  });

  it('reports a copy refused by the clipboard', async () => {
    const { actions } = setup(null, true);
    await actions.copyRelativePath('a.txt');
    expect(actions.notice.value).toBe('Could not copy the path: denied');
  });
});
