import { z } from 'zod';

export const TerminalStatus = z.object({
  cwd: z.string().nullable(),
  foregroundProcess: z.string().nullable(),
});
export type TerminalStatus = z.infer<typeof TerminalStatus>;
