import { spawn } from 'node:child_process';
import { app } from 'electron';

const [daemonPath, socketPath, mode] = process.argv.slice(-3);

app.whenReady().then(() => {
  const child = spawn(process.execPath, [daemonPath, socketPath], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  child.unref();
  console.log(`LAUNCHED ${JSON.stringify({ launcherPid: process.pid, daemonPid: child.pid })}`);
  if (mode === 'quit') {
    setTimeout(() => app.quit(), 4000);
  }
});
