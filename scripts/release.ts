import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readlink, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { installLayout, VERSION } from '../apps/desktop/src/main/install-layout.ts';

const KEPT_VERSIONS = 3;
const root = path.resolve(import.meta.dirname, '..');
const desktop = path.join(root, 'apps', 'desktop');
const layout = installLayout();

const run = (command: string, args: readonly string[], cwd: string): void => {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
};

const output = (command: string, args: readonly string[]): string =>
  execFileSync(command, args, { cwd: root, encoding: 'utf8' }).trim();

const stamp = (date: Date): string => {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
};

const currentTarget = async (): Promise<string | null> => {
  try {
    return path.basename(await readlink(layout.current));
  } catch {
    return null;
  }
};

const prune = async (keep: string): Promise<string[]> => {
  const current = await currentTarget();
  const installed = (await readdir(layout.versions)).filter((name) => VERSION.test(name)).sort();
  const kept = new Set([...installed.slice(-KEPT_VERSIONS), keep, ...(current === null ? [] : [current])]);
  const removed = installed.filter((name) => !kept.has(name));
  for (const name of removed) {
    await rm(path.join(layout.versions, name), { recursive: true, force: true });
  }
  return removed;
};

const commit = output('git', ['rev-parse', '--short=7', 'HEAD']);
const dirty = output('git', ['status', '--porcelain']) !== '';
const version = `${stamp(new Date())}-${commit}${dirty ? '-dirty' : ''}`;
const staging = path.join(layout.root, `staging-${version}`);
const target = path.join(layout.versions, version);

console.log(`Building mipa ${version}`);
run('npm', ['run', 'build'], root);
await writeFile(path.join(desktop, 'build', 'version.txt'), `${version}\n`);
await mkdir(layout.versions, { recursive: true });
await rm(staging, { recursive: true, force: true });
try {
  run(
    'npx',
    ['electron-builder', '--linux', '--dir', '--config', 'electron-builder.yml', `-c.directories.output=${staging}`],
    desktop,
  );
  await rename(path.join(staging, 'linux-unpacked'), target);
} finally {
  await rm(staging, { recursive: true, force: true });
}
const temporary = `${layout.latest}.${process.pid}.tmp`;
await writeFile(temporary, `${version}\n`);
await rename(temporary, layout.latest);
const removed = await prune(version);
console.log(`Installed ${target}`);
console.log(`Latest is now ${version}; a running mipa offers to update.`);
if (removed.length > 0) {
  console.log(`Removed old versions: ${removed.join(', ')}`);
}
if ((await currentTarget()) === null) {
  console.log('No version is active yet: run task desktop:install to activate this one and add the launcher.');
}
