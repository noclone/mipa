import { ProtocolError, ProtocolMismatchError } from '@mipa/client';
import { PROTOCOL_VERSION } from '@mipa/protocol';
import { describe, expect, it } from 'vitest';
import { connectionFailure } from './connection-failure';

describe('connectionFailure', () => {
  it('tells the user to stop a core older than the app', () => {
    expect(connectionFailure(new ProtocolMismatchError(PROTOCOL_VERSION - 1))).toBe(
      `The running mipa core is older than this app (protocol ${PROTOCOL_VERSION - 1}, app ${PROTOCOL_VERSION}). Stop it with "npm run core:stop": its terminals and agents close, and the app starts a new core.`,
    );
  });

  it('tells the user to update an app older than the core', () => {
    expect(connectionFailure(new ProtocolMismatchError(PROTOCOL_VERSION + 1))).toContain('newer than this app');
  });

  it('keeps retrying quietly on other failures', () => {
    expect(connectionFailure(new ProtocolError('no hello from the core'))).toBe(
      'cannot reach the mipa core (no hello from the core), retrying…',
    );
  });
});
