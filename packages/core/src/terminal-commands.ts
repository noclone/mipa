import { MAX_TERMINAL_COMMANDS, type TerminalCommand } from '@mipa/protocol';
import type { Terminal as HeadlessTerminal, IBuffer, IDisposable, IMarker } from '@xterm/headless';

export const PROMPT_MARK = 133;
export const COMMAND_LINE_MARK = 633;

interface TrackedCommand {
  readonly command: string | null;
  readonly start: IMarker;
  readonly startColumn: number;
  end: IMarker | null;
  endColumn: number;
  exitCode: number | null;
}

interface Position {
  readonly row: number;
  readonly column: number;
}

export const unescapeCommandLine = (text: string): string =>
  text.replace(/\\(\\|x([0-9a-fA-F]{2}))/g, (_match, escaped: string, hex: string | undefined) =>
    hex === undefined ? escaped : String.fromCharCode(Number.parseInt(hex, 16)),
  );

const parseExitCode = (text: string | undefined): number | null => {
  if (text === undefined || !/^-?\d+$/.test(text)) {
    return null;
  }
  return Number(text);
};

const rowOf = (marker: IMarker | null): number | null =>
  marker === null || marker.isDisposed || marker.line < 0 ? null : marker.line;

const readRange = (buffer: IBuffer, from: Position, to: Position): string => {
  let text = '';
  for (let row = from.row; row <= to.row; row++) {
    const line = buffer.getLine(row);
    if (line === undefined) {
      break;
    }
    if (row > from.row && !line.isWrapped) {
      text += '\n';
    }
    const continues = row < to.row && (buffer.getLine(row + 1)?.isWrapped ?? false);
    text += line.translateToString(
      !continues,
      row === from.row ? from.column : 0,
      row === to.row ? to.column : undefined,
    );
  }
  return text.replace(/\s+$/, '');
};

export class CommandTracker {
  readonly #screen: HeadlessTerminal;
  readonly #handlers: IDisposable[];
  readonly #commands: TrackedCommand[] = [];
  #commandLine: string | null = null;
  #reported = false;

  constructor(screen: HeadlessTerminal) {
    this.#screen = screen;
    this.#handlers = [
      screen.parser.registerOscHandler(PROMPT_MARK, (data) => this.#promptMark(data)),
      screen.parser.registerOscHandler(COMMAND_LINE_MARK, (data) => this.#commandLineMark(data)),
    ];
  }

  get reported(): boolean {
    return this.#reported;
  }

  commands(limit: number): TerminalCommand[] {
    const buffer = this.#screen.buffer.normal;
    return this.#commands.slice(-limit).map((tracked) => this.#describe(buffer, tracked));
  }

  dispose(): void {
    for (const handler of this.#handlers) {
      handler.dispose();
    }
    for (const tracked of this.#commands.splice(0)) {
      tracked.start.dispose();
      tracked.end?.dispose();
    }
  }

  #promptMark(data: string): boolean {
    this.#reported = true;
    const [kind, argument] = data.split(';');
    switch (kind) {
      case 'A':
        this.#finish(null);
        break;
      case 'C':
        this.#begin();
        break;
      case 'D':
        this.#finish(parseExitCode(argument));
        break;
    }
    return true;
  }

  #commandLineMark(data: string): boolean {
    if (data.startsWith('E;')) {
      this.#reported = true;
      this.#commandLine = unescapeCommandLine(data.slice(2));
    }
    return true;
  }

  #begin(): void {
    this.#finish(null);
    const command = this.#commandLine;
    this.#commandLine = null;
    if (this.#screen.buffer.active !== this.#screen.buffer.normal) {
      return;
    }
    const start = this.#screen.registerMarker(0);
    if (start === undefined) {
      return;
    }
    this.#commands.push({
      command,
      start,
      startColumn: this.#screen.buffer.normal.cursorX,
      end: null,
      endColumn: 0,
      exitCode: null,
    });
    while (this.#commands.length > MAX_TERMINAL_COMMANDS) {
      const dropped = this.#commands.shift();
      dropped?.start.dispose();
      dropped?.end?.dispose();
    }
  }

  #finish(exitCode: number | null): void {
    const last = this.#commands.at(-1);
    if (last === undefined || last.end !== null) {
      return;
    }
    if (this.#screen.buffer.active !== this.#screen.buffer.normal) {
      last.start.dispose();
      this.#commands.pop();
      return;
    }
    const end = this.#screen.registerMarker(0);
    if (end === undefined) {
      return;
    }
    last.end = end;
    last.endColumn = this.#screen.buffer.normal.cursorX;
    last.exitCode = exitCode;
  }

  #describe(buffer: IBuffer, tracked: TrackedCommand): TerminalCommand {
    const running = tracked.end === null;
    const startRow = rowOf(tracked.start);
    const endRow = running ? buffer.baseY + buffer.cursorY : rowOf(tracked.end);
    const endColumn = running ? buffer.cursorX : tracked.endColumn;
    const base = { command: tracked.command, exitCode: tracked.exitCode, running };
    if (endRow === null) {
      return { ...base, output: '', truncated: true };
    }
    const from = startRow === null ? { row: 0, column: 0 } : { row: startRow, column: tracked.startColumn };
    return {
      ...base,
      output: readRange(buffer, from, { row: endRow, column: endColumn }),
      truncated: startRow === null,
    };
  }
}
