# Tabby: private auto tab groups

A browser extension that keeps your tab bar tidy by grouping tabs by site, with no
tracking and no network access at all.

Works in Chromium browsers: **Chrome, Edge, Brave, Vivaldi, Opera** (version 121+).

## What it does

- **Auto-groups tabs by site.** Once two or more tabs from the same site are open (adjustable),
  they're put in a named, color-coded group (`github`, `wikipedia`, …). Groups update as you
  browse. When a site drops below the threshold, its group dissolves.
- **Custom groups.** Combine sites into one named group, e.g. *Work* = `github.com`,
  `*.atlassian.net`, `slack.com`. Patterns support subdomains, `*` wildcards and paths
  (`google.com/maps`).
- **Never-group list** for sites you want left alone.
- **Respects your own groups.** Groups you make yourself are never touched. Renaming one of
  Tabby's groups makes it yours, so it's never changed again. Pinned tabs are never grouped.
- **Optional:** separate subdomains (`mail.google.com` vs `docs.google.com`), and collapse
  every group except the one you're in.

### Hygiene tools (popup)
- **Close duplicates**: one click closes repeated copies of the same page (ignoring `#anchors`).
  Optionally do it automatically: opening an already-open page switches to the existing tab.
- **Sleep idle tabs**: unloads tabs you haven't used in N days to free memory (they stay in
  the tab bar and reload when clicked).
- **Ungroup all & pause**: removes Tabby's groups and turns auto-grouping off.

## Privacy

Tabby is designed to be fully private:

| | |
|---|---|
| Network | **None.** No host permissions, no content scripts, and the extension's Content Security Policy sets `connect-src 'none'`, so the extension can't make a request even by mistake. The e2e test verifies a `fetch` is blocked. |
| Tracking / analytics | None. No accounts, no telemetry, no third-party code, no dependencies. |
| What's stored | Your settings, in `chrome.storage.local` on this device only (**not** `storage.sync`, so nothing goes to your browser account). The ids of groups Tabby made are kept in `chrome.storage.session`, which is memory-only and cleared when the browser closes. Your browsing history and tab URLs are never stored. |
| Permissions | `tabs` (read tab addresses to decide groups), `tabGroups` (create/update groups), `storage` (settings). |
| Web pages | Can't talk to the extension: no `externally_connectable`, and messages from anything but its own pages are ignored. |

The whole extension is under 900 lines of plain JavaScript in [`extension/`](extension/), so you can
read all of it.

## Install (unpacked)

1. Open your browser's extensions page: `chrome://extensions`, `edge://extensions` or
   `brave://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick the [`extension`](extension/) folder.
4. Pin Tabby to the toolbar to reach the popup. Settings are under the popup's **Settings** link.

Your existing tabs are grouped as soon as it's installed. Turn the switch in the popup off to pause.

To make a `.zip` for the Chrome Web Store / Edge Add-ons:

```powershell
Compress-Archive -Path extension\* -DestinationPath tabby.zip -Force
```

## Development

No dependencies. Requires Node 20+ for the tests.

```powershell
npm test
```

```powershell
node tests/e2e/run-e2e.js "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
```

- `npm test`: unit tests for the grouping logic plus engine tests against an in-memory fake
  browser (`tests/fake-chrome.js`).
- `tests/e2e/run-e2e.js`: loads the real extension into a headless browser with a throwaway
  profile, opens tabs (every hostname resolves to a local test server, so nothing leaves the
  machine) and checks grouping, the popup, the settings page and the network block. Use Edge or
  Chromium; recent branded Chrome builds ignore `--load-extension`. Set `E2E_SHOTS=<dir>` to
  save screenshots of the popup and settings page.
- `npm run icons`: regenerates the Tabby icons from the SVG sources in `tools/tabby/`
  (`tools/make-icons.js`, no npm dependencies; it renders with a locally installed Chrome, Edge
  or Chromium in headless mode. Pass a browser path as an argument to pick one).

### Layout

```
extension/
  manifest.json        MV3 manifest: permissions + strict CSP
  background.js        service worker: wires tab events to the engine
  lib/grouping.js      pure logic: domains, patterns, group planning, duplicates, idle
  lib/engine.js        applies plans through chrome.tabs / chrome.tabGroups
  popup/               toolbar popup (Tabby the mascot, stats + hygiene buttons)
  options/             settings page
  ui/base.css          shared styles (light + dark)
  icons/
tests/                 node:test suites + e2e runner
tools/make-icons.js    renders extension/icons from tools/tabby/*.svg
tools/tabby/           Tabby mascot SVG sources (head mark + simplified 16/32 px drawing)
```

### How grouping decides

For each window, `planWindow()` in `lib/grouping.js` maps each unpinned web tab to a key:
a custom-group rule if one matches, otherwise the site's registrable domain (`mail.google.com`
→ `google.com`, `news.bbc.co.uk` → `bbc.co.uk`, using a small built-in suffix list). Keys
with enough tabs get a group. Existing Tabby groups are reused, new ones created, and groups
that are too small dissolved. Tabs inside groups you own are skipped entirely. Updates are
debounced and retried if you're mid-drag.
