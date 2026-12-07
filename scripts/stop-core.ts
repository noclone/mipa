import { corePidPath, defaultDaemonPaths } from '../packages/core/src/paths.ts';
import { stopCore } from '../packages/core/src/stop-core.ts';

const pidPath = corePidPath(defaultDaemonPaths().runtimeDir);
const outcome = await stopCore(pidPath);
switch (outcome.kind) {
  case 'notRunning':
    console.log('no mipa core is running');
    break;
  case 'notCore':
    console.error(`process ${outcome.pid} from ${pidPath} is not a mipa core, leaving it alone`);
    process.exit(1);
    break;
  case 'stillRunning':
    console.error(`mipa core ${outcome.pid} did not stop within 5 s`);
    process.exit(1);
    break;
  case 'stopped':
    console.log(`stopped mipa core ${outcome.pid}`);
}
