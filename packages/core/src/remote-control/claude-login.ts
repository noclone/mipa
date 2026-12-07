import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const Credentials = z.object({
  claudeAiOauth: z.object({
    accessToken: z.string().min(1),
    expiresAt: z.number().optional(),
  }),
});

export const credentialsPath = (configDir: string): string => path.join(configDir, '.credentials.json');

export const readAccessToken = async (configDir: string, now: () => number = Date.now): Promise<string | null> => {
  let content: string;
  try {
    content = await readFile(credentialsPath(configDir), 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = Credentials.safeParse(JSON.parse(content));
    if (!parsed.success) {
      return null;
    }
    const { accessToken, expiresAt } = parsed.data.claudeAiOauth;
    return expiresAt !== undefined && expiresAt <= now() ? null : accessToken;
  } catch {
    return null;
  }
};
