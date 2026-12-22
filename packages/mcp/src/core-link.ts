import { CoreClient, ProtocolMismatchError } from '@mipa/client';
import { connectUnixSocket } from '@mipa/client/unix-socket';
import type { MethodParams, MethodResult, ToolsMethodName } from '@mipa/protocol';

export interface CoreLink {
  request<M extends ToolsMethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
  close(): void;
}

const connectionFailure = (socketPath: string, error: unknown): Error => {
  if (error instanceof ProtocolMismatchError) {
    return new Error(`mipa runs another version than this MCP server (${error.message}): restart this session`);
  }
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(`mipa does not answer on ${socketPath} (${reason}): start mipa, then try again`);
};

export const createCoreLink = (socketPath: string): CoreLink => {
  let connected: Promise<CoreClient> | null = null;

  const open = async (): Promise<CoreClient> => {
    try {
      return await CoreClient.connect(await connectUnixSocket(socketPath));
    } catch (error) {
      throw connectionFailure(socketPath, error);
    }
  };

  const client = (): Promise<CoreClient> => {
    if (connected === null) {
      const opening = open();
      const forget = (): void => {
        if (connected === opening) {
          connected = null;
        }
      };
      connected = opening;
      opening.then((core) => core.onClose(forget), forget);
    }
    return connected;
  };

  return {
    request: async (method, params) => (await client()).request(method, params),
    close: () => {
      connected?.then(
        (core) => core.close(),
        () => undefined,
      );
      connected = null;
    },
  };
};
