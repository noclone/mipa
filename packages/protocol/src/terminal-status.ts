import { z } from 'zod';

export const TerminalStatus = z.object({
  cwd: z.string().nullable(),
  foregroundProcess: z.string().nullable(),
});
export type TerminalStatus = z.infer<typeof TerminalStatus>;

export const TerminalCommand = z.object({
  command: z.string().nullable(),
  output: z.string(),
  exitCode: z.number().int().nullable(),
  running: z.boolean(),
  truncated: z.boolean(),
});
export type TerminalCommand = z.infer<typeof TerminalCommand>;

export const MAX_TERMINAL_COMMANDS = 50;
