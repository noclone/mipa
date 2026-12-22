import type { Project, ProjectId } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { absolutePath, createFileActions } from './file-actions';

const setup = (openResult: string | null | Error = null, clipboardFails = false, editFails = false) => {
  const opened: string[] = [];
  const edited: [string, string][] = [];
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
    async (projectId, target) => {
      if (editFails) {
        throw new Error('no core');
      }
      edited.push([projectId, target]);
    },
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

describe('createFileActions', () => {
  it('opens files in the editor of the project, and reports a failure', async () => {
    const project = { id: 'p', rootPath: '/code/mipa' } as unknown as Project;
    const { actions, edited } = setup();
    await actions.edit(project, 'src/main.ts');
    expect(edited).toEqual([['p', '/code/mipa/src/main.ts']]);
    const failing = setup(null, false, true);
    await failing.actions.edit(project, 'a.md');
    expect(failing.actions.notice.value).toBe('Could not open a.md: no core');
  });

  it('opens a file by its absolute path in the editor, even outside the project, and returns a failure', async () => {
    const project = 'p' as ProjectId;
    const { actions, edited } = setup();
    expect(await actions.editAbsolute(project, '/elsewhere/notes.md')).toBeNull();
    expect(edited).toEqual([['p', '/elsewhere/notes.md']]);
    const failing = setup(null, false, true);
    expect(await failing.actions.editAbsolute(project, '/elsewhere/notes.md')).toBe('no core');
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
