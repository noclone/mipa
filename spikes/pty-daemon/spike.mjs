import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const electronBin = createRequire(import.meta.url)('electron');
const runtimeDir = path.join(process.env.XDG_RUNTIME_DIR ?? os.tmpdir(), 'mipa-spike-pty-daemon');
const logPath = path.join(here, 'result.log');
const lines = [];

const log = (line) => {
  lines.push(line);
  console.log(line);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitFor = async (predicate, timeoutMs, label) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await sleep(50);
  }
  throw new Error(`timeout waiting for ${label}`);
};

const connect = (socketPath) =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let pending = '';
    let output = '';
    let hello = null;
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      pending += chunk.toString('utf8');
      const parts = pending.split('\n');
      pending = parts.pop();
      for (const part of parts) {
        if (part.length === 0) {
          continue;
        }
        const message = JSON.parse(part);
        if (message.type === 'hello') {
          hello = message;
          resolve(client);
        } else if (message.type === 'data') {
          output += message.data;
        }
      }
    });
    const client = {
      get hello() {
        return hello;
      },
      send: (message) => socket.write(`${JSON.stringify(message)}\n`),
      expect: async (pattern, label) => {
        let match = null;
        await waitFor(
          () => {
            match = output.match(pattern);
            return match !== null;
          },
          5000,
          label,
        );
        return match;
      },
      close: () => socket.destroy(),
    };
  });

const check = (name, ok, detail) => {
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return ok;
};

const runScenario = async (mode) => {
  log(`\n== scenario: launcher ${mode} ==`);
  const socketPath = path.join(runtimeDir, `core-${mode}.sock`);
  fs.rmSync(socketPath, { force: true });
  let passed = true;

  const launcher = spawn(electronBin, ['--no-sandbox', path.join(here, 'launcher.mjs'), path.join(here, 'daemon.mjs'), socketPath, mode], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let launcherOut = '';
  let launcherErr = '';
  launcher.stdout.on('data', (chunk) => {
    launcherOut += chunk.toString('utf8');
  });
  launcher.stderr.on('data', (chunk) => {
    launcherErr += chunk.toString('utf8');
  });
  const launcherExit = new Promise((resolve) => launcher.on('exit', (code, signal) => resolve({ code, signal })));

  try {
    await waitFor(() => /LAUNCHED (\{.*\})/.test(launcherOut), 20000, 'launcher to spawn the daemon');
  } catch (error) {
    log(`launcher stderr:\n${launcherErr}`);
    launcher.kill('SIGKILL');
    throw error;
  }
  const { daemonPid, launcherPid } = JSON.parse(launcherOut.match(/LAUNCHED (\{.*\})/)[1]);
  passed &= check('launcher is the Electron main process itself', launcherPid === launcher.pid, `pid ${launcherPid}`);
  await waitFor(() => fs.existsSync(socketPath), 5000, 'daemon socket');

  const first = await connect(socketPath);
  const { versions, shellPid } = first.hello;
  passed &= check('daemon runs on the Electron binary in Node mode', versions.electron !== null, `electron ${versions.electron}, node ${versions.node}, abi ${versions.modules}`);
  passed &= check('daemon pid matches the spawned child', first.hello.daemonPid === daemonPid, `pid ${daemonPid}`);

  first.send({ type: 'input', data: 'export SPIKE_VAR=kept; echo M1-$((6*7))-$$\n' });
  const m1 = await first.expect(/M1-42-(\d+)/, 'first shell output');
  passed &= check('pty output streams to the client', Number(m1[1]) === shellPid, `shell pid ${shellPid}`);
  first.close();

  if (mode === 'kill') {
    launcher.kill('SIGKILL');
  }
  const exit = await launcherExit;
  log(`launcher exited: code=${exit.code} signal=${exit.signal}`);
  await sleep(1500);

  passed &= check('launcher process is gone', !isAlive(launcherPid));
  passed &= check('daemon survives the launcher', isAlive(daemonPid));
  passed &= check('shell survives the launcher', isAlive(shellPid));

  const second = await connect(socketPath);
  passed &= check('reconnect reaches the same daemon and shell', second.hello.daemonPid === daemonPid && second.hello.shellPid === shellPid);
  passed &= check('replay buffer holds the earlier output', /M1-42-\d+/.test(second.hello.replay));

  second.send({ type: 'input', data: 'echo M2-$((6*7))-$SPIKE_VAR-$$\n' });
  const m2 = await second.expect(/M2-42-kept-(\d+)/, 'second shell output');
  passed &= check('shell state is intact after reconnect', Number(m2[1]) === shellPid);

  second.send({ type: 'resize', cols: 100, rows: 30 });
  second.send({ type: 'input', data: "echo M3-$((6*7))-$(stty size | tr ' ' x)\n" });
  const m3 = await second.expect(/M3-42-(\d+x\d+)/, 'stty size output');
  passed &= check('resize reaches the pty', m3[1] === '30x100', m3[1]);

  second.send({ type: 'shutdown' });
  await waitFor(() => !isAlive(daemonPid) && !isAlive(shellPid), 5000, 'daemon shutdown');
  passed &= check('shutdown stops the daemon and the shell', true);
  passed &= check('shutdown removes the socket', !fs.existsSync(socketPath));
  second.close();
  return Boolean(passed);
};

fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
log(`date: ${new Date().toISOString()}`);
log(`system node: ${process.versions.node}`);

let allPassed = true;
for (const mode of ['quit', 'kill']) {
  try {
    allPassed = (await runScenario(mode)) && allPassed;
  } catch (error) {
    allPassed = false;
    log(`FAIL  scenario ${mode} aborted: ${error.message}`);
  }
}
log(`\nresult: ${allPassed ? 'ALL PASS' : 'FAILURES'}`);
fs.writeFileSync(logPath, `${lines.join('\n')}\n`);
process.exit(allPassed ? 0 : 1);
