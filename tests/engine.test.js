import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../extension/lib/engine.js';
import { fakeChrome } from './fake-chrome.js';

const opts = { debounceMs: 5, retryMs: 5 };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('groups tabs by site, titles and colors them, and is stable', async () => {
  const b = fakeChrome();
  const e = createEngine(b.api, opts);
  const a1 = b.addTab('https://github.com/a');
  const a2 = b.addTab('https://github.com/b');
  const w1 = b.addTab('https://en.wikipedia.org/x');
  const w2 = b.addTab('https://de.wikipedia.org/y');
  const lone = b.addTab('https://example.com');
  await e.regroupWindow(1);

  assert.equal(b.groupOf(a1.id).title, 'github');
  assert.equal(b.groupOf(a1.id), b.groupOf(a2.id));
  assert.equal(b.groupOf(w1.id).title, 'wikipedia');
  assert.equal(b.groupOf(w2.id).id, b.groupOf(w1.id).id);
  assert.equal(b.groupOf(lone.id), undefined);
  assert.notEqual(b.groupOf(a1.id).color, undefined);

  const callsBefore = b.state.calls.length;
  await e.regroupWindow(1);
  assert.equal(b.state.calls.length, callsBefore, 'second pass makes no changes');
});

test('never touches groups the user made, and releases groups the user renames', async () => {
  const b = fakeChrome();
  const e = createEngine(b.api, opts);
  const u1 = b.addTab('https://github.com/mine');
  const u2 = b.addTab('https://github.com/mine2');
  const gid = b.userGroup([u1.id, u2.id], 'Project X');
  const t3 = b.addTab('https://github.com/other');
  const t4 = b.addTab('https://github.com/other2');
  await e.regroupWindow(1);
  assert.equal(b.groupOf(u1.id).id, gid);
  assert.equal(b.groupOf(u1.id).title, 'Project X');
  assert.equal(b.groupOf(t3.id).title, 'github');

  // User renames the auto group: it becomes theirs.
  b.groupOf(t3.id).title = 'Keep';
  const t5 = b.addTab('https://github.com/new');
  const t6 = b.addTab('https://github.com/new2');
  await e.regroupWindow(1);
  assert.equal(b.groupOf(t3.id).title, 'Keep');
  assert.equal(b.groupOf(t4.id).title, 'Keep');
  assert.equal(b.groupOf(t5.id).title, 'github');
  assert.equal(b.groupOf(t6.id), b.groupOf(t5.id));
});

test('closing tabs dissolves groups that become too small', async () => {
  const b = fakeChrome();
  const e = createEngine(b.api, opts);
  const a = b.addTab('https://github.com/a');
  const c = b.addTab('https://github.com/b');
  await e.regroupWindow(1);
  assert.ok(b.groupOf(a.id));
  await b.api.tabs.remove(c.id);
  await e.regroupWindow(1);
  assert.equal(b.groupOf(a.id), undefined);
  assert.equal(b.state.groups.length, 0);
});

test('retries when the browser says a tab is being dragged', async () => {
  const b = fakeChrome();
  const e = createEngine(b.api, opts);
  const a = b.addTab('https://github.com/a');
  b.addTab('https://github.com/b');
  b.state.busy = 2;
  await e.regroupWindow(1);
  assert.equal(b.groupOf(a.id), undefined);
  await wait(60);
  assert.equal(b.groupOf(a.id)?.title, 'github');
});

test('ungroupAll removes only our groups and pauses auto-grouping', async () => {
  const b = fakeChrome();
  const e = createEngine(b.api, opts);
  const u = b.addTab('https://x.com/1');
  b.userGroup([u.id], 'Mine');
  b.addTab('https://github.com/a');
  b.addTab('https://github.com/b');
  await e.regroupWindow(1);
  assert.equal(b.state.groups.length, 2);
  await e.ungroupAll();
  assert.deepEqual(b.state.groups.map((g) => g.title), ['Mine']);
  assert.equal(b.store.local.settings.enabled, false);
});

test('adoptExisting re-claims our groups after a browser restart', async () => {
  const b = fakeChrome();
  const a = b.addTab('https://github.com/a');
  const c = b.addTab('https://github.com/b');
  const gid = b.userGroup([a.id, c.id], 'github'); // looks exactly like one of ours
  const m = b.addTab('https://github.com/c');
  const k = b.addTab('https://gitlab.com/x');
  const gid2 = b.userGroup([k.id], 'stuff'); // not ours
  const e = createEngine(b.api, opts);
  await e.adoptExisting();
  await e.regroupWindow(1);
  assert.equal(b.groupOf(m.id).id, gid);
  assert.equal(b.groupOf(k.id).id, gid2);
});

test('after an extension reload or browser restart, new tabs join the existing group instead of a duplicate', async () => {
  const b = fakeChrome();
  const y1 = b.addTab('https://www.youtube.com/watch?v=1');
  const y2 = b.addTab('https://www.youtube.com/watch?v=2');
  await createEngine(b.api, opts).regroupWindow(1);
  const gid = b.groupOf(y1.id).id;
  assert.equal(b.groupOf(y2.id).id, gid);

  // Reload: session memory is wiped and adoptExisting has not run (or ran before tabs were restored).
  b.store.session = {};
  const fresh = createEngine(b.api, opts);
  const y3 = b.addTab('https://www.youtube.com/watch?v=3');
  await fresh.regroupWindow(1);
  assert.equal(b.groupOf(y3.id).id, gid, 'new youtube tab joins the existing youtube group');
  assert.equal(b.state.groups.filter((g) => g.title === 'youtube').length, 1);
});

