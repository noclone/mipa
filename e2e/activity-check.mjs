import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startFakeMcpOAuth } from './fake-mcp-oauth.mjs';

const [electron, appDir, runtimeBase, stateBase, userData, outDir, projectDir, configHome, otherDir, phase] =
  process.argv.slice(2);
const socketPath = path.join(runtimeBase, 'mipa', 'core.sock');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(outDir, { recursive: true });

const compositorSocket = 'wayland-e2e';
const westonLog = path.join(outDir, 'weston.log');
const { WAYLAND_DISPLAY: _wayland, DISPLAY: _display, ...baseEnv } = process.env;
const weston = spawn(
  'weston',
  [
    '--backend=headless',
    `--socket=${compositorSocket}`,
    '--width=1920',
    '--height=1080',
    '--idle-time=0',
    '--xwayland',
    `--log=${westonLog}`,
  ],
  { env: { ...baseEnv, XDG_RUNTIME_DIR: runtimeBase }, stdio: 'ignore' },
);
let app = null;
const stopCompositor = () => weston.exitCode === null && weston.kill();
process.on('exit', () => {
  app?.kill();
  stopCompositor();
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));
const xDisplay = await (async () => {
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    if (weston.exitCode !== null) break;
    const log = fs.existsSync(westonLog) ? fs.readFileSync(westonLog, 'utf8') : '';
    const listening = log.match(/xserver listening on display (:\d+)/);
    if (listening && fs.existsSync(path.join(runtimeBase, compositorSocket))) return listening[1];
  }
  stopCompositor();
  throw new Error(`weston did not start, see ${westonLog}`);
})();
const { MIPA_CLIPBOARD_INBOX: _inbox, ...clipboardEnv } = { ...baseEnv, DISPLAY: xDisplay };

const fakeBin = path.join(runtimeBase, 'fake-bin');
const openedUrlsFile = path.join(runtimeBase, 'opened-urls.txt');
fs.mkdirSync(fakeBin, { recursive: true });
fs.writeFileSync(
  path.join(fakeBin, 'xdg-open'),
  `#!/bin/sh\nprintf '%s\\n' "$1" >> ${JSON.stringify(openedUrlsFile)}\n`,
  { mode: 0o755 },
);
const openedUrls = () =>
  fs.existsSync(openedUrlsFile) ? fs.readFileSync(openedUrlsFile, 'utf8').split('\n').filter(Boolean) : [];

const isolatedClaudeDir = path.join(path.dirname(otherDir), 'claude');
app = spawn(electron, [appDir, '--remote-debugging-port=0', `--user-data-dir=${userData}`], {
  env: {
    ...baseEnv,
    PATH: `${fakeBin}:${baseEnv.PATH ?? ''}`,
    XDG_RUNTIME_DIR: runtimeBase,
    XDG_STATE_HOME: stateBase,
    XDG_CONFIG_HOME: configHome,
    ...(['resume', 'mcpsignin', 'turnfiles'].includes(phase) ? { CLAUDE_CONFIG_DIR: isolatedClaudeDir } : {}),
    WAYLAND_DISPLAY: compositorSocket,
    DISPLAY: xDisplay,
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let appErr = '';
app.stderr.on('data', (d) => (appErr += d));

let target = null;
for (let i = 0; i < 100 && !target; i++) {
  await sleep(200);
  try {
    const port = appErr.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//)?.[1];
    if (!port) continue;
    target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  } catch {}
}
if (!target) throw new Error('no page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.consoleAPICalled') console.log('CONSOLE', m.params.args.map((a) => a.value).join(' '));
});
const cdp = (method, params = {}) =>
  new Promise((resolve) => {
    const my = ++id;
    const on = (e) => {
      const m = JSON.parse(e.data);
      if (m.id === my) {
        ws.removeEventListener('message', on);
        resolve(m.result);
      }
    };
    ws.addEventListener('message', on);
    ws.send(JSON.stringify({ id: my, method, params }));
  });
const evaluate = async (expression) =>
  (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
const shot = async (name) => {
  await sleep(300);
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
  console.log('SHOT', name);
};

const coreSession = async () => {
  const socket = net.createConnection(socketPath);
  socket.setEncoding('utf8');
  let buffer = '';
  let state = null;
  const waiting = new Map();
  let next = 1;
  socket.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const m = JSON.parse(line);
      if (m.kind === 'hello') state = m.workspace;
      if ((m.kind === 'result' || m.kind === 'error') && waiting.has(m.id)) {
        waiting.get(m.id)(m);
        waiting.delete(m.id);
      }
    }
  });
  await new Promise((r) => socket.once('connect', r));
  await sleep(100);
  return {
    state: () => state,
    call: (method, params) =>
      new Promise((resolve, reject) => {
        const rid = next++;
        waiting.set(rid, (m) => (m.kind === 'result' ? resolve(m.result) : reject(new Error(JSON.stringify(m.error)))));
        socket.write(`${JSON.stringify({ kind: 'request', id: rid, method, params })}\n`);
      }),
    close: () => socket.destroy(),
  };
};
const freshState = async () => {
  const session = await coreSession();
  const state = session.state();
  session.close();
  return state;
};
const corePid = () => Number(fs.readFileSync(path.join(runtimeBase, 'mipa', 'core.pid'), 'utf8'));

const VK = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
const chord = async ({ key, code, alt = false, shift = false, ctrl = false }) => {
  const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
  const vk =
    VK[key] ?? (code.startsWith('Key') ? code.charCodeAt(3) : code.startsWith('Digit') ? code.charCodeAt(5) : 0);
  const text = alt || ctrl ? undefined : key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
  await cdp('Input.dispatchKeyEvent', {
    type: text === undefined ? 'rawKeyDown' : 'keyDown',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    text,
  });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key, code, windowsVirtualKeyCode: vk });
  await sleep(250);
};
const alt = (key, code, extra = {}) => chord({ key, code, alt: true, ...extra });
const typeText = async (text) => {
  for (const char of text) {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: char, text: char });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: char });
  }
  await sleep(150);
};
const project = async () => (await freshState()).projects[0];
const activeTabOf = (p) => p.tabs.find((t) => t.id === p.activeTabId);
const panesOf = (node) => (node.kind === 'pane' ? [node] : node.children.flatMap(panesOf));
const check = (label, ok, detail = '') => console.log(ok ? 'OK' : 'FAIL', label, ok ? '' : detail);
const mouse = async (type, x, y, button = 'left', buttons = 0) =>
  cdp('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
const ctrlClick = async (x, y) => {
  await mouse('mouseMoved', x, y);
  for (const [type, buttons] of [
    ['mousePressed', 1],
    ['mouseReleased', 0],
  ]) {
    await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, modifiers: 2 });
  }
  await sleep(250);
};
const click = async (x, y, button = 'left') => {
  await mouse('mouseMoved', x, y);
  await mouse('mousePressed', x, y, button, { left: 1, right: 2, middle: 4 }[button]);
  await mouse('mouseReleased', x, y, button, 0);
  await sleep(250);
};
const rectOf = (selector) =>
  evaluate(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 } : null; })()`,
  );
const clickMenuItem = async (label) => {
  const r = await evaluate(
    `(() => { const b = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.innerText.includes(${JSON.stringify(label)})); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
  );
  if (r === null) throw new Error(`no menu item ${label}`);
  await click(r.x, r.y);
  await sleep(300);
};

const waitFor = async (label, expression, timeout = 60000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await evaluate(expression);
    if (value) {
      console.log('OK', label);
      return value;
    }
    await sleep(250);
  }
  console.log('FAIL', label);
  return null;
};
const sendPrompt = async (text) => {
  await evaluate(`document.querySelector('.composer .input')?.focus()`);
  await typeText(text);
  await chord({ key: 'Enter', code: 'Enter' });
};

