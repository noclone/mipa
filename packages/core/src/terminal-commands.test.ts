import { Terminal as HeadlessTerminal } from '@xterm/headless';
import { afterEach, describe, expect, it } from 'vitest';
import { CommandTracker, unescapeCommandLine } from './terminal-commands';

const screens: HeadlessTerminal[] = [];

const setup = (cols = 40, rows = 10, scrollback = 100) => {
  const screen = new HeadlessTerminal({ cols, rows, scrollback, allowProposedApi: true });
  screens.push(screen);
  const tracker = new CommandTracker(screen);
  const write = (data: string): Promise<void> => new Promise((resolve) => screen.write(data, resolve));
  return { screen, tracker, write };
};

const PROMPT = '\x1b]133;A\x07$ ';
const run = (commandLine: string, typed = commandLine): string =>
  `${typed}\r\n\x1b]633;E;${commandLine}\x07\x1b]133;C\x07`;
const done = (exitCode: number): string => `\x1b]133;D;${exitCode}\x07`;

afterEach(() => {
  for (const screen of screens.splice(0)) {
    screen.dispose();
  }
});

describe('command tracker', () => {
  it('reports nothing until the shell marks its prompt', async () => {
    const { tracker, write } = setup();
    await write('$ ls\r\nfile\r\n$ ');
    expect(tracker.reported).toBe(false);
    expect(tracker.commands(1)).toEqual([]);
  });

  it('gives the command line, the output and the exit code of each command', async () => {
    const { tracker, write } = setup();
    await write(`${PROMPT}${run('ls')}a\r\nb\r\n${done(0)}${PROMPT}${run('false')}${done(1)}${PROMPT}`);
    expect(tracker.reported).toBe(true);
    expect(tracker.commands(5)).toEqual([
      { command: 'ls', output: 'a\nb', exitCode: 0, running: false, truncated: false },
      { command: 'false', output: '', exitCode: 1, running: false, truncated: false },
    ]);
    expect(tracker.commands(1)).toEqual([
      { command: 'false', output: '', exitCode: 1, running: false, truncated: false },
    ]);
  });

  it('keeps output that does not end with a newline, without what follows on the line', async () => {
    const { tracker, write } = setup();
    await write(`${PROMPT}${run('printf hi')}hi${done(0)}%\r\n${PROMPT}`);
    expect(tracker.commands(1)[0]?.output).toBe('hi');
  });

  it('joins lines the terminal wrapped', async () => {
    const { tracker, write } = setup(10);
    await write(`${PROMPT}${run('echo')}${'x'.repeat(15)}\r\nend\r\n${done(0)}${PROMPT}`);
    expect(tracker.commands(1)[0]?.output).toBe(`${'x'.repeat(15)}\nend`);
  });

  it('gives the output so far of a command still running', async () => {
    const { tracker, write } = setup();
    await write(`${PROMPT}${run('tail -f log')}one\r\ntwo`);
    expect(tracker.commands(1)).toEqual([
      { command: 'tail -f log', output: 'one\ntwo', exitCode: null, running: true, truncated: false },
    ]);
  });

  it('closes a command without an exit code when a prompt comes first', async () => {
    const { tracker, write } = setup();
    await write(`${PROMPT}${run('sleep 9')}^C\r\n${PROMPT}`);
    expect(tracker.commands(1)[0]).toMatchObject({ output: '^C', exitCode: null, running: false });
  });

  it('marks an output whose start left the scrollback', async () => {
    const { tracker, write } = setup(40, 5, 5);
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index}`);
    await write(`${PROMPT}${run('seq')}${lines.join('\r\n')}\r\n${done(0)}${PROMPT}`);
    const [command] = tracker.commands(1);
    expect(command?.truncated).toBe(true);
    expect(command?.output.split('\n').at(-1)).toBe('line 29');
    expect(command?.output).not.toContain('line 0\n');
  });

  it('leaves out a full-screen program and keeps the output written on the normal screen', async () => {
    const { tracker, write } = setup();
    await write(`${PROMPT}${run('vim')}\x1b[?1049hfull screen\x1b[?1049lafter\r\n${done(0)}${PROMPT}`);
    expect(tracker.commands(1)[0]).toMatchObject({ command: 'vim', output: 'after', exitCode: 0 });
  });

  it('has no command line when the shell does not send one', async () => {
    const { tracker, write } = setup();
    await write(`${PROMPT}ls\r\n\x1b]133;C\x07a\r\n${done(0)}${PROMPT}`);
    expect(tracker.commands(1)[0]).toMatchObject({ command: null, output: 'a' });
  });

  it('keeps the last commands only', async () => {
    const { tracker, write } = setup(40, 10, 1000);
    let data = '';
    for (let index = 0; index < 60; index++) {
      data += `${PROMPT}${run(`echo ${index}`)}${index}\r\n${done(0)}`;
    }
    await write(`${data}${PROMPT}`);
    const commands = tracker.commands(100);
    expect(commands).toHaveLength(50);
    expect(commands[0]?.command).toBe('echo 10');
  });
});

describe('unescapeCommandLine', () => {
  it('reverses the escaping of the shell integration', () => {
    expect(unescapeCommandLine('a\\\\b\\x3bc\\x0ad')).toBe('a\\b;c\nd');
  });
});
