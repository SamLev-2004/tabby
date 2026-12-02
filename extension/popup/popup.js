const $ = (id) => document.getElementById(id);

// More open tabs than this in a window and Tabby gets flustered.
const TOO_MANY_TABS = 40;

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const calm = () => reducedMotion.matches;

const PET_LINES = [
  'Purrrr…',
  'Mrrp! That tickles.',
  'Tabs and pets. My favorite.',
  'Okay, one more.',
  'Purr-fectly organized.',
  'Alright, back to herding!',
];
let petCount = 0;
let petLine = PET_LINES[0];

// What Tabby says and how the drawing is described to screen readers, per mood.
const MOODS = {
  idle: { label: 'Tabby the cat, waiting', line: () => "I'll keep your tabs tidy." },
  nap: { label: 'Tabby the cat, napping', line: () => "I'll nap until you need me." },
  herd: { label: 'Tabby the cat, concentrating', line: () => 'Herding tabs…' },
  tidy: { label: 'Tabby the cat, hopping happily', line: () => 'All tidy!' },
  worried: { label: 'Tabby the cat, looking flustered', line: (s) => (s?.tabs ? `${s.tabs} tabs! Want a hand?` : 'Something went wrong.') },
  shh: { label: 'Tabby the cat, keeping a secret', line: () => 'Everything stays right here.' },
  pet: { label: 'Tabby the cat, purring', line: () => petLine },
};

let lastStats = null;
let transientMood = null;
let transientTimer = 0;