test('two groups for the same site in a window are merged into one', async () => {
  const b = fakeChrome();
  const a = b.addTab('https://youtube.com/a');
  const c = b.addTab('https://youtube.com/b');
  const d = b.addTab('https://youtube.com/c');
  const e2 = b.addTab('https://youtube.com/d');
  b.userGroup([a.id, c.id], 'youtube');
  b.userGroup([d.id, e2.id], 'youtube');
  await createEngine(b.api, opts).regroupWindow(1);
  assert.equal(b.state.groups.length, 1);
  assert.equal(new Set([a, c, d, e2].map((t) => b.groupOf(t.id).id)).size, 1);
});

test('a group that never got its name (naming failed) is fixed, not duplicated', async () => {
  const b = fakeChrome();
  const a = b.addTab('https://github.com/a');
  const c = b.addTab('https://github.com/b');
  const gid = b.userGroup([a.id, c.id], '');
  b.store.session = { managed: { [gid]: 'github' } };
  b.addTab('https://github.com/c');
  await createEngine(b.api, opts).regroupWindow(1);
  assert.equal(b.state.groups.length, 1);
  assert.equal(b.state.groups[0].title, 'github');
});

test('a lone user group that happens to match a site name is not dissolved', async () => {
  const b = fakeChrome();
  const a = b.addTab('https://youtube.com/a');
  const gid = b.userGroup([a.id], 'youtube');
  await createEngine(b.api, opts).regroupWindow(1);
  assert.equal(b.groupOf(a.id)?.id, gid);
});

test('groups stat counts every visible group, even after Tabby forgets its own', async () => {
  const b = fakeChrome();
  b.addTab('https://youtube.com/a');
  b.addTab('https://youtube.com/b');
  const u = b.addTab('https://x.com/1');
  b.userGroup([u.id], 'Mine');
  await createEngine(b.api, opts).regroupWindow(1);
  b.store.session = {}; // extension reloaded / browser restarted
  const s = await createEngine(b.api, opts).stats();
  assert.equal(s.groups, 2);
});

test('ungroupAll after a restart still removes Tabby-style groups but keeps the user groups', async () => {
  const b = fakeChrome();
  const y1 = b.addTab('https://youtube.com/a');
  const y2 = b.addTab('https://youtube.com/b');
  b.userGroup([y1.id, y2.id], 'youtube'); // restored group, ids not remembered
  const u = b.addTab('https://x.com/1');
  b.userGroup([u.id], 'Mine');
  await createEngine(b.api, opts).ungroupAll();
  assert.deepEqual(b.state.groups.map((g) => g.title), ['Mine']);
});

test('closeDuplicates, sleepIdle and stats', async () => {
  const b = fakeChrome();
  const e = createEngine(b.api, opts);
  b.addTab('https://a.com/', { active: true });
  b.addTab('https://a.com/#x');
  b.addTab('https://old.com/', { lastAccessed: Date.now() - 10 * 86400000 });
  let s = await e.stats();
  assert.deepEqual([s.tabs, s.duplicates, s.idle], [3, 1, 1]);
  assert.equal(await e.closeDuplicates(), 1);
  assert.equal(await e.sleepIdle(), 1);
  s = await e.stats();
  assert.deepEqual([s.tabs, s.duplicates, s.idle], [2, 0, 0]);
});

test('dedupeTab switches to the existing tab and closes the new one', async () => {
  const b = fakeChrome();
  const e = createEngine(b.api, opts);
  const old = b.addTab('https://a.com/page');
  const dup = b.addTab('https://a.com/page#frag', { active: true });
  assert.equal(await e.dedupeTab({ ...dup }), true);
  assert.equal(b.state.tabs.length, 1);
  assert.equal(b.state.tabs[0].id, old.id);
  assert.equal(b.state.tabs[0].active, true);
  assert.equal(await e.dedupeTab({ ...b.state.tabs[0] }), false);
});

test('collapseInactive collapses our other groups only', async () => {
  const b = fakeChrome();
  const e = createEngine(b.api, opts);
  await e.saveSettings({ collapseInactive: true });
  const g1 = b.addTab('https://github.com/a', { active: true });
  b.addTab('https://github.com/b');
  const w = b.addTab('https://wikipedia.org/a');
  b.addTab('https://wikipedia.org/b');
  const u = b.addTab('https://x.com');
  b.userGroup([u.id], 'Mine');
  await e.regroupWindow(1);
  assert.equal(b.groupOf(g1.id).collapsed, false);
  assert.equal(b.groupOf(w.id).collapsed, true);
  assert.equal(b.groupOf(u.id).collapsed, false);
});

test('skips popup / app windows', async () => {
  const b = fakeChrome({ windows: [{ id: 1, type: 'normal' }, { id: 2, type: 'popup' }] });
  const e = createEngine(b.api, opts);
  b.addTab('https://github.com/a', { windowId: 2 });
  b.addTab('https://github.com/b', { windowId: 2 });
  await e.regroupWindow(2);
  assert.equal(b.state.groups.length, 0);
});
