// Pure grouping logic: no browser APIs, no network, no side effects.
// Everything here runs locally and is unit-tested in tests/.

export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,            // auto-group as tabs open/navigate
  minTabs: 2,               // a domain needs this many tabs before it gets a group
  splitSubdomains: false,   // mail.google.com and docs.google.com in separate groups
  collapseInactive: false,  // collapse every managed group except the active tab's
  autoCloseDuplicates: false,
  idleDays: 3,              // "Sleep idle tabs" threshold
  excluded: [],             // patterns never grouped
  rules: [],                // [{ name, color, patterns: [] }] custom groups
});

// Small, offline list of two-part public suffixes so "bbc.co.uk" groups as "bbc".
// Deliberately tiny: there is no download of the full Public Suffix List (no network).
const MULTI_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'ltd.uk', 'plc.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'org.nz', 'govt.nz', 'ac.nz',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'co.kr', 'or.kr', 'co.in', 'net.in', 'org.in', 'gov.in', 'ac.in',
  'co.za', 'org.za', 'gov.za', 'ac.za',
  'com.br', 'net.br', 'org.br', 'gov.br', 'com.mx', 'org.mx', 'gob.mx',
  'com.ar', 'com.co', 'com.pe', 'com.tr', 'com.tw', 'com.hk', 'com.sg', 'com.my',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'com.ua', 'co.il', 'org.il',
  'co.id', 'or.id', 'com.ph', 'com.vn', 'com.eg', 'com.sa', 'com.pk', 'com.ng',
  // Hosting platforms where each subdomain belongs to a different owner.
  'github.io', 'gitlab.io', 'netlify.app', 'vercel.app', 'pages.dev', 'workers.dev',
  'herokuapp.com', 'web.app', 'firebaseapp.com', 'blogspot.com', 'wordpress.com',
  'substack.com', 'notion.site', 'azurewebsites.net', 'cloudfront.net', 'onrender.com',
]);

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

export function normalizeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  s.enabled = Boolean(s.enabled);
  s.splitSubdomains = Boolean(s.splitSubdomains);
  s.collapseInactive = Boolean(s.collapseInactive);
  s.autoCloseDuplicates = Boolean(s.autoCloseDuplicates);
  s.minTabs = clampInt(s.minTabs, 1, 50, DEFAULT_SETTINGS.minTabs);
  s.idleDays = clampInt(s.idleDays, 1, 365, DEFAULT_SETTINGS.idleDays);
  s.excluded = cleanPatterns(s.excluded);
  s.rules = (Array.isArray(s.rules) ? s.rules : [])
    .map((r) => ({
      name: String(r?.name ?? '').trim().slice(0, 40),
      color: GROUP_COLORS.includes(r?.color) ? r.color : 'blue',
      patterns: cleanPatterns(r?.patterns),
    }))
    .filter((r) => r.name && r.patterns.length);
  return s;
}

function clampInt(v, min, max, fallback) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cleanPatterns(list) {
  const arr = Array.isArray(list) ? list : String(list ?? '').split(/[\n,]/);
  return [...new Set(arr.map((p) => String(p).trim().toLowerCase()).filter(Boolean))];
}

export function safeUrl(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isIpOrLocal(host) {
  return IPV4.test(host) || host.includes(':') || host === 'localhost' || host.endsWith('.localhost');
}

/** "mail.google.com" -> "google.com", "news.bbc.co.uk" -> "bbc.co.uk". */
export function registrableDomain(hostname) {
  const host = String(hostname).toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (isIpOrLocal(host)) return host;
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join('.');
  const take = MULTI_PART_SUFFIXES.has(lastTwo) ? 3 : 2;
  return parts.slice(-take).join('.');
}

/** "github.com" -> "github", "docs.google.com" -> "docs.google", "bbc.co.uk" -> "bbc". */
export function shortLabel(domain) {
  if (isIpOrLocal(domain.split(':')[0])) return domain;
  const parts = domain.split('.');
  if (parts.length < 2) return domain;
  const lastTwo = parts.slice(-2).join('.');
  const suffixLen = MULTI_PART_SUFFIXES.has(lastTwo) && parts.length > 2 ? 2 : 1;
  const label = parts.slice(0, -suffixLen).join('.');
  return label || domain;
}

/** Deterministic color per domain, so "github" is always the same color. */
export function colorFor(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return GROUP_COLORS[(h >>> 0) % GROUP_COLORS.length];
}

/**
 * Pattern syntax (case-insensitive):
 *   github.com          -> github.com and any subdomain
 *   *.google.com        -> same as google.com
 *   mail.google.com     -> only that host (and its subdomains)
 *   google.com/maps     -> host match + path prefix
 *   *jira*              -> glob over the host
 */
export function matchPattern(pattern, host, path = '/') {
  let p = String(pattern).trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^\*\./, '');
  if (!p) return false;
  let pathPart = '';
  const slash = p.indexOf('/');
  if (slash !== -1) {
    pathPart = p.slice(slash);
    p = p.slice(0, slash);
  }
  p = p.replace(/^www\./, '');
  const h = host.toLowerCase();
  let hostOk;
  if (p.includes('*')) {
    const re = new RegExp('^' + p.split('*').map(escapeRe).join('.*') + '$');
    hostOk = re.test(h);
  } else {
    hostOk = h === p || h.endsWith('.' + p);
  }
  if (!hostOk) return false;
  return !pathPart || path.toLowerCase().startsWith(pathPart);
}

