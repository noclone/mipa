import type { PermissionMode } from '@mipa/protocol';

export type BridgeActivity = 'idle' | 'running' | 'requires_action';

export interface BridgePermissionRequest {
  readonly requestId: string;
  readonly toolUseId: string;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly suggestions: readonly unknown[] | null;
  readonly title: string | null;
  readonly displayName: string | null;
  readonly description: string | null;
}

export type BridgeVerdict =
  | {
      readonly behavior: 'allow';
      readonly updatedInput: Record<string, unknown> | null;
      readonly alwaysAllow: boolean;
    }
  | { readonly behavior: 'deny' };

export type BridgeLoss =
  | { readonly kind: 'expired' }
  | { readonly kind: 'replaced' }
  | { readonly kind: 'unstable' }
  | { readonly kind: 'rejected'; readonly message: string };

export interface BridgeCallbacks {
  message(message: Record<string, unknown>): void;
  permissionAnswer(requestId: string, verdict: BridgeVerdict): boolean;
  interrupt(): void;
  setModel(model: string | null): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  rename(title: string): void;
  lost(loss: BridgeLoss): void;
}

export interface BridgeLink {
  write(message: unknown): void;
  turnEnded(): void;
  askPermission(request: BridgePermissionRequest): void;
  cancelPermission(requestId: string): void;
  reportActivity(activity: BridgeActivity): void;
  sequenceNum(): number;
  close(): Promise<void>;
}

export interface NewBridgeSession {
  readonly title: string;
  readonly cwd: string;
  readonly model: string | null;
}

export interface BridgeClient {
  create(session: NewBridgeSession): Promise<string>;
  attach(sessionId: string, sequenceNum: number | null, callbacks: BridgeCallbacks): Promise<BridgeLink>;
}

export class BridgeLoginError extends Error {
  override readonly name = 'BridgeLoginError';
}

export class BridgeUnavailableError extends Error {
  override readonly name = 'BridgeUnavailableError';
}

export class BridgeRejectedError extends Error {
  override readonly name = 'BridgeRejectedError';
}
