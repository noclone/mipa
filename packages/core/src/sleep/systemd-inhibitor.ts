import { spawn } from 'node:child_process';
import type { SleepHold, SleepInhibitor } from './sleep-guard';

const MAX_STDERR = 2000;

export interface SystemdInhibitorOptions {
  readonly executable: () => string | null;
  readonly log: (message: string) => void;
}

export const INHIBITOR_ARGS = ['--what=sleep', '--who=mipa', '--why=Agents are working', '--mode=block', 'cat'];

export const systemdInhibitor = ({ executable, log }: SystemdInhibitorOptions): SleepInhibitor => {
  let reportedMissing = false;
  return {
    hold: (): SleepHold => {
      const file = executable();
      if (file === null) {
        if (!reportedMissing) {
          reportedMissing = true;
          log('systemd-inhibit was not found: the computer may sleep while agents work');
        }
        return { release: () => undefined };
      }
      const child = spawn(file, INHIBITOR_ARGS, { stdio: ['pipe', 'ignore', 'pipe'] });
      let released = false;
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-MAX_STDERR);
      });
      child.stdin.on('error', () => undefined);
      child.on('error', (error) => log(`the sleep inhibitor could not start: ${error.message}`));
      child.on('close', (code, signal) => {
        if (!released) {
          log(`the sleep inhibitor stopped (${code ?? signal})${stderr.trim() === '' ? '' : `: ${stderr.trim()}`}`);
        }
      });
      return {
        release: () => {
          if (!released) {
            released = true;
            child.stdin.end();
          }
        },
      };
    },
  };
};