function escapeRe(s) {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

/** Which group a tab belongs in, or null if it should not be grouped. */
export function keyForTab(tab, settings) {
  const u = safeUrl(tab.url || tab.pendingUrl || '');
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (!host) return null;
  const path = u.pathname || '/';

  if (settings.excluded.some((p) => matchPattern(p, host, path))) return null;

  for (const rule of settings.rules) {
    if (rule.patterns.some((p) => matchPattern(p, host, path))) {
      return { key: 'r:' + rule.name.toLowerCase(), title: rule.name, longTitle: rule.name, color: rule.color, explicit: true };
    }
  }

  let domain = settings.splitSubdomains ? host : registrableDomain(host);
  if (isIpOrLocal(host) && u.port) domain = `${host}:${u.port}`;
  return { key: 'd:' + domain, title: shortLabel(domain), longTitle: domain, color: colorFor(domain), explicit: false };
}

/**
 * Plan the changes needed for one window.
 *
 * @param tabs     [{ id, url, pinned, groupId }]  (groupId -1 = ungrouped)
 * @param groups   [{ id, title, color }]           groups in this window
 * @param managed  Map<groupId, title>              groups this extension owns
 * @param settings normalized settings
 * @returns {{ adopt: {groupId,title}[], ungroup: number[], add: {groupId, tabIds}[], create: {key,title,color,tabIds}[], retitle: {groupId,title,color}[] }}
 *
 * Groups the user made (or renamed) are never touched, and neither are tabs inside them.
 * A group is recognized as ours when we remember making it, or when it looks exactly like
 * one of ours (named after the site, holding only that site's tabs). The second rule matters
 * because the remembered ids are lost when the extension reloads and change when the
 * browser restarts; without it a restored "youtube" group would get a duplicate next to it.
 */
export function planWindow(tabs, groups, managed, settings) {
  const plan = { adopt: [], ungroup: [], add: [], create: [], retitle: [] };
  const keyOf = new Map();
  for (const tab of tabs) if (!tab.pinned) keyOf.set(tab.id, keyForTab(tab, settings));

  // '' = we created it but naming it failed; it gets its name below.
  const remembered = (g) => managed.has(g.id) && (g.title === managed.get(g.id) || g.title === '');
  const owned = new Set(groups.filter(remembered).map((g) => g.id));

  // Tabs per key that we're free to group (ungrouped, or already in our groups).
  const freeCount = new Map();
  for (const tab of tabs) {
    const k = keyOf.get(tab.id);
    const gid = tab.groupId ?? -1;
    if (k && (gid === -1 || owned.has(gid))) freeCount.set(k.key, (freeCount.get(k.key) || 0) + 1);
  }
  const lookalikes = [];
  for (const g of groups) {
    if (owned.has(g.id) || !g.title) continue;
    const members = tabs.filter((t) => t.groupId === g.id);
    const keys = members.map((t) => keyOf.get(t.id));
    const first = keys[0];
    if (first && keys.every((k) => k && k.key === first.key) && (g.title === first.title || g.title === first.longTitle)) {
      lookalikes.push({ g, k: first, n: members.length });
    }
  }
  for (const { g, k } of lookalikes) {
    // Only adopt when the site has enough tabs to deserve a group anyway, so a user's
    // single-tab group that happens to be called "youtube" is never dissolved.
    const total = (freeCount.get(k.key) || 0) + lookalikes.filter((x) => x.k.key === k.key).reduce((s, x) => s + x.n, 0);
    if (k.explicit || total >= settings.minTabs) {
      owned.add(g.id);
      plan.adopt.push({ groupId: g.id, title: g.title });
    }
  }
  const isManaged = (gid) => owned.has(gid);
  const buckets = new Map();

  for (const tab of tabs) {
    if (tab.pinned) continue;
    const gid = tab.groupId ?? -1;
    if (gid !== -1 && !isManaged(gid)) continue; // user's own group: hands off
    const k = keyOf.get(tab.id);
    if (!k) {
      if (gid !== -1) plan.ungroup.push(tab.id);
      continue;
    }
    if (!buckets.has(k.key)) buckets.set(k.key, { ...k, tabs: [] });
    buckets.get(k.key).tabs.push(tab);
  }

  const qualifying = [];
  for (const b of buckets.values()) {
    if (b.explicit || b.tabs.length >= settings.minTabs) qualifying.push(b);
    else for (const t of b.tabs) if ((t.groupId ?? -1) !== -1) plan.ungroup.push(t.id);
  }

  // Two domains that shorten to the same label (github.com / github.io) get full names.
  const titleCount = new Map();
  for (const b of qualifying) titleCount.set(b.title, (titleCount.get(b.title) || 0) + 1);
  for (const b of qualifying) if (titleCount.get(b.title) > 1) b.title = b.longTitle;

  const claimed = new Set();
  const managedGroups = groups.filter((g) => isManaged(g.id));
  // Biggest buckets choose first so a group keeps the identity of most of its tabs.
  qualifying.sort((a, b) => b.tabs.length - a.tabs.length);

  for (const b of qualifying) {
    let target = managedGroups.find((g) => !claimed.has(g.id) && g.title === b.title);
    if (!target) {
      let best = null;
      let bestCount = 0;
      for (const g of managedGroups) {
        if (claimed.has(g.id)) continue;
        const n = b.tabs.filter((t) => t.groupId === g.id).length;
        const total = tabs.filter((t) => t.groupId === g.id).length;
        // Only reuse a group when this bucket is its majority, otherwise make a new one.
        if (n > bestCount && n * 2 > total) {
          best = g;
          bestCount = n;
        }
      }
      target = best;
    }

    if (target) {
      claimed.add(target.id);
      const missing = b.tabs.filter((t) => t.groupId !== target.id).map((t) => t.id);
      if (missing.length) plan.add.push({ groupId: target.id, tabIds: missing });
      if (target.title !== b.title) plan.retitle.push({ groupId: target.id, title: b.title, color: b.color });
    } else {
      plan.create.push({ key: b.key, title: b.title, color: b.color, tabIds: b.tabs.map((t) => t.id) });
    }
  }

  // Groups left with no bucket lose their tabs: those tabs were either moved into
  // another group above or already queued for ungrouping.
  return plan;
}

/** Strip the fragment so page#a and page#b count as the same page. */
export function normalizeForDuplicates(url) {
  const u = safeUrl(url || '');
  if (!u || !['http:', 'https:', 'file:'].includes(u.protocol)) return null;
  u.hash = '';
  let s = u.href;
  if (s.endsWith('/') && u.pathname !== '/') s = s.slice(0, -1);
  return s;
}

/** Tab ids to close so each page is open once. Keeps active, then pinned, then leftmost. */
export function findDuplicates(tabs) {
  const byUrl = new Map();
  for (const t of tabs) {
    const key = normalizeForDuplicates(t.url);
    if (!key) continue;
    const scope = `${t.incognito ? 1 : 0}|${key}`; // across windows, never mixing incognito
    if (!byUrl.has(scope)) byUrl.set(scope, []);
    byUrl.get(scope).push(t);
  }
  const close = [];
  for (const list of byUrl.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => Number(b.active) - Number(a.active) || Number(b.pinned) - Number(a.pinned) || a.index - b.index);
    for (const t of list.slice(1)) if (!t.pinned) close.push(t.id);
  }
  return close;
}

/** Background tabs not used in `days` days that can be put to sleep (discarded). */
export function findIdle(tabs, days, now = Date.now()) {
  const cutoff = now - days * 86400000;
  return tabs
    .filter((t) => !t.active && !t.pinned && !t.audible && !t.discarded && typeof t.lastAccessed === 'number' && t.lastAccessed < cutoff)
    .map((t) => t.id);
}
