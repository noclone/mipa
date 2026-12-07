import type { GroupId, PaneId, ProjectId } from '@mipa/protocol';
import { type InjectionKey, inject, type Ref, ref } from 'vue';
import type { IconName } from '../components/AppIcon.vue';
import type { ChangeScope } from '../git/branch-compare';
import type { PickerItem } from './picker';

export interface Confirmation {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly subject?: string;
  readonly confirmIcon?: IconName;
  confirm(): Promise<void>;
}

export interface Prompt {
  readonly title: string;
  readonly initial: string;
  readonly submitLabel: string;
  readonly whenEmpty?: { readonly placeholder: string; readonly help: string };
  submit(value: string): Promise<void>;
}

export interface Choice {
  readonly label: string;
  readonly placeholder: string;
  readonly items: readonly PickerItem[];
  choose(id: string): Promise<void>;
}

export interface MenuItem {
  readonly label: string;
  readonly hint: string | null;
  readonly enabled: boolean;
  readonly destructive: boolean;
  readonly checked?: boolean;
  readonly icon?: IconName;
  run(): void;
}

export interface MenuHeading {
  readonly heading: string;
}

export interface MenuNote {
  readonly note: string;
}

export interface ImagePreview {
  readonly src: string;
  readonly label: string;
}

export type MenuEntry = MenuItem | MenuHeading | MenuNote | 'separator';

export interface ActionMenuItem {
  readonly label: string;
  readonly status: string | null;
  readonly tone: 'active' | 'warning' | null;
  readonly description: string;
  readonly enabled: boolean;
  run(): void;
}

export type ActionMenuEntry = ActionMenuItem | 'separator';

export interface ActionMenu {
  readonly right: number;
  readonly top: number;
  readonly width: number;
  readonly focusFirst: boolean;
  readonly entries: readonly ActionMenuEntry[];
}

export interface BranchPickerAnchor {
  readonly projectId: ProjectId;
  readonly left: number;
  readonly top: number;
}

export interface ScopeMenuModel {
  readonly projectId: ProjectId;
  readonly left: number;
  readonly top: number;
  readonly baseRef: string | null;
  readonly allDetail: string;
  readonly uncommittedDetail: string;
  readonly current: ChangeScope;
  choose(scope: ChangeScope): void;
  changeBase(): void;
  openGraph(): void;
}

export interface BaseRefChoice {
  readonly projectId: ProjectId;
  readonly pinned: string | null;
  readonly fallback: string | null;
  readonly remoteCount: number;
}

export interface Menu {
  readonly x: number;
  readonly y: number;
  readonly above?: boolean;
  readonly entries: readonly MenuEntry[];
}

export type Overlay =
  | { readonly kind: 'palette' }
  | { readonly kind: 'projects' }
  | { readonly kind: 'sessions'; readonly query?: string; readonly resumeIn?: PaneId }
  | { readonly kind: 'prompt'; readonly prompt: Prompt }
  | { readonly kind: 'choice'; readonly choice: Choice }
  | { readonly kind: 'confirm'; readonly confirmation: Confirmation }
  | { readonly kind: 'contextMenu'; readonly menu: Menu }
  | { readonly kind: 'actionMenu'; readonly menu: ActionMenu }
  | { readonly kind: 'branchPicker'; readonly anchor: BranchPickerAnchor }
  | { readonly kind: 'scopeMenu'; readonly menu: ScopeMenuModel }
  | { readonly kind: 'baseRef'; readonly choice: BaseRefChoice }
  | { readonly kind: 'keybindings' }
  | { readonly kind: 'settings' }
  | { readonly kind: 'image'; readonly image: ImagePreview }
  | { readonly kind: 'worktreeCreate'; readonly parentId: ProjectId; readonly branch: string | null }
  | { readonly kind: 'worktreeDelete'; readonly projectId: ProjectId }
  | { readonly kind: 'worktreeDetails'; readonly projectId: ProjectId }
  | { readonly kind: 'projectSettings'; readonly projectId: ProjectId }
  | { readonly kind: 'groupSettings'; readonly groupId: GroupId };

export type OverlayKind = Overlay['kind'];

export type Mode = 'resize';

export interface UiState {
  readonly overlay: Readonly<Ref<Overlay | null>>;
  readonly overlaySerial: Readonly<Ref<number>>;
  readonly mode: Readonly<Ref<Mode | null>>;
  readonly capturingKeys: Ref<boolean>;
  readonly focusRequest: Readonly<Ref<number>>;
  open(overlay: Overlay): void;
  close(): void;
  setMode(mode: Mode | null): void;
  requestPaneFocus(): void;
}

export const createUiState = (): UiState => {
  const overlay = ref<Overlay | null>(null);
  const overlaySerial = ref(0);
  const mode = ref<Mode | null>(null);
  const capturingKeys = ref(false);
  const focusRequest = ref(0);
  const requestPaneFocus = (): void => {
    focusRequest.value += 1;
  };
  return {
    overlay,
    overlaySerial,
    mode,
    capturingKeys,
    focusRequest,
    open: (next) => {
      mode.value = null;
      overlaySerial.value += 1;
      overlay.value = next;
    },
    close: () => {
      overlay.value = null;
      capturingKeys.value = false;
      requestPaneFocus();
    },
    setMode: (next) => {
      mode.value = next;
    },
    requestPaneFocus,
  };
};

export const UiStateKey: InjectionKey<UiState> = Symbol('UiState');

export const useUi = (): UiState => {
  const ui = inject(UiStateKey);
  if (ui === undefined) {
    throw new Error('the UI state is not provided');
  }
  return ui;
};
