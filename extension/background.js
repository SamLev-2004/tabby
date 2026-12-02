// Service worker: wires browser events to the engine. No network, no remote code.
import { createEngine } from './lib/engine.js';

const engine = createEngine(chrome);

async function auto(fn) {
  if ((await engine.getSettings()).enabled) fn();
}

chrome.tabs.onCreated.addListener((tab) => auto(() => engine.schedule(tab.windowId)));

chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
  if (change.url) {
    const s = await engine.getSettings();
    if (s.autoCloseDuplicates && (await engine.dedupeTab(tab).catch(() => false))) return;
  }
  if (change.url || change.pinned !== undefined || change.status === 'complete') {
    auto(() => engine.schedule(tab.windowId));
  }
});

chrome.tabs.onRemoved.addListener((tabId, info) => {
  if (!info.isWindowClosing) auto(() => engine.schedule(info.windowId));
});
chrome.tabs.onAttached.addListener((tabId, info) => auto(() => engine.schedule(info.newWindowId)));
chrome.tabs.onDetached.addListener((tabId, info) => auto(() => engine.schedule(info.oldWindowId)));

chrome.tabs.onActivated.addListener(async ({ windowId }) => {
  if ((await engine.getSettings()).collapseInactive) engine.applyCollapse(windowId).catch(() => {});
});

chrome.tabGroups.onRemoved.addListener((group) => engine.forgetGroup(group.id));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const s = engine.setSettingsCache(changes.settings.newValue);
  if (s.enabled) engine.regroupAll().catch(() => {});
});

async function boot() {
  await engine.adoptExisting();
  if ((await engine.getSettings()).enabled) await engine.regroupAll();
}
chrome.runtime.onStartup.addListener(() => boot().catch(() => {}));
chrome.runtime.onInstalled.addListener(() => boot().catch(() => {}));

const actions = {
  stats: () => engine.stats(),
  groupNow: async () => { await engine.regroupAll(); return engine.stats(); },
  ungroupAll: async () => { await engine.ungroupAll(); return engine.stats(); },
  closeDuplicates: async () => ({ closed: await engine.closeDuplicates(), ...(await engine.stats()) }),
  sleepIdle: async () => ({ slept: await engine.sleepIdle(), ...(await engine.stats()) }),
  setEnabled: async (msg) => { await engine.saveSettings({ enabled: Boolean(msg.enabled) }); return engine.stats(); },
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !actions[msg?.type]) return false; // own pages only
  actions[msg.type](msg).then(reply, (err) => reply({ error: String(err?.message ?? err) }));
  return true;
});
