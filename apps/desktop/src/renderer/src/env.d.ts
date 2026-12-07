import type { MipaBridge } from '../../shared/bridge';

declare global {
  interface Window {
    readonly mipa: MipaBridge;
  }
}
