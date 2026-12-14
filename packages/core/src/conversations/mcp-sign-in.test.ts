import { describe, expect, it } from 'vitest';
import { MISSING_SIGN_IN_URL, startMcpSignIn, UNSUPPORTED_SIGN_IN } from './mcp-sign-in';

const sessionAnswering = (response: unknown) => {
  const calls: unknown[][] = [];
  return {
    calls,
    session: {
      mcpAuthenticate(...args: unknown[]) {
        calls.push(args);
        return Promise.resolve(response);
      },
    },
  };
};

describe('startMcpSignIn', () => {
  it('asks Claude Code to sign in to the server and returns the page the user opens', async () => {
    const { session, calls } = sessionAnswering({
      authUrl: 'https://auth.example.com/authorize?state=abc',
      requiresUserAction: true,
      callbackExpected: true,
      redirectScheme: 'localhost',
      callbackPort: 3118,
    });
    expect(await startMcpSignIn(session, 'docs')).toBe('https://auth.example.com/authorize?state=abc');
    expect(calls).toEqual([['docs']]);
  });

  it('returns no page when Claude Code signs in without the user', async () => {
    const { session } = sessionAnswering({ requiresUserAction: false });
    expect(await startMcpSignIn(session, 'docs')).toBeNull();
  });

  it('fails when Claude Code asks for the user but gives no page', async () => {
    const { session } = sessionAnswering({ requiresUserAction: true });
    await expect(startMcpSignIn(session, 'docs')).rejects.toThrow(MISSING_SIGN_IN_URL);
  });

  it('fails when Claude Code answers something else', async () => {
    const { session } = sessionAnswering({ authUrl: 42 });
    await expect(startMcpSignIn(session, 'docs')).rejects.toThrow();
  });

  it('fails clearly when the SDK has no sign-in request', async () => {
    await expect(startMcpSignIn({}, 'docs')).rejects.toThrow(UNSUPPORTED_SIGN_IN);
  });
});
