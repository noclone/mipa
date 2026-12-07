import type { PermissionUpdate, SDKControlResponse, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  attachBridgeSession,
  type BridgeSessionHandle,
  createCodeSession,
  fetchRemoteCredentials,
  isCreateSessionFailure,
  isCredentialsFailure,
  isCredentialsRejection,
  type RemoteCredentials,
} from '@anthropic-ai/claude-agent-sdk/bridge';
import { PermissionMode } from '@mipa/protocol';
import {
  type BridgeCallbacks,
  type BridgeClient,
  type BridgeLink,
  BridgeLoginError,
  BridgeRejectedError,
  BridgeUnavailableError,
  type BridgeVerdict,
  type NewBridgeSession,
} from './bridge-client';

export const BRIDGE_BASE_URL = 'https://api.anthropic.com';

const REQUEST_TIMEOUT_MS = 15_000;
const REFRESH_SHARE = 0.8;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const verdictOf = (response: unknown): BridgeVerdict | null => {
  if (!isRecord(response)) {
    return null;
  }
  if (response.subtype === 'error') {
    return { behavior: 'deny' };
  }
  if (response.subtype !== 'success' || !isRecord(response.response)) {
    return null;
  }
  const verdict = response.response;
  if (verdict.behavior === 'deny') {
    return { behavior: 'deny' };
  }
  if (verdict.behavior !== 'allow') {
    return null;
  }
  return {
    behavior: 'allow',
    updatedInput: isRecord(verdict.updatedInput) ? verdict.updatedInput : null,
    alwaysAllow: Array.isArray(verdict.updatedPermissions) && verdict.updatedPermissions.length > 0,
  };
};

export interface SdkBridgeClientOptions {
  accessToken(): Promise<string | null>;
  readonly baseUrl?: string;
}

export class SdkBridgeClient implements BridgeClient {
  readonly #accessToken: () => Promise<string | null>;
  readonly #baseUrl: string;

  constructor(options: SdkBridgeClientOptions) {
    this.#accessToken = options.accessToken;
    this.#baseUrl = options.baseUrl ?? BRIDGE_BASE_URL;
  }

