import { DEFAULT_SETTINGS, GROUP_COLORS, normalizeSettings } from '../lib/grouping.js';

const form = document.getElementById('form');
const rulesEl = document.getElementById('rules');
const tpl = document.getElementById('ruleTpl');
const saved = document.getElementById('saved');

function addRule(rule = { name: '', color: 'blue', patterns: [] }) {
  const node = tpl.content.firstElementChild.cloneNode(true);
  const select = node.querySelector('.rule-color');
  for (const c of GROUP_COLORS) {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = c[0].toUpperCase() + c.slice(1);
    select.append(opt);
  }
  node.querySelector('.rule-name').value = rule.name;
  select.value = rule.color;
  node.querySelector('.rule-patterns').value = rule.patterns.join('\n');
  node.querySelector('.rule-del').addEventListener('click', () => node.remove());
  rulesEl.append(node);
  return node;
}

function fill(s) {
  for (const key of ['enabled', 'splitSubdomains', 'collapseInactive', 'autoCloseDuplicates']) form.elements[key].checked = s[key];
  form.elements.minTabs.value = s.minTabs;
  form.elements.idleDays.value = s.idleDays;
  form.elements.excluded.value = s.excluded.join('\n');
  rulesEl.replaceChildren();
  s.rules.forEach((r) => addRule(r));
}

function read() {
  return normalizeSettings({
    enabled: form.elements.enabled.checked,
    splitSubdomains: form.elements.splitSubdomains.checked,
    collapseInactive: form.elements.collapseInactive.checked,
    autoCloseDuplicates: form.elements.autoCloseDuplicates.checked,
    minTabs: form.elements.minTabs.value,
    idleDays: form.elements.idleDays.value,
    excluded: form.elements.excluded.value,
    rules: [...rulesEl.querySelectorAll('.rule')].map((n) => ({
      name: n.querySelector('.rule-name').value,
      color: n.querySelector('.rule-color').value,
      patterns: n.querySelector('.rule-patterns').value,
    })),
  });
}

function flash(text, isError = false) {
  saved.textContent = text;
  saved.classList.toggle('err', isError);
  clearTimeout(flash.t);
  flash.t = setTimeout(() => { saved.textContent = ''; }, 2500);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const before = rulesEl.querySelectorAll('.rule').length;
  const s = read();
  await chrome.storage.local.set({ settings: s });
  fill(s);
  const dropped = before - s.rules.length;
  flash(dropped ? `Saved. ${dropped} custom group(s) without a name or sites were removed.` : 'Saved ✓', dropped > 0);
});

document.getElementById('addRule').addEventListener('click', () => addRule().querySelector('.rule-name').focus());

document.getElementById('reset').addEventListener('click', async () => {
  const s = normalizeSettings(DEFAULT_SETTINGS);
  await chrome.storage.local.set({ settings: s });
  fill(s);
  flash('Defaults restored ✓');
});

chrome.storage.local.get('settings').then(({ settings }) => fill(normalizeSettings(settings)));