const clickText = async (selector, text) => {
  const r = await evaluate(
    `(() => { const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.innerText.trim().startsWith(${JSON.stringify(text)})); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
  );
  if (r === null) throw new Error(`nothing to click: ${selector} ${text}`);
  await click(r.x, r.y);
};

const busy = () => evaluate(`document.querySelector('.status .stop') !== null`);
const waitIdle = async (label, timeout = 180000) => {
  const deadline = Date.now() + timeout;
  await sleep(1500);
  while (Date.now() < deadline) {
    const allow = await rectOf('.permission.pending button.primary');
    if (allow !== null) await click(allow.cx, allow.cy);
    if (!(await busy())) {
      console.log('OK', label);
      return true;
    }
    await sleep(400);
  }
  console.log('FAIL', label);
  return false;
};

try {
  await sleep(1500);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp('Runtime.enable');
  const core = await coreSession();
  if (phase === 'remote') {
    const run = (command, cwd = projectDir) => execSync(command, { cwd, stdio: 'pipe' }).toString();
    const writeIn = (dir, relative, text) => fs.writeFileSync(path.join(dir, relative), text);
    const remoteDir = path.join(otherDir, 'remote-e2e.git');
    const otherClone = path.join(otherDir, 'other-e2e');
    fs.rmSync(remoteDir, { recursive: true, force: true });
    fs.rmSync(otherClone, { recursive: true, force: true });
    run(`git init -q --bare -b main ${remoteDir}`, otherDir);
    run('git init -q -b main');
    run('git config user.name Ada && git config user.email ada@example.com');
    writeIn(projectDir, 'a.txt', 'a\n');
    run('git add -A && git commit -q -m "Initial commit"');
    run(`git remote add origin ${remoteDir}`);
    const localCommit = (file, text, message) => {
      writeIn(projectDir, file, text);
      run(`git add -A && git commit -q -m "${message}"`);
    };
    const otherCommit = (file, text, message) => {
      writeIn(otherClone, file, text);
      run(`git add -A && git commit -q -m "${message}" && git push -q`, otherClone);
    };
    const rev = (ref, cwd = projectDir) => run(`git rev-parse ${ref}`, cwd).trim();
    const primaryOf = () =>
      evaluate(
        `(() => { const b = document.querySelector('.source-control .primary'); return b ? { label: b.innerText.trim(), title: b.title, disabled: b.disabled } : null; })()`,
      );
    const waitPrimary = async (label, title) => {
      const ok = await waitFor(
        `primary is ${label}${title ? ` (${title})` : ''}`,
        `(() => { const b = document.querySelector('.source-control .primary'); return b?.innerText.trim() === ${JSON.stringify(label)}${title ? ` && b.title === ${JSON.stringify(title)}` : ''}; })()`,
        15000,
      );
      if (!ok) console.log('INFO primary', JSON.stringify(await primaryOf()));
    };
    const clickPrimary = async () => {
      const r = await rectOf('.source-control .primary');
      await click(r.cx, r.cy);
    };
    const openActions = async () => {
      const r = await rectOf('.source-control .more');
      await click(r.cx, r.cy);
      await sleep(300);
      return evaluate(
        `[...document.querySelectorAll('[role=menu] .item')].map((i) => i.innerText.replace(/\\s+/g, ' ').trim())`,
      );
    };
    const openPicker = async () => {
      const r = await rectOf('.source-control .branch-trigger');
      await click(r.cx, r.cy);
      await sleep(500);
    };
    const pickerRows = () =>
      evaluate(
        `[...document.querySelectorAll('.popover .row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim() + (r.dataset.disabled === 'true' ? ' (disabled)' : ''))`,
      );
    const branch = () => run('git symbolic-ref --short HEAD').trim();

    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    await alt('g', 'KeyG');
    await waitFor('source control shown', `document.querySelector('.source-control .primary') !== null`, 8000);
    await chord({ key: 'Escape', code: 'Escape' });

    await waitPrimary('Publish Branch', 'Publish this branch to origin');
    await shot('r1-publish');
    const unpublishedMenu = await openActions();
    check(
      'menu without upstream like Orca',
      JSON.stringify(unpublishedMenu) === '["Push","Force Push","Fetch"]',
      JSON.stringify(unpublishedMenu),
    );
    check(
      'menu has a separator after Push',
      await evaluate(`document.querySelector('[role=menu] .item + hr.separator') !== null`),
    );
    await shot('r2-menu-unpublished');
    await chord({ key: 'Escape', code: 'Escape' });
    await clickPrimary();
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');
    check(
      'published main to the remote with an upstream',
      rev('main', remoteDir) === rev('HEAD') && run('git rev-parse --abbrev-ref main@{u}').trim() === 'origin/main',
    );
    run(`git clone -q ${remoteDir} ${otherClone}`, otherDir);
    run('git config user.name Bob && git config user.email bob@example.com', otherClone);

    localCommit('b.txt', 'b\n', 'Local work');
    await waitPrimary('Push', 'Push 1 commit');
    const aheadMenu = await openActions();
    check(
      'ahead menu like Orca',
      JSON.stringify(aheadMenu) === '["Sync ↓0 ↑1","Force Push ↑1","Fetch"]',
      JSON.stringify(aheadMenu),
    );
    await shot('r3-menu-ahead');
    await chord({ key: 'Escape', code: 'Escape' });
    await clickPrimary();
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');
    check('pushed', rev('main', remoteDir) === rev('HEAD'));

    run('git pull -q', otherClone);
    otherCommit('c.txt', 'c\n', 'Remote work');
    await openActions();
    await clickMenuItem('Fetch');
    await waitPrimary('Pull', 'Pull 1 commit');
    const behindMenu = await openActions();
    check(
      'behind menu like Orca',
      JSON.stringify(behindMenu) === '["Sync ↓1 ↑0","Fast-forward ↓1","Force Push Replaces ↓1","Fetch"]',
      JSON.stringify(behindMenu),
    );
    await shot('r4-menu-behind');
    await chord({ key: 'Escape', code: 'Escape' });
    await clickPrimary();
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');
    check('pulled', rev('HEAD') === rev('main', remoteDir));

    localCommit('d.txt', 'd\n', 'Local again');
    run('git pull -q', otherClone);
    otherCommit('e.txt', 'e\n', 'Remote again');
    await openActions();
    await clickMenuItem('Fetch');
    await waitPrimary('Sync', 'Pull 1, push 1');
    await shot('r5-sync');
    await clickPrimary();
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');
    check(
      'synced both ways',
      rev('HEAD') === rev('main', remoteDir) && run('git log --format=%s -3').includes('Remote again'),
    );

    localCommit('f.txt', 'f\n', 'To amend');
    await waitPrimary('Push', 'Push 1 commit');
    await clickPrimary();
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');
    run('git commit -q --amend -m "Amended"');
    await waitPrimary('Force Push');
    console.log('INFO force title', JSON.stringify(await primaryOf()));
    await shot('r6-force-push');
    await clickPrimary();
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');
    check('force pushed with lease', rev('main', remoteDir) === rev('HEAD'));

    run('git pull -q --no-rebase', otherClone);
    otherCommit('g.txt', 'g\n', 'Remote moved');
    localCommit('h.txt', 'h\n', 'Unaware');
    await waitPrimary('Push', 'Push 1 commit');
    await clickPrimary();
    await waitFor(
      'rejected push explained',
      `document.querySelector('.source-control .remote-failure')?.innerText.trim() === 'Push rejected — remote has changes. Pull first, then try again.'`,
      15000,
    );
    check(
      'error toast shown',
      (await evaluate(`[...document.querySelectorAll('.toast .title')].map((t) => t.innerText).join('|')`)).includes(
        'Push rejected',
      ),
    );
    await waitPrimary('Sync', 'Pull 1, push 1');
    await shot('r7-rejected');
    await clickPrimary();
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');
    check(
      'inline error cleared by the next action',
      await evaluate(`document.querySelector('.source-control .remote-failure') === null`),
    );

    writeIn(projectDir, 'i.txt', 'i\n');
    await waitPrimary('Stage All', 'Stage all changes');
    await clickPrimary();
    await waitFor('staged', `document.querySelector('[role=tree][aria-label="Staged Changes"]') !== null`, 8000);
    await evaluate(`document.querySelector('.source-control .message').focus()`);
    await typeText('Commit and push');
    const stagedMenu = await openActions();
    console.log('INFO staged menu', JSON.stringify(stagedMenu));
    check(
      'Commit & Push offered',
      stagedMenu.includes('Commit & Push') && stagedMenu.includes('Commit & Sync'),
      JSON.stringify(stagedMenu),
    );
    await clickMenuItem('Commit & Push');
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');
    check('committed and pushed', run('git log -1 --format=%s', remoteDir).trim() === 'Commit and push');

    await openPicker();
    await typeText('feature');
    await sleep(500);
    const createRows = await pickerRows();
    check(
      'create row offered',
      JSON.stringify(createRows) === '["main (disabled)","Create branch feature from main"]',
      JSON.stringify(createRows),
    );
    await shot('r8-picker-create');
    await chord({ key: 'Enter', code: 'Enter' });
    await waitFor(
      'switched to feature',
      `document.querySelector('.source-control .branch-trigger')?.innerText.trim() === 'feature'`,
      8000,
    );
    check(
      'feature created without tracking',
      branch() === 'feature' && run('git config --get branch.feature.merge || true').trim() === '',
    );
    await waitPrimary('Publish Branch');

    writeIn(projectDir, 'dirty.txt', 'dirty\n');
    await waitPrimary('Stage All');
    await openPicker();
    await sleep(500);
    const banner = await evaluate(`document.querySelector('.popover .banner')?.innerText.trim() ?? null`);
    check(
      'dirty banner',
      banner === 'Commit or discard 1 changed file before switching branches.',
      JSON.stringify(banner),
    );
    const dirtyRows = await pickerRows();
    check(
      'main disabled while dirty',
      dirtyRows.length === 2 && dirtyRows[0] === 'feature (disabled)' && /^main \S.* \(disabled\)$/.test(dirtyRows[1]),
      JSON.stringify(dirtyRows),
    );
    await shot('r9-picker-dirty');
    await chord({ key: 'Escape', code: 'Escape' });
    fs.rmSync(path.join(projectDir, 'dirty.txt'));

    run('git checkout -q -b shared && git push -q -u origin shared', otherClone);
    await waitPrimary('Publish Branch');
    await openActions();
    await clickMenuItem('Fetch');
    await sleep(1000);
    await openPicker();
    await typeText('shared');
    await sleep(800);
    const remoteRows = await pickerRows();
    console.log('INFO remote rows', JSON.stringify(remoteRows));
    check('remote branch listed', remoteRows.includes('origin/shared remote'), JSON.stringify(remoteRows));
    await shot('r10-picker-remote');
    await clickText('.popover .row', 'origin/shared');
    await waitFor(
      'switched to shared',
      `document.querySelector('.source-control .branch-trigger')?.innerText.trim() === 'shared'`,
      8000,
    );
    check('shared tracks origin/shared', run('git rev-parse --abbrev-ref shared@{u}').trim() === 'origin/shared');
    await waitPrimary('Commit', 'Nothing to commit. Branch is up to date.');

    await openPicker();
    const localRows = await pickerRows();
    console.log('INFO local rows', JSON.stringify(localRows));
    await clickText('.popover .row', 'main');
    await waitFor(
      'switched back to main',
      `document.querySelector('.source-control .branch-trigger')?.innerText.trim() === 'main'`,
      8000,
    );
    check('on main', branch() === 'main');
    await shot('r11-back-on-main');
  } else if (phase === 'base') {
    const run = (command, cwd = projectDir) => execSync(command, { cwd, stdio: 'pipe' }).toString();
    const writeIn = (dir, relative, text) => fs.writeFileSync(path.join(dir, relative), text);
    const remoteDir = path.join(otherDir, 'remote-base.git');
    const otherClone = path.join(otherDir, 'other-base');
    fs.rmSync(remoteDir, { recursive: true, force: true });
    fs.rmSync(otherClone, { recursive: true, force: true });
    run(`git init -q --bare -b main ${remoteDir}`, otherDir);
    run('git init -q -b main');
    run('git config user.name Ada && git config user.email ada@example.com');
    writeIn(projectDir, 'a.txt', 'a\n');
    run('git add -A && git commit -q -m "Initial commit"');
    run(`git remote add origin ${remoteDir} && git push -q -u origin main && git remote set-head origin main`);
    run(`git clone -q ${remoteDir} ${otherClone}`, otherDir);
    run('git config user.name Bob && git config user.email bob@example.com', otherClone);
    run('git checkout -q -b feature');
    writeIn(projectDir, 'b.txt', 'b\nb\n');
    run('git add -A && git commit -q -m "Add b"');
    writeIn(projectDir, 'c.test.ts', 'it\n');
    run('git add -A && git commit -q -m "Add c test"');
    writeIn(otherClone, 'd.txt', 'd\n');
    run('git add -A && git commit -q -m "Main moved" && git push -q', otherClone);
    run('git fetch -q');
    const rev = (ref, cwd = projectDir) => run(`git rev-parse ${ref}`, cwd).trim();
    const texts = (selector) =>
      evaluate(
        `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`,
      );
    const sectionNames = () => texts('[aria-label="Source control"] .sections .section .section-title');
    const clickRow = async (name) => {
      const r = await evaluate(
        `(() => { const row = [...document.querySelectorAll('.sections .row')].find((x) => x.querySelector('.file-name')?.innerText.trim() === ${JSON.stringify(name)}); const b = row?.getBoundingClientRect(); return b ? { x: b.x + 60, y: b.y + b.height / 2 } : null; })()`,
      );
      if (r === null) throw new Error(`no row ${name}`);
      await click(r.x, r.y);
      await sleep(600);
    };
    const openScope = async () => {
      const r = await rectOf('.source-control .scope');
      await click(r.cx, r.cy);
      await sleep(800);
    };
    const openMore = async () => {
      const r = await rectOf('.source-control [aria-label="More source control actions"]');
      await click(r.cx, r.cy);
      await sleep(300);
    };
    const openActions = async () => {
      const r = await rectOf('.source-control .more');
      await click(r.cx, r.cy);
      await sleep(300);
      return evaluate(
        `[...document.querySelectorAll('[role=menu] .item')].map((i) => i.innerText.replace(/\\s+/g, ' ').trim())`,
      );
    };

    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    await alt('g', 'KeyG');
    await waitFor('source control shown', `document.querySelector('.source-control .primary') !== null`, 8000);
    await chord({ key: 'Escape', code: 'Escape' });

    await waitFor(
      'compare chips shown',
      `[...document.querySelectorAll('.source-control .chip')].map((c) => c.innerText).join(' ') === '↑2 ↓1'`,
      15000,
    );
    check(
      'chip titles',
      JSON.stringify(await evaluate(`[...document.querySelectorAll('.source-control .chip')].map((c) => c.title)`)) ===
        '["2 commits ahead of origin/main","1 commit behind origin/main"]',
    );
    check(
      'totals against the merge base',
      (await evaluate(
        `document.querySelector('.source-control .head .totals')?.innerText.replace(/\\s+/g, ' ').trim()`,
      )) === '+3',
    );
    check(
      'Committed on Branch listed',
      JSON.stringify(await sectionNames()) === '["Committed on Branch 2"]',
      JSON.stringify(await sectionNames()),
    );
    check(
      'branch section tooltip',
      (await evaluate(`[...document.querySelectorAll('.section-title')].at(-1)?.title`)) ===
        '2 files changed vs origin/main',
    );
    const totalsRect = await rectOf('.source-control .head .totals');
    await mouse('mouseMoved', totalsRect.cx, totalsRect.cy);
    await sleep(600);
    console.log('INFO breakdown', JSON.stringify(await texts('.source-control .card-row')));
    check(
      'breakdown splits tests',
      JSON.stringify(await texts('.source-control .card-row')) === '["Source +2 -0","Tests +1 -0"]',
      JSON.stringify(await texts('.source-control .card-row')),
    );
    await shot('b1-branch-compare');
    await mouse('mouseMoved', 5, 5);

    await clickRow('b.txt');
    await waitFor(
      'branch diff tab',
      `document.querySelector('.tab.active')?.innerText.includes('b.txt (branch diff)') === true`,
      8000,
    );
    await shot('b2-branch-diff');
    await clickText('.source-control .view-all', 'View all');
    await waitFor(
      'branch changes tab',
      `document.querySelector('.tab.active')?.innerText.includes('Branch Changes (origin/main)') === true`,
      8000,
    );
    await shot('b3-branch-changes');

    await openScope();
    const scopeItems = await texts('[role=menu] .item');
    console.log('INFO scope menu', JSON.stringify(scopeItems));
    check(
      'scope menu like Orca',
      JSON.stringify(scopeItems) ===
        '["Compare to origin/main","All changes 2 files · 2 commits","Uncommitted None","Add c test ' +
          rev('HEAD').slice(0, 7) +
          ' · Ada · this minute","Add b ' +
          rev('HEAD~1').slice(0, 7) +
          ' · Ada · this minute","Older history in Git Graph"]',
      JSON.stringify(scopeItems),
    );
    check(
      'branch commits heading',
      (await evaluate(`document.querySelector('[role=menu] .heading')?.innerText`)) === 'Commits on this branch',
    );
    await shot('b4-scope-menu');
    await clickText('[role=menu] .item', 'Add b');
    await waitFor(
      'commit scope shows its files',
      `document.querySelector('.source-control .scope-label')?.innerText === 'Add b' && [...document.querySelectorAll('.sections .file-name')].map((f) => f.innerText).join(',') === 'b.txt'`,
      8000,
    );
    check(
      'commit scope has a single Files section',
      JSON.stringify(await sectionNames()) === '["Files 1"]',
      JSON.stringify(await sectionNames()),
    );
    await shot('b5-commit-scope');
    await clickText('.source-control .scope-clear', '');
    await waitFor(
      'back to all changes',
      `document.querySelector('.source-control .scope-label')?.innerText === 'All changes'`,
      5000,
    );
    await openScope();
    await clickText('[role=menu] .item', 'Uncommitted');
    await waitFor(
      'uncommitted empty text',
      `document.querySelector('.source-control .empty-small')?.innerText.trim() === 'No uncommitted changes.'`,
      5000,
    );
    await clickText('.source-control .scope-clear', '');

    await openMore();
    check(
      'more menu like Orca',
      JSON.stringify(await texts('[role=menu] [role=menuitem]')) ===
        '["Graph","Change Base Ref…","Refresh branch compare"]',
      JSON.stringify(await texts('[role=menu] [role=menuitem]')),
    );
    await clickMenuItem('Change Base Ref');
    await waitFor('base dialog', `document.querySelector('.dialog .title')?.innerText === 'Change Base Ref'`, 5000);
    check(
      'following primary',
      (await evaluate(`[...document.querySelectorAll('.dialog .hint')].map((h) => h.innerText).join('|')`)) ===
        'Following primary branch (origin/main)',
    );
    await typeText('ma');
    await waitFor('base results', `document.querySelectorAll('.dialog .result').length >= 2`, 5000);
    const results = await texts('.dialog .result');
    console.log('INFO base results', JSON.stringify(results));
    check(
      'local and remote branches, current marked',
      results.includes('main') && results.includes('origin/main CURRENT'),
      JSON.stringify(results),
    );
    await shot('b6-base-dialog');
    await clickText('.dialog .result', 'main');
    await waitFor(
      'pinned to local main',
      `[...document.querySelectorAll('.source-control .chip')].map((c) => c.innerText).join(' ') === '↑2'`,
      15000,
    );
    check(
      'pin saved in the workspace',
      (await project()).baseRef === 'refs/heads/main',
      JSON.stringify((await project()).baseRef),
    );
    await openMore();
    await clickMenuItem('Change Base Ref');
    await waitFor(
      'pinned status',
      `[...document.querySelectorAll('.dialog .hint')].some((h) => h.innerText === 'Pinned for this repo')`,
      5000,
    );
    await clickText('.dialog .outline', 'Use Primary');
    await waitFor(
      'back on origin/main',
      `[...document.querySelectorAll('.source-control .chip')].map((c) => c.innerText).join(' ') === '↑2 ↓1'`,
      15000,
    );
    check('pin cleared', (await project()).baseRef === null);

    await core.call('project.setBaseRef', { projectId, baseRef: 'origin/nope' });
    await waitFor(
      'compare error card',
      `document.querySelector('.compare-error')?.innerText.includes('Base ref origin/nope could not be resolved in this repository.') === true`,
      15000,
    );
    check(
      'error card offers Change Base Ref and Retry',
      JSON.stringify(await texts('.compare-error .outline-small')) === '["Change Base Ref","Retry"]',
      JSON.stringify(await texts('.compare-error .outline-small')),
    );
    await shot('b7-compare-error');
    await core.call('project.setBaseRef', { projectId, baseRef: null });
    await waitFor(
      'compare back',
      `[...document.querySelectorAll('.source-control .chip')].map((c) => c.innerText).join(' ') === '↑2 ↓1'`,
      15000,
    );

    const rebaseMenu = await openActions();
    console.log('INFO actions with base', JSON.stringify(rebaseMenu));
    check(
      'rebase offered with its count',
      rebaseMenu.includes('Rebase onto origin/main ↓1'),
      JSON.stringify(rebaseMenu),
    );
    await shot('b8-rebase-item');
    await clickMenuItem('Rebase onto origin/main');
    await waitFor(
      'rebased onto origin/main',
      `[...document.querySelectorAll('.source-control .chip')].map((c) => c.innerText).join(' ') === '↑2'`,
      15000,
    );
    check(
      'history replayed on the base',
      rev('HEAD~2') === rev('origin/main') && rev('origin/main') === rev('main', remoteDir),
    );

    run('git checkout -q main && git merge -q --ff-only origin/main');
    await waitFor(
      'nothing ahead',
      `document.querySelector('.nothing')?.innerText.replace(/\\s+/g, ' ').trim() === 'No changes Nothing ahead of origin/main'`,
      15000,
    );
    check(
      'message box hidden like Orca',
      await evaluate(`document.querySelector('.source-control .message') === null`),
    );
    await shot('b9-nothing-ahead');
    run('git checkout -q feature');
  } else if (phase === 'move') {
    const targetDir = path.join(otherDir, 'move-target');
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });
    const os = await import('node:os');
    const sessionsRoot = path.join(os.homedir(), '.claude', 'projects');
    const sessionFiles = (sessionId) =>
      fs.existsSync(sessionsRoot)
        ? fs
            .readdirSync(sessionsRoot)
            .filter((dir) => fs.existsSync(path.join(sessionsRoot, dir, `${sessionId}.jsonl`)))
        : [];
    const conversationOf = async (id) => (await freshState()).conversations.find((c) => c.id === id);
    const visibleAssistant = () =>
      evaluate(
        `[...document.querySelectorAll('.conversation .assistant, .items .assistant')].map((a) => a.innerText.trim())`,
      );
    const notices = () => evaluate(`[...document.querySelectorAll('.items .notice')].map((n) => n.innerText.trim())`);

    const source = await core.call('project.add', { rootPath: projectDir, name: 'scratch' });
    const target = await core.call('project.add', { rootPath: targetDir, name: 'new-project' });
    await core.call('project.activate', { projectId: source.projectId });
    await sleep(800);
    const sourceProject = (await freshState()).projects.find((p) => p.id === source.projectId);
    const paneId = panesOf(activeTabOf(sourceProject).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);

    await sendPrompt('Remember this code word for later: PELICAN-42. Reply with just OK.');
    await waitIdle('first reply done');
    const before = await conversationOf(conversationId);
    console.log('INFO first reply', JSON.stringify(await visibleAssistant()));
    console.log(
      'INFO session',
      before.providerSessionId,
      'cwd',
      before.cwd,
      'files in',
      JSON.stringify(sessionFiles(before.providerSessionId)),
    );
    check(
      'session started in the scratch folder',
      before.providerSessionId !== null && before.cwd === projectDir,
      JSON.stringify(before),
    );
    await shot('m1-before-move');

    const moved = await core.call('conversation.move', { conversationId, projectId: target.projectId });
    console.log('INFO moved', JSON.stringify(moved));
    await sleep(800);
    const after = await conversationOf(conversationId);
    check(
      'conversation now belongs to the new project',
      after.projectId === target.projectId && after.cwd === targetDir,
      JSON.stringify(after),
    );
    check('new project active', (await freshState()).activeProjectId === target.projectId);
    await waitFor('composer shown in the new project', `document.querySelector('.composer .input') !== null`, 15000);
    check(
      'history still shown after the move',
      (await visibleAssistant()).length >= 1,
      JSON.stringify(await visibleAssistant()),
    );
    await shot('m2-after-move');

    await sendPrompt('What was the code word I gave you earlier? Reply with the code word only.');
    await waitIdle('second reply done');
    const replies = await visibleAssistant();
    const last = replies.at(-1) ?? '';
    console.log('INFO replies', JSON.stringify(replies));
    console.log('INFO notices', JSON.stringify(await notices()));
    const final = await conversationOf(conversationId);
    console.log(
      'INFO session after',
      final.providerSessionId,
      'files in',
      JSON.stringify(sessionFiles(final.providerSessionId)),
    );
    check('Claude remembers the context after the move', last.includes('PELICAN-42'), JSON.stringify(last));
    check(
      'same Claude session kept',
      final.providerSessionId === before.providerSessionId,
      `${before.providerSessionId} -> ${final.providerSessionId}`,
    );
    check(
      'no error notice',
      !(await notices()).some((text) => /error|fail|not found/i.test(text)),
      JSON.stringify(await notices()),
    );
    const folderOf = (directory) =>
      fs
        .realpathSync(directory)
        .normalize('NFC')
        .replace(/[^a-zA-Z0-9]/g, '-');
    const transcriptIn = (directory) => {
      const file = path.join(sessionsRoot, folderOf(directory), `${final.providerSessionId}.jsonl`);
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    };
    const question = 'What was the code word I gave you earlier';
    const inTarget = transcriptIn(targetDir);
    const inSource = transcriptIn(projectDir);
    check('session copied into the new project', inTarget?.includes('PELICAN-42') === true);
    check('the conversation continued in the new copy', inTarget?.includes(question) === true);
    check('the old copy was left as it was', inSource !== null && !inSource.includes(question));
    await shot('m3-second-reply');
  } else if (phase === 'restart') {
    const QUIT_NOTICE = 'mipa on Local Linux was closed while this response was in progress.';
    const CRASH_NOTICE = 'mipa on Local Linux stopped unexpectedly while this response was in progress.';
    const CONTINUED = 'mipa asked this agent to continue after a restart. Your own prompt was not re-sent.';
    const TASK =
      'Run exactly this shell command with the Bash tool, in the foreground (do not set run_in_background) and wait for it to finish: `timeout 45 tail -f /dev/null || true`. It is a deliberate 45-second wait for a test. When it has finished, reply with exactly DONE-AFTER-SLEEP and nothing else.';
    const interruptionsFile = path.join(stateBase, 'mipa', 'interruptions.json');
    const claudeChildren = () => {
      const found = [];
      for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
        try {
          const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
          if (
            cmdline.includes('claude-agent-sdk') &&
            fs.realpathSync(`/proc/${pid}/cwd`) === fs.realpathSync(projectDir)
          ) {
            found.push(Number(pid));
          }
        } catch {}
      }
      return found;
    };
    const texts = (selector) =>
      evaluate(
        `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`,
      );
    const assistants = () => texts('.conversation .assistant, .items .assistant');
    const killCore = async (signal) => {
      const pid = corePid();
      console.log('INFO killing core', pid, 'with', signal, 'claude children', JSON.stringify(claudeChildren()));
      process.kill(pid, signal);
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        await sleep(500);
        let next = null;
        try {
          next = corePid();
        } catch {}
        if (next !== null && next !== pid) {
          console.log('INFO new core', next);
          return;
        }
      }
      console.log('FAIL the app did not restart the core');
    };
    const startWorking = async (conversationId) => {
      await sendPrompt(TASK);
      await waitFor('Claude is working', `document.querySelector('.status .stop') !== null`, 60000);
      await sleep(15000);
      console.log(
        'INFO before the stop',
        JSON.stringify((await evaluate(`document.querySelector('.items')?.innerText ?? ''`)).slice(-300)),
      );
      if (!(await busy())) {
        throw new Error(
          'Claude was no longer working when the core was to be stopped, so there was nothing to interrupt',
        );
      }
      console.log('OK still working when the core is stopped');
      return conversationId;
    };

    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'restart' });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const sourceProject = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(sourceProject).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await core.call('conversation.setPermissionMode', { conversationId, mode: 'bypassPermissions' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    core.close();

    await startWorking(conversationId);
    await shot('r1-working');
    await killCore('SIGTERM');
    await waitFor(
      'interruption shown after a clean stop',
      `[...document.querySelectorAll('.interrupted')].some((n) => n.innerText.includes(${JSON.stringify(QUIT_NOTICE)}))`,
      30000,
    );
    await waitFor(
      'continuation sent automatically',
      `[...document.querySelectorAll('.notice.status')].some((n) => n.innerText.includes(${JSON.stringify(CONTINUED)}))`,
      30000,
    );
    check(
      'no Continue button while resuming automatically',
      await evaluate(`document.querySelector('.interrupted .continue') === null`),
    );
    await shot('r2-resumed');
    await waitIdle('resumed turn done', 240000);
    const afterQuit = await assistants();
    console.log('INFO replies', JSON.stringify(afterQuit));
    check(
      'the agent finished the task after the restart',
      afterQuit.some((text) => text.includes('DONE-AFTER-SLEEP')),
      JSON.stringify(afterQuit),
    );
    const userBubbles = await texts('.user .bubble, .message .bubble');
    console.log('INFO user bubbles', JSON.stringify(userBubbles));
    check(
      'the original prompt was not sent again',
      userBubbles.filter((text) => text.includes('timeout 45 tail')).length === 1,
      JSON.stringify(userBubbles),
    );
    check(
      'the continuation is shown as a user message',
      userBubbles.some((text) => text.startsWith('mipa restarted. Resume the original unfinished user task')),
      JSON.stringify(userBubbles),
    );
    const afterFile = JSON.parse(fs.readFileSync(interruptionsFile, 'utf8'));
    check(
      'nothing left to resume',
      afterFile.interrupted.length === 0 && afterFile.turns.length === 0,
      JSON.stringify(afterFile),
    );
    await shot('r3-finished');

    const settingsCore = await coreSession();
    const state = await freshState();
    await settingsCore.call('settings.update', { settings: { ...state.settings, resumeAfterRestart: false } });
    settingsCore.close();
    await startWorking(conversationId);
    await killCore('SIGKILL');
    await waitFor(
      'interruption shown after a crash',
      `[...document.querySelectorAll('.interrupted')].some((n) => n.innerText.includes(${JSON.stringify(CRASH_NOTICE)}) && n.querySelector('.continue') !== null)`,
      30000,
    );
    await sleep(3000);
    console.log('INFO claude children after the crash', JSON.stringify(claudeChildren()));
    const statusLines = (await texts('.notice.status')).filter((text) => text.includes(CONTINUED));
    check('not resumed automatically when the setting is off', statusLines.length === 0, JSON.stringify(statusLines));
    await shot('r4-crash-offer');
    await evaluate(`document.querySelector('.interrupted .continue')?.scrollIntoView({ block: 'center' })`);
    await sleep(500);
    check(
      'Continue button visible',
      await evaluate(
        `(() => { const r = document.querySelector('.interrupted .continue')?.getBoundingClientRect(); return r !== undefined && r.top >= 0 && r.bottom <= innerHeight; })()`,
      ),
    );
    await shot('r4b-continue-button');
    await clickText('.interrupted .continue', 'Continue');
    await waitFor(
      'continued from the button',
      `[...document.querySelectorAll('.notice.status')].filter((n) => n.innerText.includes(${JSON.stringify(CONTINUED)})).length === 1`,
      30000,
    );
    await waitIdle('continued turn done', 240000);
    const afterCrash = await assistants();
    check(
      'the agent finished again',
      afterCrash.filter((text) => text.includes('DONE-AFTER-SLEEP')).length >= 2,
      JSON.stringify(afterCrash),
    );
    await shot('r5-continued');
    const restore = await coreSession();
    await restore.call('settings.update', { settings: { ...(await freshState()).settings, resumeAfterRestart: true } });
    restore.close();
  } else if (phase === 'clipboard') {
    const MARKER = `mipa-clipboard-check-${Date.now()}`;
    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'clipboard' });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const project = (await freshState()).projects.find((candidate) => candidate.id === projectId);
    const paneId = panesOf(activeTabOf(project).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await core.call('conversation.setPermissionMode', { conversationId, mode: 'bypassPermissions' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await sendPrompt(
      `First write exactly the line PLANNED-${MARKER}. Then copy the text ${MARKER} to my clipboard by running exactly this shell command with the Bash tool: printf '%s' '${MARKER}' | xclip -selection clipboard. Then reply with exactly COPIED.`,
    );
    await waitIdle('copy turn done');
    const visible = await evaluate(
      `[...document.querySelectorAll('.turn')].at(-1)?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`,
    );
    console.log('INFO visible turn', JSON.stringify(visible));
    check(
      'the text written before the copy stays in view with the answer',
      visible.includes(`PLANNED-${MARKER}`) && visible.includes('COPIED'),
      JSON.stringify(visible),
    );
    const rows = await evaluate(
      `[...document.querySelectorAll('.clipboard-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`,
    );
    console.log('INFO rows', JSON.stringify(rows));
    check(
      'the copy shows in the conversation',
      rows.some((row) => row.includes(MARKER)),
      JSON.stringify(rows),
    );
    check(
      'the composer offers to copy it again',
      await evaluate(`document.querySelector('[aria-label="Copy again what the agent copied"]') !== null`),
    );
    const real = execSync('xclip -selection clipboard -o', { encoding: 'utf8', env: clipboardEnv });
    check('the real clipboard received it', real === MARKER, JSON.stringify(real));
    const stored = fs.readdirSync(path.join(stateBase, 'mipa', 'clipboard', conversationId));
    check('kept on disk for the conversation', stored.length === 1, JSON.stringify(stored));
    await shot('c1-copied');
    await evaluate(`navigator.clipboard.writeText('overwritten')`);
    await clickText('.clipboard-row .again', 'Copy again');
    await sleep(500);
    const restored = await evaluate('navigator.clipboard.readText()');
    check('copy again restores it', restored === MARKER, JSON.stringify(restored));
    const bar = await evaluate(`document.querySelector('.status-bar')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`);
    const usageTitle = await evaluate(`document.querySelector('.status-bar .usage-trigger')?.title ?? null`);
    console.log('INFO status bar', JSON.stringify(bar), 'usage title', JSON.stringify(usageTitle));
    check(
      'the usage shows a percentage once Claude ran',
      usageTitle !== null && /\d+% used$/.test(usageTitle),
      JSON.stringify(usageTitle),
    );
    await shot('c2-status-bar');
  } else if (phase === 'worktrees') {
    const run = (command, cwd = projectDir) => execSync(command, { cwd, stdio: 'pipe' }).toString();
    const remoteDir = path.join(otherDir, 'worktrees-remote.git');
    const workspacesDir = path.join(otherDir, 'workspaces');
    fs.rmSync(remoteDir, { recursive: true, force: true });
    fs.rmSync(workspacesDir, { recursive: true, force: true });
    run(`git init -q --bare -b main ${remoteDir}`, otherDir);
    run('git init -q -b main');
    run('git config user.name Ada && git config user.email ada@example.com');
    fs.writeFileSync(path.join(projectDir, 'a.txt'), 'a\n');
    run('git add -A && git commit -q -m "Initial commit"');
    run(`git remote add origin ${remoteDir} && git push -q -u origin main && git remote set-head origin main`);
    const repoName = path.basename(projectDir);

    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    const settings = (await freshState()).settings;
    await core.call('settings.update', {
      settings: { ...settings, workspaces: { ...settings.workspaces, directory: workspacesDir } },
    });
    await sleep(800);

    const projectRow = await rectOf('.project-row .project');
    await mouse('mouseMoved', projectRow.cx, projectRow.cy);
    await sleep(300);
    await shot('w1-add-button');
    const add = await rectOf('.project-row .add-worktree');
    await click(add.cx, add.cy);
    await waitFor('create dialog shown', `document.querySelector('#create-worktree-title') !== null`, 5000);
    await waitFor(
      'base shown',
      `document.querySelector('.base-button')?.innerText.includes('origin/main') === true`,
      8000,
    );
    await shot('w2-create-dialog');
    await typeText('fix login');
    await waitFor(
      'name suggestion shown',
      `[...document.querySelectorAll('.suggestions .row')].some((r) => r.innerText.includes('Use "fix login" as workspace name'))`,
      5000,
    );
    await shot('w3-suggestions');
    await chord({ key: 'Enter', code: 'Enter' });
    await waitFor(
      'worktree row shown',
      `[...document.querySelectorAll('.worktree .worktree-name')].some((n) => n.innerText === 'fix login')`,
      20000,
    );
    const firstPath = path.join(workspacesDir, repoName, 'fix-login');
    check('worktree on disk', fs.existsSync(path.join(firstPath, 'a.txt')), firstPath);
    check('branch prefixed', run('git symbolic-ref --short HEAD', firstPath).trim() === 'Ada/fix-login');
    await shot('w4-created');

    await click(projectRow.cx, projectRow.cy, 'right');
    await clickMenuItem('Project Settings');
    await waitFor('project settings shown', `document.querySelector('#project-settings-title') !== null`, 5000);
    await evaluate(`(() => {
      const area = document.querySelectorAll('.dialog textarea')[0];
      area.value = 'echo "setup for $MIPA_WORKSPACE_NAME" > setup.txt; sleep 2';
      area.dispatchEvent(new Event('input'));
    })()`);
    await shot('w5-project-settings');
    await clickText('.dialog .primary', 'Save');
    await waitFor('project settings closed', `document.querySelector('#project-settings-title') === null`, 5000);

    const add2 = await rectOf('.project-row .add-worktree');
    await mouse('mouseMoved', projectRow.cx, projectRow.cy);
    await click(add2.cx, add2.cy);
    await waitFor(
      'setup decision shown',
      `[...document.querySelectorAll('.dialog .segmented label')].some((l) => l.innerText.includes('Run setup now'))`,
      5000,
    );
    await shot('w6-setup-decision');
    await clickText('.dialog .primary', 'Create');
    const generated = await waitFor(
      'generated worktree shown',
      `(() => { const names = [...document.querySelectorAll('.worktree .worktree-name')].map((n) => n.innerText); return names.find((n) => n !== 'fix login') ?? null; })()`,
      20000,
    );
    const secondPath = path.join(workspacesDir, repoName, String(generated).toLowerCase());
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !fs.existsSync(path.join(secondPath, 'setup.txt'))) await sleep(300);
    check(
      'setup script wrote its file',
      fs.existsSync(path.join(secondPath, 'setup.txt')) &&
        fs.readFileSync(path.join(secondPath, 'setup.txt'), 'utf8') === `setup for ${generated}\n`,
      secondPath,
    );
    await waitFor(
      'Setup tab active',
      `[...document.querySelectorAll('.tab')].some((t) => t.innerText.includes('Setup'))`,
      5000,
    );
    await shot('w7-setup-terminal');
    await waitFor(
      'Setup tab closed after a successful setup',
      `![...document.querySelectorAll('.tab')].some((t) => t.innerText.includes('Setup'))`,
      10000,
    );
    await shot('w7b-setup-closed');

    const parentSettings = (await freshState()).projects.find((p) => p.id === projectId).worktreeSettings;
    await core.call('worktree.setSettings', {
      projectId,
      settings: { ...parentSettings, setupScript: 'echo "setup broke"; touch setup-failed; exit 3' },
    });
    const failed = await core.call('worktree.create', {
      parentId: projectId,
      name: 'broken setup',
      base: null,
      branch: { kind: 'new', name: null },
      note: '',
      runSetup: true,
    });
    const failedPath = path.join(workspacesDir, repoName, 'broken-setup');
    const failedDeadline = Date.now() + 15000;
    while (Date.now() < failedDeadline && !fs.existsSync(path.join(failedPath, 'setup-failed'))) await sleep(300);
    check('failed setup ran', fs.existsSync(path.join(failedPath, 'setup-failed')), failedPath);
    await sleep(2000);
    check(
      'Setup tab kept after a failed setup',
      (await freshState()).projects.find((p) => p.id === failed.projectId)?.tabs.some((tab) => tab.name === 'Setup') ===
        true,
    );
    await shot('w7c-setup-failed-kept');

    await core.call('project.activate', { projectId });
    await sleep(800);
    await alt('g', 'KeyG');
    await waitFor('source control shown', `document.querySelector('.source-control .branch-trigger') !== null`, 8000);
    const trigger = await rectOf('.source-control .branch-trigger');
    await click(trigger.cx, trigger.cy);
    await waitFor(
      'picker offers to open the workspace',
      `[...document.querySelectorAll('.popover .row')].some((r) => r.innerText.includes('Open workspace'))`,
      8000,
    );
    await shot('w8-branch-picker');
    await chord({ key: 'Escape', code: 'Escape' });

    fs.writeFileSync(path.join(secondPath, 'scratch.txt'), 'local\n');
    const secondRow = await evaluate(
      `(() => { const b = [...document.querySelectorAll('.worktree')].find((x) => x.innerText.includes(${JSON.stringify(generated)})); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
    );
    await click(secondRow.x, secondRow.y, 'right');
    await sleep(300);
    await shot('w9-worktree-menu');
    await clickMenuItem('Delete Worktree');
    await waitFor(
      'loss summary shown',
      `document.querySelector('.dialog .loss')?.innerText.includes('local-only file') === true`,
      8000,
    );
    await shot('w10-delete-dialog');
    await clickText('.dialog .destructive', 'Delete');
    await waitFor('delete failure shown', `document.querySelector('.dialog .failure') !== null`, 8000);
    await shot('w11-delete-failed');
    await clickText('.dialog .destructive', 'Force delete');
    await waitFor(
      'worktree row removed',
      `![...document.querySelectorAll('.worktree .worktree-name')].some((n) => n.innerText === ${JSON.stringify(generated)})`,
      10000,
    );
    check('worktree folder removed', !fs.existsSync(secondPath));
    check(
      'generated branch deleted',
      run('git branch --list')
        .split('\n')
        .every((line) => !line.includes(String(generated).toLowerCase())),
    );

    const firstRow = await evaluate(
      `(() => { const b = [...document.querySelectorAll('.worktree')].find((x) => x.innerText.includes('fix login')); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
    );
    await click(firstRow.x, firstRow.y, 'right');
    await sleep(300);
    await clickMenuItem('Edit Details');
    await waitFor('details dialog shown', `document.querySelector('#worktree-details-title') !== null`, 5000);
    await shot('w12-edit-details');
    await chord({ key: 'Escape', code: 'Escape' });

    const worktreeNames = () =>
      evaluate(`[...document.querySelectorAll('.worktree .worktree-name')].map((n) => n.innerText).join()`);
    const chevronShown = () =>
      evaluate(`getComputedStyle(document.querySelector('.project-row .collapse-project')).opacity === '1'`);
    const projectExpanded = () =>
      evaluate(`document.querySelector('.project-row .collapse-project')?.getAttribute('aria-expanded')`);
    const awayFromSidebar = { x: projectRow.cx + 600, y: projectRow.cy + 200 };
    await mouse('mouseMoved', awayFromSidebar.x, awayFromSidebar.y);
    await sleep(300);
    check('project chevron hidden without hover', !(await chevronShown()));
    await mouse('mouseMoved', projectRow.cx, projectRow.cy);
    await sleep(300);
    check('project chevron shown on hover', await chevronShown());
    await shot('w12b-project-chevron');
    const collapseButton = await rectOf('.project-row .collapse-project');
    await click(collapseButton.cx, collapseButton.cy);
    await sleep(300);
    await mouse('mouseMoved', awayFromSidebar.x, awayFromSidebar.y);
    await sleep(300);
    check(
      'collapsing a project hides its worktrees and keeps its chevron',
      (await projectExpanded()) === 'false' && (await worktreeNames()) === '' && (await chevronShown()),
      await worktreeNames(),
    );
    await shot('w12c-project-collapsed');
    await evaluate('setTimeout(() => location.reload(), 0)');
    await sleep(1000);
    await waitFor('sidebar back after a reload', `document.querySelector('.project-row') !== null`, 10000);
    await sleep(500);
    check('a collapsed project stays collapsed after a reload', (await projectExpanded()) === 'false');
    const expandButton = await rectOf('.project-row .collapse-project');
    await click(expandButton.cx, expandButton.cy);
    await sleep(300);
    check(
      'expanding a project shows its worktrees again',
      (await projectExpanded()) === 'true' && (await worktreeNames()).includes('fix login'),
      await worktreeNames(),
    );
    await shot('w12d-project-expanded');
    const collapseAgain = await rectOf('.project-row .collapse-project');
    await click(collapseAgain.cx, collapseAgain.cy);
    await sleep(300);
    check('the project is collapsed before creating a worktree', (await projectExpanded()) === 'false');
    await core.call('worktree.create', {
      parentId: projectId,
      name: 'while collapsed',
      base: null,
      branch: { kind: 'new', name: null },
      note: '',
      runSetup: false,
    });
    await waitFor(
      'creating a worktree expands its collapsed project',
      `document.querySelector('.project-row .collapse-project')?.getAttribute('aria-expanded') === 'true' && [...document.querySelectorAll('.worktree .worktree-name')].some((n) => n.innerText === 'while collapsed')`,
      20000,
    );
    await shot('w12e-expanded-by-creation');
    const collapseBeforeSelect = await rectOf('.project-row .collapse-project');
    await click(collapseBeforeSelect.cx, collapseBeforeSelect.cy);
    await sleep(300);
    check('the project is collapsed before selecting it', (await projectExpanded()) === 'false');
    const collapsedRow = await rectOf('.project-row .project');
    await click(collapsedRow.cx, collapsedRow.cy);
    await sleep(300);
    check(
      'selecting a collapsed project expands it',
      (await projectExpanded()) === 'true' && (await worktreeNames()).includes('fix login'),
      await worktreeNames(),
    );
    await shot('w12f-expanded-by-selection');
    await clickText('.worktree .worktree-name', 'fix login');
    await sleep(300);
    const collapseBeforeActivate = await rectOf('.project-row .collapse-project');
    await click(collapseBeforeActivate.cx, collapseBeforeActivate.cy);
    await sleep(300);
    check('the project is collapsed while a worktree is active', (await projectExpanded()) === 'false');
    await core.call('project.activate', { projectId });
    await waitFor(
      'activating a collapsed project from elsewhere expands it',
      `document.querySelector('.project-row .collapse-project')?.getAttribute('aria-expanded') === 'true'`,
      5000,
    );

    run(`git worktree remove --force ${failedPath}`);
    await waitFor(
      'a worktree removed outside mipa leaves the sidebar',
      `![...document.querySelectorAll('.worktree .worktree-name')].some((n) => n.innerText === 'broken setup')`,
      10000,
    );
    await waitFor(
      'a toast tells the worktree was removed',
      `[...document.querySelectorAll('.toast .title')].some((t) => t.innerText === 'Workspace broken setup removed')`,
      5000,
    );
    check(
      'the removed worktree is forgotten by the core',
      !(await freshState()).projects.some((p) => p.id === failed.projectId),
    );
    check('its branch is kept', run('git branch --list').includes('broken-setup'));
    await shot('w12g-removed-outside');

    await clickText('.shortcuts .row', 'Settings');
    await waitFor('settings shown', `document.querySelector('.group-title') !== null`, 5000);
    await evaluate(`document.querySelector('.group-title')?.scrollIntoView()`);
    await shot('w13-settings');
    await chord({ key: 'Escape', code: 'Escape' });
  } else if (phase === 'groups') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    const { groupId } = await core.call('group.create', { name: 'perso' });
    await core.call('project.move', { projectId, groupId });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const title = await evaluate(
      `(() => { const h = [...document.querySelectorAll('.section-title')].find((x) => x.innerText.trim() === 'perso'); const r = h?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
    );
    await click(title.x, title.y, 'right');
    await sleep(300);
    await shot('g1-group-menu');
    await clickMenuItem('Group settings');
    await waitFor('group settings shown', `document.querySelector('#group-settings-title') !== null`, 5000);
    await typeText('This is a personal project: you may commit and push yourself.');
    await evaluate(`(() => {
      const area = document.querySelectorAll('.dialog textarea')[1];
      area.value = 'PATH=/bin';
      area.dispatchEvent(new Event('input'));
    })()`);
    await waitFor(
      'reserved variable refused',
      `document.querySelector('.dialog .error')?.innerText.includes('mipa sets PATH itself') === true`,
      3000,
    );
    await shot('g2-reserved-variable');
    await evaluate(`(() => {
      const area = document.querySelectorAll('.dialog textarea')[1];
      area.value = 'APP_MODE=review';
      area.dispatchEvent(new Event('input'));
      const select = document.querySelector('.dialog select');
      select.value = 'acceptEdits';
      select.dispatchEvent(new Event('change'));
      const model = document.querySelector('.dialog input[list=group-models]');
      model.value = 'haiku';
      model.dispatchEvent(new Event('input'));
      const allowed = document.querySelectorAll('.dialog textarea')[2];
      allowed.value = 'Bash(npm test:*)';
      allowed.dispatchEvent(new Event('input'));
      const denied = document.querySelectorAll('.dialog textarea')[3];
      denied.value = 'WebFetch';
      denied.dispatchEvent(new Event('input'));
    })()`);
    await shot('g3-group-settings');
    const size = await evaluate(
      `(() => { const d = document.querySelector('.dialog').getBoundingClientRect(); const t = document.querySelector('.dialog textarea').getBoundingClientRect(); return { dialog: d.width, prompt: t.height, window: window.innerWidth }; })()`,
    );
    check(
      'the group settings dialog is wide, with a tall instructions field',
      Math.abs(size.dialog - Math.min(880, size.window - 32)) < 1 && size.prompt >= 240,
      JSON.stringify(size),
    );
    await evaluate(`document.querySelector('.dialog .body').scrollTop = 10000`);
    await shot('g4-group-settings-tools');
    const optionStyle = await evaluate(
      `(() => { const o = document.querySelector('.dialog select option'); const c = getComputedStyle(o); return { background: c.backgroundColor, color: c.color }; })()`,
    );
    check(
      'select options are dark with light text',
      optionStyle.background === 'rgb(23, 23, 23)' && optionStyle.color === 'rgb(240, 240, 240)',
      JSON.stringify(optionStyle),
    );
    await clickText('.dialog .primary', 'Save');
    await waitFor('dialog closed', `document.querySelector('#group-settings-title') === null`, 5000);
    const agent = (await freshState()).groups.find((group) => group.id === groupId)?.agent;
    check(
      'group agent saved',
      agent?.systemPrompt === 'This is a personal project: you may commit and push yourself.' &&
        agent?.env.APP_MODE === 'review' &&
        agent?.permissionMode === 'acceptEdits' &&
        agent?.model === 'haiku' &&
        agent?.allowedTools.join() === 'Bash(npm test:*)' &&
        agent?.deniedTools.join() === 'WebFetch',
      JSON.stringify(agent),
    );
  } else if (phase === 'subgroups') {
    const thirdDir = path.join(otherDir, 'third');
    fs.mkdirSync(thirdDir, { recursive: true });
    const a = await core.call('project.add', { rootPath: projectDir, name: 'alpha' });
    const b = await core.call('project.add', { rootPath: otherDir, name: 'bravo' });
    const c = await core.call('project.add', { rootPath: thirdDir, name: 'charlie' });
    const pro = await core.call('group.create', { name: 'pro' });
    await core.call('group.create', { name: 'perso' });
    await core.call('project.move', { projectId: a.projectId, groupId: pro.groupId });
    await core.call('project.move', { projectId: b.projectId, groupId: pro.groupId });
    await core.call('project.activate', { projectId: a.projectId });
    await sleep(800);

    const centerOf = (selector, text) =>
      evaluate(
        `(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.innerText.trim().startsWith(${JSON.stringify(text)})); const r = e?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.y, bottom: r.y + r.height } : null; })()`,
      );
    const drag = async (from, to) => {
      await mouse('mouseMoved', from.x, from.y);
      await mouse('mousePressed', from.x, from.y, 'left', 1);
      for (let step = 1; step <= 8; step++) {
        await mouse(
          'mouseMoved',
          from.x + ((to.x - from.x) * step) / 8,
          from.y + ((to.y - from.y) * step) / 8,
          'left',
          1,
        );
        await sleep(30);
      }
      await sleep(200);
      await mouse('mouseReleased', to.x, to.y, 'left', 0);
      await sleep(600);
    };
    const projectRow = (name) =>
      evaluate(
        `(() => { const e = [...document.querySelectorAll('.project')].find((x) => x.querySelector('.project-name')?.innerText.trim() === ${JSON.stringify(name)}); const r = e?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.y, bottom: r.y + r.height } : null; })()`,
      );
    const groupNamed = (state, name) => state.groups.find((group) => group.name === name);
    const childrenOf = (state, parentId) =>
      state.groups.filter((group) => group.parentId === parentId).map((group) => group.name);
    const listOf = (state, name) =>
      groupNamed(state, name).projectIds.map((id) => state.projects.find((p) => p.id === id).name);

    const proTitle = await centerOf('.section-title', 'pro');
    await click(proTitle.x, proTitle.y, 'right');
    await sleep(300);
    await shot('s1-group-menu');
    await clickMenuItem('New subgroup');
    await waitFor('subgroup name prompt', `document.querySelector('form.form input.field') !== null`, 5000);
    await shot('s1b-subgroup-prompt');
    await typeText('acme');
    await chord({ key: 'Enter', code: 'Enter' });
    await sleep(600);
    let state = await freshState();
    check(
      'subgroup created under pro',
      groupNamed(state, 'acme')?.parentId === pro.groupId,
      JSON.stringify(state.groups),
    );
    await core.call('group.create', { name: 'globex', parentId: pro.groupId });
    await sleep(500);
    await shot('s2-subgroups');

    const acmeTitle = await centerOf('.subsection-title', 'acme');
    const bravoRow = await projectRow('bravo');
    await drag(bravoRow, { x: acmeTitle.x, y: acmeTitle.y });
    state = await freshState();
    check('project dragged into a subgroup', listOf(state, 'acme').join() === 'bravo', JSON.stringify(state.groups));
    await shot('s3-dragged-into-subgroup');

    const alphaRow = await projectRow('alpha');
    const bravoInAcme = await projectRow('bravo');
    await drag(bravoInAcme, { x: alphaRow.x, y: alphaRow.bottom - 4 });
    state = await freshState();
    check(
      'project dragged out of a subgroup into its parent',
      listOf(state, 'pro').join() === 'alpha,bravo' && listOf(state, 'acme').length === 0,
      JSON.stringify(state.groups),
    );

    const globexTitle = await centerOf('.subsection-title', 'globex');
    const acmeAgain = await centerOf('.subsection-title', 'acme');
    await drag(globexTitle, { x: acmeAgain.x, y: acmeAgain.top + 2 });
    state = await freshState();
    check('subgroups reordered', childrenOf(state, pro.groupId).join() === 'globex,acme', JSON.stringify(state.groups));
    await shot('s4-subgroups-reordered');

    const visibleProjects = () =>
      evaluate(`[...document.querySelectorAll('.project .project-name')].map((x) => x.innerText.trim()).join()`);
    const titleExpanded = (selector, text) =>
      evaluate(
        `[...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.innerText.trim().startsWith(${JSON.stringify(text)}))?.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')`,
      );
    await core.call('project.move', { projectId: b.projectId, groupId: groupNamed(state, 'acme').id });
    await sleep(500);
    const acmeToggle = await centerOf('.subsection-title', 'acme');
    await click(acmeToggle.x, acmeToggle.y);
    await sleep(300);
    check(
      'collapsing a subgroup hides its projects',
      (await titleExpanded('.subsection-title', 'acme')) === 'false' && !(await visibleProjects()).includes('bravo'),
      await visibleProjects(),
    );
    await shot('s4b-subgroup-collapsed');
    const proToggle = await centerOf('.section-title', 'pro');
    await click(proToggle.x, proToggle.y);
    await sleep(300);
    check(
      'collapsing a group hides its projects and subgroups',
      (await titleExpanded('.section-title', 'pro')) === 'false' &&
        !(await visibleProjects()).includes('alpha') &&
        (await centerOf('.subsection-title', 'globex')) === null,
      await visibleProjects(),
    );
    await shot('s4c-group-collapsed');
    await evaluate('setTimeout(() => location.reload(), 0)');
    await sleep(1000);
    await waitFor('sidebar back after a reload', `document.querySelector('.section-title') !== null`, 10000);
    await sleep(500);
    check(
      'collapsed groups stay collapsed after a reload',
      (await titleExpanded('.section-title', 'pro')) === 'false',
      String(await titleExpanded('.section-title', 'pro')),
    );
    const proAgain = await centerOf('.section-title', 'pro');
    await click(proAgain.x, proAgain.y);
    await sleep(300);
    const acmeAgainToggle = await centerOf('.subsection-title', 'acme');
    await click(acmeAgainToggle.x, acmeAgainToggle.y);
    await sleep(300);
    check(
      'expanding shows the projects again',
      (await visibleProjects()).includes('alpha') && (await visibleProjects()).includes('bravo'),
      await visibleProjects(),
    );
    await core.call('project.move', { projectId: b.projectId, groupId: pro.groupId, index: 1 });
    await sleep(500);
    state = await freshState();

    const charlieRow = await projectRow('charlie');
    await click(charlieRow.x, charlieRow.y, 'right');
    await sleep(300);
    await clickMenuItem('Move the project to a group');
    await waitFor('move targets shown', `document.querySelector('[role=option]') !== null`, 5000);
    const targets = await evaluate(
      `[...document.querySelectorAll('[role=option] .label')].map((x) => x.innerText.trim())`,
    );
    check(
      'move targets list the subgroups under their group',
      JSON.stringify(targets) === JSON.stringify(['pro', 'pro › globex', 'pro › acme', 'perso', 'New group…']),
      JSON.stringify(targets),
    );
    await shot('s5-move-to-group');
    await clickText('[role=option]', 'pro › acme');
    await sleep(600);
    state = await freshState();
    check(
      'project moved to a subgroup from the menu',
      listOf(state, 'acme').join() === 'charlie',
      JSON.stringify(state.groups),
    );

    await core.call('group.setAgent', {
      groupId: pro.groupId,
      agent: {
        systemPrompt: 'Pro rules.',
        env: { SUBGROUP_E2E_PARENT: 'from-pro', SUBGROUP_E2E_SHARED: 'pro' },
        permissionMode: 'acceptEdits',
        model: 'opus',
        allowedTools: [],
        deniedTools: [],
      },
    });
    const acmeSettingsTitle = await centerOf('.subsection-title', 'acme');
    await click(acmeSettingsTitle.x, acmeSettingsTitle.y, 'right');
    await sleep(300);
    await clickMenuItem('Group settings');
    await waitFor('subgroup settings shown', `document.querySelector('#group-settings-title') !== null`, 5000);
    const inherited = await evaluate(
      `({ option: document.querySelector('.dialog select option')?.innerText, model: document.querySelector('.dialog input[list=group-models]')?.placeholder, description: document.querySelector('.dialog .description')?.innerText })`,
    );
    check(
      'subgroup settings show what they inherit',
      inherited.option?.startsWith('Same as pro (') &&
        inherited.model === 'opus (from pro)' &&
        inherited.description?.includes('Added to the settings of pro'),
      JSON.stringify(inherited),
    );
    await evaluate(`(() => {
      const area = document.querySelectorAll('.dialog textarea')[1];
      area.value = 'SUBGROUP_E2E_SHARED=acme';
      area.dispatchEvent(new Event('input'));
    })()`);
    await shot('s6-subgroup-settings');
    await clickText('.dialog .primary', 'Save');
    await waitFor('subgroup settings saved', `document.querySelector('#group-settings-title') === null`, 5000);

    await core.call('project.activate', { projectId: c.projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === c.projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { terminalId } = await core.call('pane.openTerminal', { paneId });
    await sleep(1500);
    await core.call('terminal.input', {
      terminalId,
      data: 'echo "merged=$SUBGROUP_E2E_PARENT/$SUBGROUP_E2E_SHARED"\r',
    });
    await waitFor(
      'a terminal of the subgroup gets the merged variables',
      `[...document.querySelectorAll('.xterm-rows')].some((r) => r.innerText.includes('merged=from-pro/acme'))`,
      10000,
    );
    await shot('s7-merged-terminal-env');

    const acmeMenu = await centerOf('.subsection-title', 'acme');
    await click(acmeMenu.x, acmeMenu.y, 'right');
    await sleep(300);
    await clickMenuItem('Delete the group');
    await sleep(600);
    state = await freshState();
    check(
      'deleting a subgroup moves its projects to the parent group',
      groupNamed(state, 'acme') === undefined && listOf(state, 'pro').join() === 'alpha,bravo,charlie',
      JSON.stringify(state.groups),
    );
    const proMenu = await centerOf('.section-title', 'pro');
    await click(proMenu.x, proMenu.y, 'right');
    await sleep(300);
    await clickMenuItem('Delete the group');
    await sleep(600);
    state = await freshState();
    check(
      'deleting a group promotes its subgroups',
      childrenOf(state, null).join() === 'globex,perso' && state.ungroupedProjectIds.length === 3,
      JSON.stringify(state),
    );
    await shot('s8-group-deleted');
  } else if (phase === 'hookenv') {
    const proDir = path.join(otherDir, 'pro-repo');
    fs.rmSync(proDir, { recursive: true, force: true });
    fs.mkdirSync(proDir, { recursive: true });
    const recordOf = (dir) => path.join(dir, '.claude', 'hook-env.txt');
    for (const dir of [projectDir, proDir]) {
      fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
      fs.rmSync(recordOf(dir), { force: true });
      const hookScript = path.join(dir, '.claude', 'record-env.sh');
      fs.writeFileSync(
        hookScript,
        `#!/bin/sh\ncat >/dev/null\nprintf 'mode=%s\\n' "\${APP_MODE:-unset}" >> ${JSON.stringify(recordOf(dir))}\n`,
        { mode: 0o755 },
      );
      fs.writeFileSync(
        path.join(dir, '.claude', 'settings.json'),
        JSON.stringify({
          hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: hookScript }] }] },
        }),
      );
    }
    const TASK =
      'Run exactly this shell command with the Bash tool, once, without changing it: `echo e2e-hook-check`. Do not try any other command. Then reply with exactly DONE.';
    const recorded = (dir) => (fs.existsSync(recordOf(dir)) ? fs.readFileSync(recordOf(dir), 'utf8') : '');

    const perso = await core.call('project.add', { rootPath: projectDir, name: 'perso-project' });
    const pro = await core.call('project.add', { rootPath: proDir, name: 'pro-project' });
    const persoGroup = await core.call('group.create', { name: 'perso' });
    const proGroup = await core.call('group.create', { name: 'pro' });
    await core.call('project.move', { projectId: perso.projectId, groupId: persoGroup.groupId });
    await core.call('project.move', { projectId: pro.projectId, groupId: proGroup.groupId });
    await core.call('group.setAgent', {
      groupId: persoGroup.groupId,
      agent: {
        systemPrompt: 'This is a personal project.',
        env: { APP_MODE: 'review' },
        permissionMode: null,
      },
    });

    const ask = async (projectId, label) => {
      await core.call('project.activate', { projectId });
      await sleep(800);
      const opened = (await freshState()).projects.find((p) => p.id === projectId);
      const paneId = panesOf(activeTabOf(opened).root)[0].id;
      const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
      await core.call('conversation.setModel', { conversationId, model: 'haiku' });
      await waitFor(`${label} composer shown`, `document.querySelector('.composer .input') !== null`, 15000);
      await sendPrompt(TASK);
      await waitIdle(`${label} reply done`);
      await shot(`h-${label}`);
    };

    await ask(perso.projectId, 'perso');
    check('perso: the hook got the group variable', recorded(projectDir).includes('mode=review'), recorded(projectDir));
    await ask(pro.projectId, 'pro');
    check('pro: the hook ran', recorded(proDir) !== '', 'the agent may not have run the command');
    check(
      'pro: the hook did not get the other group variable',
      recorded(proDir).includes('mode=unset'),
      recorded(proDir),
    );
  } else if (phase === 'nvim') {
    const file = path.join(projectDir, 'note.md');
    fs.writeFileSync(file, 'hello\n');
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(1000);
    const openRowInNvim = async () => {
      const row = await evaluate(
        `(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find((x) => x.innerText.trim() === 'note.md')?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
      );
      await click(row.x, row.y, 'right');
      await clickMenuItem('Open in nvim');
    };
    const noteTabs = async () =>
      (await freshState()).projects.find((p) => p.id === projectId).tabs.filter((t) => t.name === 'note.md');
    await openRowInNvim();
    await waitFor(
      'nvim tab opened',
      `[...document.querySelectorAll('.tab')].some((t) => t.innerText.includes('note.md'))`,
      8000,
    );
    await waitFor(
      'nvim shows the file',
      `[...document.querySelectorAll('.xterm-rows')].some((r) => r.innerText.includes('hello') && r.innerText.includes('note.md'))`,
      20000,
    );
    await shot('n1-nvim');
    await openRowInNvim();
    await sleep(800);
    check('Open in nvim again reuses the tab', (await noteTabs()).length === 1, String((await noteTabs()).length));
    const tab = (await noteTabs())[0];
    const terminalId = panesOf(tab.root)[0].content.terminalId;
    await core.call('terminal.input', { terminalId, data: 'Goworld\u001b:wq\r' });
    await waitFor(
      'quitting nvim closes the tab',
      `![...document.querySelectorAll('.tab')].some((t) => t.innerText.includes('note.md'))`,
      10000,
    );
    check(
      'nvim saved the edit',
      fs.readFileSync(file, 'utf8') === 'hello\nworld\n',
      JSON.stringify(fs.readFileSync(file, 'utf8')),
    );
    await shot('n2-closed');
  } else if (phase === 'turnfiles') {
    const inside = path.join(projectDir, 'plan.md');
    const outside = path.join(otherDir, 'notes.md');
    fs.writeFileSync(inside, 'inside the project\n');
    fs.writeFileSync(outside, 'outside the project\n');
    const sessionId = '3d1f7a52-8c4b-4e6d-a2f1-7b9c0d5e6f83';
    const sessionsDir = path.join(isolatedClaudeDir, 'projects', projectDir.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(sessionsDir, { recursive: true });
    const write = (toolId, file) => [
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: toolId,
              name: 'Write',
              input: { file_path: file, content: fs.readFileSync(file, 'utf8') },
            },
          ],
        },
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: toolId, content: `File created successfully at: ${file}` }],
        },
      },
    ];
    const uuidAt = (index) => `c3f2e9a4-8d3f-4e5c-8ab1-${String(index).padStart(12, '0')}`;
    fs.writeFileSync(
      path.join(sessionsDir, `${sessionId}.jsonl`),
      `${[
        { type: 'user', message: { role: 'user', content: 'Write two files' } },
        ...write('toolu_inside', inside),
        ...write('toolu_outside', outside),
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Both are written.' }] } },
      ]
        .map((entry, index) =>
          JSON.stringify({
            ...entry,
            uuid: uuidAt(index),
            parentUuid: index === 0 ? null : uuidAt(index - 1),
            sessionId,
            cwd: projectDir,
            timestamp: new Date(Date.now() - 60_000 + index * 1000).toISOString(),
            entrypoint: 'cli',
            isSidechain: false,
            userType: 'external',
          }),
        )
        .join('\n')}\n`,
    );
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await core.call('conversation.import', { projectId, sessionId });
    const chatTab = (await freshState()).projects.find((p) => p.id === projectId).activeTabId;
    await waitFor('both changed files are listed', `document.querySelectorAll('.file-row').length === 2`, 15000);
    await shot('t1-changed-files');
    const rowOf = async (name) => {
      const row = await evaluate(
        `(() => { const r = [...document.querySelectorAll('.file-row')].find((x) => x.innerText.includes(${JSON.stringify(name)}))?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
      );
      if (row === null) throw new Error(`no changed file ${name}`);
      return row;
    };
    const unfolded = () => evaluate(`document.querySelectorAll('.file-row[aria-expanded=true]').length`);
    const tabsNamed = async (name) =>
      (await freshState()).projects.find((p) => p.id === projectId).tabs.filter((t) => t.name === name).length;
    const plain = await rowOf('plan.md');
    await click(plain.x, plain.y);
    check('a click still unfolds the edits', (await unfolded()) === 1);
    check('a click opens no tab', (await tabsNamed('plan.md')) === 0);
    await click(plain.x, plain.y);
    const inFilesTab = `[...document.querySelectorAll('.explorer-pane .monaco-file .view-lines')].some((r) => r.innerText.replaceAll('\\u00a0', ' ').includes('inside the project'))`;
    const inNvim = `[...document.querySelectorAll('.xterm-rows')].some((r) => r.innerText.includes('outside the project') && r.innerText.includes('notes.md'))`;
    for (const [name, place, shown] of [
      ['plan.md', 'the Files tab', inFilesTab],
      ['notes.md', 'nvim', inNvim],
    ]) {
      const row = await rowOf(name);
      await ctrlClick(row.x, row.y);
      await waitFor(`Ctrl+click opens ${name} in ${place}`, shown, 20000);
      await shot(`t2-${name}`);
      await core.call('tab.activate', { tabId: chatTab });
      await waitFor('back to the chat', `document.querySelectorAll('.file-row').length === 2`, 8000);
      check(`Ctrl+click on ${name} does not unfold it`, (await unfolded()) === 0);
    }
    const again = await rowOf('notes.md');
    await ctrlClick(again.x, again.y);
    await sleep(800);
    check('a second Ctrl+click reuses the nvim tab', (await tabsNamed('notes.md')) === 1);
    check('a file of the project opens no nvim tab', (await tabsNamed('plan.md')) === 0);
  } else if (phase === 'explorer') {
    const run = (command) => execSync(command, { cwd: projectDir, stdio: 'pipe' }).toString();
    const files = {
      '.github/workflows/ci.yml': 'on: push\n',
      '.gitignore': 'node_modules\ndist\n',
      Dockerfile: 'FROM scratch\n',
      'README.md': '# App\n',
      'package.json': '{}\n',
      'src/main.ts': 'export {};\n',
      'src/App.vue': '<template></template>\n',
      'src/styles.css': 'a {}\n',
      'src/lib/util.js': 'export {};\n',
      'src/lib/parser.rs': 'fn main() {}\n',
      'src/lib/tool.py': 'pass\n',
      'src/lib/data.unknownext': '\n',
      'tests/main.test.ts': 'export {};\n',
      'logs/app.log': '\n',
      'scripts/build.sh': 'true\n',
      'node_modules/pkg/index.js': '\n',
      'dist/out.js': '\n',
    };
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(projectDir, name)), { recursive: true });
      fs.writeFileSync(path.join(projectDir, name), content);
    }
    run('git init -q -b main && git config user.name Ada && git config user.email ada@example.com');
    run('git add -A && git commit -q -m "Initial commit"');
    fs.writeFileSync(path.join(projectDir, 'src/main.ts'), 'export const changed = 1;\n');
    fs.writeFileSync(path.join(projectDir, 'src/new.ts'), 'export {};\n');
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await waitFor(
      'explorer shows the tree',
      `[...document.querySelectorAll('.file-explorer [role=treeitem]')].some((x) => x.innerText.trim() === 'src')`,
      8000,
    );
    const openFolder = async (name, depth) => {
      const row = await evaluate(
        `(() => { const r = [...document.querySelectorAll('.file-explorer [role=treeitem]')].find((x) => x.innerText.trim() === ${JSON.stringify(name)} && x.getAttribute('aria-level') === '${depth}')?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
      );
      await click(row.x, row.y);
      await sleep(400);
    };
    await openFolder('src', 1);
    await openFolder('lib', 2);
    await openFolder('tests', 1);
    await openFolder('node_modules', 1);
    const icons = await evaluate(
      `Object.fromEntries([...document.querySelectorAll('.file-explorer [role=treeitem]')].map((x) => { const img = x.querySelector('img.kind'); return [x.innerText.trim(), { loaded: img.complete && img.naturalWidth > 0, src: img.getAttribute('src') }]; }))`,
    );
    console.log('INFO icons', Object.keys(icons).join(' '));
    check(
      'every row shows a loaded icon',
      Object.values(icons).every((icon) => icon.loaded),
      JSON.stringify(Object.entries(icons).filter(([, icon]) => !icon.loaded)),
    );
    const distinct = new Set(
      ['main.ts', 'App.vue', 'styles.css', 'util.js', 'parser.rs', 'tool.py'].map((n) => icons[n]?.src),
    );
    check('file types get different icons', distinct.size === 6, String(distinct.size));
    check(
      'special and ignored folders get their own icons',
      new Set(['src', 'tests', 'node_modules', '.github', 'scripts'].map((n) => icons[n]?.src)).size === 5,
    );
    const guides = await evaluate(
      `[...document.querySelectorAll('.file-explorer [role=treeitem]')].find((x) => x.innerText.trim() === 'util.js').querySelectorAll('.guide').length`,
    );
    check('a row at depth 3 has two indent guides', guides === 2, String(guides));
    await waitFor(
      'changed files are coloured',
      `[...document.querySelectorAll('.file-explorer .name.git-modified')].some((x) => x.innerText.trim() === 'main.ts')`,
      8000,
    );
    check(
      'no git letter beside the names',
      (await evaluate(`document.querySelectorAll('.file-explorer .git-letter').length`)) === 0,
    );
    await shot('e1-explorer');
  } else if (phase === 'explorertab') {
    const run = (command) => execSync(command, { cwd: projectDir, stdio: 'pipe' }).toString();
    const mainFile = path.join(projectDir, 'src', 'main.ts');
    fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
    fs.writeFileSync(mainFile, 'export const value = 1;\n');
    fs.writeFileSync(path.join(projectDir, 'src', 'util.ts'), 'export const util = true;\n');
    fs.writeFileSync(path.join(projectDir, 'README.md'), '# App\n\nNotes.\n');
    fs.copyFileSync(
      new URL('../apps/desktop/build/icons/128x128.png', import.meta.url),
      path.join(projectDir, 'logo.png'),
    );
    run('git init -q -b main && git config user.name Ada && git config user.email ada@example.com');
    run('git add -A && git commit -q -m "Initial commit"');
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    await chord({ key: 'E', code: 'KeyE', alt: true, shift: true });
    await waitFor(
      'Alt+Shift+E opens the Files tab',
      `[...document.querySelectorAll('.tab')].some((t) => t.innerText.includes('Files')) && document.querySelector('.explorer-pane') !== null`,
      8000,
    );
    const paneRow = (name) =>
      evaluate(
        `(() => { const r = [...document.querySelectorAll('.explorer-pane [role=treeitem]')].find((x) => x.innerText.trim() === ${JSON.stringify(name)})?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
      );
    const clickRow = async (name) => {
      const row = await paneRow(name);
      await click(row.x, row.y);
      await sleep(300);
    };
    const editorText = () =>
      evaluate(
        `document.querySelector('.explorer-pane .monaco-file .view-lines')?.innerText.replaceAll('\\u00a0', ' ') ?? ''`,
      );
    await waitFor(
      'the tab shows the tree',
      `document.querySelectorAll('.explorer-pane [role=treeitem]').length > 0`,
      8000,
    );
    await clickRow('src');
    await clickRow('main.ts');
    await waitFor(
      'a click shows the file in the editor',
      `(document.querySelector('.explorer-pane .monaco-file .view-lines')?.innerText ?? '').includes('value')`,
      15000,
    );
    check(
      'the column of the window keeps its own selection',
      (await evaluate(`document.querySelector('.file-explorer .row.selected')?.innerText ?? null`)) !== 'main.ts',
    );
    await shot('t1-preview');

    const lineEnd = await evaluate(
      `(() => { const r = document.querySelector('.explorer-pane .monaco-file .view-line')?.getBoundingClientRect(); return r ? { x: r.right - 20, y: r.y + r.height / 2 } : null; })()`,
    );
    await click(lineEnd.x, lineEnd.y);
    await typeText(' // typed');
    await sleep(1500);
    check(
      'edits are saved to disk shortly after typing',
      fs.readFileSync(mainFile, 'utf8') === 'export const value = 1; // typed\n',
      JSON.stringify(fs.readFileSync(mainFile, 'utf8')),
    );

    fs.writeFileSync(mainFile, 'export const value = 2;\n');
    await waitFor(
      'a change made on disk shows in the editor',
      `(document.querySelector('.explorer-pane .monaco-file .view-lines')?.innerText ?? '').replaceAll('\\u00a0', ' ').includes('value = 2')`,
      8000,
    );

    await click(lineEnd.x, lineEnd.y);
    await typeText(' // mine');
    fs.writeFileSync(mainFile, 'export const value = 3;\n');
    await waitFor(
      'an edit made under a change on disk asks what to keep',
      `document.querySelector('.explorer-pane .conflict') !== null`,
      8000,
    );
    await shot('t2-conflict');
    await clickText('.explorer-pane .conflict button', 'Keep my version');
    await sleep(800);
    check(
      'Keep my version writes the editor content',
      fs.readFileSync(mainFile, 'utf8') === 'export const value = 2; // mine\n',
      JSON.stringify(fs.readFileSync(mainFile, 'utf8')),
    );
    console.log('INFO editor', JSON.stringify(await editorText()));

    await clickRow('logo.png');
    await waitFor(
      'an image shows as an image',
      `(() => { const img = document.querySelector('.explorer-pane .image img'); return img !== null && img.complete && img.naturalWidth === 128; })()`,
      8000,
    );
    await shot('t3-image');

    await clickRow('README.md');
    await waitFor(
      'arrows and clicks move the preview to another file',
      `(document.querySelector('.explorer-pane .monaco-file .view-lines')?.innerText ?? '').includes('Notes.')`,
      8000,
    );
    await chord({ key: 'E', code: 'KeyE', alt: true, shift: true });
    const tabs = (await freshState()).projects.find((p) => p.id === projectId).tabs;
    check(
      'a second Alt+Shift+E reuses the Files tab',
      tabs.filter((t) => panesOf(t.root).some((p) => p.content.kind === 'explorer')).length === 1,
    );
    await shot('t4-markdown');

    const columnRow = (name) =>
      evaluate(
        `(() => { const r = [...document.querySelectorAll('.file-explorer [role=treeitem]')].find((x) => x.innerText.trim() === ${JSON.stringify(name)})?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
      );
    const clickColumnRow = async (name) => {
      const row = await columnRow(name);
      await click(row.x, row.y);
    };
    const showsFocused = (text) =>
      `(() => { const pane = document.querySelector('.explorer-pane'); const editor = pane?.querySelector('.monaco-file'); return (editor?.querySelector('.view-lines')?.innerText ?? '').replaceAll('\\u00a0', ' ').includes(${JSON.stringify(text)}) && editor.contains(document.activeElement); })()`;
    await clickColumnRow('util.ts');
    await waitFor(
      'a click in the column shows the file in the open Files tab, with the focus',
      showsFocused('util = true'),
      8000,
    );
    check(
      'the tree of the tab selects the file',
      (await evaluate(`document.querySelector('.explorer-pane .row.selected')?.innerText.trim()`)) === 'util.ts',
    );
    const filesTab = (await freshState()).projects
      .find((p) => p.id === projectId)
      .tabs.find((t) => panesOf(t.root).some((p) => p.content.kind === 'explorer'));
    await core.call('tab.close', { tabId: filesTab.id });
    await waitFor('the Files tab is closed', `document.querySelector('.explorer-pane') === null`, 8000);
    await clickColumnRow('main.ts');
    await waitFor(
      'a click in the column opens the Files tab on the file, with the focus',
      showsFocused('value = 2'),
      15000,
    );
    check(
      'a click in the column starts no nvim',
      (await freshState()).projects
        .find((p) => p.id === projectId)
        .tabs.every((t) => panesOf(t.root).every((p) => p.content.kind !== 'terminal')),
    );
    await shot('t5-from-column');

    const paneTreeShown = `document.querySelector('.explorer-pane [role=tree]') !== null`;
    const toggleTree = async () => {
      const button = await rectOf('.explorer-pane .tree-toggle');
      await click(button.cx, button.cy);
    };
    await toggleTree();
    await waitFor(
      'the button hides the tree and focuses the file',
      `!(${paneTreeShown}) && ${showsFocused('value = 2')}`,
      8000,
    );
    await shot('t6-tree-hidden');
    await clickColumnRow('util.ts');
    await waitFor(
      'a click in the column changes the file and leaves the tree hidden',
      `!(${paneTreeShown}) && ${showsFocused('util = true')}`,
      8000,
    );
    const hiddenTab = (await freshState()).projects
      .find((p) => p.id === projectId)
      .tabs.find((t) => panesOf(t.root).some((p) => p.content.kind === 'explorer'));
    await core.call('tab.close', { tabId: hiddenTab.id });
    await waitFor('the Files tab is closed again', `document.querySelector('.explorer-pane') === null`, 8000);
    await chord({ key: 'E', code: 'KeyE', alt: true, shift: true });
    await waitFor('a Files tab without a file shows the tree', paneTreeShown, 8000);
    await clickColumnRow('main.ts');
    await waitFor('opening a file hides the tree again', `!(${paneTreeShown}) && ${showsFocused('value = 2')}`, 8000);
    await toggleTree();
    await waitFor(
      'the button shows the tree, focused',
      `document.querySelector('.explorer-pane .side')?.contains(document.activeElement) === true`,
      8000,
    );
    await shot('t7-tree-shown');

    fs.writeFileSync(
      path.join(projectDir, 'src', 'long.ts'),
      Array.from({ length: 300 }, (_, i) => `export const line${i + 1} = ${i + 1};\n`).join(''),
    );
    await waitFor(
      'the new file shows in the tree',
      `[...document.querySelectorAll('.explorer-pane [role=treeitem]')].some((r) => r.innerText.trim() === 'long.ts')`,
      8000,
    );
    await clickRow('long.ts');
    await waitFor(
      'the long file shows from its top',
      `[...document.querySelectorAll('.explorer-pane .line-numbers')].some((n) => n.innerText.trim() === '1') && document.querySelector('.explorer-pane .view-lines').innerText.includes('line1')`,
      8000,
    );
    const firstLine = () =>
      evaluate(
        `(() => { const numbers = [...document.querySelectorAll('.explorer-pane .line-numbers')].map((n) => Number(n.innerText)).filter((n) => n > 0); return numbers.length > 0 ? Math.min(...numbers) : null; })()`,
      );
    const longShown = `/line\\d+/.test(document.querySelector('.explorer-pane .view-lines')?.innerText ?? '')`;
    const body = await rectOf('.explorer-pane .monaco-file');
    for (let turn = 0; turn < 30; turn += 1) {
      await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: body.cx, y: body.cy, deltaX: 0, deltaY: 120 });
    }
    await sleep(600);
    const scrolledTo = await firstLine();
    check('the wheel scrolls the file', scrolledTo > 50, String(scrolledTo));
    const projectTabs = (await freshState()).projects.find((p) => p.id === projectId).tabs;
    const filesIndex = projectTabs.findIndex((t) => panesOf(t.root).some((p) => p.content.kind === 'explorer'));
    const awayIndex = projectTabs.findIndex((_, index) => index !== filesIndex);
    const digit = (index) => chord({ key: String(index + 1), code: `Digit${index + 1}`, alt: true });
    await digit(awayIndex);
    await waitFor('Alt+digit leaves the Files tab', `document.querySelector('.explorer-pane') === null`, 8000);
    await digit(filesIndex);
    await waitFor('Alt+digit comes back to the file', longShown, 8000);
    await sleep(400);
    check('the scroll is kept across a tab switch', (await firstLine()) === scrolledTo, String(await firstLine()));
    await shot('t8-scroll-kept');
    await clickRow('main.ts');
    await clickRow('long.ts');
    await waitFor('the long file shows again', longShown, 8000);
    await sleep(400);
    check('the scroll is kept across a change of file', (await firstLine()) === scrolledTo, String(await firstLine()));

    const notesFile = path.join(projectDir, 'NOTES.md');
    const notes = (title) =>
      `---\nname: notes\n---\n\n# ${title}\n\n**In short:** a paragraph\non two lines, with \`code\` and a [link](https://example.com).\n\n## Steps\n\n> A quote.\n>\n> Its second paragraph.\n\n- one\n- two\n  - nested\n\n### Table\n\n| Name | Value |\n| --- | --- |\n| a | 1 |\n\n\`\`\`sh\nls -la\n\`\`\`\n\n---\n\n${Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.\n\n`).join('')}`;
    fs.writeFileSync(notesFile, notes('Notes'));
    await waitFor(
      'the Markdown file shows in the tree',
      `[...document.querySelectorAll('.explorer-pane [role=treeitem]')].some((r) => r.innerText.trim() === 'NOTES.md')`,
      8000,
    );
    check(
      'a file that is not Markdown has no Preview button',
      await evaluate(`document.querySelector('.explorer-pane .preview-toggle') === null`),
    );
    await clickRow('NOTES.md');
    const heading = (title) =>
      `document.querySelector('.explorer-pane .markdown-file h1')?.innerText === ${JSON.stringify(title)}`;
    await waitFor(
      'a Markdown file opens as source, with a Preview button',
      `document.querySelector('.explorer-pane .preview-toggle')?.innerText.trim() === 'Preview' && document.querySelector('.explorer-pane .markdown-file') === null && (document.querySelector('.explorer-pane .view-lines')?.innerText ?? '').includes('Notes')`,
      8000,
    );
    await clickText('.explorer-pane .preview-toggle', 'Preview');
    await waitFor(
      'Preview shows the file rendered, with the focus',
      `${heading('Notes')} && document.activeElement?.classList.contains('markdown-file') === true`,
      8000,
    );
    await shot('t9-markdown-preview');
    const findInput = `document.querySelector('.explorer-pane .find-bar input')`;
    const findCount = (text) =>
      `document.querySelector('.explorer-pane .find-bar .counter')?.innerText === ${JSON.stringify(text)}`;
    const previewTop = () => evaluate(`document.querySelector('.explorer-pane .markdown-file').scrollTop`);
    await chord({ key: 'f', code: 'KeyF', ctrl: true });
    await waitFor(
      'Ctrl+F in the preview opens the find bar, with the focus',
      `${findInput} !== null && document.activeElement === ${findInput}`,
      4000,
    );
    await typeText('PARAGRAPH 5');
    await waitFor('the matches of the preview are counted', findCount('1/11'), 4000);
    await chord({ key: 'Enter', code: 'Enter' });
    await waitFor('Enter moves to the next match', findCount('2/11'), 4000);
    check('the current match is scrolled into view', (await previewTop()) > 100, String(await previewTop()));
    check(
      'the matches are highlighted',
      await evaluate(
        `CSS.highlights.get('chat-find-match')?.size === 10 && CSS.highlights.get('chat-find-active')?.size === 1`,
      ),
    );
    await shot('t10-markdown-find');
    await chord({ key: 'Escape', code: 'Escape' });
    await waitFor(
      'Esc closes the find bar and gives the focus back to the preview',
      `${findInput} === null && document.activeElement?.classList.contains('markdown-file') === true && !CSS.highlights.has('chat-find-match')`,
      4000,
    );
    await evaluate(`document.querySelector('.explorer-pane .markdown-file').scrollTop = 0`);
    fs.writeFileSync(notesFile, notes('Changed'));
    await waitFor('the preview follows a change on disk', heading('Changed'), 8000);
    const previewScroll = () => evaluate(`document.querySelector('.explorer-pane .markdown-file')?.scrollTop ?? null`);
    const previewBody = await rectOf('.explorer-pane .markdown-file');
    for (let turn = 0; turn < 5; turn += 1) {
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: previewBody.cx,
        y: previewBody.cy,
        deltaX: 0,
        deltaY: 120,
      });
    }
    await sleep(600);
    const previewScrolledTo = await previewScroll();
    check('the wheel scrolls the preview', previewScrolledTo > 100, String(previewScrolledTo));
    await clickRow('README.md');
    await waitFor('another Markdown file opens rendered too', heading('App'), 8000);
    await clickRow('NOTES.md');
    await waitFor('the first Markdown file shows again', heading('Changed'), 8000);
    check(
      'the scroll of the preview is kept across a change of file',
      (await previewScroll()) === previewScrolledTo,
      String(await previewScroll()),
    );
    await clickText('.explorer-pane .preview-toggle', 'Edit');
    await waitFor(
      'Edit goes back to the source, with the focus',
      `document.querySelector('.explorer-pane .markdown-file') === null && ${showsFocused('Changed')}`,
      8000,
    );
    await typeText('typed ');
    await clickText('.explorer-pane .preview-toggle', 'Preview');
    await waitFor(
      'the preview shows what was just typed',
      `(document.querySelector('.explorer-pane .markdown-file')?.innerText ?? '').includes('typed ')`,
      8000,
    );
    await sleep(1000);
    check('the edit is saved', fs.readFileSync(notesFile, 'utf8').includes('typed '));
  } else if (phase === 'reminder') {
    const MESSAGE =
      '2 notes for project:\n  try the reminder card\n  check the dismiss button\n1 item to review (/review).';
    fs.mkdirSync(path.join(projectDir, '.claude'), { recursive: true });
    const hookScript = path.join(projectDir, '.claude', 'reminder-hook.sh');
    fs.writeFileSync(
      hookScript,
      `#!/bin/sh\ncat >/dev/null\nprintf '%s' ${JSON.stringify(JSON.stringify({ systemMessage: MESSAGE }))}\n`,
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(projectDir, '.claude', 'settings.json'),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: hookScript }] }] } }),
    );
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    await core.call('pane.openConversation', { paneId, conversationId: null });
    const card = await waitFor(
      'reminder card shown without any prompt',
      `document.querySelector('.reminder')?.innerText ?? null`,
      30000,
    );
    console.log('INFO card', JSON.stringify(card));
    check('the project hook message is in the card', String(card).includes('check the dismiss button'));
    await shot('r1-reminder-card');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1800, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const widths = await evaluate(
      `(() => { const card = document.querySelector('.reminder').getBoundingClientRect(); const composer = document.querySelector('.composer').getBoundingClientRect(); return { card: [card.left, card.right], composer: [composer.left, composer.right] }; })()`,
    );
    check(
      'the card is no wider than the chat',
      widths.card[0] >= widths.composer[0] - 0.5 && widths.card[1] <= widths.composer[1] + 0.5,
      JSON.stringify(widths),
    );
    await shot('r1b-wide-window');
    await cdp('Emulation.clearDeviceMetricsOverride');
    await sleep(400);
    await clickText('.reminder .dismiss', 'Got it');
    await waitFor('reminder card dismissed', `document.querySelector('.reminder') === null`, 5000);
    await shot('r2-dismissed');
  } else if (phase === 'resume') {
    const run = (command) => execSync(command, { cwd: projectDir, stdio: 'pipe' }).toString();
    run('git init -q -b main');
    run('git config user.name Ada && git config user.email ada@example.com');
    fs.writeFileSync(path.join(projectDir, 'a.txt'), 'a\n');
    run('git add -A && git commit -q -m "Initial commit"');
    const workspacesDir = path.join(path.dirname(otherDir), 'workspaces');
    const deletedDir = path.join(workspacesDir, path.basename(projectDir), 'capelin');
    const sessionsDir = path.join(isolatedClaudeDir, 'projects', deletedDir.replace(/[^a-zA-Z0-9]/g, '-'));
    fs.mkdirSync(sessionsDir, { recursive: true });
    const deletedSession = '0b6c1f4e-2a7d-4c1e-9f3a-5d8e7b6a4c21';
    const sessionAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    fs.writeFileSync(
      path.join(sessionsDir, `${deletedSession}.jsonl`),
      `${[
        {
          type: 'user',
          message: { role: 'user', content: 'Work done in a deleted worktree' },
          uuid: 'a1f0c7e2-6b1d-4c3a-8e9f-0d2b4a6c8e10',
          parentUuid: null,
          sessionId: deletedSession,
          cwd: deletedDir,
          timestamp: sessionAt,
          entrypoint: 'sdk-ts',
          isSidechain: false,
          userType: 'external',
        },
        {
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
          uuid: 'b2e1d8f3-7c2e-4d4b-9fa0-1e3c5b7d9f21',
          parentUuid: 'a1f0c7e2-6b1d-4c3a-8e9f-0d2b4a6c8e10',
          sessionId: deletedSession,
          cwd: deletedDir,
          timestamp: sessionAt,
          isSidechain: false,
          userType: 'external',
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n')}\n`,
    );
    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'here' });
    const settings = (await freshState()).settings;
    await core.call('settings.update', {
      settings: { ...settings, workspaces: { ...settings.workspaces, directory: workspacesDir } },
    });
    const worktree = await core.call('worktree.create', {
      parentId: projectId,
      name: 'krill',
      base: null,
      branch: { kind: 'new', name: null },
      note: '',
      runSetup: false,
    });
    const other = await core.call('project.add', { rootPath: otherDir, name: 'elsewhere' });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const paneOf = async (id) => {
      const opened = (await freshState()).projects.find((p) => p.id === id);
      return panesOf(activeTabOf(opened).root)[0].id;
    };
    const worktreePane = await paneOf(worktree.projectId);
    const inWorktree = await core.call('pane.openConversation', { paneId: worktreePane, conversationId: null });
    await core.call('conversation.rename', { conversationId: inWorktree.conversationId, name: 'In the worktree' });
    const otherPane = await paneOf(other.projectId);
    const elsewhere = await core.call('pane.openConversation', { paneId: otherPane, conversationId: null });
    await core.call('conversation.rename', { conversationId: elsewhere.conversationId, name: 'In another project' });
    const firstPane = await paneOf(projectId);
    const older = await core.call('pane.openConversation', { paneId: firstPane, conversationId: null });
    await core.call('conversation.rename', { conversationId: older.conversationId, name: 'Older chat' });
    await sleep(1100);
    await core.call('tab.create', { projectId });
    const secondPane = await paneOf(projectId);
    const newer = await core.call('pane.openConversation', { paneId: secondPane, conversationId: null });
    await core.call('conversation.rename', { conversationId: newer.conversationId, name: 'Newer chat' });
    await core.call('pane.close', { paneId: secondPane });
    await sleep(1100);
    await core.call('tab.create', { projectId });
    const currentPane = await paneOf(projectId);
    const current = await core.call('pane.openConversation', { paneId: currentPane, conversationId: null });
    await core.call('conversation.rename', { conversationId: current.conversationId, name: 'Current chat' });
    await core.call('project.activate', { projectId });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    const tabsBefore = (await freshState()).projects.find((p) => p.id === projectId).tabs.length;
    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await typeText('/resume');
    await chord({ key: 'Enter', code: 'Enter' });
    const rows = await waitFor(
      'resume list shown',
      `(() => { const rows = [...document.querySelectorAll('[role=option]')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()); return rows.length > 0 ? rows : null; })()`,
      8000,
    );
    console.log('INFO rows', JSON.stringify(rows));
    check(
      'this project and its worktrees, most recent first, without the current chat',
      rows.length === 4 &&
        rows[0].startsWith('Newer chat') &&
        rows[1].startsWith('Older chat') &&
        rows[2].startsWith('In the worktree') &&
        rows[2].includes('krill') &&
        rows[3].startsWith('Work done in a deleted worktree') &&
        rows[3].includes('capelin · Claude Code session'),
      JSON.stringify(rows),
    );
    check(
      'each row shows the time of its last message',
      rows.every((row) => /\d\d:\d\d/.test(row)),
      JSON.stringify(rows),
    );
    await shot('s1-resume-list');
    await chord({ key: 'Enter', code: 'Enter' });
    await sleep(800);
    const after = (await freshState()).projects.find((p) => p.id === projectId);
    const shown = panesOf(activeTabOf(after).root)[0].content;
    check(
      'the chosen chat opens in the current tab',
      shown.conversationId === newer.conversationId,
      JSON.stringify(shown),
    );
    check('no tab was added', after.tabs.length === tabsBefore, `${tabsBefore} -> ${after.tabs.length}`);
    await shot('s2-resumed-in-place');

    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await typeText('/resume deleted');
    await chord({ key: 'Enter', code: 'Enter' });
    await waitFor(
      'resume list filtered on the deleted worktree session',
      `[...document.querySelectorAll('[role=option]')].length === 1 && document.querySelector('[role=option]').innerText.includes('capelin')`,
      8000,
    );
    await shot('s3-deleted-worktree-session');
    await chord({ key: 'Enter', code: 'Enter' });
    await sleep(800);
    const imported = await freshState();
    const importedConversation = imported.conversations.find((c) => c.providerSessionId === deletedSession);
    const importedPane = panesOf(activeTabOf(imported.projects.find((p) => p.id === projectId)).root)[0].content;
    check(
      'the deleted worktree session opens in place, in this project',
      importedConversation?.projectId === projectId &&
        importedConversation?.cwd === projectDir &&
        importedPane.conversationId === importedConversation?.id,
      JSON.stringify({ importedConversation, importedPane }),
    );
    await waitFor('its history is shown', `document.body.innerText.includes('Work done in a deleted worktree')`, 15000);
    await shot('s4-deleted-worktree-history');

    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await typeText('/resume in the worktree');
    await chord({ key: 'Enter', code: 'Enter' });
    await waitFor(
      'resume list filtered on the worktree conversation',
      `[...document.querySelectorAll('[role=option]')].some((r) => r.innerText.includes('In the worktree'))`,
      8000,
    );
    await chord({ key: 'Enter', code: 'Enter' });
    await sleep(800);
    const switched = await freshState();
    check(
      'a worktree conversation opens in its worktree',
      switched.activeProjectId === worktree.projectId &&
        panesOf(activeTabOf(switched.projects.find((p) => p.id === worktree.projectId)).root).some(
          (pane) => pane.content.conversationId === inWorktree.conversationId,
        ),
      JSON.stringify(switched.activeProjectId),
    );
    await shot('s5-worktree-conversation-opened');
  } else if (phase === 'palette') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await alt('p', 'KeyP');
    await typeText('permission');
    const found = await waitFor(
      'palette offers the permission mode of the conversation',
      `[...document.querySelectorAll('[role=option]')].some((r) => r.innerText.includes('Change the permission mode'))`,
      5000,
    );
    await shot('p1-palette');
    if (found) {
      await chord({ key: 'Enter', code: 'Enter' });
      await waitFor(
        'mode picker shown',
        `[...document.querySelectorAll('[role=option]')].some((r) => r.innerText.includes('Bypass permissions'))`,
        5000,
      );
      await typeText('bypass');
      await chord({ key: 'Enter', code: 'Enter' });
      await sleep(600);
      const mode = (await freshState()).conversations.find((c) => c.id === conversationId)?.permissionMode;
      check('the conversation now bypasses permissions', mode === 'bypassPermissions', String(mode));
    }
  } else if (phase === 'sleep') {
    check('the computer is kept awake by default', (await freshState()).settings.preventSleep === true);
    await clickText('.shortcuts .row', 'Settings');
    const toggle = `document.querySelector('[aria-labelledby=prevent-sleep]')`;
    await waitFor('the keep-awake setting is shown', `${toggle} !== null`, 5000);
    await evaluate(`${toggle}.scrollIntoView({ block: 'center' })`);
    check('its switch is on', (await evaluate(`${toggle}.getAttribute('aria-checked')`)) === 'true');
    await shot('sl1-keep-awake-on');
    await evaluate(`${toggle}.click()`);
    await waitFor('its switch turns off', `${toggle}.getAttribute('aria-checked') === 'false'`, 5000);
    check('the setting is saved off', (await freshState()).settings.preventSleep === false);
    await shot('sl2-keep-awake-off');
    await evaluate(`${toggle}.click()`);
    await waitFor('its switch turns back on', `${toggle}.getAttribute('aria-checked') === 'true'`, 5000);
    check('the setting is saved on again', (await freshState()).settings.preventSleep === true);
    await chord({ key: 'Escape', code: 'Escape' });
  } else if (phase === 'lasttab') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    await core.call('tab.create', { projectId });
    await sleep(800);
    const extraTab = activeTabOf((await freshState()).projects.find((p) => p.id === projectId)).id;
    await shot('l0-two-tabs');
    const extra = await rectOf(`[data-tab-id="${extraTab}"]`);
    await click(extra.cx, extra.cy, 'middle');
    await sleep(800);
    check(
      'a middle click closes the tab',
      (await freshState()).projects.find((p) => p.id === projectId).tabs.every((tab) => tab.id !== extraTab),
    );
    const closedTab = activeTabOf((await freshState()).projects.find((p) => p.id === projectId)).id;
    await shot('l1-before');
    const close = await rectOf('[aria-label="Close the tab"]');
    await click(close.cx, close.cy);
    await sleep(800);
    const project = (await freshState()).projects.find((p) => p.id === projectId);
    check(
      'closing the last tab opens a new launcher tab',
      project.tabs.length === 1 &&
        project.activeTabId !== closedTab &&
        activeTabOf(project).root.content.kind === 'launcher',
      JSON.stringify(project.tabs),
    );
    check('the launcher is shown', await evaluate(`document.querySelector('.launcher') !== null`));
    await shot('l2-after-close');
  } else if (phase === 'tabjoin') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const current = async () => (await freshState()).projects.find((p) => p.id === projectId);
    const first = activeTabOf(await current());
    const firstPane = panesOf(first.root)[0].id;
    await core.call('pane.openTerminal', { paneId: firstPane });
    const openTab = async () => {
      const { tabId, paneId } = await core.call('tab.create', { projectId });
      await sleep(600);
      return { tabId, paneId };
    };
    const tabRect = (tabId) => rectOf(`[data-tab-id="${tabId}"]`);
    const dragTo = async (from, to) => {
      await mouse('mouseMoved', from.cx, from.cy);
      await mouse('mousePressed', from.cx, from.cy, 'left', 1);
      for (let step = 1; step <= 10; step++) {
        await mouse(
          'mouseMoved',
          from.cx + ((to.x - from.cx) * step) / 10,
          from.cy + ((to.y - from.cy) * step) / 10,
          'left',
          1,
        );
        await sleep(60);
      }
      await sleep(300);
      await mouse('mouseMoved', to.x + 1, to.y, 'left', 1);
      await sleep(200);
    };
    const release = async (to) => {
      await mouse('mouseReleased', to.x, to.y, 'left', 0);
      await sleep(600);
    };
    const sideOf = async (fraction) => {
      const area = await rectOf('[data-pane-id]');
      return { x: area.x + area.w * fraction, y: area.cy };
    };
    const zoneShown = () => evaluate(`document.querySelector('.indicator') !== null`);

    const second = await openTab();
    let to = await sideOf(0.8);
    await dragTo(await tabRect(second.tabId), to);
    check('dragging the active tab shows the other one', (await current()).activeTabId === first.id);
    check('the landing side is highlighted', await zoneShown());
    await shot('j1-active-tab-over-the-other');
    await chord({ key: 'Escape', code: 'Escape' });
    await release(to);
    let state = await current();
    check(
      'Esc cancels and shows the dragged tab again',
      state.tabs.length === 2 && state.activeTabId === second.tabId && !(await zoneShown()),
      JSON.stringify(state),
    );

    await dragTo(await tabRect(second.tabId), to);
    await release(to);
    state = await current();
    let root = state.tabs[0].root;
    check(
      'the active tab joins the other one on the right',
      state.tabs.length === 1 &&
        root.direction === 'row' &&
        panesOf(root)
          .map((pane) => pane.id)
          .join() === [firstPane, second.paneId].join(),
      JSON.stringify(state.tabs),
    );
    await shot('j2-side-by-side');

    const third = await openTab();
    await core.call('pane.split', { paneId: third.paneId, direction: 'column' });
    await core.call('tab.activate', { tabId: first.id });
    await sleep(600);
    to = await sideOf(0.1);
    await dragTo(await tabRect(third.tabId), to);
    await shot('j3-split-tab-over-the-left');
    await release(to);
    state = await current();
    root = state.tabs[0].root;
    check(
      'a split tab lands whole on the left',
      state.tabs.length === 1 && root.children[0].direction === 'column' && root.children.length === 3,
      JSON.stringify(state.tabs),
    );
    await shot('j4-split-tab-joined');

    const fourth = await openTab();
    const fifth = await openTab();
    const fourthRect = await tabRect(fourth.tabId);
    to = { x: fourthRect.x + 4, y: fourthRect.cy };
    await dragTo(await tabRect(fifth.tabId), to);
    await release(to);
    state = await current();
    check(
      'a drop in the bar still reorders',
      state.tabs.map((tab) => tab.id).join() === [first.id, fifth.tabId, fourth.tabId].join(),
      JSON.stringify(state.tabs),
    );

    const menuTab = await tabRect(fourth.tabId);
    await click(menuTab.cx, menuTab.cy, 'right');
    await sleep(300);
    await shot('j5-tab-menu');
    await clickMenuItem('Send to tab 2');
    await sleep(500);
    state = await current();
    check(
      'the menu sends the tab to the right of another one',
      state.tabs.length === 2 &&
        state.activeTabId === fifth.tabId &&
        panesOf(activeTabOf(state).root)
          .map((pane) => pane.id)
          .join() === [fifth.paneId, fourth.paneId].join(),
      JSON.stringify(state.tabs),
    );
    await shot('j6-sent-from-the-menu');
  } else if (phase === 'todo') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const todoTab = await rectOf('[role=tab][aria-label="TODO"]');
    await click(todoTab.cx, todoTab.cy);
    await waitFor('TODO panel shown', `document.querySelector('.todo-panel') !== null`, 5000);
    check(
      'Work on TODO is disabled while the list is empty',
      await evaluate(`document.querySelector('.todo-panel .work').disabled`),
    );
    await shot('t1-empty');
    const addItem = async (text) => {
      await evaluate(`document.querySelector('.todo-panel .draft').focus()`);
      await typeText(text);
      await chord({ key: 'Enter', code: 'Enter' });
      await sleep(300);
    };
    await addItem('Fix the login redirect');
    await addItem('Write the release notes');
    await addItem('Remove the old flag');
    const texts = () => evaluate(`[...document.querySelectorAll('.todo-panel .item .text')].map((t) => t.innerText)`);
    check(
      'items added in order',
      JSON.stringify(await texts()) ===
        JSON.stringify(['Fix the login redirect', 'Write the release notes', 'Remove the old flag']),
      JSON.stringify(await texts()),
    );
    check(
      'the tab shows the count',
      (await evaluate(`document.querySelector('[role=tab][aria-label="TODO"] .badge')?.innerText`)) === '3',
    );
    const owner = () => freshState().then((s) => s.projects.find((p) => p.id === projectId));
    const [first] = (await owner()).todos;
    await core.call('todo.update', {
      projectId,
      todoId: first.id,
      status: 'unclear',
      note: 'Which page should it redirect to?',
    });
    await sleep(400);
    await clickText('.todo-panel .item .text', 'Write the release notes');
    await sleep(200);
    await evaluate(
      `(() => { const e = document.querySelector('.todo-panel .edit'); e.value = 'Write the release notes for 1.2'; e.dispatchEvent(new Event('input')); })()`,
    );
    await chord({ key: 'Enter', code: 'Enter' });
    await sleep(400);
    await shot('t2-items');
    const checkBox = await evaluate(
      `(() => { const item = [...document.querySelectorAll('.todo-panel .item')].find((i) => i.innerText.includes('Remove the old flag')); const r = item.querySelector('.check').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    await click(checkBox.x, checkBox.y);
    await sleep(400);
    await clickText('.todo-panel .done-toggle', 'Done');
    await sleep(300);
    const todos = (await owner()).todos.map((t) => [t.text, t.status]);
    check(
      'statuses saved',
      JSON.stringify(todos) ===
        JSON.stringify([
          ['Fix the login redirect', 'unclear'],
          ['Write the release notes for 1.2', 'open'],
          ['Remove the old flag', 'done'],
        ]),
      JSON.stringify(todos),
    );
    check(
      'what needs the user comes first',
      (await texts())[0] === 'Fix the login redirect',
      JSON.stringify(await texts()),
    );
    check('Work on TODO is enabled', !(await evaluate(`document.querySelector('.todo-panel .work').disabled`)));
    await shot('t3-done');
    const focusInPanel = () => evaluate(`document.activeElement?.closest('.todo-panel') != null`);
    const focusInPane = () => evaluate(`document.activeElement?.closest('.pane') != null`);
    const panelShown = () => evaluate(`document.querySelector('.todo-panel') !== null`);
    await evaluate(`document.querySelector('.todo-panel .draft').focus()`);
    await chord({ key: 'Escape', code: 'Escape' });
    await sleep(300);
    check('Esc in the TODO list gives the focus to the pane', !(await focusInPanel()) && (await focusInPane()));
    check('Esc keeps the TODO list open', await panelShown());
    await alt('t', 'KeyT');
    await waitFor(
      'Alt+t focuses the field of the TODO list',
      `document.activeElement === document.querySelector('.todo-panel .draft')`,
      5000,
    );
    await alt('t', 'KeyT');
    await waitFor('Alt+t again hides the TODO list', `document.querySelector('.todo-panel') === null`, 5000);
    check('the focus is back in the pane', await focusInPane());
    await alt('t', 'KeyT');
    await waitFor('Alt+t shows the TODO list again', `document.querySelector('.todo-panel') !== null`, 5000);
    await shot('t4-shortcut');
    await alt('p', 'KeyP');
    await typeText('work on todo');
    const workRow = await waitFor(
      'the palette offers Work on TODO with its shortcut',
      `[...document.querySelectorAll('[role=option]')].find((r) => r.innerText.includes('Work on TODO'))?.innerText ?? null`,
      5000,
    );
    check('Work on TODO shows Alt+Shift+T', /Alt\+Shift\+T/i.test(workRow ?? ''), JSON.stringify(workRow));
    await shot('t5-palette');
    await chord({ key: 'Escape', code: 'Escape' });
  } else if (phase === 'codecopy') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const firstTabId = opened.activeTabId;
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await evaluate(`(() => {
      window.__notes = [];
      window.Notification = class {
        constructor(title, options) { this.entry = { title, body: options?.body ?? null, tag: options?.tag ?? null, closed: false }; window.__notes.push(this.entry); }
        close() { this.entry.closed = true; }
      };
      window.__copied = [];
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = (text) => { window.__copied.push(text); return write(text); };
      return true;
    })()`);
    await sendPrompt(
      'Reply with nothing but one markdown fenced sh code block whose only line is: echo mipa-copy && ls',
    );
    await waitFor('the agent is running', `document.querySelector('.status .stop') !== null`, 30000);
    await core.call('tab.create', { projectId });
    const note = await waitFor(
      'a notification for the hidden conversation',
      `window.__notes.find((n) => n.tag === ${JSON.stringify(conversationId)}) ?? null`,
      180000,
    );
    check('it is open while the conversation is hidden', note !== null && note.closed === false, JSON.stringify(note));
    check(
      'it says the agent finished, then the conversation title',
      typeof note?.title === 'string' && note.title.startsWith('Claude finished · '),
      JSON.stringify(note),
    );
    check('its body is what the agent answered', note?.body === 'echo mipa-copy && ls', JSON.stringify(note));
    await core.call('tab.activate', { tabId: firstTabId });
    await waitFor(
      'the notification closes once the conversation is shown',
      `window.__notes.find((n) => n.tag === ${JSON.stringify(conversationId)})?.closed === true`,
      5000,
    );
    const code = await waitFor(
      'the answer has a code block',
      `document.querySelector('.markdown .code-block pre code')?.textContent ?? null`,
      10000,
    );
    console.log('INFO code', JSON.stringify(code));
    await shot('c1-code-block');
    const button = await rectOf('.markdown .code-block .code-copy');
    check('the code block has a copy button', button !== null);
    await click(button.cx, button.cy);
    const copied = await waitFor('the code was copied', `window.__copied[0] ?? null`, 3000);
    check(
      'the whole block is copied, without the final line break',
      copied === String(code).replace(/\n$/, ''),
      JSON.stringify(copied),
    );
    check('the button shows it was copied', await evaluate(`document.querySelector('.code-copy.copied') !== null`));
    await shot('c2-copied');
  } else if (phase === 'todoimages') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const todoTab = await rectOf('[role=tab][aria-label="TODO"]');
    await click(todoTab.cx, todoTab.cy);
    await waitFor('TODO panel shown', `document.querySelector('.todo-panel') !== null`, 5000);
    const pasteImage = (selector, color, label) =>
      evaluate(`(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 100;
        const context = canvas.getContext('2d');
        context.fillStyle = ${JSON.stringify(color)};
        context.fillRect(0, 0, 160, 100);
        context.fillStyle = '#ffffff';
        context.font = 'bold 28px sans-serif';
        context.fillText(${JSON.stringify(label)}, 14, 60);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        const transfer = new DataTransfer();
        transfer.items.add(new File([blob], 'image.png', { type: 'image/png' }));
        const target = document.querySelector(${JSON.stringify(selector)});
        target.focus();
        const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      })()`);
    const owner = () => freshState().then((s) => s.projects.find((p) => p.id === projectId));
    const imagesRoot = () => {
      const found = fs.readdirSync(stateBase).map((profile) => path.join(stateBase, profile, 'todo-images'));
      return found.find((candidate) => fs.existsSync(candidate));
    };

    await evaluate(`document.querySelector('.todo-panel .draft').focus()`);
    await typeText('Align the header like the mockup');
    check('the paste of an image is taken over', await pasteImage('.todo-panel .draft', '#d9480f', 'mockup'));
    await waitFor(
      'the pasted image shows under the new item',
      `document.querySelectorAll('.todo-panel .draft-images img').length === 1`,
      5000,
    );
    check(
      'the text stays in the field',
      (await evaluate(`document.querySelector('.todo-panel .draft').value`)) === 'Align the header like the mockup',
    );
    await shot('i1-draft-image');
    await chord({ key: 'Enter', code: 'Enter' });
    await sleep(800);
    let item = (await owner()).todos[0];
    check('the item is added with its image', item?.images.length === 1, JSON.stringify(item));
    check(
      'the draft images are cleared',
      (await evaluate(`document.querySelectorAll('.todo-panel .draft-images').length`)) === 0,
    );
    const root = imagesRoot();
    const firstFile = root && path.join(root, projectId, item.id, `${item.images[0].id}.png`);
    check(
      'the image is stored in the state directory',
      firstFile !== undefined && fs.existsSync(firstFile),
      String(firstFile),
    );
    check(
      'the stored file has the recorded size',
      firstFile !== undefined && fs.statSync(firstFile).size === item.images[0].bytes,
    );
    check('the stored file is private', firstFile !== undefined && (fs.statSync(firstFile).mode & 0o777) === 0o600);
    await waitFor(
      'the thumbnail shows on the item',
      `document.querySelector('.todo-panel .item .images img')?.src.startsWith('data:image/png;base64,')`,
      5000,
    );
    await shot('i2-item-image');

    await clickText('.todo-panel .item .text', 'Align the header');
    await sleep(200);
    check('a paste while editing is taken over', await pasteImage('.todo-panel .edit', '#1971c2', 'second'));
    await sleep(800);
    item = (await owner()).todos[0];
    check('the edited item gets the second image', item?.images.length === 2, JSON.stringify(item?.images));
    await chord({ key: 'Escape', code: 'Escape' });
    await waitFor(
      'both thumbnails show',
      `document.querySelectorAll('.todo-panel .item .images img').length === 2`,
      5000,
    );
    await shot('i3-two-images');

    const thumb = await rectOf('.todo-panel .item .images .todo-thumb');
    await mouse('mouseMoved', thumb.cx, thumb.cy);
    await sleep(200);
    await click(thumb.cx, thumb.cy);
    await waitFor(
      'the image opens in the viewer',
      `[...document.querySelectorAll('img')].some((i) => i.alt === 'Image 1' && !i.closest('.todo-panel'))`,
      5000,
    );
    await shot('i4-viewer');
    await chord({ key: 'Escape', code: 'Escape' });
    await sleep(300);

    const secondFile = path.join(root, projectId, item.id, `${item.images[1].id}.png`);
    const remove = await rectOf('.todo-panel .item .images .todo-thumb:nth-child(2) .remove');
    await mouse('mouseMoved', remove.cx, remove.cy);
    await sleep(200);
    await shot('i5-remove-hover');
    await click(remove.cx, remove.cy);
    await sleep(800);
    item = (await owner()).todos[0];
    check('the image is removed from the item', item?.images.length === 1, JSON.stringify(item?.images));
    check('its file is deleted', !fs.existsSync(secondFile));
    check('the other file is kept', fs.existsSync(firstFile));

    await core.call('todo.remove', { projectId, todoId: item.id });
    await sleep(800);
    check('removing the item deletes its images', !fs.existsSync(path.join(root, projectId, item.id)));
    await shot('i6-removed');
  } else if (phase === 'scroll') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    await core.call('pane.openConversation', { paneId, conversationId: null });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 1.5, mobile: false });
    await sleep(300);
    check('the chat runs at a fractional scale', (await evaluate('window.devicePixelRatio')) === 1.5);
    const gap = () =>
      evaluate(
        `new Promise((done) => { const s = document.querySelector('.conversation .scroller'); if (s === null) { done(99999); return; } const probe = new ResizeObserver(() => { probe.disconnect(); done(Math.round(s.scrollHeight - s.scrollTop - s.clientHeight)); }); probe.observe(s); })`,
      );
    const sendTallPrompt = async (text) => {
      await evaluate(`document.querySelector('.composer .input')?.focus()`);
      for (let line = 1; line <= 5; line += 1) {
        await typeText(`Context line ${line}, ignore it.`);
        await chord({ key: 'Enter', code: 'Enter', shift: true });
      }
      await typeText(text);
      await chord({ key: 'Enter', code: 'Enter' });
    };
    const wheelUp = async () => {
      const box = await rectOf('.conversation .scroller');
      await mouse('mouseMoved', box.cx, box.cy);
      await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.cx, y: box.cy, deltaX: 0, deltaY: -5000 });
      await sleep(500);
    };
    await sendPrompt('Reply with the integers from 1 to 120, one per line, and nothing else.');
    await waitIdle('the first answer is done');
    await sleep(500);
    check('the chat ends at the bottom after the first answer', (await gap()) <= 2, String(await gap()));
    await wheelUp();
    const away = await gap();
    check('the wheel scrolled the chat up', away > 500, String(away));
    await shot('s1-scrolled-up');
    await sendPrompt('Reply with the integers from 1 to 80, one per line, and nothing else.');
    const gaps = [];
    const deadline = Date.now() + 180000;
    await sleep(300);
    while (Date.now() < deadline) {
      gaps.push(await gap());
      if (gaps.length > 6 && !(await busy())) break;
      await sleep(150);
    }
    await sleep(500);
    gaps.push(await gap());
    console.log('INFO gaps', JSON.stringify(gaps));
    check(
      'sending jumps to the bottom and stays there while the answer arrives',
      gaps.every((g) => g <= 2),
      JSON.stringify(gaps),
    );
    await shot('s2-after-send');
    await sendPrompt('Reply with the integers from 1 to 400, one per line, and nothing else.');
    await waitFor(
      'the answer streams',
      `/\\n60\\n/.test(document.querySelector('.conversation .scroller')?.innerText ?? '')`,
      120000,
    );
    await sendTallPrompt('Then reply with the single word over.');
    const working = [];
    const workingDeadline = Date.now() + 240000;
    await sleep(100);
    while (Date.now() < workingDeadline) {
      working.push(await gap());
      if (working.length > 6 && !(await busy())) break;
      await sleep(150);
    }
    await sleep(500);
    working.push(await gap());
    console.log('INFO working gaps', JSON.stringify(working));
    check(
      'sending while the agent works keeps the chat at the bottom',
      working.every((g) => g <= 2),
      JSON.stringify(working),
    );
    await shot('s2b-sent-while-working');
    await waitIdle('the answer sent while working is done');
    await sleep(500);
    check('the chat stays at the bottom when the answer ends', (await gap()) <= 2, String(await gap()));
    const tall = [];
    for (let round = 1; round <= 3; round += 1) {
      await sendTallPrompt(`Reply with the single word fine${round}.`);
      const idleDeadline = Date.now() + 120000;
      for (let sample = 0; Date.now() < idleDeadline; sample += 1) {
        tall.push(await gap());
        if (sample > 6 && !(await busy())) break;
        await sleep(50);
      }
      await sleep(500);
      tall.push(await gap());
    }
    console.log('INFO tall send gaps', JSON.stringify(tall));
    check(
      'sending a tall message keeps the chat at the bottom',
      tall.every((g) => g <= 2),
      JSON.stringify(tall),
    );
    await shot('s2c-sent-tall-message');
    await wheelUp();
    const before = await gap();
    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await typeText('draft');
    await sleep(300);
    check('scrolled up, the chat is left where it is', (await gap()) >= before - 2, `${before} -> ${await gap()}`);
    await evaluate(
      `(() => { const s = document.querySelector('.conversation .scroller'); s.scrollTop = s.scrollHeight; return true; })()`,
    );
    await sleep(300);
    for (let line = 0; line < 6; line += 1) {
      await chord({ key: 'Enter', code: 'Enter', shift: true });
      await typeText(`line ${line}`);
    }
    await sleep(400);
    check('the bottom stays in view while the message box grows', (await gap()) <= 2, String(await gap()));
    await shot('s3-tall-draft');
  } else if (phase === 'question') {
    const QUESTION =
      'Clean up the worktrees started by a coordinator once they are finished: the existing Delete merged rule already removes merged worktrees, should a dedicated coordinator action or the coordinator itself handle them instead, given that it changes the saved format and the protocol?';
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    await core.call('pane.openConversation', { paneId, conversationId: null });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    const { groupId } = await core.call('group.create', { name: 'pro' });
    await core.call('project.move', { projectId, groupId });
    await sleep(500);
    const proExpanded = () =>
      evaluate(
        `[...document.querySelectorAll('.section-title')].find((x) => x.innerText.trim() === 'pro')?.querySelector('[aria-expanded]')?.getAttribute('aria-expanded') ?? null`,
      );
    await clickText('.section-title button', 'pro');
    await sleep(300);
    check('the group is collapsed before the agent asks', (await proExpanded()) === 'false');
    await sendPrompt(
      `Call the AskUserQuestion tool once, with two questions: first exactly this question text: "${QUESTION}", header "Cleanup", and the options "Delete merged" and "Coordinator"; then the question "Which color?", header "Color", and the options "Red" and "Blue". Do nothing else.`,
    );
    const title = await waitFor(
      'the question dock is shown',
      `document.querySelector('.dock .title')?.innerText ?? null`,
      180000,
    );
    check('the dock shows the whole question', title === QUESTION, JSON.stringify(title));
    await sleep(300);
    check('a group expands when one of its agents starts waiting', (await proExpanded()) === 'true');
    await shot('q0-group-expanded');
    const fits = await evaluate(
      `(() => { const t = document.querySelector('.dock .title'); return { scroll: t.scrollWidth, client: t.clientWidth, height: t.clientHeight }; })()`,
    );
    check(
      'the question wraps instead of being cut',
      fits.scroll <= fits.client && fits.height > 30,
      JSON.stringify(fits),
    );
    await shot('q1-long-question');
    await clickText('.dock .icon-button', '');
    await sleep(300);
    check(
      'a collapsed dock keeps the question on one line',
      await evaluate(`getComputedStyle(document.querySelector('.dock .title')).whiteSpace === 'nowrap'`),
    );
    await shot('q2-collapsed');
    await clickText('.dock .icon-button', '');
    await waitFor('the dock unfolds', `document.querySelector('.dock .option') !== null`, 5000);
    await clickText('.dock .option', '2');
    await waitFor(
      'the second question is shown',
      `document.querySelector('.dock .title')?.innerText === 'Which color?'`,
      5000,
    );
    await evaluate(`document.querySelector('.dock .other input').focus()`);
    await typeText('Green, half typed');
    await clickText('.dock .icon-button', '');
    await sleep(300);
    await shot('q3-before-tab-switch');
    const tabId = activeTabOf((await freshState()).projects.find((p) => p.id === projectId)).id;
    await core.call('tab.create', { projectId });
    await waitFor('the other tab is shown', `document.querySelector('.dock') === null`, 5000);
    await core.call('tab.activate', { tabId });
    await waitFor('the question tab is back', `document.querySelector('.dock .title') !== null`, 5000);
    check(
      'the question shown is kept across a tab switch',
      (await evaluate(`document.querySelector('.dock .title').innerText`)) === 'Which color?',
    );
    check('the fold is kept', (await evaluate(`document.querySelector('.dock .body') === null`)) === true);
    await clickText('.dock .icon-button', '');
    await waitFor('the dock unfolds again', `document.querySelector('.dock .other input') !== null`, 5000);
    const typed = await evaluate(`document.querySelector('.dock .other input').value`);
    check('the typed answer is kept across a tab switch', typed === 'Green, half typed', JSON.stringify(typed));
    await shot('q4-after-tab-switch');
    await clickText('.dock .button', 'Previous');
    await sleep(300);
    const picked = await evaluate(
      `[...document.querySelectorAll('.dock .option.selected')].map((o) => o.querySelector('.label').innerText)`,
    );
    check(
      'the option picked is kept across a tab switch',
      JSON.stringify(picked) === JSON.stringify(['Coordinator']),
      JSON.stringify(picked),
    );
    await shot('q5-first-answer-kept');
  } else if (phase === 'agentsfinish') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const openSettings = async () => {
      await alt('p', 'KeyP');
      await typeText('Project settings');
      await waitFor(
        'palette offers the project settings',
        `[...document.querySelectorAll('[role=option]')].some((r) => r.innerText.includes('Project settings'))`,
        5000,
      );
      await chord({ key: 'Enter', code: 'Enter' });
      await waitFor('project settings shown', `document.querySelector('#project-settings-title') !== null`, 5000);
    };
    const field = `[...document.querySelectorAll('.dialog .form-field')].find((f) => f.querySelector('.field-label')?.innerText === 'When every agent has finished')?.querySelector('textarea')`;
    await openSettings();
    check('the dialog has the field', await evaluate(`${field} != null`));
    check('the field starts empty', (await evaluate(`${field}.value`)) === '');
    await evaluate(`${field}.focus()`);
    await typeText('Run task release');
    await shot('a1-when-agents-finish');
    await clickText('.dialog .primary', 'Save');
    await waitFor('dialog closed', `document.querySelector('#project-settings-title') === null`, 5000);
    const saved = (await freshState()).projects.find((p) => p.id === projectId).todoSettings;
    check('the setting is saved', saved.whenAgentsFinish === 'Run task release', JSON.stringify(saved));
    await openSettings();
    check('the dialog shows the saved setting', (await evaluate(`${field}.value`)) === 'Run task release');
    await evaluate(`${field}.scrollIntoView({ block: 'center' })`);
    await shot('a2-reopened');
    await clickText('.dialog .outline', 'Cancel');
  } else if (phase === 'clear') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    const sessionOf = async () =>
      (await freshState()).conversations.find((c) => c.id === conversationId).providerSessionId;
    const menuShown = () => evaluate(`document.querySelector('.slash-menu') !== null`);
    const chatText = () => evaluate(`document.querySelector('.conversation .scroller')?.innerText ?? ''`);
    await sendPrompt('Reply with the single word: banana');
    await waitIdle('the first answer is done');
    check('the first answer is shown', (await chatText()).toLowerCase().includes('banana'), await chatText());
    const before = await sessionOf();
    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await typeText('/cle');
    await sleep(300);
    check('typing a slash command opens the menu', await menuShown());
    await shot('c1-menu');
    await chord({ key: 'Escape', code: 'Escape' });
    await sleep(300);
    check('Esc closes the menu', !(await menuShown()));
    check(
      'Esc does not interrupt or clear the draft',
      (await evaluate(`document.querySelector('.composer .input').innerText.trim()`)) === '/cle',
    );
    await typeText('a');
    await sleep(300);
    check('editing the command opens the menu again', await menuShown());
    const scroller = await rectOf('.conversation .scroller');
    await click(scroller.cx, scroller.cy);
    await sleep(300);
    check('a click outside closes the menu', !(await menuShown()));
    await shot('c2-menu-dismissed');
    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await typeText('r');
    await sleep(300);
    check(
      'the menu shows /clear first',
      await evaluate(`document.querySelector('.slash-menu .item.active .name')?.innerText === '/clear'`),
    );
    await chord({ key: 'Enter', code: 'Enter' });
    await waitIdle('the clear is done');
    await sleep(800);
    check('the menu closes once the command is sent', !(await menuShown()));
    check(
      'the message box is empty',
      (await evaluate(`document.querySelector('.composer .input').innerText.trim()`)) === '',
    );
    check(
      'the chat is empty: no earlier message, no /clear bubble, no turn row',
      (await evaluate(`document.querySelectorAll('.conversation .bubble, .conversation .turn-status').length`)) === 0 &&
        !(await chatText()).toLowerCase().includes('banana'),
      await chatText(),
    );
    const after = await sessionOf();
    check(
      'the conversation moved to a new Claude session',
      after !== null && after !== before,
      `${before} -> ${after}`,
    );
    await shot('c3-cleared');
    await sendPrompt(
      'What single word did you reply with earlier in this conversation? If there was no earlier reply, reply with the single word: none',
    );
    await waitIdle('the answer after the clear is done');
    const answer = (await chatText()).toLowerCase();
    check('the agent no longer knows the earlier messages', !answer.includes('banana'), answer);
    check(
      'the new turn shows its row',
      (await evaluate(`document.querySelectorAll('.conversation .turn-status').length`)) === 1,
    );
    await shot('c4-after-clear');
    check(
      'the conversation keeps the session it left',
      JSON.stringify((await freshState()).conversations.find((c) => c.id === conversationId).clearedSessionIds) ===
        JSON.stringify([before]),
    );
    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    const [left] = (await core.call('conversation.listExternal', {})).sessions;
    await typeText('/resume');
    await chord({ key: 'Enter', code: 'Enter' });
    const rows = await waitFor(
      'resume list shown',
      `(() => { const rows = [...document.querySelectorAll('[role=option]')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()); return rows.length > 0 ? rows : null; })()`,
      8000,
    );
    console.log('INFO rows', JSON.stringify(rows));
    check(
      '/resume lists the session from before the clear',
      left?.sessionId === before && rows?.length === 1 && rows[0].startsWith(left.title) && /\d\d:\d\d/.test(rows[0]),
      JSON.stringify(rows),
    );
    await shot('c5-resume-cleared');
    await chord({ key: 'Enter', code: 'Enter' });
    await sleep(1500);
    const shownId = panesOf(activeTabOf((await freshState()).projects.find((p) => p.id === projectId)).root)[0].content
      .conversationId;
    const reopened = (await freshState()).conversations.find((c) => c.id === shownId);
    check(
      'the session from before the clear opens in place',
      shownId !== conversationId && reopened?.providerSessionId === before,
      JSON.stringify(reopened),
    );
    await waitFor(
      'its earlier messages are shown',
      `(document.querySelector('.conversation .scroller')?.innerText ?? '').toLowerCase().includes('banana')`,
      15000,
    );
    await shot('c6-cleared-session-reopened');
  } else if (phase === 'onefolder') {
    const run = (command, cwd = projectDir) => execSync(command, { cwd, stdio: 'pipe' }).toString();
    const workspacesDir = path.join(otherDir, 'workspaces');
    fs.rmSync(workspacesDir, { recursive: true, force: true });
    run('git init -q -b main');
    run('git config user.name Ada && git config user.email ada@example.com');
    fs.writeFileSync(path.join(projectDir, 'a.txt'), 'a\n');
    run('git add -A && git commit -q -m "Initial commit"');
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    const settings = (await freshState()).settings;
    await core.call('settings.update', {
      settings: { ...settings, workspaces: { ...settings.workspaces, directory: workspacesDir } },
    });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const { conversationId: first } = await core.call('pane.openConversation', {
      paneId: panesOf(activeTabOf(opened).root)[0].id,
      conversationId: null,
    });
    await core.call('conversation.setModel', { conversationId: first, model: 'haiku' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await sendPrompt('Reply with the single word: banana');
    await waitIdle('the first agent answered and is idle');
    const conversationOf = async (id) => (await freshState()).conversations.find((c) => c.id === id);
    check('the first agent has its session', (await conversationOf(first)).providerSessionId !== null);

    const byHand = async (inProject) => {
      const before = new Set((await freshState()).conversations.map((c) => c.id));
      await core.call('tab.create', { projectId: inProject });
      await waitFor('a launcher is shown', `document.querySelector('.launcher .choice') !== null`, 10000);
      const choice = await evaluate(
        `(() => { const b = [...document.querySelectorAll('.launcher .choice')].find((x) => x.innerText.includes('Agent')); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
      );
      await click(choice.x, choice.y);
      await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
      const created = (await freshState()).conversations.find((c) => !before.has(c.id));
      await core.call('conversation.setModel', { conversationId: created.id, model: 'haiku' });
      return created.id;
    };
    const second = await byHand(projectId);
    check('the second conversation opens in the main checkout', (await conversationOf(second)).projectId === projectId);
    await shot('f1-second-opened-in-main');
    await sendPrompt('Reply with the single word: cherry');
    const deadline = Date.now() + 60000;
    let secondState = await conversationOf(second);
    while (secondState.projectId === projectId && Date.now() < deadline) {
      await sleep(500);
      secondState = await conversationOf(second);
    }
    const worktreeOf = async (id) => (await freshState()).projects.find((p) => p.id === id);
    const secondWorktree = await worktreeOf(secondState.projectId);
    check(
      'the second conversation moved at its first message to a new worktree of the project',
      secondWorktree?.worktree?.parentId === projectId &&
        secondState.cwd === secondWorktree.rootPath &&
        secondWorktree.rootPath.startsWith(workspacesDir),
      JSON.stringify({ secondState, secondWorktree }),
    );
    check(
      'the worktree note is the first message',
      secondWorktree?.worktree?.note === 'Reply with the single word: cherry',
    );
    check(
      'the worktree branches from main',
      run(`git merge-base --is-ancestor main HEAD && git rev-parse HEAD`, secondWorktree.rootPath).trim() ===
        run('git rev-parse main').trim(),
    );
    await waitIdle('the second agent answered in its worktree');
    const chat = await evaluate(`document.querySelector('.conversation .scroller')?.innerText ?? ''`);
    check('the moved conversation shows its message and answer', chat.toLowerCase().includes('cherry'), chat);
    const state = await freshState();
    check('the first agent stays in the main checkout', (await conversationOf(first)).projectId === projectId);
    check(
      'the worktree shows the conversation in its first tab, active',
      activeTabOf(state.projects.find((p) => p.id === secondWorktree.id)).root.content?.conversationId === second &&
        state.activeProjectId === secondWorktree.id,
    );
    await shot('f2-second-moved-to-worktree');

    const rowOf = (name) =>
      evaluate(
        `(() => { const b = [...document.querySelectorAll('.sidebar .worktree')].find((x) => x.innerText.includes(${JSON.stringify(name)})); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
      );
    await core.call('project.activate', { projectId });
    await sleep(500);
    const row = await rowOf(secondWorktree.name);
    check('the worktree has its row in the sidebar', row !== null);
    await click(row.x, row.y);
    await sleep(500);
    const third = await byHand(secondWorktree.id);
    await sendPrompt('Reply with the single word: plum');
    const deadlineThird = Date.now() + 60000;
    let thirdState = await conversationOf(third);
    while (thirdState.projectId === secondWorktree.id && Date.now() < deadlineThird) {
      await sleep(500);
      thirdState = await conversationOf(third);
    }
    const thirdWorktree = await worktreeOf(thirdState.projectId);
    check(
      'a conversation opened by hand in the busy worktree gets a new worktree of the project',
      thirdWorktree?.worktree?.parentId === projectId && thirdWorktree.id !== secondWorktree.id,
      JSON.stringify(thirdState),
    );
    await waitIdle('the third agent answered in its worktree');
    check(
      'the busy worktree keeps only its own agent',
      (await freshState()).conversations
        .filter((c) => c.projectId === secondWorktree.id)
        .map((c) => c.id)
        .join() === second,
    );
    await shot('f3-third-moved-to-another-worktree');
    const sidebar = await rectOf('.sidebar');
    const { data } = await cdp('Page.captureScreenshot', {
      format: 'png',
      clip: { x: sidebar.x, y: sidebar.y, width: sidebar.w, height: Math.min(sidebar.h, 420), scale: 2 },
    });
    fs.writeFileSync(path.join(outDir, 'f4-sidebar-zoom.png'), Buffer.from(data, 'base64'));
  } else if (phase === 'agenttree') {
    const run = (command, cwd = projectDir) => execSync(command, { cwd, stdio: 'pipe' }).toString();
    const workspacesDir = path.join(otherDir, 'workspaces');
    fs.rmSync(workspacesDir, { recursive: true, force: true });
    run('git init -q -b main');
    run('git config user.name Ada && git config user.email ada@example.com');
    fs.writeFileSync(path.join(projectDir, 'a.txt'), 'a\n');
    run('git add -A && git commit -q -m "Initial commit"');
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    const settings = (await freshState()).settings;
    await core.call('settings.update', {
      settings: { ...settings, workspaces: { ...settings.workspaces, directory: workspacesDir } },
    });
    const worktree = async (name) =>
      (
        await core.call('worktree.create', {
          parentId: projectId,
          name,
          base: 'main',
          branch: { kind: 'new', name: null },
          note: '',
          runSetup: false,
        })
      ).projectId;
    const autoScroll = await worktree('auto-scroll-after-send');
    const manual = await worktree('manual-work');
    const open = async (inProject, name) => {
      const { paneId } = await core.call('tab.create', { projectId: inProject });
      const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
      await core.call('conversation.rename', { conversationId, name });
      return conversationId;
    };
    const coordinator = await open(projectId, 'Coordinator · project');
    const here = await open(projectId, 'Login redirect fix');
    const away = await open(autoScroll, 'Auto-scroll after send');
    await open(projectId, 'Plain conversation');
    await open(manual, 'Own work');
    await core.call('project.activate', { projectId });
    await sleep(2000);
    const stateFile = path.join(stateBase, 'mipa', 'workspace.json');
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    for (const conversation of saved.workspace.conversations) {
      if (conversation.id === here || conversation.id === away) conversation.coordinatorId = coordinator;
    }
    fs.writeFileSync(stateFile, JSON.stringify(saved));
    const pid = corePid();
    process.kill(pid, 'SIGKILL');
    const deadline = Date.now() + 30000;
    let restarted = false;
    while (!restarted && Date.now() < deadline) {
      await sleep(500);
      try {
        restarted = corePid() !== pid;
      } catch {}
    }
    check('the app restarted the core', restarted);
    await waitFor(
      'the coordinator row shows its agents',
      `document.querySelectorAll('.ongoing.agents .conversation').length === 2`,
      15000,
    );
    const rows = await evaluate(
      `[...document.querySelectorAll('.sidebar .ongoing > li > .conversation, .sidebar .worktree')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`,
    );
    const agents = await evaluate(
      `[...document.querySelectorAll('.ongoing.agents .conversation')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`,
    );
    console.log('INFO rows', JSON.stringify(rows), 'agents', JSON.stringify(agents));
    check(
      'the agents are under their coordinator, the one in a worktree with its badge',
      JSON.stringify(agents) ===
        JSON.stringify(['Login redirect fix', 'Auto-scroll after send auto-scroll-after-send']),
      JSON.stringify(agents),
    );
    check(
      'the worktree shown under its agent has no row of its own',
      !rows.some((row) => row.startsWith('auto-scroll-after-send')),
      JSON.stringify(rows),
    );
    check(
      'the other worktree keeps its own conversation',
      rows.some((row) => row.startsWith('manual-work')) && !rows.some((row) => row.includes('manual-work started by')),
      JSON.stringify(rows),
    );
    await shot('g1-sidebar-tree');
    const agentRow = await evaluate(
      `(() => { const b = [...document.querySelectorAll('.ongoing.agents .conversation')].find((x) => x.innerText.includes('auto-scroll-after-send')); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
    );
    await click(agentRow.x, agentRow.y, 'right');
    const items = await evaluate(`[...document.querySelectorAll('[role=menuitem]')].map((x) => x.innerText.trim())`);
    check(
      'right-clicking the agent opens its worktree menu',
      items.includes('Copy worktree name'),
      JSON.stringify(items),
    );
    await shot('g3-worktree-menu');
    await chord({ key: 'Escape', code: 'Escape' });
    const sidebar = await rectOf('.sidebar');
    const { data } = await cdp('Page.captureScreenshot', {
      format: 'png',
      clip: { x: sidebar.x, y: sidebar.y, width: sidebar.w, height: Math.min(sidebar.h, 420), scale: 2 },
    });
    fs.writeFileSync(path.join(outDir, 'g2-sidebar-zoom.png'), Buffer.from(data, 'base64'));
  } else if (phase === 'working') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'working' });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await core.call('conversation.setPermissionMode', { conversationId, mode: 'bypassPermissions' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await sendPrompt(
      'Run exactly this shell command with the Bash tool, in the foreground, and wait for it: `sleep 20`. Then reply with exactly DONE-WAITING and nothing else.',
    );
    const stats = () => evaluate(`document.querySelector('.running .working .stats')?.innerText ?? null`);
    const first = await waitFor(
      'the Working row shows the elapsed time and the tokens',
      `(() => { const t = document.querySelector('.running .working .stats')?.innerText ?? ''; return /tokens/.test(t) && /\\d+s/.test(t) ? t : null; })()`,
      60000,
    );
    console.log('INFO first stats', JSON.stringify(first));
    await shot('w1-working-stats');
    await sleep(3000);
    const later = await stats();
    console.log('INFO later stats', JSON.stringify(later));
    const seconds = (text) => Number(/(\d+)s/.exec(String(text))?.[1] ?? -1);
    check('the elapsed time moves on', seconds(later) > seconds(first), `${first} -> ${later}`);
    const title = await evaluate(`document.querySelector('.running .working .stats [title]')?.title ?? null`);
    console.log('INFO tokens title', JSON.stringify(title));
    check(
      'the tokens tooltip has the detail',
      /input .* read from cache .* written to cache .* output/.test(String(title)),
    );
    await shot('w2-working-later');
    await waitIdle('turn done', 120000);
    check('the Working row is gone', await evaluate(`document.querySelector('.running') === null`));
    const footer = await evaluate(`[...document.querySelectorAll('.turn .footer')].at(-1)?.innerText ?? null`);
    console.log('INFO footer', JSON.stringify(footer));
    check('the finished turn shows its tokens', /tokens/.test(String(footer)));
    await shot('w3-finished');
  } else if (phase === 'compact') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'compact' });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await sendPrompt('Reply with the single word: banana');
    await waitIdle('the first answer is done');
    await sendPrompt('/compact');
    const row = await waitFor(
      'the row says the conversation is being compacted, with the elapsed time',
      `(() => { const t = document.querySelector('.running .working')?.innerText ?? ''; return /Compacting conversation…\\s+\\d+s/.test(t) ? t : null; })()`,
      30000,
    );
    console.log('INFO compacting row', JSON.stringify(row));
    await shot('k1-compacting');
    await waitIdle('the compaction is done');
    check('the compacting row is gone', await evaluate(`document.querySelector('.running') === null`));
    check('the chat shows the compaction', await evaluate(`document.querySelector('.compaction') !== null`));
    await shot('k2-compacted');
  } else if (phase === 'queue') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'queue' });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await core.call('conversation.setPermissionMode', { conversationId, mode: 'bypassPermissions' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    const rows = () =>
      evaluate(`[...document.querySelectorAll('.queue .row .line, .queue .row .full')].map((x) => x.innerText)`);
    const header = () => evaluate(`document.querySelector('.queue .header')?.innerText ?? null`);
    const chatHas = (text) =>
      evaluate(
        `[...document.querySelectorAll('.items .message .bubble')].some((x) => x.innerText.includes(${JSON.stringify(text)}))`,
      );
    const hoverRow = async (index) => {
      const r = await rectOf(`.queue .rows > li:nth-child(${index})`);
      await mouse('mouseMoved', r.cx, r.cy);
      await sleep(250);
    };
    const clickIn = async (selector) => {
      const r = await rectOf(selector);
      if (r === null) throw new Error(`nothing to click: ${selector}`);
      await click(r.cx, r.cy);
    };
    const sleepPrompt = (seconds, word) =>
      `Run exactly this shell command with the Bash tool, in the foreground, and wait for it: \`python3 -c 'import time; time.sleep(${seconds})'\`. Then reply with exactly ${word} and nothing else.`;

    await sendPrompt(sleepPrompt(45, 'DONE-ONE'));
    await waitFor('the agent works', `document.querySelector('.running') !== null`, 60000);
    await sendPrompt('Reply with exactly QUEUED-A.');
    await sendPrompt('Reply with exactly QUEUED-B.');
    await sendPrompt('Reply with exactly QUEUED-C.');
    await waitFor('three cards are queued', `document.querySelectorAll('.queue .rows > li').length === 3`, 5000);
    check('the queue is titled Queued', /^Queued/.test(String(await header())), await header());
    check('a queued message is not in the chat yet', !(await chatHas('QUEUED-A')));
    check(
      'the cards offer Steer while the agent works',
      (await evaluate(`[...document.querySelectorAll('.queue .action')].map((x) => x.innerText.trim())`)).every(
        (label) => label === 'Steer',
      ),
    );
    check(
      'the first card is the one Ctrl+Shift+Enter steers',
      await evaluate(`document.querySelector('.queue .rows > li:nth-child(1) .action.head') !== null`),
    );
    await shot('q1-queued');

    await hoverRow(2);
    await shot('q2-row-hover');
    await clickIn('.queue .rows > li:nth-child(2) [aria-label="Edit message"]');
    await waitFor('the card opens for editing', `document.activeElement?.matches('.queue textarea') === true`, 5000);
    await chord({ key: 'a', code: 'KeyA', ctrl: true });
    await typeText('Reply with exactly EDITED-B.');
    await shot('q3-editing');
    await chord({ key: 'Enter', code: 'Enter' });
    await waitFor('the edit is saved', `document.querySelector('.queue textarea') === null`, 5000);
    check(
      'the card holds the edited text',
      JSON.stringify(await rows()) ===
        JSON.stringify([
          'Reply with exactly QUEUED-A.',
          'Reply with exactly EDITED-B.',
          'Reply with exactly QUEUED-C.',
        ]),
      JSON.stringify(await rows()),
    );
    await evaluate(`document.querySelector('.queue .rows > li:nth-child(3) .grip').focus()`);
    await chord({ key: 'ArrowUp', code: 'ArrowUp' });
    await sleep(300);
    check(
      'the Up key moves a card up',
      JSON.stringify(await rows()) ===
        JSON.stringify([
          'Reply with exactly QUEUED-A.',
          'Reply with exactly QUEUED-C.',
          'Reply with exactly EDITED-B.',
        ]),
      JSON.stringify(await rows()),
    );
    await hoverRow(2);
    await clickIn('.queue .rows > li:nth-child(2) [aria-label="Delete"]');
    await sleep(300);
    check(
      'Delete removes the card',
      JSON.stringify(await rows()) === JSON.stringify(['Reply with exactly QUEUED-A.', 'Reply with exactly EDITED-B.']),
      JSON.stringify(await rows()),
    );
    await shot('q4-reordered');

    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await typeText('Also put the word STEERED-NOW in your final reply.');
    check(
      'with a draft, the send button stays while the agent works',
      (await evaluate(`document.querySelector('.composer .round.send')?.title ?? null`)) === 'Ctrl+Enter to steer',
    );
    await chord({ key: 'Enter', code: 'Enter', ctrl: true });
    await waitFor(
      'the steered message shows in the chat at once',
      `[...document.querySelectorAll('.items .message .bubble')].some((x) => x.innerText.includes('STEERED-NOW'))`,
      3000,
    );
    check('the steered message is not queued', !JSON.stringify(await rows()).includes('STEERED-NOW'));
    await shot('q5-steered');
    await waitFor(
      'the first queued card goes once the turn ends',
      `[...document.querySelectorAll('.items .message .bubble')].some((x) => x.innerText.includes('QUEUED-A'))`,
      180000,
    );
    check(
      'the steered turn ended without an error',
      await evaluate(`document.querySelector('.items .notice.error') === null`),
      await evaluate(`document.querySelector('.items .notice.error')?.innerText ?? ''`),
    );
    await shot('q6-first-card-sent');
    await waitFor('the queue empties', `document.querySelector('.queue') === null`, 180000);
    await waitIdle('the queued turns are done', 180000);
    check('the edited card was sent', await chatHas('EDITED-B'));
    await shot('q7-drained');

    await sendPrompt(sleepPrompt(30, 'DONE-TWO'));
    await waitFor('the agent works again', `document.querySelector('.running') !== null`, 60000);
    await sendPrompt('Reply with exactly AFTER-STOP-1.');
    await sendPrompt('Reply with exactly AFTER-STOP-2.');
    await waitFor('two cards are queued', `document.querySelectorAll('.queue .rows > li').length === 2`, 5000);
    check(
      'Send all waits for the agent',
      await evaluate(
        `[...document.querySelectorAll('.queue .header button')].find((x) => x.innerText.includes('Send all'))?.disabled === true`,
      ),
    );
    await clickIn('.composer .round.stop');
    await waitFor(
      'the queue pauses after a Stop',
      `/Paused/.test(document.querySelector('.queue .header')?.innerText ?? '')`,
      60000,
    );
    await sleep(1500);
    check('the paused queue sends nothing', !(await chatHas('AFTER-STOP-1')));
    check(
      'the paused queue offers Clear all and Resume',
      /Clear all/.test(String(await header())) && /Resume/.test(String(await header())),
      await header(),
    );
    check(
      'the cards offer Send while the agent is idle',
      (await evaluate(`[...document.querySelectorAll('.queue .action')].map((x) => x.innerText.trim())`)).every(
        (label) => label === 'Send',
      ),
    );
    await shot('q8-paused');
    await clickText('.queue .header button', 'Send all');
    await waitFor(
      'Send all sends the cards as one message',
      `[...document.querySelectorAll('.items .message .bubble')].some((x) => x.innerText.includes('Queued #2'))`,
      15000,
    );
    check('the queue is gone', await evaluate(`document.querySelector('.queue') === null`));
    await waitIdle('the merged turn is done', 180000);
    await shot('q9-sent-all');
  } else if (phase === 'externaltools') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'external' });
    await core.call('project.activate', { projectId });
    const { paneId } = await core.call('tab.create', { projectId });
    const { terminalId } = await core.call('pane.openTerminal', { paneId });
    await sleep(1500);
    const lastCommand = async (command, timeout = 60000) => {
      await core.call('terminal.input', { terminalId, data: `${command}\r` });
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        await sleep(300);
        const [last] = (await core.call('terminal.commands', { terminalId, limit: 1 })).commands;
        if (last?.command === command && !last.running) return last;
      }
      return null;
    };
    const variable = await lastCommand('echo "id=$MIPA_TERMINAL_ID"');
    check('the shell knows its terminal', variable?.output === `id=${terminalId}`, JSON.stringify(variable));

    const relay = path.resolve(appDir, 'out/main/mcp.js');
    const { MIPA_CONVERSATION_ID: _conversation, MIPA_PROFILE: _profile, ...relayEnv } = baseEnv;
    const connectRelay = async (env) => {
      const client = new Client({ name: 'e2e', version: '1' });
      await client.connect(
        new StdioClientTransport({
          command: path.resolve(electron),
          args: [relay],
          env: { ...relayEnv, XDG_RUNTIME_DIR: runtimeBase, ELECTRON_RUN_AS_NODE: '1', ...env },
        }),
      );
      return client;
    };
    const client = await connectRelay({ MIPA_TERMINAL_ID: terminalId });
    const call = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      return { text: result.content[0].text, isError: result.isError === true };
    };
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    check('the relay serves the tools', names.includes('conversation_status') && !names.includes('start_agent'));
    const { you } = JSON.parse((await call('get_workspace')).text);
    check('the relay is placed in its terminal', you?.paneId === paneId && you?.projectId === projectId);
    const opened = await call('open_terminal', { placement: 'right' });
    check('a terminal opens beside it', !opened.isError, opened.text);
    await waitFor('the window shows both terminals', `document.querySelectorAll('.xterm-screen').length === 2`, 15000);
    await shot('x1-terminal-opened-by-the-relay');
    const statuses = await call('conversation_status');
    check('the status of the agents is readable', Array.isArray(JSON.parse(statuses.text).conversations));
    const refused = await call('project_remove', { projectId });
    check('deleting a project is refused', refused.isError && refused.text.includes('delete work'), refused.text);
    const typed = await call('terminal_input', { terminalId, data: 'y' });
    check('typing into its own terminal is refused', typed.isError, typed.text);
    await client.close();
    const inner = await connectRelay({ MIPA_CONVERSATION_ID: 'some-conversation' });
    check('an agent of mipa gets no second set of tools', (await inner.listTools()).tools.length === 0);
    await inner.close();

    const claudeDir = path.join(runtimeBase, 'claude-config');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, '.claude.json'),
      JSON.stringify({
        hasCompletedOnboarding: true,
        projects: { [fs.realpathSync(projectDir)]: { hasTrustDialogAccepted: true } },
      }),
    );
    const quote = (value) => `'${value}'`;
    const added = await lastCommand(
      `CLAUDE_CONFIG_DIR=${quote(claudeDir)} claude mcp add --scope user mipa-external --env ELECTRON_RUN_AS_NODE=1 -- ${quote(path.resolve(electron))} ${quote(relay)}`,
    );
    check('claude accepts the command that adds the server', added?.exitCode === 0, JSON.stringify(added));
    const listed = await lastCommand(`CLAUDE_CONFIG_DIR=${quote(claudeDir)} claude mcp list`);
    check(
      'claude connects to it',
      /mipa-external:[\s\S]*✔ Connected/.test(listed?.output ?? ''),
      JSON.stringify(listed),
    );
    await shot('x2-claude-mcp-list');
  } else if (phase === 'terminals') {
    const SEPARATOR = '──────── mipa restarted ────────';
    const historyDir = path.join(stateBase, 'mipa', 'terminals');
    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'terminals' });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const paneId = panesOf(activeTabOf((await freshState()).projects.find((p) => p.id === projectId)).root)[0].id;
    const { terminalId } = await core.call('pane.openTerminal', { paneId });
    core.close();
    const send = async (data) => {
      const session = await coreSession();
      await session.call('terminal.input', { terminalId, data });
      session.close();
    };
    const screen = async () => {
      const session = await coreSession();
      const { snapshot } = await session.call('terminal.attach', { terminalId });
      session.close();
      return snapshot;
    };
    const shown = (text) =>
      `[...document.querySelectorAll('.xterm-rows')].some((r) => r.innerText.includes(${JSON.stringify(text)}))`;
    const restartCore = async (signal) => {
      const pid = corePid();
      process.kill(pid, signal);
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        await sleep(300);
        let next = null;
        try {
          next = corePid();
        } catch {}
        if (next !== null && next !== pid) {
          await sleep(1000);
          return true;
        }
      }
      return false;
    };

    await send('for i in $(seq 1 200); do echo scroll-line-$i; done; echo before-restart-$((6*7))\r');
    await waitFor('the first shell ran', shown('before-restart-42'), 15000);
    await shot('t1-before-restart');

    const commandsSession = await coreSession();
    const reported = await commandsSession.call('terminal.commands', { terminalId, limit: 1 });
    commandsSession.close();
    check(
      'the core reports the last command with its output and exit code',
      reported.reported &&
        reported.commands[0]?.command?.startsWith('for i in $(seq 1 200)') &&
        reported.commands[0]?.output.endsWith('scroll-line-200\nbefore-restart-42') &&
        reported.commands[0]?.exitCode === 0,
      JSON.stringify({ ...reported, commands: reported.commands.map((c) => ({ ...c, output: c.output.slice(-80) })) }),
    );
    const terminalBox = await evaluate(
      `(() => { const r = document.querySelector('.xterm-screen').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    await click(terminalBox.x, terminalBox.y);
    await chord({ key: 'O', code: 'KeyO', ctrl: true, shift: true });
    await waitFor(
      'a toast tells the output was copied',
      `[...document.querySelectorAll('.toast .title')].some((t) => t.innerText.startsWith('Copied the output of for i in'))`,
      5000,
    );
    const copied = await evaluate('navigator.clipboard.readText()');
    check(
      'the clipboard holds the command line and its output',
      copied.startsWith('$ for i in $(seq 1 200)') && copied.endsWith('scroll-line-200\nbefore-restart-42'),
      JSON.stringify(copied.slice(0, 80) + ' … ' + copied.slice(-40)),
    );
    await shot('t1b-copied-last-output');
    await click(terminalBox.x, terminalBox.y, 'right');
    await sleep(400);
    const menuItems = await evaluate(
      `[...document.querySelectorAll('[role=menu] .item')].map((i) => i.innerText.replace(/\\s+/g, ' ').trim())`,
    );
    check(
      'the pane menu offers to copy the last output',
      menuItems.some((item) => item.startsWith('Copy the output of the last command')),
      JSON.stringify(menuItems),
    );
    await shot('t1c-pane-menu');
    await chord({ key: 'Escape', code: 'Escape' });

    check('the core restarted after a clean stop', await restartCore('SIGTERM'));
    await waitFor('the old content is shown after the restart', shown('before-restart-42'), 20000);
    await waitFor('the restart separator is shown', shown(SEPARATOR), 5000);
    check(
      'the saved files were consumed at startup',
      !fs.existsSync(historyDir) || fs.readdirSync(historyDir).length === 0,
      fs.existsSync(historyDir) ? JSON.stringify(fs.readdirSync(historyDir)) : '',
    );
    await send('echo after-restart-$((5+5))\r');
    await waitFor('the new shell runs below the separator', shown('after-restart-10'), 15000);
    const restored = await screen();
    check('the scrollback was restored', restored.includes('scroll-line-1\r\n'));
    check(
      'old content, separator and new shell come in that order',
      restored.indexOf('before-restart-42') < restored.indexOf(SEPARATOR) &&
        restored.indexOf(SEPARATOR) < restored.lastIndexOf('after-restart-10'),
    );
    await shot('t2-after-restart');

    check('the core restarted after a crash', await restartCore('SIGKILL'));
    await sleep(2000);
    const afterCrash = await screen();
    check(
      'nothing is restored after a crash',
      !afterCrash.includes('after-restart-10') && !afterCrash.includes(SEPARATOR),
      JSON.stringify(afterCrash.slice(0, 300)),
    );
    await shot('t3-after-crash');
  } else if (phase === 'termfont') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir, name: 'termfont' });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const paneId = panesOf(activeTabOf((await freshState()).projects.find((p) => p.id === projectId)).root)[0].id;
    const { terminalId } = await core.call('pane.openTerminal', { paneId });
    check('the terminal font is the default one', (await freshState()).settings.terminalFont === null);
    await core.call('terminal.input', {
      terminalId,
      data: "clear; printf 'icons: \\uf07b \\ue5ff \\uf015 \\ue0b0 \\U000f0219 done\\n'\r",
    });
    await waitFor(
      'the icons are printed',
      `[...document.querySelectorAll('.xterm-rows')].some((r) => r.innerText.includes('done'))`,
      15000,
    );
    await evaluate(`document.fonts.load('13px "Symbols Nerd Font Mono"', '')`);
    await sleep(500);
    check(
      'the bundled symbols font is loaded',
      await evaluate(`document.fonts.check('13px "Symbols Nerd Font Mono"', '')`),
    );
    const family = `getComputedStyle(document.querySelector('.xterm-rows')).fontFamily`;
    check(
      'the terminal falls back on the bundled symbols',
      (await evaluate(family)).includes('Symbols Nerd Font Mono'),
      await evaluate(family),
    );
    await shot('tf1-default-font-icons');
    await clickText('.shortcuts .row', 'Settings');
    const input = `document.querySelector('[aria-labelledby=terminal-font]')`;
    await waitFor('the terminal font setting is shown', `${input} !== null`, 5000);
    await evaluate(`${input}.scrollIntoView({ block: 'center' })`);
    await shot('tf2-font-setting');
    await evaluate(
      `(() => { const i = ${input}; i.value = 'Liberation Mono'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); })()`,
    );
    await sleep(800);
    check('the terminal font is saved', (await freshState()).settings.terminalFont === 'Liberation Mono');
    await chord({ key: 'Escape', code: 'Escape' });
    await waitFor('the terminal uses the chosen font first', `${family}.startsWith('"Liberation Mono"')`, 5000);
    check('the symbols still follow the chosen font', (await evaluate(family)).includes('Symbols Nerd Font Mono'));
    await shot('tf3-chosen-font-icons');
  } else if (phase === 'submodules') {
    const run = (command, cwd = projectDir) => execSync(command, { cwd, stdio: 'pipe' }).toString();
    const identity = 'git config user.name Ada && git config user.email ada@example.com';
    const local = '-c protocol.file.allow=always';
    const innerDir = path.join(otherDir, 'inner');
    const libDir = path.join(otherDir, 'lib');
    for (const dir of [innerDir, libDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
    }
    run(`git init -q -b main && ${identity}`, innerDir);
    fs.writeFileSync(path.join(innerDir, 'inner.txt'), 'inner\n');
    run('git add -A && git commit -q -m "Inner"', innerDir);
    run(`git init -q -b main && ${identity}`, libDir);
    fs.writeFileSync(path.join(libDir, 'lib.txt'), 'one\ntwo\n');
    run(`git ${local} submodule add -q ${innerDir} inner && git add -A && git commit -q -m "Lib"`, libDir);
    run(`git init -q -b main && ${identity}`);
    fs.writeFileSync(path.join(projectDir, 'README.md'), '# App\n');
    run(`git ${local} submodule add -q ${libDir} lib && git ${local} submodule update -q --init --recursive`);
    run('git add -A && git commit -q -m "Add lib"');
    const checkout = path.join(projectDir, 'lib');
    run(identity, checkout);
    fs.writeFileSync(path.join(checkout, 'lib.txt'), 'one\nTWO\n');
    run('git commit -q -am "Change lib"', checkout);
    fs.writeFileSync(path.join(checkout, 'lib.txt'), 'one\nTWO\nthree\n');
    fs.writeFileSync(path.join(checkout, 'notes.md'), 'notes\n');
    fs.writeFileSync(path.join(checkout, 'inner', 'inner.txt'), 'inner\nmore\n');

    const label = `(title) => [...(title?.children ?? [])].map((c) => c.textContent.trim()).filter((t) => t !== '').join(' ')`;
    const sectionNames = () =>
      evaluate(`[...document.querySelectorAll('.source-control .sections .section .section-title')].map(${label})`);
    const sectionOf = (wanted) =>
      `[...document.querySelectorAll('.source-control .sections .section')].find((x) => (${label})(x.querySelector('.section-title')).startsWith(${JSON.stringify(wanted)}))`;
    const clickRow = async (section, name) => {
      const r = await evaluate(
        `(() => { const s = ${sectionOf(section)}; const row = [...(s?.querySelectorAll('.row') ?? [])].find((x) => x.querySelector('.file-name')?.innerText.trim() === ${JSON.stringify(name)}); const b = row?.getBoundingClientRect(); return b ? { x: b.x + 60, y: b.y + b.height / 2 } : null; })()`,
      );
      if (r === null) throw new Error(`no row ${name} in ${section}`);
      await click(r.x, r.y);
    };
    const activeTarget = async () => {
      const current = await project();
      return panesOf(activeTabOf(current).root)[0]?.content.target ?? null;
    };

    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    await alt('g', 'KeyG');
    await waitFor('the submodule sections are listed', `${sectionOf('Submodule lib/inner ')} !== undefined`, 15000);
    await chord({ key: 'Escape', code: 'Escape' });
    check(
      'a section per changed submodule, nested ones included',
      JSON.stringify(await sectionNames()) === '["Changes 1","Submodule lib 3","Submodule lib/inner 1"]',
      JSON.stringify(await sectionNames()),
    );
    const submoduleRows = await evaluate(`${sectionOf('Submodule lib ')}.textContent.replace(/\\s+/g, ' ').trim()`);
    check(
      'the submodule files are named from the submodule',
      /inner.*M.*lib\.txt.*M.*notes\.md.*U/.test(submoduleRows),
      submoduleRows,
    );
    check(
      'a submodule section offers no stage or discard',
      await evaluate(
        `${sectionOf('Submodule lib ')}.querySelectorAll('[title="Stage"], [title="Discard changes"]').length === 0`,
      ),
    );
    await shot('sm1-source-control');

    await clickRow('Submodule lib ', 'lib.txt');
    await waitFor(
      'the submodule file diff opens',
      `document.querySelector('.diff-view .file-header .path')?.innerText.includes('lib/lib.txt (diff)')`,
      10000,
    );
    await waitFor('its sides are shown', `document.querySelector('.diff-view .monaco-diff-editor') !== null`, 15000);
    const opened = await activeTarget();
    check(
      'the tab shows the submodule file',
      opened?.kind === 'submoduleFile' && opened.submodule === 'lib' && opened.path === 'lib/lib.txt',
      JSON.stringify(opened),
    );
    await sleep(800);
    await shot('sm2-submodule-file-diff');

    await clickRow('Changes ', 'lib');
    await waitFor(
      'the moved submodule shows its commits',
      `document.querySelector('.diff-view .submodule .title')?.innerText.startsWith('Submodule moved from')`,
      10000,
    );
    const commits = await evaluate(
      `[...document.querySelectorAll('.diff-view .submodule .commit')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())`,
    );
    check(
      'the commit between them is listed',
      commits.length === 1 && commits[0].endsWith('Change lib'),
      JSON.stringify(commits),
    );
    await sleep(800);
    await shot('sm3-pointer-diff');

    const viewAll = await evaluate(
      `(() => { const s = ${sectionOf('Submodule lib ')}; const b = s?.querySelector('.view-all')?.getBoundingClientRect(); return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null; })()`,
    );
    if (viewAll === null) throw new Error('no View all in the submodule section');
    await click(viewAll.x, viewAll.y);
    await waitFor(
      'View all lists the submodule files',
      `document.querySelectorAll('.diff-view .block').length === 3`,
      10000,
    );
    const blocks = await evaluate(
      `[...document.querySelectorAll('.diff-view .block-path')].map((e) => e.innerText.trim())`,
    );
    check(
      'the files keep their project paths',
      JSON.stringify(blocks) === '["lib/inner","lib/lib.txt","lib/notes.md"]',
      JSON.stringify(blocks),
    );
    await sleep(1200);
    await shot('sm4-submodule-view-all');

    await evaluate(`document.querySelector('.source-control [aria-label="View as tree"]')?.click()`);
    await sleep(600);
    await shot('sm5-tree');
  } else if (phase === 'links') {
    const URL_TEXT = 'http://127.0.0.1:8000/docs';
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { terminalId } = await core.call('pane.openTerminal', { paneId });
    await sleep(1500);
    await core.call('terminal.input', {
      terminalId,
      data: "clear; printf 'see http://127.0.0.1:%s/docs here\\n' 8000\r",
    });
    await waitFor(
      'the URL is printed',
      `[...document.querySelectorAll('.xterm-rows > div')].some((r) => r.textContent.includes(${JSON.stringify(`see ${URL_TEXT}`)}))`,
      10000,
    );
    const urlRect = await evaluate(`(() => {
      const row = [...document.querySelectorAll('.xterm-rows > div')].find((r) => r.textContent.includes(${JSON.stringify(`see ${URL_TEXT}`)}));
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let offset = 0;
      const start = row.textContent.indexOf(${JSON.stringify(URL_TEXT)});
      const points = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const at of [start, start + ${URL_TEXT.length - 1}]) {
          if (at >= offset && at < offset + node.data.length) {
            const range = document.createRange();
            range.setStart(node, at - offset);
            range.setEnd(node, at - offset + 1);
            const r = range.getBoundingClientRect();
            points.push({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
          }
        }
        offset += node.data.length;
      }
      return points.length === 2 ? { first: points[0], last: points[1] } : null;
    })()`);
    if (urlRect === null) throw new Error('URL not located on screen');
    const middle = { x: (urlRect.first.x + urlRect.last.x) / 2, y: urlRect.first.y };
    await mouse('mouseMoved', middle.x - 5, middle.y);
    await mouse('mouseMoved', middle.x, middle.y);
    await waitFor(
      'hovering the URL underlines it',
      `[...document.querySelectorAll('.xterm-rows span')].some((span) => span.textContent.includes('127.0.0.1') && getComputedStyle(span).textDecorationLine.includes('underline'))`,
      5000,
    );
    check(
      'hovering shows the pointer cursor',
      await evaluate(`document.querySelector('.xterm-cursor-pointer') !== null`),
    );
    await shot('l1-hover');
    await click(middle.x, middle.y);
    await sleep(800);
    check('a plain click does not open the URL', openedUrls().length === 0, JSON.stringify(openedUrls()));
    await mouse('mouseMoved', urlRect.first.x, urlRect.first.y);
    await mouse('mousePressed', urlRect.first.x, urlRect.first.y, 'left', 1);
    await mouse('mouseMoved', middle.x, middle.y, 'left', 1);
    await mouse('mouseMoved', urlRect.last.x, urlRect.last.y, 'left', 1);
    await mouse('mouseReleased', urlRect.last.x, urlRect.last.y, 'left', 0);
    await sleep(500);
    check(
      'dragging over the URL selects text',
      await evaluate(`document.querySelectorAll('.xterm-selection div').length > 0`),
    );
    check('dragging over the URL does not open it', openedUrls().length === 0, JSON.stringify(openedUrls()));
    await shot('l2-selected');
    await mouse('mouseMoved', middle.x, middle.y);
    await sleep(300);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', {
        type,
        x: middle.x,
        y: middle.y,
        button: 'left',
        buttons: type === 'mousePressed' ? 1 : 0,
        clickCount: 1,
        modifiers: 2,
      });
    }
    const deadline = Date.now() + 5000;
    while (openedUrls().length === 0 && Date.now() < deadline) await sleep(200);
    check(
      'Ctrl+click opens the URL in the browser',
      JSON.stringify(openedUrls()) === JSON.stringify([URL_TEXT]),
      JSON.stringify(openedUrls()),
    );
    await evaluate(`window.mipa.openExternal('file:///etc/passwd')`);
    await evaluate(`window.mipa.openExternal('javascript:alert(1)')`);
    await sleep(800);
    check('the main process opens only http and https URLs', openedUrls().length === 1, JSON.stringify(openedUrls()));
  } else if (phase === 'background') {
    const TASK = [
      'Do exactly this, then end your turn at once without waiting for anything:',
      '1) call the Bash tool with run_in_background true and the command `node -e "setTimeout(() => {}, 20000)" && echo bg-done`;',
      '2) call the Agent tool with run_in_background true, subagent_type general-purpose, description "Wait helper" and the prompt',
      '"Run the Bash command `node -e \\"setTimeout(() => {}, 30000)\\" && echo agent-done` in the foreground and reply with its output.".',
      'Then reply with exactly STARTED. When a background task notifies you, reply with one short line.',
    ].join(' ');
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await core.call('conversation.setPermissionMode', { conversationId, mode: 'bypassPermissions' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await sendPrompt(TASK);
    const waiting = await waitFor(
      'the conversation waits on its background tasks',
      `document.querySelector('.items .awaiting')?.innerText.trim() ?? null`,
      120000,
    );
    console.log('INFO waiting row', JSON.stringify(waiting));
    check('the row counts the agent and the command', String(waiting).includes('1 agent, 1 command'), String(waiting));
    check(
      'the sidebar shows the background state',
      await evaluate(`document.querySelector('.ongoing svg.status.background') !== null`),
    );
    check('the tab shows the background badge', await evaluate(`document.querySelector('.tab .icon svg') !== null`));
    check(
      'both tool cards run in the background',
      (await evaluate(`document.querySelectorAll('.tool .run.running').length`)) === 2,
      String(await evaluate(`document.querySelectorAll('.tool .run.running').length`)),
    );
    const entries = await evaluate(
      `[...document.querySelectorAll('.items .awaiting .entry')].map((e) => ({ text: e.innerText.replace(/\\s+/g, ' ').trim(), enabled: !e.disabled }))`,
    );
    console.log('INFO waiting entries', JSON.stringify(entries));
    check(
      'the row lists the agent and the command, each running and clickable',
      entries.length === 2 &&
        entries.every((e) => e.enabled && e.text.endsWith('Running')) &&
        entries.some((e) => e.text.startsWith('Agent Wait helper')) &&
        entries.some((e) => e.text.startsWith('Command')),
      JSON.stringify(entries),
    );
    const agentCard = `[...document.querySelectorAll('.items details.tool')].find((d) => d.querySelector(':scope > summary .name')?.innerText.trim() === 'Agent')`;
    check('the agent card starts folded', (await evaluate(`${agentCard}?.open`)) === false);
    await shot('b1-waiting');
    await clickText('.items .awaiting .entry', 'Agent');
    await sleep(500);
    check('a click on the agent entry unfolds its card', (await evaluate(`${agentCard}?.open`)) === true);
    check(
      'the agent card is scrolled into view',
      await evaluate(
        `(() => { const c = ${agentCard}?.getBoundingClientRect(); const s = document.querySelector('.conversation .scroller').getBoundingClientRect(); return c !== undefined && c.top >= s.top - 1 && c.top < s.bottom; })()`,
      ),
    );
    await shot('b2-agent-card');
    const done = await waitFor(
      'every background task ended and the agent replied',
      `document.querySelector('.items .awaiting') === null && document.querySelector('.status .stop') === null && document.querySelectorAll('.items .task').length >= 2`,
      180000,
    );
    if (done) {
      await waitIdle('last reply done');
    }
    console.log(
      'INFO task rows',
      JSON.stringify(await evaluate(`[...document.querySelectorAll('.items .task')].map((t) => t.innerText.trim())`)),
    );
    check('no card is left running', (await evaluate(`document.querySelectorAll('.tool .run.running').length`)) === 0);
    check(
      'the sidebar no longer shows the background state',
      await evaluate(`document.querySelector('.ongoing svg.status.background') === null`),
    );
    await shot('b3-finished');
  } else if (phase === 'chrome') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    let servers = null;
    for (let i = 0; i < 60 && servers === null; i++) {
      await sleep(500);
      servers = (await core.call('conversation.mcpServers', { conversationId })).servers;
    }
    console.log('INFO mcp servers', JSON.stringify(servers));
    const chrome = (servers ?? []).find((server) => server.name === 'claude-in-chrome');
    check('the conversation has the claude-in-chrome server', chrome !== undefined);
    check('the claude-in-chrome server is connected', chrome?.state === 'connected', chrome?.state);
    check('the claude-in-chrome server brings its tools', (chrome?.toolCount ?? 0) > 0, String(chrome?.toolCount));
  } else if (phase === 'suggestion') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    const placeholder = () =>
      evaluate(`document.querySelector('.composer .placeholder')?.getAttribute('data-placeholder') ?? null`);
    const inputText = () => evaluate(`document.querySelector('.composer .input').innerText.trim()`);
    check('the empty box shows the usual placeholder', (await placeholder()) === 'Message Claude');
    const offered = `(() => { const p = document.querySelector('.composer .placeholder')?.getAttribute('data-placeholder'); return p && p !== 'Message Claude' ? p : null; })()`;
    const prompts = [
      'Write a file todo.md listing three short tasks for a tiny command-line calculator in Python.',
      'Add a fourth task about writing tests to todo.md.',
      'Reword the first task of todo.md so it is shorter.',
      'Add a fifth task about packaging to todo.md.',
    ];
    let suggestion = null;
    for (const [turn, prompt] of prompts.entries()) {
      await sendPrompt(prompt);
      await waitIdle(`turn ${turn + 1} is done`);
      const deadline = Date.now() + 20000;
      while (suggestion === null && Date.now() < deadline) {
        suggestion = await evaluate(offered);
        await sleep(250);
      }
      if (suggestion !== null) {
        break;
      }
      console.log('INFO no suggestion after turn', turn + 1);
    }
    check('a suggested prompt shows in the empty box', suggestion !== null);
    console.log('INFO suggestion', JSON.stringify(suggestion));
    await shot('s1-suggestion');
    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await chord({ key: 'Tab', code: 'Tab' });
    check('Tab puts the suggestion in the box', (await inputText()) === suggestion, JSON.stringify(await inputText()));
    check(
      'the cursor is after the suggestion',
      await evaluate(
        `(() => { const s = getSelection(); const input = document.querySelector('.composer .input'); return s.isCollapsed && input.contains(s.anchorNode) && s.anchorOffset === (s.anchorNode.textContent ?? '').length; })()`,
      ),
    );
    check('the focus stays in the box', await evaluate(`document.activeElement?.closest('.composer') !== null`));
    await shot('s2-taken-with-tab');
    await chord({ key: 'a', code: 'KeyA', ctrl: true });
    await chord({ key: 'Backspace', code: 'Backspace' });
    check('the suggestion is back once the box is emptied', (await placeholder()) === suggestion);
    await typeText('x');
    await sleep(200);
    check('typing hides the suggestion', (await placeholder()) === null && (await inputText()) === 'x');
    await chord({ key: 'ArrowRight', code: 'ArrowRight' });
    check('the right arrow does not replace typed text', (await inputText()) === 'x');
    await chord({ key: 'Backspace', code: 'Backspace' });
    await chord({ key: 'ArrowRight', code: 'ArrowRight' });
    check('the right arrow puts the suggestion in the box', (await inputText()) === suggestion);
    await shot('s3-taken-with-arrow');
    await chord({ key: 'Enter', code: 'Enter' });
    await waitFor('a new turn starts', `document.querySelector('.status .stop') !== null`, 15000);
    check('the suggestion is gone once the next turn starts', (await placeholder()) === 'Message Claude');
    await shot('s4-next-turn');
    await waitIdle('the third turn is done');
  } else if (phase === 'mcpsignin') {
    const fixture = await startFakeMcpOAuth();
    fs.mkdirSync(isolatedClaudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(isolatedClaudeDir, '.claude.json'),
      JSON.stringify({ mcpServers: { fixture: { type: 'http', url: fixture.url } } }),
    );
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    let fixtureServer = null;
    for (let i = 0; i < 60 && fixtureServer?.state !== 'needsAuth'; i++) {
      await sleep(500);
      const { servers } = await core.call('conversation.mcpServers', { conversationId });
      fixtureServer = (servers ?? []).find((server) => server.name === 'fixture') ?? null;
    }
    console.log('INFO fixture server', JSON.stringify(fixtureServer));
    check('the fixture server needs a sign-in', fixtureServer?.state === 'needsAuth', JSON.stringify(fixtureServer));
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    await evaluate(`document.querySelector('.composer .input')?.focus()`);
    await typeText('/mcp');
    await chord({ key: 'Enter', code: 'Enter' });
    const row = `[...document.querySelectorAll('.mcp-tray li')].find((li) => li.querySelector('.name')?.innerText.trim() === 'fixture')`;
    const rowState = () =>
      evaluate(
        `(() => { const li = ${row}; return li ? { status: li.querySelector('.status')?.innerText.trim(), buttons: [...li.querySelectorAll('button.outline')].map((b) => b.innerText.trim()), failure: li.querySelector('.failure')?.innerText.trim() ?? null } : null; })()`,
      );
    await waitFor('the tray lists the fixture server', `${row} !== undefined`, 15000);
    const before = await rowState();
    console.log('INFO row before', JSON.stringify(before));
    check(
      'the row offers Sign in',
      before?.status === 'Needs sign-in' && before.buttons.includes('Sign in'),
      JSON.stringify(before),
    );
    await shot('m1-needs-sign-in');
    const button = await evaluate(
      `(() => { const b = [...(${row})?.querySelectorAll('button.outline') ?? []].find((x) => x.innerText.trim() === 'Sign in'); const r = b?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
    );
    await click(button.x, button.y);
    let authUrl = null;
    for (let i = 0; i < 40 && authUrl === null; i++) {
      await sleep(250);
      authUrl = openedUrls().find((url) => url.includes('/authorize')) ?? null;
    }
    console.log('INFO opened', JSON.stringify(openedUrls()));
    check(
      'Sign in opens the authorization page in the browser',
      authUrl?.startsWith(fixture.url.replace('/mcp', '/authorize')),
    );
    const waiting = await rowState();
    console.log('INFO row waiting', JSON.stringify(waiting));
    check(
      'the row waits for the browser',
      waiting?.status === 'Waiting for sign-in in your browser…' && waiting.failure === null,
      JSON.stringify(waiting),
    );
    await shot('m2-waiting');
    if (authUrl !== null) {
      const authorized = await fetch(authUrl, { redirect: 'manual' });
      const callback = authorized.headers.get('location');
      console.log('INFO callback', callback);
      const landed = await fetch(callback);
      console.log('INFO callback page', landed.status);
    }
    const connected = await waitFor(
      'the row shows the server connected with its tools',
      `${row}?.querySelector('.status')?.innerText.trim() === '${fixture.toolCount} tools'`,
      60000,
    );
    const after = await rowState();
    console.log('INFO row after', JSON.stringify(after), JSON.stringify(fixture.requests));
    check(
      'Sign in is gone once connected',
      connected !== null && !after?.buttons.includes('Sign in'),
      JSON.stringify(after),
    );
    check('Claude Code exchanged the code for a token', fixture.requests.includes('POST /token'));
    await shot('m3-connected');
    fixture.close();
  } else if (phase === 'remotecontrol') {
    const { projectId } = await core.call('project.add', { rootPath: projectDir });
    await core.call('project.activate', { projectId });
    await sleep(800);
    const opened = (await freshState()).projects.find((p) => p.id === projectId);
    const paneId = panesOf(activeTabOf(opened).root)[0].id;
    const { conversationId } = await core.call('pane.openConversation', { paneId, conversationId: null });
    await core.call('conversation.setModel', { conversationId, model: 'haiku' });
    await waitFor('composer shown', `document.querySelector('.composer .input') !== null`, 15000);
    const toggle = `document.querySelector('.composer .remote-control')`;
    const toggleState = () =>
      evaluate(
        `(() => { const b = ${toggle}; return b ? { pressed: b.getAttribute('aria-pressed'), tone: [...b.classList].find((c) => ['off', 'pending', 'online', 'problem'].includes(c)) ?? null, label: b.getAttribute('title') } : null; })()`,
      );
    const off = await toggleState();
    console.log('INFO toggle off', JSON.stringify(off));
    check(
      'the phone button shows in the composer, off',
      off?.pressed === 'false' && off?.tone === 'off',
      JSON.stringify(off),
    );
    await shot('rc1-off');
    const button = await rectOf('.composer .remote-control');
    await click(button.cx, button.cy);
    const online = await waitFor(
      'the conversation is online in the Claude app',
      `${toggle}?.classList.contains('online') ?? false`,
      30000,
    );
    const remoteSessionId = (await freshState()).conversations.find(
      (c) => c.id === conversationId,
    )?.remoteControlSessionId;
    console.log('INFO remote session', remoteSessionId, JSON.stringify(await toggleState()));
    check(
      'the conversation remembers its claude.ai session',
      typeof remoteSessionId === 'string' && remoteSessionId.startsWith('cse_'),
    );
    if (online) {
      await shot('rc2-online');
      await sendPrompt('Reply with the single word mirrored.');
      await waitIdle('the mirrored turn is done', 120000);
      check('the toggle stays online after a turn', (await toggleState())?.tone === 'online');
      await shot('rc3-after-turn');
    }
    const again = await rectOf('.composer .remote-control');
    await click(again.cx, again.cy);
    await waitFor('the toggle is off again', `${toggle}?.getAttribute('aria-pressed') === 'false'`, 15000);
    const after = (await freshState()).conversations.find((c) => c.id === conversationId)?.remoteControlSessionId;
    check('the conversation forgets its claude.ai session', after === null, String(after));
    await shot('rc4-off-again');
  } else {
    console.log('FAIL unknown phase', phase);
  }
  core.close();
} catch (error) {
  console.log('ERROR', error.stack);
} finally {
  console.log('APPERR', appErr.slice(-1500));
  app.kill();
  try {
    process.kill(corePid());
  } catch {}
  await sleep(500);
  process.exit(0);
}
