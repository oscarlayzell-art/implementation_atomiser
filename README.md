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
  which script, DY script tags and where they sit in `<head>`, DY cookie writes, the answers DY's
  hosts give to fetch and XHR calls, and your own clicks (the element and a CSS selector for it,
  never what you type).

The panel opens on **Events**: page views, dpx events, recommendations, API calls and your clicks.
**All** has everything else. The log leaves out repeats that hid events on real sites:

- DY's script sets the `DY` object again hundreds of times a page. Only a new object is logged.
- Identity cookies (`_dyid`, `_dyid_server`, `_dyjsession`, `_dycnst`, `_dycst`) are logged on
  every change of value. Other DY cookies, such as `_dy_soct`, which DY rewrites hundreds of times
  a page, are logged once per page.
- CORS preflights (`OPTIONS`) are left out: each API call shows once.
- The page's own copies of requests that Chrome's request log already has are left out.

Two things that look odd but are right: DY's beacons sent as you leave a page (such as a click on
a product tile) arrive after the next page has started, and are shown on the page they came from.
And scripts the browser serves from its memory cache never reach Chrome's request log, so a
repeat visit may show `api_dynamic.js` only as a script tag and a timing note.

It never calls DY or any other API itself. The log lives in Chrome's session storage for that tab,
and is cleared when the tab closes or Chrome quits. **Copy log** and **Download log** write JSON
on your own machine only. The export holds DY cookie values and event data from your browsing, so
treat it like a HAR file.

The one thing the spike can do to a page is the **scripted click test**, and only when you press
its button. Click something on the page yourself (such as Add to basket), then press **Repeat it
as a scripted click** in the panel: it clicks the same element as a script would, and says which
DY events followed within five seconds. That tells us whether a site accepts the clicks the
re-check will need. A CSS selector box is there for elements the panel can't name.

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
- `src/content/bridge.ts` carries the watcher's notes to the worker, notes your clicks and runs
  the scripted click (`selector.ts` names the clicked element).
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
