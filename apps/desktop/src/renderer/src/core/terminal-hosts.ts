import type { TerminalAttachment } from '@mipa/client';
import { layoutTerminalIds, type TerminalId, type WorkspaceState } from '@mipa/protocol';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { type ITheme, Terminal } from '@xterm/xterm';
import { computed, type InjectionKey, inject, type Ref, readonly, ref, watch } from 'vue';
import type { CoreConnection } from './connection';
import {
  sameFindToggles,
  type TerminalFindResults,
  type TerminalFindToggles,
  terminalSearchOptions,
} from './terminal-find';
import { terminalFontFamily } from './terminal-font';
import { createTerminalLinks } from './terminal-links';

const SCROLLBACK_LINES = 5000;
const RESIZE_DELAY_MS = 30;

const cssVariable = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const currentTheme = (): ITheme => ({
  background: cssVariable('--bg-terminal'),
  foreground: cssVariable('--fg'),
  cursor: cssVariable('--fg'),
  cursorAccent: cssVariable('--bg-terminal'),
  selectionBackground: cssVariable('--selection'),
});

export class TerminalHost {
  readonly terminalId: TerminalId;
  readonly #connection: CoreConnection;
  readonly #terminal: Terminal;
  readonly #fit = new FitAddon();
  readonly #search = new SearchAddon();
  readonly findRequest: Readonly<Ref<number>>;
  readonly #findRequest = ref(0);
  readonly #element = document.createElement('div');
  #opened = false;
  #mounted = false;
  #disposed = false;
  #generation = -1;
  #attachment: TerminalAttachment | null = null;
  #resizeTimer: ReturnType<typeof setTimeout> | null = null;
  #findToggles: TerminalFindToggles | null = null;

  constructor(terminalId: TerminalId, connection: CoreConnection, openLink: (url: string) => void, fontFamily: string) {
    this.terminalId = terminalId;
    this.#connection = connection;
    this.#element.className = 'terminal-host';
    this.#terminal = new Terminal({
      scrollback: SCROLLBACK_LINES,
      fontFamily,
      fontSize: 13,
      theme: currentTheme(),
      allowProposedApi: true,
    });
    this.findRequest = readonly(this.#findRequest);
    this.#terminal.loadAddon(this.#fit);
    this.#terminal.loadAddon(this.#search);
    this.#terminal.loadAddon(createTerminalLinks(openLink));
    this.#terminal.onData((data) => {
      void this.#connection.requestQuietly('terminal.input', { terminalId, data }).catch(() => undefined);
    });
  }

  mount(container: HTMLElement): void {
    container.appendChild(this.#element);
    this.#mounted = true;
    if (!this.#opened) {
      this.#terminal.open(this.#element);
      this.#opened = true;
    }
    this.fit();
  }

  unmount(container: HTMLElement): void {
    if (this.#element.parentElement === container) {
      container.removeChild(this.#element);
      this.#mounted = false;
    }
  }

  focus(): void {
    this.#terminal.focus();
  }

  setFontFamily(fontFamily: string): void {
    if (this.#terminal.options.fontFamily !== fontFamily) {
      this.#terminal.options.fontFamily = fontFamily;
      this.fit();
    }
  }

  requestFind(): void {
    this.#findRequest.value += 1;
  }

  find(query: string, toggles: TerminalFindToggles, direction: 'next' | 'previous', incremental = false): void {
    if (this.#findToggles !== null && !sameFindToggles(this.#findToggles, toggles)) {
      this.#search.clearDecorations();
    }
    this.#findToggles = toggles;
    const options = terminalSearchOptions(toggles, incremental);
    if (direction === 'next') {
      this.#search.findNext(query, options);
    } else {
      this.#search.findPrevious(query, options);
    }
  }

  clearFind(): void {
    this.#findToggles = null;
    this.#search.clearDecorations();
    this.#terminal.clearSelection();
  }

  onFindResults(listener: (results: TerminalFindResults) => void): () => void {
    const subscription = this.#search.onDidChangeResults(({ resultIndex, resultCount }) =>
      listener({ index: resultIndex, count: resultCount }),
    );
    return () => subscription.dispose();
  }

  async copySelection(): Promise<void> {
    if (this.#terminal.hasSelection()) {
      await navigator.clipboard.writeText(this.#terminal.getSelection());
    }
  }

  async paste(): Promise<void> {
    this.#terminal.paste(await navigator.clipboard.readText());
  }

  fit(): void {
    if (!this.#mounted || !this.#opened || this.#disposed) {
      return;
    }
    const proposed = this.#fit.proposeDimensions();
    if (proposed === undefined || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) {
      return;
    }
    const cols = Math.max(proposed.cols, 2);
    const rows = Math.max(proposed.rows, 1);
    if (cols !== this.#terminal.cols || rows !== this.#terminal.rows) {
      this.#terminal.resize(cols, rows);
      this.#scheduleResize();
    }
  }

  async connect(generation: number): Promise<void> {
    if (this.#generation === generation || this.#disposed) {
      return;
    }
    this.#generation = generation;
    this.#attachment = null;
    let attachment: TerminalAttachment;
    try {
      attachment = await this.#connection.attachTerminal(this.terminalId, {
        snapshot: ({ snapshot, cols, rows }) => {
          this.#terminal.reset();
          this.#terminal.resize(cols, rows);
          this.#terminal.write(snapshot);
          this.fit();
        },
        output: (data) => this.#terminal.write(data),
      });
    } catch {
      if (this.#generation === generation) {
        this.#generation = -1;
      }
      return;
    }
    if (this.#disposed || this.#generation !== generation) {
      await attachment.detach().catch(() => undefined);
      return;
    }
    this.#attachment = attachment;
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    if (this.#resizeTimer !== null) {
      clearTimeout(this.#resizeTimer);
    }
    void this.#attachment?.detach().catch(() => undefined);
    this.#attachment = null;
    this.#terminal.dispose();
    this.#element.remove();
  }

  #scheduleResize(): void {
    if (this.#resizeTimer !== null) {
      clearTimeout(this.#resizeTimer);
    }
    this.#resizeTimer = setTimeout(() => {
      this.#resizeTimer = null;
      const { cols, rows } = this.#terminal;
      void this.#connection
        .requestQuietly('terminal.resize', { terminalId: this.terminalId, cols, rows })
        .catch(() => undefined);
    }, RESIZE_DELAY_MS);
  }
}

