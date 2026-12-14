import { describe, expect, it } from 'vitest';
import { lastCommandCopy } from './terminal-last-command';

const command = { command: 'ls -a', output: 'a\nb', exitCode: 0, running: false, truncated: false };

describe('lastCommandCopy', () => {
  it('copies the command line and the output of the last command', () => {
    expect(lastCommandCopy({ reported: true, commands: [command] })).toEqual({
      text: '$ ls -a\na\nb',
      toast: { kind: 'success', title: 'Copied the output of ls -a', description: null },
    });
  });

  it('copies the output alone when the command line is unknown, and says when its start is lost', () => {
    expect(lastCommandCopy({ reported: true, commands: [{ ...command, command: null, truncated: true }] })).toEqual({
      text: 'a\nb',
      toast: {
        kind: 'success',
        title: 'Copied the output of the last command.',
        description: 'Its start had already left the terminal history.',
      },
    });
  });

  it('shortens a long or multi-line command line in the title', () => {
    const long = `echo ${'x'.repeat(60)}`;
    expect(lastCommandCopy({ reported: true, commands: [{ ...command, command: long }] }).toast.title).toBe(
      `Copied the output of ${long.slice(0, 40)}…`,
    );
    expect(lastCommandCopy({ reported: true, commands: [{ ...command, command: 'for x\ndo' }] }).toast.title).toBe(
      'Copied the output of for x…',
    );
  });

  it('copies nothing when no command ran or the shell does not report its commands', () => {
    expect(lastCommandCopy({ reported: true, commands: [] })).toEqual({
      text: null,
      toast: { title: 'No command has run in this terminal yet.' },
    });
    expect(lastCommandCopy({ reported: false, commands: [] })).toMatchObject({
      text: null,
      toast: { kind: 'warning', title: 'This terminal does not report its commands.' },
    });
  });
});
