// Renders the Tabby mascot icons (extension/icons/icon{16,32,48,128}.png) from the SVG
// sources in tools/tabby/, using a locally installed Chromium browser in headless mode.
// No npm dependencies and no network: the page is a local file with the SVGs inlined.
//
// Run: npm run icons            (auto-detects Chrome, Edge or Chromium)
//      node tools/make-icons.js "C:\path\to\chrome.exe"
//
// 48 and 128 use the full head mark; 16 and 32 use the simplified "mini" drawing,
// which keeps the three group-colored stripes but drops whiskers, collar and cheeks.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'tools', 'tabby');
const outDir = join(root, 'extension', 'icons');
mkdirSync(outDir, { recursive: true });

const SIZES = [
  { size: 16, svg: 'tabby-mini.svg' },
  { size: 32, svg: 'tabby-mini.svg' },
  { size: 48, svg: 'tabby-head.svg' },
  { size: 128, svg: 'tabby-head.svg' },
];

function findBrowser() {
  const candidates = [
    process.argv[2],
    process.env.BROWSER,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ];
  return candidates.find((p) => p && existsSync(p));
}

// Give the SVG an intrinsic size equal to the target so it is rasterized at that size
// (crisp at 16px), not drawn large and scaled down.
function svgAtSize(file, size) {
  const svg = readFileSync(join(srcDir, file), 'utf8')
    .replace(/<svg([^>]*?)\swidth="[^"]*"/, `<svg$1 width="${size}"`)
    .replace(/<svg([^>]*?)\sheight="[^"]*"/, `<svg$1 height="${size}"`);
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

const browser = findBrowser();
if (!browser) {
  console.error('No Chromium browser found. Pass its path: node tools/make-icons.js <path-to-browser>');
  process.exit(1);
}

const jobs = SIZES.map(({ size, svg }) => ({ size, src: svgAtSize(svg, size) }));
const page = `<!doctype html><meta charset="utf-8"><pre id="out"></pre><script>
const jobs = ${JSON.stringify(jobs)};
const out = {};
let left = jobs.length;
for (const { size, src } of jobs) {
  const img = new Image(size, size);
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    c.getContext('2d').drawImage(img, 0, 0, size, size);
    out[size] = c.toDataURL('image/png');
    if (--left === 0) document.getElementById('out').textContent = 'ICONS' + JSON.stringify(out) + 'ICONS';
  };
  img.onerror = () => { out.error = 'failed to load ' + size; document.getElementById('out').textContent = 'ICONS' + JSON.stringify(out) + 'ICONS'; };
  img.src = src;
}
</script>`;

const work = mkdtempSync(join(tmpdir(), 'tabby-icons-'));
try {
  const file = join(work, 'render.html');
  writeFileSync(file, page);
  const dom = execFileSync(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--user-data-dir=${join(work, 'profile')}`,
    '--virtual-time-budget=5000',
    '--dump-dom',
    pathToFileURL(file).href,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 90_000, maxBuffer: 16 * 1024 * 1024 });
  const match = dom.match(/ICONS(.*?)ICONS/s);
  if (!match) throw new Error('The browser did not return rendered icons. Try another browser path.');
  const result = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  if (result.error) throw new Error(result.error);
  for (const { size } of SIZES) {
    const png = Buffer.from(result[size].split(',')[1], 'base64');
    if (png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) throw new Error(`icon${size}.png has the wrong size`);
    writeFileSync(join(outDir, `icon${size}.png`), png);
    console.log(`wrote icon${size}.png`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
