import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  registrableDomain, shortLabel, matchPattern, keyForTab, planWindow, normalizeSettings,
  findDuplicates, findIdle, colorFor, GROUP_COLORS,
} from '../extension/lib/grouping.js';

const S = (o) => normalizeSettings(o);

test('registrableDomain', () => {
  assert.equal(registrableDomain('mail.google.com'), 'google.com');
  assert.equal(registrableDomain('www.github.com'), 'github.com');
  assert.equal(registrableDomain('news.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(registrableDomain('foo.github.io'), 'foo.github.io');
  assert.equal(registrableDomain('192.168.1.10'), '192.168.1.10');
  assert.equal(registrableDomain('localhost'), 'localhost');
  assert.equal(registrableDomain('example.com.'), 'example.com');
});

test('shortLabel', () => {
  assert.equal(shortLabel('github.com'), 'github');
  assert.equal(shortLabel('bbc.co.uk'), 'bbc');
  assert.equal(shortLabel('docs.google.com'), 'docs.google');
  assert.equal(shortLabel('localhost:3000'), 'localhost:3000');
  assert.equal(shortLabel('10.0.0.1'), '10.0.0.1');
});

test('matchPattern', () => {
  assert.ok(matchPattern('github.com', 'github.com'));
  assert.ok(matchPattern('github.com', 'gist.github.com'));
  assert.ok(!matchPattern('github.com', 'notgithub.com'));
  assert.ok(matchPattern('*.atlassian.net', 'acme.atlassian.net'));
  assert.ok(matchPattern('https://www.Reddit.com', 'reddit.com'));
  assert.ok(matchPattern('google.com/maps', 'www.google.com'.replace('www.', ''), '/maps/place/x'));
  assert.ok(!matchPattern('google.com/maps', 'google.com', '/search'));
  assert.ok(matchPattern('*jira*', 'jira.acme.io'));
  assert.ok(!matchPattern('', 'a.com'));
});

test('keyForTab: domains, rules, exclusions, non-web pages', () => {
  const s = S({ rules: [{ name: 'Code', color: 'purple', patterns: ['github.com', 'gitlab.com'] }], excluded: ['mail.google.com'] });
  assert.equal(keyForTab({ url: 'chrome://settings' }, s), null);
  assert.equal(keyForTab({ url: 'about:blank' }, s), null);
  assert.equal(keyForTab({ url: 'https://mail.google.com/x' }, s), null);
  const docs = keyForTab({ url: 'https://docs.google.com/a' }, s);
  assert.deepEqual([docs.key, docs.title, docs.explicit], ['d:google.com', 'google', false]);
  const gh = keyForTab({ url: 'https://gitlab.com/a' }, s);
  assert.deepEqual([gh.key, gh.title, gh.color, gh.explicit], ['r:code', 'Code', 'purple', true]);
  const split = keyForTab({ url: 'https://docs.google.com/a' }, S({ splitSubdomains: true }));
  assert.equal(split.title, 'docs.google');
  assert.equal(keyForTab({ url: 'http://localhost:5173/' }, s).key, 'd:localhost:5173');
  assert.equal(keyForTab({ url: '', pendingUrl: 'https://x.com/' }, s).key, 'd:x.com');
});

test('colorFor is stable and valid', () => {
  assert.equal(colorFor('github.com'), colorFor('github.com'));
  assert.ok(GROUP_COLORS.includes(colorFor('anything')));
});

test('normalizeSettings clamps and cleans', () => {
  const s = S({ minTabs: '0', idleDays: 9999, excluded: ' A.com ,\nb.com,, a.com', rules: [{ name: '', patterns: ['x'] }, { name: 'W', color: 'nope', patterns: 'a.com\n' }] });
  assert.equal(s.minTabs, 1);
  assert.equal(s.idleDays, 365);
  assert.deepEqual(s.excluded, ['a.com', 'b.com']);
  assert.deepEqual(s.rules, [{ name: 'W', color: 'blue', patterns: ['a.com'] }]);
  assert.equal(S(null).enabled, true);
});

const tab = (id, url, extra = {}) => ({ id, url, groupId: -1, pinned: false, ...extra });

test('planWindow: creates groups only for sites with enough tabs', () => {
  const tabs = [
    tab(1, 'https://github.com/a'), tab(2, 'https://gist.github.com/b'),
    tab(3, 'https://news.ycombinator.com'),
    tab(4, 'chrome://newtab/'),
    tab(5, 'https://github.com/c', { pinned: true }),
  ];
  const plan = planWindow(tabs, [], new Map(), S({}));
  assert.deepEqual(plan.create.map((c) => [c.title, c.tabIds]), [['github', [1, 2]]]);
  assert.deepEqual(plan.ungroup, []);
  assert.deepEqual(plan.add, []);
});

test('planWindow: adds to existing managed group and leaves user groups alone', () => {
  const groups = [{ id: 10, title: 'github' }, { id: 20, title: 'My stuff' }];
  const managed = new Map([[10, 'github']]);
  const tabs = [
    tab(1, 'https://github.com/a', { groupId: 10 }),
    tab(2, 'https://github.com/b', { groupId: 10 }),
    tab(3, 'https://github.com/c'),
    tab(4, 'https://github.com/d', { groupId: 20 }), // in user's group: untouched
  ];
  const plan = planWindow(tabs, groups, managed, S({}));
  assert.deepEqual(plan.add, [{ groupId: 10, tabIds: [3] }]);
  assert.deepEqual(plan.create, []);
  assert.deepEqual(plan.ungroup, []);
});

test('planWindow: renamed managed group is treated as the user\'s', () => {
  const groups = [{ id: 10, title: 'Renamed' }];
  const tabs = [tab(1, 'https://github.com/a', { groupId: 10 }), tab(2, 'https://github.com/b', { groupId: 10 }), tab(3, 'https://github.com/c'), tab(4, 'https://github.com/d')];
  const plan = planWindow(tabs, groups, new Map([[10, 'github']]), S({}));
  assert.deepEqual(plan.create.map((c) => c.tabIds), [[3, 4]]);
  assert.deepEqual(plan.add, []);
});

test('planWindow: dissolves a managed group that drops below minTabs', () => {
  const groups = [{ id: 10, title: 'github' }];
  const tabs = [tab(1, 'https://github.com/a', { groupId: 10 }), tab(2, 'https://example.com', { groupId: 10 })];
  const plan = planWindow(tabs, groups, new Map([[10, 'github']]), S({}));
  assert.deepEqual(plan.ungroup.sort(), [1, 2]);
});

test('planWindow: navigating away moves the tab to the right group', () => {
  const groups = [{ id: 10, title: 'github' }, { id: 11, title: 'wikipedia' }];
  const managed = new Map([[10, 'github'], [11, 'wikipedia']]);
  const tabs = [
    tab(1, 'https://github.com/a', { groupId: 10 }), tab(2, 'https://github.com/b', { groupId: 10 }),
    tab(3, 'https://en.wikipedia.org/x', { groupId: 10 }), // navigated away from github
    tab(4, 'https://en.wikipedia.org/y', { groupId: 11 }), tab(5, 'https://en.wikipedia.org/z', { groupId: 11 }),
  ];
  const plan = planWindow(tabs, groups, managed, S({}));
  assert.deepEqual(plan.add, [{ groupId: 11, tabIds: [3] }]);
  assert.deepEqual(plan.ungroup, []);
});

test('planWindow: custom rule groups even a single tab; exclusions ungroup', () => {
  const s = S({ rules: [{ name: 'Work', color: 'red', patterns: ['acme.com'] }], excluded: ['example.com'] });
  const groups = [{ id: 10, title: 'example' }];
  const tabs = [tab(1, 'https://acme.com'), tab(2, 'https://example.com/a', { groupId: 10 }), tab(3, 'https://example.com/b', { groupId: 10 })];
  const plan = planWindow(tabs, groups, new Map([[10, 'example']]), s);
  assert.deepEqual(plan.create, [{ key: 'r:work', title: 'Work', color: 'red', tabIds: [1] }]);
  assert.deepEqual(plan.ungroup.sort(), [2, 3]);
});

test('planWindow: colliding short titles fall back to full domains', () => {
  const tabs = [
    tab(1, 'https://github.com/a'), tab(2, 'https://github.com/b'),
    tab(3, 'https://github.co.uk/'), tab(4, 'https://github.co.uk/b'),
    tab(5, 'https://x.github.io/'), tab(6, 'https://x.github.io/b'),
  ];
  const titles = planWindow(tabs, [], new Map(), S({})).create.map((c) => c.title).sort();
  assert.deepEqual(titles, ['github.co.uk', 'github.com', 'x']);
});

test('planWindow: idempotent once grouped', () => {
  const groups = [{ id: 10, title: 'github' }];
  const tabs = [tab(1, 'https://github.com/a', { groupId: 10 }), tab(2, 'https://github.com/b', { groupId: 10 })];
  assert.deepEqual(planWindow(tabs, groups, new Map([[10, 'github']]), S({})), { adopt: [], ungroup: [], add: [], create: [], retitle: [] });
});

test('planWindow: reuses a group whose tabs all changed site and retitles it', () => {
  const groups = [{ id: 10, title: 'github' }];
  const tabs = [tab(1, 'https://gitlab.com/a', { groupId: 10 }), tab(2, 'https://gitlab.com/b', { groupId: 10 })];
  const plan = planWindow(tabs, groups, new Map([[10, 'github']]), S({}));
  assert.equal(plan.create.length, 0);
  assert.equal(plan.retitle[0].title, 'gitlab');
});

test('findDuplicates keeps the active / pinned / leftmost copy', () => {
  const tabs = [
    { id: 1, url: 'https://a.com/x#top', index: 0, active: false },
    { id: 2, url: 'https://a.com/x', index: 1, active: true },
    { id: 3, url: 'https://a.com/x/', index: 2, active: false },
    { id: 4, url: 'https://b.com/', index: 3, pinned: true },
    { id: 5, url: 'https://b.com/', index: 4 },
    { id: 6, url: 'https://b.com/', index: 5, incognito: true },
    { id: 7, url: 'chrome://newtab/', index: 6 },
    { id: 8, url: 'chrome://newtab/', index: 7 },
  ];
  assert.deepEqual(findDuplicates(tabs).sort(), [1, 3, 5]);
});

test('findIdle', () => {
  const now = Date.UTC(2026, 0, 10);
  const day = 86400000;
  const tabs = [
    { id: 1, lastAccessed: now - 5 * day },
    { id: 2, lastAccessed: now - 1 * day },
    { id: 3, lastAccessed: now - 5 * day, active: true },
    { id: 4, lastAccessed: now - 5 * day, pinned: true },
    { id: 5, lastAccessed: now - 5 * day, audible: true },
    { id: 6, lastAccessed: now - 5 * day, discarded: true },
    { id: 7 },
  ];
  assert.deepEqual(findIdle(tabs, 3, now), [1]);
});
