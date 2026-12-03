// Drives the browser's tab and tab-group APIs from the pure plan in grouping.js.
// `api` is the `chrome` namespace (or a test double with the same shape).

import {
  normalizeSettings, planWindow, findDuplicates, findIdle, normalizeForDuplicates,
} from './grouping.js';

const BUSY_ERROR = /cannot be edited right now|user may be dragging/i;

export function createEngine(api, { debounceMs = 350, retryMs = 900, maxRetries = 6 } = {}) {
  let settings = null;
  let managed = null; // Map<groupId, title we gave it>
  const timers = new Map();
  const retries = new Map();
  const chains = new Map();

  async function getSettings() {
    if (!settings) {
      const { settings: raw } = await api.storage.local.get('settings');
      settings = normalizeSettings(raw);
    }
    return settings;
  }

  function setSettingsCache(raw) {
    settings = normalizeSettings(raw);
    return settings;
  }

  async function saveSettings(patch) {
    const next = normalizeSettings({ ...(await getSettings()), ...patch });
    settings = next;
    await api.storage.local.set({ settings: next });
    return next;
  }

  // Session storage is memory-only: cleared when the browser closes, never synced.
  async function getManaged() {
    if (!managed) {
      const { managed: obj } = await api.storage.session.get('managed');
      managed = new Map(Object.entries(obj || {}).map(([k, v]) => [Number(k), v]));
    }
    return managed;
  }

  async function saveManaged() {
    await api.storage.session.set({ managed: Object.fromEntries(await getManaged()) });
  }

  function exclusive(windowId, fn) {
    const prev = chains.get(windowId) || Promise.resolve();
    const run = prev.then(fn, fn);
    chains.set(windowId, run.catch(() => {}));
    return run;
  }

  function schedule(windowId, delay = debounceMs) {
    if (windowId == null || windowId < 0) return;
    clearTimeout(timers.get(windowId));
    timers.set(windowId, setTimeout(() => {
      timers.delete(windowId);
      regroupWindow(windowId).catch(() => {});
    }, delay));
  }

  async function isNormalWindow(windowId) {
    try {
      const win = await api.windows.get(windowId);
      return win.type === 'normal';
    } catch {
      return false; // window already closed
    }
  }

  async function regroupWindow(windowId) {
    return exclusive(windowId, async () => {
      if (!(await isNormalWindow(windowId))) return;
      const s = await getSettings();
      const m = await getManaged();
      try {
        const [tabs, groups] = await Promise.all([
          api.tabs.query({ windowId }),
          api.tabGroups.query({ windowId }),
        ]);
        const plan = planWindow(tabs, groups, m, s);

        for (const a of plan.adopt) m.set(a.groupId, a.title);
        if (plan.ungroup.length) await api.tabs.ungroup(plan.ungroup);
        for (const a of plan.add) await api.tabs.group({ groupId: a.groupId, tabIds: a.tabIds });
        for (const r of plan.retitle) {
          m.set(r.groupId, r.title);
          await api.tabGroups.update(r.groupId, { title: r.title, color: r.color });
        }
        for (const c of plan.create) {
          const groupId = await api.tabs.group({ tabIds: c.tabIds, createProperties: { windowId } });
          m.set(groupId, c.title);
          await api.tabGroups.update(groupId, { title: c.title, color: c.color });
        }
        await saveManaged();
        if (s.collapseInactive) await applyCollapse(windowId);
        retries.delete(windowId);
      } catch (err) {
        if (BUSY_ERROR.test(String(err?.message ?? err))) {
          // The user is dragging a tab; try again shortly.
          const n = (retries.get(windowId) || 0) + 1;
          retries.set(windowId, n);
          if (n <= maxRetries) schedule(windowId, retryMs);
        } else {
          console.warn('[Tabby] regroup failed', err);
        }
      }
    });
  }

  async function normalWindowIds() {
    const wins = await api.windows.getAll({ windowTypes: ['normal'] });
    return wins.map((w) => w.id);
  }

  async function regroupAll() {
    for (const id of await normalWindowIds()) await regroupWindow(id);
  }

  async function applyCollapse(windowId) {
    const m = await getManaged();
    const [active] = await api.tabs.query({ windowId, active: true });
    const groups = await api.tabGroups.query({ windowId });
    for (const g of groups) {
      if (m.get(g.id) !== g.title) continue; // only groups we own
      const want = g.id !== active?.groupId;
      if (g.collapsed !== want) {
        try {
          await api.tabGroups.update(g.id, { collapsed: want });
        } catch { /* dragging: ignore, next activation fixes it */ }
      }
    }
  }

  /**
   * After a reload or restart, re-claim groups that look exactly like ours (same rule the
   * planner uses on every pass) and forget ids of groups that no longer exist.
   */
  async function adoptExisting() {
    const s = await getSettings();
    const m = await getManaged();
    const live = new Set();
    for (const windowId of await normalWindowIds()) {
      const [tabs, groups] = await Promise.all([api.tabs.query({ windowId }), api.tabGroups.query({ windowId })]);
      for (const g of groups) live.add(g.id);
      for (const a of planWindow(tabs, groups, m, s).adopt) m.set(a.groupId, a.title);
    }
    for (const id of [...m.keys()]) if (!live.has(id)) m.delete(id);
    await saveManaged();
  }

  async function ungroupAll() {
    await saveSettings({ enabled: false }); // otherwise auto-grouping would redo it at once
    await adoptExisting(); // include our groups from before a restart
    const m = await getManaged();
    for (const g of await api.tabGroups.query({})) {
      if (m.get(g.id) !== g.title) continue;
      const tabs = await api.tabs.query({ groupId: g.id });
      if (tabs.length) await api.tabs.ungroup(tabs.map((t) => t.id));
    }
    m.clear();
    await saveManaged();
  }

  async function closeDuplicates() {
    const ids = findDuplicates(await api.tabs.query({}));
    if (ids.length) await api.tabs.remove(ids);
    return ids.length;
  }

  async function sleepIdle() {
    const s = await getSettings();
    const ids = findIdle(await api.tabs.query({}), s.idleDays);
    let n = 0;
    for (const id of ids) {
      try {
        await api.tabs.discard(id);
        n++;
      } catch { /* some tabs cannot be discarded */ }
    }
    return n;
  }

  /** Auto-close: a tab that just navigated to a page already open elsewhere. */
  async function dedupeTab(tab) {
    if (tab.pinned) return false;
    const key = normalizeForDuplicates(tab.url);
    if (!key) return false;
    const all = await api.tabs.query({});
    const other = all.find((t) => t.id !== tab.id && t.incognito === tab.incognito && normalizeForDuplicates(t.url) === key);
    if (!other) return false;
    if (tab.active) {
      await api.tabs.update(other.id, { active: true });
      await api.windows.update(other.windowId, { focused: true });
    }
    await api.tabs.remove(tab.id);
    return true;
  }

  async function stats() {
    const s = await getSettings();
    const tabs = await api.tabs.query({});
    const groups = await api.tabGroups.query({});
    return {
      enabled: s.enabled,
      tabs: tabs.length,
      windows: new Set(tabs.map((t) => t.windowId)).size,
      groups: groups.length, // every group you can see, including ones you made yourself
      duplicates: findDuplicates(tabs).length,
      idle: findIdle(tabs, s.idleDays).length,
      idleDays: s.idleDays,
    };
  }

  function forgetGroup(groupId) {
    if (managed?.delete(groupId)) saveManaged().catch(() => {});
  }

  return {
    getSettings, setSettingsCache, saveSettings, schedule, regroupWindow, regroupAll, applyCollapse,
    adoptExisting, ungroupAll, closeDuplicates, sleepIdle, dedupeTab, stats, forgetGroup,
  };
}