  async #token(): Promise<string> {
    const token = await this.#accessToken();
    if (token === null) {
      throw new BridgeLoginError('no valid claude.ai login: run claude and log in with your claude.ai account');
    }
    return token;
  }

  async create(session: NewBridgeSession): Promise<string> {
    const created = await createCodeSession(
      this.#baseUrl,
      await this.#token(),
      session.title,
      REQUEST_TIMEOUT_MS,
      [],
      undefined,
      session.cwd,
      session.model ?? undefined,
    );
    if (typeof created === 'string') {
      return created;
    }
    if (created === null) {
      throw new BridgeUnavailableError('claude.ai could not be reached to create the session');
    }
    if (isCredentialsRejection(created)) {
      throw new BridgeLoginError('claude.ai rejected the login: run claude to refresh it');
    }
    if (isCreateSessionFailure(created)) {
      throw new BridgeRejectedError(
        `claude.ai refused to create the session (${created.reason}, HTTP ${created.status})${created.detail === undefined ? '' : `: ${created.detail}`}`,
      );
    }
    throw new BridgeRejectedError('claude.ai refused to create the session');
  }

  async #credentials(sessionId: string): Promise<RemoteCredentials> {
    const credentials = await fetchRemoteCredentials(sessionId, this.#baseUrl, await this.#token(), REQUEST_TIMEOUT_MS);
    if (credentials === null) {
      throw new BridgeUnavailableError('claude.ai could not be reached');
    }
    if (isCredentialsRejection(credentials)) {
      throw new BridgeLoginError('claude.ai rejected the login: run claude to refresh it');
    }
    if (isCredentialsFailure(credentials)) {
      if (credentials.reason === 'session_stale_relogin' || credentials.reason === 'untrusted_device') {
        throw new BridgeLoginError(
          `claude.ai asks for a new login (${credentials.reason}): run claude and log in again`,
        );
      }
      throw new BridgeRejectedError(`claude.ai refused to connect the session (${credentials.reason})`);
    }
    return credentials;
  }

  async attach(sessionId: string, sequenceNum: number | null, callbacks: BridgeCallbacks): Promise<BridgeLink> {
    const credentials = await this.#credentials(sessionId);
    const pendingIds = new Set<string>();
    let closed = false;
    let refreshTimer: NodeJS.Timeout | null = null;
    let handle: BridgeSessionHandle | null = null;

    const lose = (loss: Parameters<BridgeCallbacks['lost']>[0]): void => {
      if (closed) {
        return;
      }
      closed = true;
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
      }
      handle?.close();
      callbacks.lost(loss);
    };

    const scheduleRefresh = (expiresInSeconds: number): void => {
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
      }
      refreshTimer = setTimeout(() => void refresh(), expiresInSeconds * 1000 * REFRESH_SHARE);
      refreshTimer.unref();
    };

    const refresh = async (): Promise<void> => {
      if (closed || handle === null) {
        return;
      }
      try {
        const fresh = await this.#credentials(sessionId);
        await handle.reconnectTransport({
          ingressToken: fresh.worker_jwt,
          apiBaseUrl: fresh.api_base_url,
          epoch: fresh.worker_epoch,
        });
        scheduleRefresh(fresh.expires_in);
      } catch {
        lose({ kind: 'expired' });
      }
    };

    try {
      handle = await attachBridgeSession({
        sessionId,
        ingressToken: credentials.worker_jwt,
        apiBaseUrl: credentials.api_base_url,
        epoch: credentials.worker_epoch,
        ...(sequenceNum === null ? {} : { initialSequenceNum: sequenceNum }),
        onInboundMessage: (message) => {
          if (isRecord(message)) {
            callbacks.message(message);
          }
        },
        onPermissionResponse: (response: SDKControlResponse) => {
          const requestId = response.response.request_id;
          const verdict = verdictOf(response.response);
          if (verdict === null || !pendingIds.has(requestId)) {
            return false;
          }
          pendingIds.delete(requestId);
          return callbacks.permissionAnswer(requestId, verdict) ? undefined : false;
        },
        onInterrupt: () => callbacks.interrupt(),
        onSetModel: async (model) => {
          try {
            await callbacks.setModel(model ?? null);
            return { ok: true };
          } catch (error) {
            return { ok: false, error: messageOf(error) };
          }
        },
        onSetPermissionMode: (mode) => {
          const parsed = PermissionMode.safeParse(mode);
          if (!parsed.success) {
            return { ok: false, error: `mipa does not support the permission mode ${mode}` };
          }
          void callbacks.setPermissionMode(parsed.data).catch(() => undefined);
          return { ok: true };
        },
        onRenameSession: (title) => {
          callbacks.rename(title);
          return { ok: true };
        },
        onClose: (code) => {
          if (code === 401 || code === 4094) {
            void refresh();
          } else if (code === 4090) {
            lose({ kind: 'replaced' });
          } else if (code === 403 || code === 404) {
            lose({ kind: 'rejected', message: `claude.ai closed the session (HTTP ${code})` });
          } else {
            lose({ kind: 'unstable' });
          }
        },
      });
    } catch (error) {
      throw new BridgeUnavailableError(`could not attach to the claude.ai session: ${messageOf(error)}`);
    }
    scheduleRefresh(credentials.expires_in);
    const live = handle;

    return {
      write: (message) => {
        if (!closed) {
          live.write(message as SDKMessage);
        }
      },
      turnEnded: () => {
        if (!closed) {
          live.sendResult();
        }
      },
      askPermission: (request) => {
        if (closed) {
          return;
        }
        pendingIds.add(request.requestId);
        live.sendControlRequest({
          type: 'control_request',
          request_id: request.requestId,
          request: {
            subtype: 'can_use_tool',
            tool_name: request.toolName,
            input: request.input,
            tool_use_id: request.toolUseId,
            ...(request.suggestions === null
              ? {}
              : { permission_suggestions: [...request.suggestions] as PermissionUpdate[] }),
            ...(request.title === null ? {} : { title: request.title }),
            ...(request.displayName === null ? {} : { display_name: request.displayName }),
            ...(request.description === null ? {} : { description: request.description }),
          },
        });
      },
      cancelPermission: (requestId) => {
        if (!closed && pendingIds.delete(requestId)) {
          live.sendControlCancelRequest(requestId);
        }
      },
      reportActivity: (activity) => {
        if (!closed) {
          live.reportState(activity);
        }
      },
      sequenceNum: () => live.getSequenceNum(),
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        if (refreshTimer !== null) {
          clearTimeout(refreshTimer);
        }
        await live.flush().catch(() => undefined);
        live.close();
      },
    };
  }
}