export interface TerminalHosts {
  acquire(terminalId: TerminalId): TerminalHost;
}

const workspaceTerminalIds = (state: WorkspaceState | null): Set<TerminalId> =>
  new Set(
    state === null
      ? []
      : state.projects.flatMap((project) => project.tabs.flatMap((tab) => layoutTerminalIds(tab.root))),
  );

export const createTerminalHosts = (connection: CoreConnection, openLink: (url: string) => void): TerminalHosts => {
  const hosts = new Map<TerminalId, TerminalHost>();
  const fontFamily = computed(() => terminalFontFamily(connection.workspace.value?.settings.terminalFont ?? null));

  const create = (terminalId: TerminalId): TerminalHost => {
    const host = new TerminalHost(terminalId, connection, openLink, fontFamily.value);
    hosts.set(terminalId, host);
    return host;
  };

  watch(
    [connection.workspace, connection.generation, connection.status],
    ([state, generation, status]) => {
      const wanted = workspaceTerminalIds(state);
      for (const [terminalId, host] of hosts) {
        if (!wanted.has(terminalId)) {
          host.dispose();
          hosts.delete(terminalId);
        }
      }
      for (const terminalId of wanted) {
        const host = hosts.get(terminalId) ?? create(terminalId);
        if (status === 'connected') {
          void host.connect(generation);
        }
      }
    },
    { immediate: true },
  );

  watch(fontFamily, (family) => {
    for (const host of hosts.values()) {
      host.setFontFamily(family);
    }
  });

  return {
    acquire: (terminalId) => hosts.get(terminalId) ?? create(terminalId),
  };
};

export const TerminalHostsKey: InjectionKey<TerminalHosts> = Symbol('TerminalHosts');

export const useTerminalHosts = (): TerminalHosts => {
  const hosts = inject(TerminalHostsKey);
  if (hosts === undefined) {
    throw new Error('the terminal hosts are not provided');
  }
  return hosts;
};
