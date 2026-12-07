import { ProtocolMismatchError } from '@mipa/client';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const connectionFailure = (error: unknown): string => {
  if (error instanceof ProtocolMismatchError) {
    const versions = `protocol ${error.coreVersion}, app ${error.clientVersion}`;
    return error.coreVersion < error.clientVersion
      ? `The running mipa core is older than this app (${versions}). Stop it with "npm run core:stop": its terminals and agents close, and the app starts a new core.`
      : `The running mipa core is newer than this app (${versions}). Rebuild or update the app.`;
  }
  return `cannot reach the mipa core (${messageOf(error)}), retrying…`;
};