function send(type, extra = {}) {
  return chrome.runtime.sendMessage({ type, ...extra });
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Restart a CSS animation class on an element.
function replay(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth; // force reflow so the animation starts over
  el.classList.add(cls);
}

// ---- Speech bubble: types its line out ----
let typingTimer = 0;
let shownLine = null;
function say(text) {
  if (text === shownLine) return;
  shownLine = text;
  const quip = $('quip');
  quip.setAttribute('aria-label', text);
  clearInterval(typingTimer);
  if (calm() || !text) {
    quip.textContent = text;
    quip.classList.remove('typing');
    return;
  }
  replay($('bubble'), 'pop');
  quip.textContent = '';
  quip.classList.add('typing');
  let i = 0;
  typingTimer = setInterval(() => {
    quip.textContent = text.slice(0, ++i);
    if (i >= text.length) {
      clearInterval(typingTimer);
      quip.classList.remove('typing');
    }
  }, 24);
}

function baseMood(s) {
  if (!s || s.error) return 'worried';
  if (!s.enabled) return 'nap';
  if (s.tabs > TOO_MANY_TABS) return 'worried';
  return 'idle';
}

function showMood() {
  const mood = transientMood ?? baseMood(lastStats);
  const tabby = $('tabby');
  if (tabby.dataset.mood !== mood) tabby.dataset.mood = mood;
  $('tabby-label').textContent = MOODS[mood].label;
  say(lastStats || transientMood ? MOODS[mood].line(lastStats) : '');
}

// Show a mood for a while (or until cleared with null), then fall back to the one the stats call for.
function setTransientMood(mood, ms = 0) {
  clearTimeout(transientTimer);
  transientMood = mood;
  showMood();
  if (mood && ms) {
    transientTimer = setTimeout(() => {
      transientMood = null;
      showMood();
    }, ms);
  }
}

// ---- Stat numbers count to their new value and bounce when they change ----
function setNumber(el, value) {
  const from = el.dataset.v === undefined ? 0 : Number(el.dataset.v);
  el.dataset.v = value;
  if (from === value && el.textContent !== '–') return;
  if (calm()) {
    el.textContent = value;
    return;
  }
  const start = performance.now();
  const dur = 450;
  const tick = (now) => {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - (1 - t) ** 3;
    el.textContent = Math.round(from + (value - from) * eased);
    if (t < 1) requestAnimationFrame(tick);
    else if (from !== value) replay(el, 'bump');
  };
  requestAnimationFrame(tick);
}

function render(s) {
  lastStats = s;
  if (!s || s.error) {
    $('status').textContent = s?.error ? `Error: ${s.error}` : 'Could not reach Tabby.';
    showMood();
    return;
  }
  $('enabled').checked = s.enabled;
  $('status').textContent = s.enabled ? 'Auto-grouping is on' : 'Auto-grouping is paused';
  $('status').classList.toggle('on', s.enabled);
  setNumber($('s-tabs'), s.tabs);
  setNumber($('s-groups'), s.groups);
  setNumber($('s-dupes'), s.duplicates);
  setNumber($('s-idle'), s.idle);
  $('s-idle-label').textContent = `idle ${s.idleDays}d+`;
  $('closeDuplicates').textContent = s.duplicates ? `Close ${plural(s.duplicates, 'duplicate tab')}` : 'No duplicate tabs';
  $('closeDuplicates').disabled = !s.duplicates;
  $('sleepIdle').textContent = s.idle ? `Sleep ${plural(s.idle, 'idle tab')} (frees memory)` : 'No idle tabs to sleep';
  $('sleepIdle').disabled = !s.idle;
  $('ungroupAll').disabled = !s.groups && !s.enabled;
  showMood();
}

function toast(text) {
  $('toast').textContent = text;
}

// ---- Confetti in the tab-group colors ----
function confetti(count = 22) {
  if (calm()) return;
  const host = $('pet');
  for (let i = 0; i < count; i++) {
    const bit = document.createElement('span');
    bit.className = `confetti c-${i % 5}${i % 3 === 0 ? ' round' : ''}`;
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
    const dist = 55 + Math.random() * 55;
    // CSSOM custom properties are allowed by the extension's CSP (inline style attributes are not).
    bit.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    bit.style.setProperty('--dy', `${Math.sin(angle) * dist * 0.8 - 30}px`);
    bit.style.setProperty('--rot', `${(Math.random() - 0.5) * 720}deg`);
    bit.style.setProperty('--delay', `${Math.random() * 0.12}s`);
    bit.addEventListener('animationend', () => bit.remove());
    host.append(bit);
  }
}

// celebrate: Tabby herds while the action runs (at least briefly, so it's visible) and hops when it succeeds.
async function run(button, type, message, extra, { celebrate = false } = {}) {
  button.disabled = true;
  let ok = false;
  try {
    if (celebrate) setTransientMood('herd');
    const [result] = await Promise.all([send(type, extra), celebrate ? wait(900) : null]);
    ok = !result?.error;
    render(result);
    if (message && ok) toast(message(result));
  } finally {
    if (celebrate) {
      setTransientMood(ok ? 'tidy' : null, 1900);
      if (ok) confetti();
    }
    button.disabled = false;
    render(await send('stats'));
  }
}

$('groupNow').addEventListener('click', (e) => run(e.currentTarget, 'groupNow', (r) => `Done — ${plural(r.groups, 'group')}.`, undefined, { celebrate: true }));
$('closeDuplicates').addEventListener('click', (e) => run(e.currentTarget, 'closeDuplicates', (r) => `Closed ${plural(r.closed, 'duplicate')}.`, undefined, { celebrate: true }));
$('sleepIdle').addEventListener('click', (e) => run(e.currentTarget, 'sleepIdle', (r) => `Put ${plural(r.slept, 'tab')} to sleep.`, undefined, { celebrate: true }));
$('ungroupAll').addEventListener('click', (e) => run(e.currentTarget, 'ungroupAll', () => 'Ungrouped. Auto-grouping paused.'));
$('enabled').addEventListener('change', async (e) => {
  const on = e.currentTarget.checked;
  await run(e.currentTarget, 'setEnabled', (r) => (r.enabled ? 'Auto-grouping on.' : 'Paused.'), { enabled: on });
  if (on) setTransientMood('tidy', 1600); // wakes up with a hop
});
$('openOptions').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

// ---- Petting ----
$('pet').addEventListener('click', () => {
  petLine = PET_LINES[petCount++ % PET_LINES.length];
  shownLine = null; // retype even if the same line comes round again
  setTransientMood('pet', 1700);
  if (petCount % 5 === 0) confetti(14);
});

// Hovering the privacy note makes Tabby do the "shh" pose.
$('private').addEventListener('mouseenter', () => setTransientMood('shh'));
$('private').addEventListener('mouseleave', () => {
  if (transientMood === 'shh') setTransientMood(null);
});

// ---- Eyes follow the cursor, head tilts toward it ----
let lookFrame = 0;
function look(x, y) {
  cancelAnimationFrame(lookFrame);
  lookFrame = requestAnimationFrame(() => {
    const tabby = $('tabby');
    if (x === null || calm()) {
      tabby.style.setProperty('--lx', '0px');
      tabby.style.setProperty('--ly', '0px');
      tabby.style.setProperty('--tilt', '0deg');
      return;
    }
    const r = tabby.getBoundingClientRect();
    const dx = x - (r.left + r.width / 2);
    const dy = y - (r.top + r.height * 0.4);
    const clamp = (v) => Math.max(-1, Math.min(1, v));
    tabby.style.setProperty('--lx', `${clamp(dx / 140) * 6}px`);
    tabby.style.setProperty('--ly', `${clamp(dy / 160) * 5}px`);
    tabby.style.setProperty('--tilt', `${clamp(dx / 260) * 7}deg`);
  });
}
document.addEventListener('pointermove', (e) => look(e.clientX, e.clientY));
document.documentElement.addEventListener('pointerleave', () => look(null, null));

send('stats').then(render, () => render(null));
