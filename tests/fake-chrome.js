// Minimal in-memory stand-in for the chrome.* APIs the engine uses.
export function fakeChrome({ windows = [{ id: 1, type: 'normal' }] } = {}) {
  let nextTab = 100;
  let nextGroup = 500;
  const state = { tabs: [], groups: [], windows: windows.map((w) => ({ ...w })), busy: 0, calls: [] };
  const store = { local: {}, session: {} };

  const prune = () => {
    state.groups = state.groups.filter((g) => state.tabs.some((t) => t.groupId === g.id));
  };
  const busyCheck = () => {
    if (state.busy > 0) {
      state.busy--;
      throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
    }
  };
  const area = (name) => ({
    async get(key) { return key in store[name] ? { [key]: structuredClone(store[name][key]) } : {}; },
    async set(obj) { Object.assign(store[name], structuredClone(obj)); },
  });

  const api = {
    tabs: {
      async query(q = {}) {
        return state.tabs
          .filter((t) => (q.windowId === undefined || t.windowId === q.windowId)
            && (q.groupId === undefined || t.groupId === q.groupId)
            && (q.active === undefined || t.active === q.active))
          .map((t) => ({ ...t }));
      },
      async group({ tabIds, groupId, createProperties }) {
        busyCheck();
        state.calls.push(['group', tabIds, groupId]);
        let gid = groupId;
        if (gid === undefined) {
          gid = nextGroup++;
          const windowId = createProperties?.windowId ?? state.tabs.find((t) => t.id === tabIds[0]).windowId;
          state.groups.push({ id: gid, windowId, title: '', color: 'grey', collapsed: false });
        }
        for (const t of state.tabs) if (tabIds.includes(t.id)) t.groupId = gid;
        prune();
        return gid;
      },
      async ungroup(ids) {
        busyCheck();
        state.calls.push(['ungroup', ids]);
        for (const t of state.tabs) if (ids.includes(t.id)) t.groupId = -1;
        prune();
      },
      async remove(ids) {
        const list = Array.isArray(ids) ? ids : [ids];
        state.tabs = state.tabs.filter((t) => !list.includes(t.id));
        prune();
      },
      async discard(id) { state.tabs.find((t) => t.id === id).discarded = true; },
      async update(id, props) {
        const tab = state.tabs.find((t) => t.id === id);
        if (props.active) for (const t of state.tabs) if (t.windowId === tab.windowId) t.active = t.id === id;
        return { ...tab };
      },
    },
    tabGroups: {
      async query(q = {}) {
        return state.groups.filter((g) => q.windowId === undefined || g.windowId === q.windowId).map((g) => ({ ...g }));
      },
      async update(id, props) {
        busyCheck();
        Object.assign(state.groups.find((g) => g.id === id), props);
      },
    },
    windows: {
      async get(id) {
        const w = state.windows.find((x) => x.id === id);
        if (!w) throw new Error('No window');
        return { ...w };
      },
      async getAll() { return state.windows.filter((w) => w.type === 'normal').map((w) => ({ ...w })); },
      async update() {},
    },
    storage: { local: area('local'), session: area('session') },
  };

  function addTab(url, extra = {}) {
    const windowId = extra.windowId ?? 1;
    const t = {
      id: nextTab++, url, windowId, groupId: -1, pinned: false, active: false, incognito: false,
      index: state.tabs.filter((x) => x.windowId === windowId).length, lastAccessed: Date.now(), ...extra,
    };
    state.tabs.push(t);
    return t;
  }
  function userGroup(tabIds, title) {
    const gid = nextGroup++;
    state.groups.push({ id: gid, windowId: 1, title, color: 'red', collapsed: false });
    for (const t of state.tabs) if (tabIds.includes(t.id)) t.groupId = gid;
    return gid;
  }
  const groupOf = (tabId) => state.groups.find((g) => g.id === state.tabs.find((t) => t.id === tabId).groupId);

  return { api, state, store, addTab, userGroup, groupOf };
}
