import { z } from 'zod';

const SignInResponse = z.object({
  authUrl: z.string().optional(),
  requiresUserAction: z.boolean().optional(),
});

export const UNSUPPORTED_SIGN_IN = 'This version of Claude Code can’t sign in to MCP servers.';
export const MISSING_SIGN_IN_URL = 'Claude Code gave no sign-in page for this server.';

export const startMcpSignIn = async (session: object, name: string): Promise<string | null> => {
  const authenticate: unknown = Reflect.get(session, 'mcpAuthenticate');
  if (typeof authenticate !== 'function') {
    throw new Error(UNSUPPORTED_SIGN_IN);
  }
  const response = SignInResponse.parse(await Reflect.apply(authenticate, session, [name]));
  if (response.requiresUserAction === false) {
    return null;
  }
  if (response.authUrl === undefined || response.authUrl === '') {
    throw new Error(MISSING_SIGN_IN_URL);
  }
  return response.authUrl;
};
