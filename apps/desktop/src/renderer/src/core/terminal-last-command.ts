import type { MethodResult } from '@mipa/protocol';
import type { ToastInput } from '../ui/toasts';

export type TerminalCommandsResult = MethodResult<'terminal.commands'>;

export interface LastCommandCopy {
  readonly text: string | null;
  readonly toast: ToastInput;
}

const TITLE_COMMAND_LENGTH = 40;

const shortCommand = (command: string): string => {
  const line = command.split('\n')[0] ?? '';
  return line.length > TITLE_COMMAND_LENGTH || line !== command ? `${line.slice(0, TITLE_COMMAND_LENGTH)}…` : line;
};

export const lastCommandCopy = ({ reported, commands }: TerminalCommandsResult): LastCommandCopy => {
  const last = commands.at(-1);
  if (last === undefined) {
    return reported
      ? { text: null, toast: { title: 'No command has run in this terminal yet.' } }
      : {
          text: null,
          toast: {
            kind: 'warning',
            title: 'This terminal does not report its commands.',
            description: 'Only zsh terminals do.',
          },
        };
  }
  const text = last.command === null ? last.output : `$ ${last.command}\n${last.output}`;
  return {
    text,
    toast: {
      kind: 'success',
      title:
        last.command === null
          ? 'Copied the output of the last command.'
          : `Copied the output of ${shortCommand(last.command)}`,
      description: last.truncated ? 'Its start had already left the terminal history.' : null,
    },
  };
};
