# Implementation Atomiser

A Chrome side panel for Dynamic Yield TAMs that shows how DY runs on a customer site.

This is milestone 0, the spike: a plain, live log of DY's requests, the DY cookies and the page's
DY settings for each page load. It has no checks or verdicts yet. Those come in milestone 1, and
they will read this same log.

## Load it in Chrome

Chrome 116 or later.

1. Unzip the build, or run `npm run build` (the extension is then in `dist/`).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the folder that holds `manifest.json`.
4. Pin it: the puzzle icon in the toolbar, then the pin beside Implementation Atomiser.
5. On a customer site, click the icon. The side panel opens. Click **Allow on _site_ and reload**.

To update, replace the folder's files and click the reload arrow on the extension's card in
`chrome://extensions`, then reload the customer page.

## What it reads, and where that goes

- **Requests to DY's hosts:** URL, query, body, status, timing and any `Set-Cookie`, from Chrome's
  `webRequest` API, which only observes.
- **DY cookies on the site:** names, values, Secure, expiry, and every change, plus DY cookies the
  site's own server sets.
- **Inside the page:** when `DY.recommendationContext` and `DY.userActiveConsent` are set and by
  which script, DY script tags and where they sit in `<head>`, DY cookie writes, and fetch, XHR and
  beacon calls to DY hosts with their responses.

It never calls DY or any other API itself. The log lives in Chrome's session storage for that tab,
and is cleared when the tab closes or Chrome quits. **Copy log** and **Download log** write JSON
on your own machine only. The export holds DY cookie values and event data from your browsing, so
treat it like a HAR file.

The one thing the spike can do to a page is the **scripted click** test, and only when you press
its button: it clicks the element you name, to learn whether a site accepts the clicks the
re-check will need.

## Permissions

- At install: DY's own hosts only (listed in `static/manifest.json`).
- A customer site only when you click **Allow** and confirm Chrome's prompt. It asks for the whole
  site (`*.example.com`) over https and http, because DY's cookies sit on the root domain and
  Chrome only shows an extension the cookies of domains it may read. Cookies set without Secure
  map to http, so without http they would stay hidden.
- **Stop running on _site_**, at the foot of the panel, removes that site again.

## Develop

```sh
npm ci
npm run build      # dist/
npm run watch      # rebuild on change
npm run typecheck
npm test           # node --test, no browser needed
npm run check      # all three
npm run smoke      # the build in Chrome against a stand-in shop (see below)
```

- `src/background/` service worker: watches requests and cookies, keeps each tab's log.
- `src/content/watcher.ts` runs in the page's own context from `document_start`, before DY's script.
- `src/content/bridge.ts` carries the watcher's notes to the worker.
- `src/panel/` the side panel (Preact). `summary.ts` and `view.ts` are pure and tested.
- `src/shared/dy.ts` holds everything known about DY's hosts and paths, so a change on DY's side
  is a one-file fix.
- `test/smoke/run.mjs` loads `dist/` in Chrome for Testing, opens a stand-in shop on localhost and
  checks the log and the panel. It answers DY's hosts itself, so nothing is sent to DY. It needs
  Playwright (`PLAYWRIGHT_DIR`, default the global npm folder) and a Chrome that accepts
  `--load-extension` (`CHROME_PATH`, default `/usr/bin/google-chrome`).

The `dsi-` CSS classes come from the design system, named before the tool was.

## Third-party

Preact (MIT). Inter and JetBrains Mono (SIL Open Font License 1.1; the licences ship in
`dist/fonts/`).
