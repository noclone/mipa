import { AlreadyRunningError, startDaemon } from './daemon';
import { defaultDaemonPaths } from './paths';

try {
  const daemon = await startDaemon(defaultDaemonPaths());
  console.error(`mipa core listening on ${daemon.socketPath}`);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.once(signal, () => {
      void daemon.stop().then(() => process.exit(0));
    });
  }
} catch (error) {
  console.error(error instanceof AlreadyRunningError ? error.message : error);
  process.exit(error instanceof AlreadyRunningError ? 2 : 1);
}
