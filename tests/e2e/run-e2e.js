// Loads the real extension into a headless Chromium browser (temporary profile) and
// checks grouping end to end over the DevTools protocol. All hostnames resolve to a
// local server, so no traffic leaves the machine.
//
//   node tests/e2e/run-e2e.js "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const browserPath = process.argv[2];
if (!browserPath) throw new Error('usage: node tests/e2e/run-e2e.js <path-to-chromium-browser>');
const extDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'extension');
const profile = mkdtempSync(join(process.env.E2E_TMP || tmpdir(), 'tabtidy-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const hits = [];
const server = createServer((req, res) => {
  hits.push(req.url);
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<title>${req.headers.host}${req.url}</title>ok`);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = server.address().port;
const debugPort = 9300 + Math.floor(Math.random() * 500);

const proc = spawn(browserPath, [
  '--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
  `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`,
  `--host-resolver-rules=MAP * 127.0.0.1:${port}`, '--no-first-run', '--no-default-browser-check',
  'about:blank',
], { stdio: 'ignore' });

let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failures++;
};

async function targets() {
  try {
    return await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  } catch {
    return [];
  }
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const ready = new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  async function send(method, params = {}) {
    await ready;
    const msgId = ++id;
    ws.send(JSON.stringify({ id: msgId, method, params }));
    const msg = await new Promise((r) => pending.set(msgId, r));
    if (msg.error) throw new Error(JSON.stringify(msg.error));
    return msg.result;
  }
  return {
    send,
    async eval(expression) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    },
    close: () => ws.close(),
  };
}

async function screenshot(c, page) {
  const isPopup = page.startsWith('popup');
  const size = await c.eval(`({ w: ${isPopup ? 'document.body.scrollWidth' : '760'}, h: document.documentElement.scrollHeight })`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const { data } = await c.send('Page.captureScreenshot', { format: 'png' });
  const file = join(process.env.E2E_SHOTS, page.split('/')[0] + '.png');
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log('      screenshot:', file);
}

try {
  // Browsers ship their own component extensions; find ours by manifest name.
  let sw;
  const seen = new Set();
  for (let i = 0; i < 60 && !sw; i++) {
    for (const t of await targets()) {
      if (t.type !== 'service_worker' || !t.url.startsWith('chrome-extension://') || seen.has(t.id)) continue;
      seen.add(t.id);
      const c = cdp(t.webSocketDebuggerUrl);
      const name = await Promise.race([c.eval('chrome.runtime.getManifest().name').catch(() => ''), sleep(3000).then(() => '')]);
      c.close();
      if (String(name).startsWith('Tabby')) { sw = t; break; }
    }
    if (!sw) await sleep(250);
  }
  check(Boolean(sw), 'extension service worker loaded');
  if (!sw) throw new Error('extension did not load (this browser may block --load-extension)');
  const extOrigin = sw.url.split('/').slice(0, 3).join('/'); // URL.origin is 'null' for chrome-extension:
  const bg = cdp(sw.webSocketDebuggerUrl);

  const urls = [
    `http://github.com/a`, `http://gist.github.com/b`,
    `http://en.wikipedia.org/x`, `http://de.wikipedia.org/y`,
    `http://example.com/`,
  ];
  const result = await bg.eval(`(async () => {
    const win = await chrome.windows.create({ url: ${JSON.stringify(urls)} });
    await new Promise((r) => setTimeout(r, 3000));
    const tabs = await chrome.tabs.query({ windowId: win.id });
    const groups = await chrome.tabGroups.query({ windowId: win.id });
    const title = (t) => groups.find((g) => g.id === t.groupId)?.title ?? null;
    return { windowId: win.id, tabs: tabs.map((t) => ({ url: t.url, group: title(t) })), groups: groups.map((g) => g.title) };
  })()`);
  console.log('      groups:', JSON.stringify(result.groups));
  if (process.env.E2E_DEBUG) console.log(JSON.stringify(result.tabs));
  // The browser may upgrade http -> https for well-known sites, so compare without the scheme.
  const groupFor = (u) => result.tabs.find((t) => t.url.replace(/^https?:/, '').startsWith(u.replace(/^https?:/, '')))?.group;
  check(groupFor('http://github.com/a') === 'github' && groupFor('http://gist.github.com/b') === 'github', 'github tabs grouped as "github"');
  check(groupFor('http://en.wikipedia.org/x') === 'wikipedia' && groupFor('http://de.wikipedia.org/y') === 'wikipedia', 'wikipedia tabs grouped as "wikipedia"');
  check(groupFor('http://example.com/') === null, 'single example.com tab left ungrouped');

  // Opening one more example.com tab should form a group automatically.
  const more = await bg.eval(`(async () => {
    await chrome.tabs.create({ windowId: ${result.windowId}, url: 'http://example.com/2', active: false });
    await new Promise((r) => setTimeout(r, 2500));
    const groups = await chrome.tabGroups.query({ windowId: ${result.windowId} });
    return groups.map((g) => g.title).sort();
  })()`);
  check(more.includes('example'), 'new tab triggers auto-group', JSON.stringify(more));

  const stats = await bg.eval(`(async () => {
    const tabs = await chrome.tabs.query({});
    return { tabs: tabs.length };
  })()`);
  check(stats.tabs >= 6, 'tabs visible to extension', JSON.stringify(stats));

  // Privacy: the extension's CSP must block any outgoing request.
  const net = await bg.eval(`fetch('http://example.com/beacon').then(() => 'SENT', (e) => 'BLOCKED: ' + e.message)`);
  await sleep(300);
  check(net.startsWith('BLOCKED') && !hits.includes('/beacon'), 'network requests from the extension are blocked', net);

  // Popup and options pages render and talk to the background without CSP errors.
  for (const page of ['popup/popup.html', 'options/options.html']) {
    const opened = await bg.eval(`chrome.tabs.create({ url: '${extOrigin}/${page}', active: true }).then((t) => t.id)`);
    let t;
    for (let i = 0; i < 20 && !t; i++) {
      await sleep(300);
      t = (await targets()).find((x) => x.type === 'page' && x.url.startsWith(`${extOrigin}/${page}`));
    }
    if (!t) throw new Error(`no target for ${page}: ` + JSON.stringify((await targets()).map((x) => x.type + ' ' + x.url)));
    const pageCdp = cdp(t.webSocketDebuggerUrl);
    const text = await pageCdp.eval('document.body.innerText');
    if (process.env.E2E_SHOTS) await screenshot(pageCdp, page);
    if (page.startsWith('popup')) {
      const status = await pageCdp.eval(`document.getElementById('status').textContent + ' | tabs=' + document.getElementById('s-tabs').textContent + ' groups=' + document.getElementById('s-groups').textContent`);
      check(/Auto-grouping is on/.test(status) && !/–/.test(status), 'popup shows live stats', status);
    } else {
      const val = await pageCdp.eval(`document.querySelector('[name=minTabs]').value`);
      check(val === '2' && /Privacy/.test(text), 'options page loads settings', `minTabs=${val}`);
      // Save a custom group through the real form and confirm it lands in storage.
      const saved = await pageCdp.eval(`(async () => {
        document.getElementById('addRule').click();
        const r = document.querySelector('.rule:last-child');
        r.querySelector('.rule-name').value = 'Reading';
        r.querySelector('.rule-patterns').value = 'wikipedia.org\\nexample.com';
        document.querySelector('button[type=submit]').click();
        await new Promise((res) => setTimeout(res, 2500));
        return (await chrome.storage.local.get('settings')).settings.rules;
      })()`);
      check(saved?.[0]?.name === 'Reading', 'options form saves custom group', JSON.stringify(saved));
    }
    pageCdp.close();
    await bg.eval(`chrome.tabs.remove(${opened})`);
  }

  const merged = await bg.eval(`(async () => {
    await new Promise((r) => setTimeout(r, 1500));
    const groups = await chrome.tabGroups.query({ windowId: ${result.windowId} });
    return groups.map((g) => g.title).sort();
  })()`);
  check(merged.includes('Reading') && !merged.includes('wikipedia') && !merged.includes('example'), 'custom group merges wikipedia + example', JSON.stringify(merged));

  // Reloading the extension wipes its memory of which groups it made. A new tab for the
  // same site must still join the existing group, not start a duplicate one.
  const ytWin = await bg.eval(`(async () => {
    const win = await chrome.windows.create({ url: ['http://www.youtube.com/watch?v=1', 'http://www.youtube.com/watch?v=2'] });
    await new Promise((r) => setTimeout(r, 2500));
    return win.id;
  })()`);
  await bg.eval('setTimeout(() => chrome.runtime.reload(), 100); "reloading"');
  bg.close();
  let sw2;
  for (let i = 0; i < 40 && !sw2; i++) {
    await sleep(250);
    sw2 = (await targets()).find((t) => t.type === 'service_worker' && t.url.startsWith(extOrigin) && t.id !== sw.id);
  }
  if (!sw2) throw new Error('service worker did not come back after reload');
  const bg2 = cdp(sw2.webSocketDebuggerUrl);
  const afterReload = await bg2.eval(`(async () => {
    await chrome.tabs.create({ windowId: ${ytWin}, url: 'http://www.youtube.com/watch?v=3', active: false });
    await new Promise((r) => setTimeout(r, 2500));
    const groups = await chrome.tabGroups.query({ windowId: ${ytWin} });
    const tabs = await chrome.tabs.query({ windowId: ${ytWin} });
    return { titles: groups.map((g) => g.title), grouped: tabs.filter((t) => t.groupId !== -1).length };
  })()`);
  check(afterReload.titles.length === 1 && afterReload.titles[0] === 'youtube' && afterReload.grouped === 3,
    'after an extension reload, a new youtube tab joins the existing group', JSON.stringify(afterReload));

  // After a browser restart, groups are restored with new ids, possibly after Tabby's startup
  // check has run. Simulate a restored "youtube" group Tabby doesn't remember, then open more
  // youtube tabs: they must join it, not sit ungrouped or form a second "youtube" group.
  const restored = await bg2.eval(`(async () => {
    const win = await chrome.windows.create({ url: ['http://www.youtube.com/watch?v=r1', 'http://www.youtube.com/watch?v=r2'] });
    const ids = (await chrome.tabs.query({ windowId: win.id })).map((t) => t.id);
    const gid = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId: win.id } });
    await chrome.tabGroups.update(gid, { title: 'youtube', color: 'red' });
    await new Promise((r) => setTimeout(r, 1500));
    await chrome.tabs.create({ windowId: win.id, url: 'http://www.youtube.com/watch?v=n1', active: false });
    await chrome.tabs.create({ windowId: win.id, url: 'http://www.youtube.com/watch?v=n2', active: false });
    await new Promise((r) => setTimeout(r, 2500));
    const groups = await chrome.tabGroups.query({ windowId: win.id });
    const tabs = await chrome.tabs.query({ windowId: win.id });
    return { titles: groups.map((g) => g.title), inOriginal: tabs.filter((t) => t.groupId === gid).length };
  })()`);
  check(restored.titles.length === 1 && restored.inOriginal === 4,
    'new youtube tabs join a restored youtube group (no duplicate)', JSON.stringify(restored));
  bg2.close();
} catch (err) {
  console.error('ERROR', err.message);
  failures++;
} finally {
  // Kill the whole tree of the browser *we* launched (Chromium leaves child processes).
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    // Edge re-parents helpers; stop anything still using *this run's* temporary profile.
    const needle = profile.replace(/'/g, "''");
    spawnSync('powershell', ['-NoProfile', '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${needle}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    ], { stdio: 'ignore' });
  } else {
    proc.kill();
  }
  server.close();
  await sleep(800);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* profile still locked */ }
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll e2e checks passed');
process.exit(failures ? 1 : 0);
