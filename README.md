# Implementation Atomiser

A Chrome side panel for Dynamic Yield TAMs that shows how DY runs on a customer site.

This is phase 2. Since 0.6.0, **Open** reads a customer's HAR (or a log the Atomiser saved) in
the panel, so every page reads a site you can't browse yourself, and from 0.6.3 the panel offers a
one-page guide that tells the site's developers how to record one; see
[Opening a HAR or a saved log](#opening-a-har-or-a-saved-log). From 0.6.6, **Share** on Go-live
QA and Home hands the results to the site's team as an email, tickets, a report or a brief for
their AI coding assistant; see [Sharing results with the site's team](#sharing-results-with-the-sites-team).
From 0.7.1, each tab's journey on a site is kept as an **earlier visit** when the tab closes, in
incognito windows too; see [Earlier visits](#earlier-visits). From 0.7.3, Go-live QA keeps each
run, lets the account manager set priority, mark fixes done or leave them out of what's shared,
and compares the next run with the last to show what the site's team fixed. From 0.7.8, a saved
run can be **replayed**: the tool repeats its journey in a window of its own as a new visitor and
saves the replay as the next run, so that comparison fills itself in (this replaces the separate
Re-check page); see [Replaying a QA run](#replaying-a-qa-run). **New visitor** clears the site's
cookies and storage. It comes on top of the **Home** dashboard, the go-live **QA** journey,
the **Errors** page, six pages of checks (**Setup**, **Context**, **Events**, **API calls**,
**Experiences** and **Identity**) and the **Log** from the spike. Every check reads the same per-tab log, so the checks run the
same way on a live tab, an exported log and the test logs. Each check says **as expected**,
**differs** (with the next step from the check catalogue), **not known yet** or **doesn't apply**.
There are no severities yet. Checks compare DY with DY: the context with the events and page
views DY received, and the IDs and decisions in API calls with DY's cookies and Choose answers. Facts read from the page, such as its breadcrumb, are shown for reference only.

## Load it in Chrome

Chrome 116 or later.

1. Unzip the build, or run `npm run build` (the extension is then in `dist/`).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the folder that holds `manifest.json`.
4. Pin it: the puzzle icon in the toolbar, then the pin beside Implementation Atomiser.
5. On a customer site, click the icon. The side panel opens. Click **Allow on _site_ and reload**.

To update, replace the folder's files and click the reload arrow on the extension's card in
`chrome://extensions`, then reload the customer page. Loading a new build's folder with **Load
unpacked** works too. Either way your saved data (QA runs, earlier visits, test logins, fix
triage) stays: the manifest's fixed `key` gives every build the same extension ID
(`agiipaodojigbdmlofjmlngpjllapcce`), and Chrome keeps saved data by that ID. Don't press
**Remove** on the card: that deletes the saved data. To move it to another computer, use **Back up**
and **Restore** under Saved data on Home. `npm run zip` makes the build zip, whose top folder is
always `implementation-atomiser`.

## The pages

The rail on the left appears once the panel is watching a page, or reading a file. A green dot on
the logo means it is watching; a file badge, that it is reading a file. A violet dot on a page's icon counts the checks there that differ and that you
haven't opened yet; the toolbar icon shows their total for the tab. A dot says where to look, not
how bad it is: it clears when you open the page, and comes back for a new finding (a new error,
say), not for the same one again. The eye at the foot of the rail masks IDs (below).

**Home** is the dashboard for the page load shown. A header of facts: the page, the section ID and
data centre, the page type DY was told and when, the setup found, and counts of events, API calls
and errors on this load. Then five answers, each opening the page that explains it:

- **Is DY installed?** Both scripts loaded, how long each took, where the snippet sits.
- **Does DY know this page?** The context type, with its SKU or the cart's size.
- **Is it tracking?** Page views and events on this load.
- **Is it personalising?** Campaigns served by the script, by Choose in the browser, or chosen on
  the customer's server; or every Choose came back NO_DECISION.
- **Is anything broken?** Errors from DY's code, DY requests that failed or were blocked, or a
  page Content Security Policy that blocks DY.

Each answer shows the first check that differs (the catalogue's High-confidence checks first),
else what it rests on. Below them, what this page type is checked for: on a product page the
first Add to Cart against the page's SKU, its value and where the product sits in the category
map; on a category page the path DY got; on a cart page the cart context against Sync Cart and the
adds in this visit; on the home page its context, page view and campaigns. A Purchase leads
whenever one fires: value, currency, cart lines and transaction ID, each checked DY against DY.
Last, `_dyid` against `_dyid_server`, the time it has left, and whether the server set it on this
load.

**QA** is the go-live journey. Clear the site's cookies in Chrome, click **Start the QA journey**,
then browse: the home page, a category, a product you add to the cart, the cart, a test order and a
login. It watches only: you browse and place the test order yourself. Eight steps tick as the
tool sees each pass, plus an optional ninth, and only what happens after the start counts:

- **Home, Category, Product, Cart, Confirmation, Login or signup:** the context, events and
  checks each of those pages is judged by on its own page (a product page wants an Add to Cart
  with the page's SKU and a numeric value; the confirmation wants `purchase-v1` with a
  `uniqueTransactionId` and cart lines that match what was added).
- **Identity:** `_dyid_server` set by the server on every page load, Secure, with `_dyid`'s value
  and about a year to run.
- **Consent:** `DY.userActiveConsent` set before `api_static.js`, and `_dyid_server` gone after
  consent is withdrawn in the site's banner.
- **API engagement** (optional, from 0.7.3): a click on content a Choose call picked, followed
  within 10 seconds by a CLICK or SLOT_CLICK naming it. It counts only once you've tried it. With
  no Engagement from the browser it reads **Tried, DY saw nothing** and asks you to check DY's API
  logs for the visitor's dyid; mark the click on the API page (found there or not) and the step
  ticks or differs to match. From 0.7.5 the mark reaches what's shared: not in the logs is a fix
  ("Report clicks on API campaigns with SLOT_CLICK or CLICK"), found there a line under what's
  working, and until you mark it the Fixes tab asks you to check before sharing.

A step that differs says what, with a link to the page load that showed it. A step you tried that
DY saw nothing of reads **Tried, DY saw nothing** rather than **Not seen yet**, and says whether
DY's scripts ran there: a login or sign-up form sent with no Login or Signup event, an Add to cart
(basket, bag) button clicked with no Add to Cart, a home, cart or order-confirmation address opened
without the matching context or Purchase, consent turned down in the site's banner while
`DY.userActiveConsent` stayed true, or (from 0.7.22) the banner accepted while DY was never told. It waits 10 seconds, or for the next page load, before saying
so. The Identity step leads with a plain sentence: what is right, then each thing that differs
(with why the server must set `_dyid_server`: Safari keeps a cookie a script writes for 7 days at
most). A step that doesn't
apply (a site without logins, say) can be skipped and leaves the count. **Copy the checklist**
copies every step and what differs as plain text, for the go-live sign-off. The journey stays with
the tab until **End the journey**, and its progress shows on Home.

From 0.7.3, **End the journey** keeps the run: its steps, its fix list and which checks it saw
pass, for the site, in Chrome's local storage (the last 10 runs, incognito included). QA then shows
the run with **Start the next run**, and **Runs on this site** opens an earlier one. QA has two
tabs, **Steps** and **Fixes**. On Fixes the account manager sets each fix's priority (High,
Medium, Low; none until you set one), marks it **Done**, or **Leaves it out** of what is shared;
**Open again** and **Include again** undo them. These choices are kept per site.

A run started after a saved one is compared with it as it goes: a fix is **Fixed** only when this
run saw its check pass (on the same page, for a page's context or page views) and the fix is gone;
**Still there**, **New in this run**, or **Not re-tested yet** (with what to do to re-test it)
otherwise.

From 0.7.5, QA's Share also carries what the steps caught: a step tried with nothing reaching DY
(**Tried, DY saw nothing**, such as a login with no Login event) is a fix worded for that step,
and a step that differs on a check no other fix closes gets that check's fix. Questions for the
site's team (such as which calls its server makes) go out only once you click **Ask them** on the
Fixes tab; Share says how many it held back. The fix list judges the page context on every page
load, not only the last one Context shows, and after you opt out in the consent step, Identity
judges `_dyid_server` as it was just before the opt-out removed it. A fixed fix is marked done by itself; a done fix seen again opens again. A run whose
tab closed (or Chrome quit) before End is kept from that tab's earlier visit, and joins the runs
the next time the panel shows the site. The code is `src/checks/qa-runs.ts` (pure) and
`src/panel/qa-store.ts`.

From 0.7.6, QA's Share menu has **Copy validation ticket**, for DY's QA team: the implementation
validation request as `* Field: value` lines, the format pasted into a Jira description (rich text
pastes as a list). What the run shows is filled in: section and its admin link, site, locale,
script implementation (GTM with its container, direct in head, or DY's Shopify app, recognised by
its theme extension or its `_dy_minicart` settings), standard events, SPA, Active Cookie Consent
(`DYO.sectionFeatures.ACTIVE_CONSENT`, now read on each page), ITP, languages (the context's `lng`
and the page's hreflang links), environment from the host name, and the QA result. Its best
readings end with **[check]**; what a run can't show starts with **[Add yourself]** (account
name, billing, product feed issues, purchase credentials). The site's saved test login goes into
this ticket only, as it is copied: never into a saved run or any other output. A saved run keeps
its ticket. The code is `src/checks/validation-ticket.ts`.

The **Login or signup** step shows the site's test login (kept in this browser only; saved from the
step if there's none) with Copy buttons and **Fill the sign-in form**, which types it into the
form on the page and leaves the site's own sign-in button to you. **API engagement** now comes
before **Consent**, as DY sends nothing once consent is withdrawn. A page context that sends
SKUs as numbers (such as the basket's) is a fix of its own, no longer a watch-out under the
snippet fix.

From 0.7.7, a saved run can be deleted from **Runs on this site** (Delete, then Delete run to
confirm); a deleted run's start is kept in `qaRunsDeleted:<site>` so a closed tab's visit doesn't
bring it back. Active Cookie Consent is read from `DYO.sectionFeatures.ACTIVE_CONSENT.enabled`
(DY's script gives an object; a bare boolean is read too). After an opt-out, Identity shows one
set of `_dyid_server` rows, as the cookie was before it, with **Removed on opt-out** last.

**Errors** is about the page load shown, with counts for the earlier ones in the tab:

- **Errors from DY's code:** `console.error` calls from DY's scripts, and uncaught errors and
  unhandled rejections whose stack names a DY file. Chrome hides the details of errors in scripts
  from other hosts unless the host allows it, so those are counted apart: they can't be told from
  DY's.
- **DY requests that went wrong:** an error status, a network error, an answer the browser kept
  from the page (CORS), or a request the page's Content Security Policy blocked. A fetch that
  failed and the promise rejection it caused are one problem, counted once.
- **The page's Content Security Policy:** the policy in the page's headers and `<meta>` tags
  against what DY's docs list: `https://*.dynamicyield.com` in `connect-src`, `script-src` (with
  `'unsafe-inline'` and `'unsafe-eval'`), `style-src` (with `'unsafe-inline'`) and `img-src` (with
  `data:`), and the API's host in `connect-src` when the page calls Choose from the browser. A
  policy that relies on a nonce, a hash or `'strict-dynamic'` is "not known": DY's scripts then
  need the page's nonce, which only the customer's code can give them.
- **Engagements waiting:** what DY kept in `_dyrc` or `_dybatch` to send again after a request
  failed.
- **Speed:** for the last ten page loads, when each DY script started and how long it took (or
  that Chrome had it in memory), and when the first Choose went out and how long it took. Timings
  are shown, not judged.

Each error and failed request has **Copy note**: what was seen, what DY expects, the evidence
with its time and URL, and the page, for a ticket or an email to the customer.

## Replaying a QA run

From 0.7.8 there is no Re-check page: re-checking a site after its developers change something is
a replay of a saved Go-live QA run.

- **Each QA run keeps its journey**: the pages you opened (once each, in order), the cookie banner,
  each Add to Cart with the choices made just before it (such as a size), clicks DY answered
  within 2 seconds, clicks on content Choose picked, the sign-in (as the fields to fill, never
  what you typed) and withdrawing consent (with the clicks on the way, such as Cookie settings).
  The test order is kept as a hand-over, never as a click. The saved run's card lists the steps
  under **What the replay repeats**; × leaves a step out of the next replay.
- **Replay this run** opens a window of its own beside the panel, as a new visitor unless you
  untick it, and repeats the steps. Your own tab stays where it is, and the QA page follows the
  replay's window.
- **It never places an order**: at the test order it stops on the cart and hands over (**I placed
  it, carry on** or **Skip the order**; skipped, Confirmation is left out). It never opens a
  checkout page itself, never clicks a button that places or pays for an order, and never clicks
  anything on a page that takes card details.
- If a button can't be found, or the page ignores the scripted click, the replay pauses and asks
  you to click it in its window, then learns the new button for the next replay. At a bot check
  or CAPTCHA it hands over to you. A sold-out product is swapped for another in the same category.
  **Stop** ends it; a paused replay's tab shows **!** on the toolbar icon.
- **The replay is saved as the next run** (marked "replay of" in Runs on this site), so **Since
  the last run** shows what's Fixed, Still there, New or Not re-tested yet, and fixes it confirmed
  are marked done. Runs saved before 0.7.8 have no journey: run once by hand to replay from then on.
- **Test login:** kept on QA's Login step for the site's test account. It is kept in this browser
  alone (Chrome's local extension storage), never synced, never in an exported log or a saved run,
  masked on screen, with copy buttons. The replay signs in with it. Test accounts only.
- **New visitor** (on **Home**, and on the QA start card as **Start as a new visitor** or **Start
  as I am**) clears the site's cookies, local storage, IndexedDB, caches and service workers
  (Chrome clears cookies for the whole registrable domain, storage on each address the journey
  opened), and the tab's session storage, then opens the page again. The page leaves the tab
  first, so it can't write the old visitor back as it unloads. DY's own sites, such as its admin,
  are left alone. Another tab still open on the site can write the old `_dyid` back: the panel
  says when the reloaded page still sent one. In an incognito window (from 0.7.1) the site's
  cookies are also removed from that window's own cookie store, and its local storage, IndexedDB
  and caches are cleared from inside the page before it leaves, since Chrome's reset may only reach
  the normal profile. The journey so far is kept as an earlier visit first.
- **Incognito:** a replay started from an incognito window opens an incognito window of its own
  (from 0.7.1), with that window's cookies. Saved runs and the test login are in the extension's
  local storage, which incognito windows share, so a new incognito window has them all.

**Masking** (the eye on the rail, on Home and on Identity) hides the visitor's IDs, DY cookie
values, CUIDs, hashed emails, order numbers and DY's decision and slot IDs wherever the panel shows them, and in
copied notes, for screen sharing on customer calls. It stays on until you turn it off. The
exported log is never masked: it is the evidence.

**Setup** is about the page load shown (the newest one the watcher saw start):

- The section ID with a link that opens it in DY's admin, the data centre (a section ID starting
  with 9 is EU, 8 is US) and whether every DY host matches it.
- **Snippet position:** where DY's first script sits in `<head>`, scored by what the page puts in
  front of it. DY's own tags, the context and consent scripts, and the page's meta and title
  don't count against it. Anywhere in the head works; higher is better.
- **How it loads:** both scripts found and loaded; in the head; preconnects for `cdn`, `st` and
  `rcom` above the scripts; the context set before `api_dynamic.js` runs; plain script tags, not
  `async` or `defer`; in the page's HTML, not added by a script such as a tag manager (one anywhere on the
  stack counts, such as Google Tag Manager running a custom HTML tag, named with its container
  ID); each script once with one section ID, naming who added each copy and whether every copy
  ran; `DY` and `DYO` on the page once DY's scripts have run (a tag manager can add them after
  the page's load event, so the watcher looks again a second after they run). Click a row for
  what the log showed.
- A load timeline (ms from the page start) and each script's status, size and time.

**Context** leads with the whole site, then the page shown (from 0.6.5):

- **Context on this site:** a headline ("Set well on 3 of 4 page types"), a line for each page
  type whose latest page differs and for page loads where DY's scripts ran but the page set no
  context, then who set it (and on how many page loads), when against `api_dynamic.js` (how far
  ahead), whether DY ever set `OTHER` itself because a page gave it no context (Fallback), whether it stayed steady and, on a single-page site,
  whether it followed the URL.
- **Page types:** a tile each for HOMEPAGE, CATEGORY, PRODUCT and CART (and a slim row for OTHER,
  POST, any other type and "No context" once seen) with the status of the latest page of that type,
  one line on it, its time and path, and how many of that type there were (or how many differed,
  when the latest passes). Each page of a single-page site counts on its own: a check about one
  moment (a page view, an Add to Cart, a URL change) goes to the page it happened on. Tap a tile to
  open that page below, with Back to this page.
- **This page:** its checks in one card: timing as one line when all is as expected ("Set 215 ms
  before api_dynamic.js, once. One page view."), with the run order in ms behind **Timeline**;
  format as one line; each signal. A check that differs opens with its next step. Then the context
  as code, with a value that differs underlined. The category map shows on category and product
  pages; the page's own facts and every context change in the tab are folded.
- **Steady while a page loads:** the page shown stays the last one until the new page's context is
  seen, under a "Checking /path" strip. Checks that can't change (format, and set before the
  scripts once they ran) show at once; the rest say Checking until the load settles: the page has
  loaded (or 4 s passed), DY's page view went out (or 4 s passed), and the context and page views
  have been still for 2 s (about 4 s after the request on real sites). The summary, the dots and
  the toolbar count change only then. A page load the watcher didn't see start gets a notice on
  every page ("Reload to check it") instead of the whole panel turning into Reload.

The checks behind it:

- **Timing:** when the page set the context, when DY's scripts ran, each uia page view
  and each Add to Cart, Sync Cart or Purchase, in ms from the page start. Then whether the context
  was set before `api_dynamic.js` ran, by the page and not as an `OTHER` from DY (or to nothing,
  such as a tag manager's empty variable; nor emptied later, so that DY's next page view carried
  `OTHER`), and once while the page loaded. DY's script reads the
  context when it runs, so values the page replaced before then are no switch: DY reads only the
  last, and the format checks judge only what DY read. A change after the page loaded (a mini
  cart, a single-page route) is fine and listed: DY counts each change as a page view. But a
  change within 2 s of the one before, with no click of yours between, differs: no visitor moves
  that fast, so something set the context again (often a placeholder such as OTHER, then the real
  one), and DY counted a page view for each. On a
  single-page site, the context should change within 2 s of each new URL: a later change is
  named with how late it came, and a URL the page left (or the log ends on) within those 2 s
  isn't judged.
- **Format:** the type is one of DY's page types in capitals; data is an array of strings, with
  one SKU on a product page, the full path on a category page and the cart's SKUs (or `[]`) on a
  cart page; `lng`, when sent, is text. Any value works if it matches the product feed's locale
  (`en`, `de`, `en_GB`), which the tool can't see; a customer sending `en` or `de` does so on
  purpose, so it is only shown as information (DY's localisation for Variations needs `en_GB`). The site summary notes the `lng`
  sent, and when it changes between pages.
- **Against DY's other signals:** every page view carried a context the page set; each Add
  to Cart on a product page sent the product context's SKU (even where the page switches to a CART
  context as it adds); each Add to Cart reached DY before the next page context did, because DY
  credits an event to the campaigns of the context it last received; a cart context matches the
  cart DY's events show: Sync Cart, else the cart the last Add to Cart listed (items from earlier
  visits included) plus each add and Remove from Cart since, else the SKUs added in this visit, and
  any item a later event's cart lists that nothing added in between; on a single-page site, the
  context changed with each URL change.
- **Category map:** the category paths DY received as you browse, as a tree, with each product
  page opened from them. For reference (folded), the page's breadcrumb (from its structured data,
  else its breadcrumb nav) and `<html lang>`. Then every context in the tab, newest first (folded).

**Events** lists every dpx event and uia page view in the tab, newest first, grouped by page load,
with filters for dpx, uia and Differs. **Custom** hides the site's own events (dpx events with no
dyType) and is remembered; a hidden custom event that differs still shows under Differs and in a
note at the foot of the page. Open a row for each property as sent, what was checked, the
next step, and the raw request. The suggested version 1 events are checked against DY's schemas:

- **Add to Cart:** value, productId (a string), quantity and the optional cart are there and of the
  right type (numbers not sent as text); value is price times quantity of the items added, not the
  whole cart; productId is the product page's SKU; quantity is 1 or more; DY got it before the
  next page context (an in-place switch to CART, or the next page's page view), or DY credits the
  wrong campaigns. A context the page sent before your click (a variant you picked) is the event's
  own; one sent between your click and the event is the next. Across the visit, how many did,
  and the closest call.
- **Purchase:** uniqueTransactionId sent, at most 64 characters, and one Purchase per order; value
  against the cart's items (shipping, tax or a discount can explain a difference, so that one is
  "not known"); every SKU in the cart was added in this visit or listed by an earlier cart event (an
  Add to Cart lists the whole cart, items from earlier visits included).
- **Sync Cart:** value is the whole cart; SKUs added or listed earlier in this visit; sent on every page load once
  the site sends it at all.
- **Login, Signup, Newsletter, Identify User:** a CUID, without `/` and at most 250 characters,
  and one CUID type across the visit. From 0.7.19 `hashedEmail` stands in for the CUID: the SHA-256
  of the visitor's email, which the tool can't know, so it checks the shape (64 lowercase hex
  characters) and flags a plain email, upper-case hex or the wrong length.
- For every event: the same event sent twice within a second, and requests that never reached DY.
  Page views: one per page load and per context change, never several at once: a page view sent
  within 2 s of the one before, with no click of yours between, differs, and the page load says
  how many came in that burst. Revenue events: one currency throughout.
  Custom events are listed with their properties, unchecked.

**API calls** lists the Experience API calls the browser made in the tab (Choose, Engagement and
any other) and checks them against the identification setups DY supports. It opens on one card for
the visit (a headline, a line for each issue, then one line each for IDs, cookies, clicks, answers
and the server question, with every check, its fix and Copy note folded, and a link to DY's API
logs for the section), then **This page**: the newest page with calls. Each Choose reads as a few
lines (what came back, the IDs sent, the cookies returned); its campaigns, ID and cookie tables and
the raw request and response fold behind one row, and a table opens by itself when something in it
differs. Your click on content Choose picked and the CLICK or SLOT_CLICK that reported it share one
card. Earlier pages are one line each, newest first: tap one to open it in the same place, and
**Back to this page** returns; a page that loads meanwhile shows as a notice instead of moving the
view. Script first, a `_dyjsession` Choose returned that the site leaves alone is DY's script's to
keep, not a finding. Cookie reads that name other IDs than the ones Chrome reported setting (an
incognito tab's cookies read from the profile's store, as builds before 0.6.2 did) are left out.

Where each API campaign sits on the page: as a Choose answer arrives, the bridge reads what it
will show (each recommended product's page, image and name from `productData`; a custom code
campaign's text of 12 characters or more, its links and images) and looks for them in the page for
10 seconds. The Choose card then says "On the page: 6 of 8 products, in #recs … div.grid", or what
text it matched, or that it wasn't found. **Show on page** scrolls the tab to it and outlines it
for 3 seconds with a box of the extension's own; nothing on the site changes. Any tab can send the
same `show-on-page` message with a CSS selector instead. A click with no CLICK or SLOT_CLICK from
the browser waits 10 seconds, then turns amber with how to check DY's API logs (the logs link, the
visitor's `dyid` with Copy for the filter, the click's time) and **Found it in the logs** / **Not
in the logs**; the mark is kept in the panel per site, `dyid` and click, and the visit card counts
clicks still to check. A click on DY's content usually opens the next page, so **Your click on the
last page** shows its result at the top of the new page until your next click or page.

- **Setup found:** script only; script + API, with Choose first (the first Choose went out before
  DY's script ran) or script first; API only; script + API with Choose not in the browser
  (Engagement calls only); or script + API with Choose on the server (the page held a Choose
  decision's IDs that no Choose in the browser returned; "server too" when the browser calls
  Choose as well). The order is read per page load, from when the first Choose went out and when
  `api_static.js` ran. A link opens the identity flow.
- **Across this visit:** calls send `dyid`, `dyid_server` and the session's `dy` whenever the
  cookies exist (none on a first visit is fine); the values match `_dyid`, `_dyid_server` and
  `_dyjsession` on the page at that moment; every call names one device; the cookies each Choose
  answer returned are on the page afterwards with their `maxAge`; each CLICK or IMP engagement
  names a `decisionId`, and each SLOT_CLICK a `slotId`, that a Choose answer in this visit
  returned, or one the page got from the customer's server; every call answered with success;
  your clicks on content Choose picked were followed by a CLICK or SLOT_CLICK naming it (when
  none left the browser, "not known": the customer's server may report them). Where the site
  keeps the IDs in its data or its own answers rather than on the tiles, a click counts by the
  product it opened: a route change or page load right after it set a PRODUCT context whose SKU a
  slot this route got named, and a SLOT_CLICK for any slot of that product counts as reported.
  When no click can be placed either way, the check says whether any CLICK or SLOT_CLICK left
  the browser at all. Then signs that
  Choose also runs on the customer's server: the page holding a decision's or slot's IDs that no
  Choose in the browser returned, a first-visit page response that sets `_dyid_server` or
  `_dyjsession`, `_dyjsession` set by `Set-Cookie`, or engagements naming IDs no Choose in the
  browser returned. A server's calls never reach the browser, and can leave none of these marks,
  so that check is "not known" with or without signs, with what to ask the customer.
- **Each page load:** with Choose first and new IDs, whether `_dyid_server` and `_dyjsession` were
  set before DY's script ran and the script kept `_dyid` equal to the `_dyid_server` Choose
  returned; with more than one Choose sent without IDs, whether DY returned one visitor or
  several; and whether every campaign came back NO_DECISION (not known rather than differs when
  the visitor's bucket is in the global control group).
- **Chosen on the server:** each decision whose IDs the page held without a Choose in the browser
  returning them: its variation, the products (SKUs) for recommendations, and where the page held
  them (an element, or one of the site's own answers). DY's decision IDs are base64 of one
  MessagePack array, and its slot IDs two of them joined by `*` (the second is the decision's), so
  they are recognised by shape, and a decision must also name its variation IDs where DY's IDs
  keep them today (other long base64, such as a script's file name, can unpack as an array too,
  but never with those). Below it, your clicks on that content and whether a CLICK or SLOT_CLICK
  followed.
- **Each call:** what it asked for (selector names or groups, and the page context), the IDs sent
  beside the cookies on the page, each campaign returned (name, ID, decision type, and a
  variation, products or nothing), the cookies returned and whether the page has them afterwards,
  warnings, and the request and response.

**Experiences** lists each campaign DY ran this visit once, by name, this page first:

- **Names:** once a page settles (1.5 s after load, again at 6 s, and after each move on a
  single-page site), the watcher calls DY's own debugging functions on the page, the ones DY's
  troubleshooting article runs in the console: `DYO.getUserObjectsAndVariations()` (each campaign
  that ran: campaign, experience and variation names and IDs) and `DYO.getRenderedObjectsOnPage()`
  (what DY put on the page). From `DYExps` it reads where DY places each campaign (the selector and
  before/after/replace), the experiment ID its beacons report and each variation's share of
  traffic. It only reads; nothing is sent or changed. A HAR, or a log from before this build, has
  IDs only, shown as "Campaign 1234567".
- **This visit:** how many campaigns showed, any whose spot (selector) isn't on the page, any that
  ran but aren't on the page yet (exit intent, scroll or a delay), whether each campaign kept one
  variation across pages (fine to change when the experience isn't sticky), whether
  recommendations fell back or asked with other SKUs than the page's context of the same type
  (another type, such as CART on a product page for a cart-based strategy, is fine), clicks on API
  campaigns reported, and the bucket. **What DY remembers about this visitor** folds the bucket
  card and `_dyexps` / `_dy_att_exps` (read as a table of campaign, version, variation and when
  each was served, matched with the beacons).
- **The list:** This page, every page of this page type, or the whole visit. Each row: name, where
  it came from (script, recs, api, or server for decisions a Choose on the site's server made),
  and what happened: experience, variation and products, or that its spot is missing, that it
  waits for a trigger, that the visitor got the control, or that Choose returned nothing.
  **Elsewhere this visit** lists the rest with the page types they ran on.
- **A campaign opened:** experience, variation and its share of traffic, where DY places it, the
  IDs (Copy IDs), **Open in DY admin** (by campaign ID:
  `adm.dynamicyield.[eu|com]/r?redirectToSectionId=<section>#/r/smarts/edit/<campaign>`), **Show on
  page** (the outline API calls use, at DY's selector or, for an API campaign, where its decision
  was found), checks across pages, and each page it ran on.

**Identity** reads the whole visit in the tab, because cookies outlive page loads:

- `_dyid` and `_dyid_server` side by side, who set each, and whether the values match, with DY's
  copy of `_dyid` in local storage and whether it is the same. **Mask IDs** hides them for screen
  sharing.
- `_dyid_server` checks: same value as `_dyid`; set by the server (a `Set-Cookie` header, not
  JavaScript; a script writing the same value back afterwards, as API setups do, is fine); about
  a year; the whole site (Domain `.example.com`, Path `/`); Secure; not SameSite=Strict (a page
  request that a link on another site starts, such as an ad, an email or a search result, leaves
  a Strict cookie out, so the server can't read it for Choose on those landings; DY sets its own
  cookies Lax, and the check names a landing that came without it); set again
  on every page load that had an ID to copy (a load whose request sent `_dyid_server` and got no
  new one back leaves its year running down); removed when consent is withdrawn, at any point in
  the visit, even if consent is given again later (shown as not tested until the visit includes
  an opt-out; a false that turns true within 5 seconds is a consent tool reading the stored
  choice, not an opt-out). Written again by the site on the first load after opting out, before
  the page set `accepted` to false, differs even if DY then removes it.
- The cookies come from Chrome's reads of the site's cookies as pages load, read from the tab's
  own cookie store (an incognito window has its own), and every change Chrome reports. A read
  that comes back empty while the page is still sending DY cookies is left out, and the page says
  so: an empty read must not wipe out cookies Chrome has just reported.
- **Consent:** whether `DY.userActiveConsent` is used; its latest value, and on the last load each
  value it took, when and by which script (a consent tool often sets `false` first and changes it
  once it has read the visitor's stored choice); whether a true or false value was set before
  `api_static.js` ran on each load; and whether DY cookies were written while `accepted` was false
  at that moment. A write in the 100 ms before the value turns true, well after DY's script
  started, came with the consent: a consent tool can tell DY's script before it updates the
  page's value.
  From 0.7.22, **Accepting the cookie banner reaches DY**: a click on a consent banner's accept-all
  button (Accept all, Alles akzeptieren and the like, inside Usercentrics, OneTrust, Cookiebot or
  any element with cookie or consent in its name; not reject, save-selection or essential-only
  buttons), made while `accepted` wasn't true. It passes when `accepted` turns true on that page
  (or `DYO.ActiveConsent.updateConsentAcceptedStatus(true)` is called). It differs when DY was told
  only on a later load, and leads the consent rows when DY was never told: DY's own `st` request
  on the loads after still carried `noConsent=true`, so DY kept the visitor opted out (no `_dyid`,
  no page views). Go-live QA's Consent step then reads **Tried, DY saw nothing**, Home's "Is it
  tracking?" says DY wasn't told of the consent, and a load with no page view because DY started
  with `noConsent=true` is not flagged as a missing page view.
- Other DY storage: DY's other cookies, and its local and session storage keys (names only).

**Log** is the spike's view: every DY request, cookie and page note for each page load, the event
names, and the scripted click test. A uia page view leads with its `ctx`, and a dpx event with its
`props`; the rest of the request is underneath when the row is opened.

### Pages Chrome loads ahead of a click

Sites can ask Chrome to fetch or even run a page before the visitor clicks a link to it
(speculation rules), and Chrome does the same for addresses typed in its address bar. Chrome's
request log shows those as page requests like any other; only their `Sec-Purpose` header tells
them apart. From 0.3.3 such a request is a row of the page that asked for it ("Chrome fetched
/checkout/ ahead of a click"), not a page load: the tab still shows the page it was on, which
stays the one watched. A prerendered page becomes a page load once the watcher runs in it, and
the Log says when Chrome showed it. From 0.7.22 Go-live QA leaves out a prerendered page Chrome
never showed: the visitor didn't open it, so it isn't a Category or Product step. Each page document's notes stay with its own page load, even
those that arrive after the next one began.

### Timing

Network requests are timed by the browser. The watcher's notes are timed by the page's own clock,
which can run seconds apart from the browser's: on one live site, three page loads in a row ran
6.7 s ahead, so their notes landed on the wrong page loads. From 0.2.1 the bridge sends each batch
with the page's clock as it leaves, the background compares that with its own on arrival, and the
panel puts each page document's notes on the browser's clock with one shift per document (so the
gaps between its own notes stay exact). Exported logs keep the notes as stored, with that reading.

## Opening a HAR or a saved log

For a site you can't browse yourself (a customer's staging site behind their VPN, say), ask for a
HAR. To ask the site's developers for one, send them the **Guide for the site's developers**, a
one-page PDF or image on the panel's first card (before any site is open; a site not yet allowed
shows the same links under **Choose a file**). The banner of a HAR saved without cookies offers it
too. It covers a private window and a test account, the sensitive-data setting, Preserve log and
Disable cache, the journey, Export HAR (with sensitive data), and sending the file securely. **Open**, at the foot of the rail, reads one; so does dropping the file anywhere on the panel,
and, before any site is open, **Choose a file** on the panel's first card. The file then stands in
for the tab on every page, under a banner with its name, who saved it, when, its page loads and
DY requests, until **Close** brings the tab back. A replay needs the live site, so it isn't offered while a
file is open.

Recording a HAR in Chrome:

1. Open DevTools on the **Network** tab before loading the site, and tick **Preserve log**.
2. Walk the journey: home, a category, a product, add to cart.
3. Click **Export HAR**. Chrome leaves cookies out of a HAR unless **Allow to generate HAR with
   sensitive data** is on (DevTools settings, Preferences, Network), and then **Export HAR (with
   sensitive data)** saves them. The Identity checks need them. That file holds the visitor's
   cookies, so ask for one from a test account or an incognito window.

What a HAR can and can't show. A HAR holds the network requests only, so checks that need what ran
inside the page say **not known** for a file, and never contradict what watching the same browsing
shows (`test/smoke/har-compare.mjs` checks that on the stand-in shop, with and without cookies):

- Read from the HAR: the page's HTML (DY's script tags, the head's layout, an inline
  `DY.recommendationContext` and its place above the scripts, a Content Security Policy in a
  `<meta>` tag), DY's requests and their bodies, the answers to API calls (when the HAR kept
  content), `Set-Cookie` and `Cookie` headers, response headers such as the CSP, and DY IDs the
  server wrote into the page or the site's own JSON answers.
- Not known from a HAR: console errors, `DY.userActiveConsent`, a context set by a script (only
  what DY received), which click led to an event (so page views close together aren't called a
  burst), DY's local and session storage (`dyexps`), and anything about a cookie a request only
  sent (its expiry, scope and flags come with a `Set-Cookie`).
- Home says so in a **Not in a HAR** card, and a copied note names the file it came from.

A log the Atomiser saved (**Download log**) opens the same way and reads as it did when watched.
**Download log** on a file's Log page saves it in the Atomiser's own format (with the file it came
from), which is smaller than the HAR and easier to hand to other tools. Files up to 200 MB open;
the file stays in the panel only, never stored, and closing the panel drops it.

## Go-live QA in three stages (0.7.24)

From 0.7.24 a Go-live QA run moves through **Test**, **Review** and **Share**, with one main button
at each stage.

- **Test.** A **Next** card names the step to do now, and an outcome line stands in for "2 of 9":
  how many steps were seen pass, differ, were tried with nothing reaching DY, and are left. Every
  page has a step: **Setup** and **Errors** tick on their own from the pages you load, and an
  **API calls** step appears when the browser sends Choose. A step never reads Seen pass while its
  page shows a differing check for that load. A step that needs work names its fix (**Fix 2**) and
  opens to the evidence its own page shows, with **Show on Events** (or Context, Identity, API,
  Setup, Errors) landing on that page load and row under a bar that leads back to the step.
- **Can't place a test order?** Say why on the Confirmation step (No test card, Live site only,
  Customer will send a HAR) and every output says Purchase was not tested, or add the developer's
  HAR to fill the step from it. A step the run never reached reads **Not tested**, with its reason.
- **Review** (after **End and review**). The Fixes tab is what Share sends, in order. A fix opens
  to **Customer reads** and **Developer ticket**, exactly as they will be sent, with **Copy
  ticket**. One control sets the priority; a fix with none reads as **Medium (not set)**, and until
  any is set, fixes where DY received nothing come first. Done and Leave out are in the row's menu.
  Each fix names its step, and the step names its fix.
- **Share** (**Review and share**). Pick who it is for (business contact, developers, an AI
  assistant, DY's QA team), read what to settle before sending, and see a preview of what they get.
  Tickets copy as formatted text for a tracker, or as Markdown.

Every output carries a **What we tested** block: the browser and visitor, the steps seen pass, those
that need a fix, what was not tested and why, the events seen but not validated, and what the check
can't see (the product feed, calls your server makes to DY). Each ticket ends with a **Done when**
a developer can check alone, then "DY re-checks, and the step passes". Customer outputs name steps,
never check IDs. A saved run keeps each step's detail, so an old run opens as it was.

## Sharing results with the site's team

**Share** (beside the site's name on Home, and as **Review and share** on Go-live QA from 0.7.24)
turns what differs into a fix list for the site's team. There are no integrations, so everything goes by clipboard or file:

- **Copy for email**: the review for the site's team (summary, what's working, the fixes grouped
  by what they give, questions, next steps), as rich text for Outlook, Gmail or Google Docs, with a
  plain-text copy beside it.
- **Copy fixes as tickets**: Markdown, one ticket per fix in the order to do them (why it matters,
  what was seen, what DY expects, how to fix with example code, where to look, done when), then
  the questions. For Jira Cloud, GitHub or Linear. Each finding that differs also has **Copy as
  ticket**, beside Copy note, for its own ticket.
- **Download report**: the same review as one HTML file, with each fix's developer details and
  the pages visited and visitor IDs at the end. It opens in any browser and prints to PDF.
- **Copy for an AI assistant**: Markdown for the developers' coding assistant (their job, DY's
  rules, one task per fix with acceptance criteria, open questions and a JSON block), also as a
  `.md` or `.json` download.
- **Copy as plain text**: on QA, the checklist as before.

Every output follows the account manager's choices on QA's Fixes tab: high-priority fixes first,
with their priority; left-out fixes nowhere; done ones under **Fixed since our last check** (or
**Done**, when no re-test confirmed them yet), with the date. After a re-test the email and the
report open with how many fixes are confirmed since the last check, and the report shows a
**Since our last check** card (fixed against still to do).

**Add a note for their team** puts your note at the top of the email and the report. On QA the
list covers the journey since it started; on Home, everything in the tab or the file. DY's IDs,
such as `_dyid`, are shared as they are (masking is for screen sharing only); the test login
never is. Times are in your time zone, except in the AI brief, which uses UTC.

The fix list (`src/checks/fixes.ts`) is built from the checks: a group of checks with one cause
becomes one fix only when its lead check differs (the snippet: Setup's "In the page's HTML";
`_dyid_server`: Identity's "Set by the server"), the rest one fix each, merged across page loads.
Lines that depend on the log (the context set by the same tag manager, a host-only cookie to
expire, the cart SKU sent as a number) print only when the log shows them. The wording of the
pilot fixes (the snippet, the Add to Cart value, `_dyid_server`, and the question about server
calls) is in `src/checks/fixes-catalogue.ts`; other checks use their own detail and next step.

## Spot something wrong

When a check reaches a verdict you know is wrong, press **Wrong?** at the foot of the rail. The
panel takes a picture of the page as you see it, then asks you to **click what looks wrong**: a
check, a Go-live QA step, a fix, an answer on Home or an event's property lights up under the
pointer (or **report the whole page**). Escape or Cancel ends it, and nothing on the page opens or
closes while you pick. Then say what's wrong, what it should say and how you know (DevTools, DY's
API logs, DY admin, the customer), and **Download pack** saves one zip to send to the Atomiser
team, with a message to paste beside it:

- `report.html`: the note, the item, the picture and where it was seen, readable in any browser.
- `atomiser.png`: the panel as it was (the test login is left out of it).
- `log.json`: the same file **Download log** saves.
- `checks.json`: what every check said (status, detail, fix), your marks on the API page and the
  Fixes tab, the Go-live QA run when ticked, the build, Chrome, the OS, language, time zone and
  panel width. Format `implementation-atomiser-report/1` (`src/checks/report-pack.ts`).
- `site.png`: only when you tick it (off by default: the page can show a shopper's details), and
  only if Chrome allows a picture of the tab.

The test login is never in a pack. DY's IDs are as they are, so they can be found in DY's API
logs. A pack dropped on the panel (or opened with Choose a file) opens its log with a banner: the
note, then **Then** (what the pack's build said) against **Now** (what this build says on the same
log), and any other checks that changed. The reported item is outlined on its page.

## What it reads, and where that goes

- **Requests to DY's hosts:** URL, query, body, status, timing and any `Set-Cookie`, from Chrome's
  `webRequest` API, which only observes.
- **DY cookies on the site:** names, values, Secure, expiry, and every change, plus DY cookies the
  site's own server sets.
- **Inside the page:** when `DY.recommendationContext` and `DY.userActiveConsent` are set or
  changed and by which script (a change made where no hook sees it is found by looking every
  100 ms while the page loads, then every half second), DY script tags (where they sit in `<head>`, their attributes, and which script
  added them, if one did), a one-letter map of what else is in `<head>`, the page's `<html lang>`
  and breadcrumb (for reference), DY cookie writes, the
  names of DY's local and session storage keys, DY's copy of `_dyid` and its `_dyexps` values in
  local storage, whether `DY` and `DYO` exist (at the load event, and a quarter of a second after
  DY's scripts run) with the names of the page's other DY globals, the answers DY's hosts
  give to fetch and XHR calls, the body of each Experience API request, and your own clicks (the
  element and a CSS selector for it, never what you type).
- **DY's decision and slot IDs in the page:** the page's attributes and inline scripts (when the
  page has loaded, a second after its load event, and as it adds elements), and the site's own
  JSON, HTML and text answers to fetch and XHR calls. Only a fingerprint of each ID is kept, with
  its variation, a slot's SKU and where it was, never the ID itself or the rest of the answer.
  A click inside an element that holds IDs, or beside one in a small block such as a product
  tile, carries their fingerprints, to match it with an Engagement call. IDs in scripts, in the
  head, or in one element naming more than three decisions (the page's data) say nothing about
  where a click landed, so they never count for one.

Chrome's request log never shows a response body, so the watcher reads the answers to API calls
inside the page, and pairs each with its request by a fingerprint of the request body (the same
fingerprint the background takes from Chrome's copy). An answer is read up to 1 MB and stored cut
to 16 KB, with its full size; the campaigns, decisions, slots and cookies it returned are kept
whole, so a long answer still checks.

The Log opens on **Events**: page views, dpx events, recommendations, API calls and your clicks.
**All** has everything else. The log leaves out repeats that hid events on real sites:

- DY's script sets the `DY` object again hundreds of times a page. Only a new object is logged.
- Identity cookies (`_dyid`, `_dyid_server`, `_dyjsession`, `_dycnst`, `_dycst`) are logged on
  every change of value, and once more on each new page so a refresh on every load shows. Other
  DY cookies, such as `_dy_soct`, which DY rewrites hundreds of times a page, are logged once per
  page.
- CORS preflights (`OPTIONS`) are left out: each API call shows once.
- The page's own copies of requests that Chrome's request log already has are left out.

Two things that look odd but are right: DY's beacons sent as you leave a page (such as a click on
a product tile) arrive after the next page has started, and are shown on the page they came from
(also when a sort or filter changed that page's URL, or Chrome replaced the next page's first
request).
And scripts the browser serves from its memory cache never reach Chrome's request log, so a
repeat visit may show `api_dynamic.js` only as a script tag and a timing note.

Saved QA runs live in Chrome's local extension storage on this machine, per site, with each run's
journey (page addresses without sign-in, session or tracking parameters; click targets as a CSS
selector, tag, label and naming attributes), and so does the site's test login. None of it is
synced or exported. From 0.7.8 the old Re-check recordings and runs (`rec:` and `runs:` keys) are
removed when the extension updates.

It never calls DY or any other API itself. An opened HAR or log is read in the panel and kept
nowhere else. The log lives in Chrome's session storage for that tab,
and is cleared when the tab closes or Chrome quits; from 0.7.1 a copy is kept as an
[earlier visit](#earlier-visits) in local storage until you delete it. **Copy log** and **Download log** write JSON
on your own machine only. The export holds DY cookie values and event data from your browsing, so
treat it like a HAR file.

Watching has one side effect on the page. The watcher passes the page's `fetch`, XHR and
`sendBeacon` calls on through its own wrappers, and Chrome then raises no `securitypolicyviolation`
event for a call the page's Content Security Policy blocks. So while the tool watches, a site's own
code that listens for that event doesn't hear of those blocks in your browser. That is also why the
Errors page reads the policy itself, from the page's headers and `<meta>` tags.

It acts on a page only when you ask: **New visitor**, a QA replay (which opens pages, clicks
what the run did, picks the choices you made, and types only the site's test login), and the
**scripted click test**, only when you press its button. Click something on the page yourself (such as Add to basket), then press **Repeat it
as a scripted click** in the panel: it clicks the same element as a script would, and says which
DY events followed within five seconds. That tells us whether a site accepts the clicks a
replay will need. A CSS selector box is there for elements the panel can't name.

## My accounts

**Accounts**, at the top of the rail (and on the screen shown when the tab has no site), lists the
customer sites you look after, so you can see where to spend your time. Accounts build themselves:
every site you allow and visit is noted with the section ID in DY's script, and the hosts that share
a section are one account, named after its site. A site with two sections (production and staging,
or two countries) starts as two accounts; **Merge into another account** joins them once.
**Add account** adds one by hand (a name, and a URL or section if you know them); it takes the
section the first time you visit that URL.

Each row says when the account was last **validated** (the last go-live QA run that ended on any of
its sections) and counts the open fixes of each section's latest run by your priority: **High**,
**Medium** (fixes you haven't given a priority count as Medium, shown as "Medium 4 · 3 unset") and
**Low**. Done and left-out fixes don't count. The order is pinned accounts first, then those with
High fixes, then Medium, then the oldest validation; accounts with no QA run yet sit at the foot.
**Due** marks an account not validated for 30 days. The tiles at the top filter the list; **Sort**
switches to last validated or A–Z. Visiting a site updates "last looked at", never "validated".

Opening an account shows its latest run (**Open fixes** and **Open the run** open the site in a new
tab with the panel on that run, where **Replay this run** is), a go-live date and notes, its
sections (region, a Production/Staging label you can change, the DY admin link, each host with an
open button) and its go-live QA runs. **Pin**, rename, **Hide** (until you look at the site again)
and **Merge** are there too.

Storage keys (`src/checks/accounts.ts`): `acctHosts` (hosts seen, with their section; 400 at most)
and `accounts` (names, pins, notes, merges, hand-added URLs). Both are in **Back up**.

## Earlier visits

Each tab's journey on a site is kept in Chrome's local extension storage as a **visit**: from the
tab's first page on the site until the tab closes, the tab moves to another site you've allowed,
or its log is cleared (**New visitor** or **Clear log**). It is written as it grows (at most every
10 seconds) and once more when it ends, so closing an incognito window, or Chrome itself, loses at
most the last few seconds. The extension runs in one process for normal and incognito windows, so
a visit from an incognito window is there in a new incognito window, and in a normal one.

**Home** lists the site's **earlier visits** at its foot, newest first: when, how many page
loads and DY requests, how it ended, and whether it was incognito or held a go-live QA run.
Clicking one opens it like a saved log: every page reads it under a banner until **Close**, with
**Download log** on the Log page, and QA opens on the run the visit held. A visit still open in
another tab is listed (it keeps growing) but can't be deleted until it ends. **Delete** removes
one, **Delete all** every visit that has ended on the site (after a question).

The newest 10 visits per site are kept, and 100 in all; past that the oldest that have ended go.
A visit keeps up to 9,000 entries (the tab's own log keeps 3,000), so a long journey keeps its
start. Runs' own windows never make a visit. Visits stay on this machine until you delete them:
they hold DY cookie values and event data from your browsing, like an exported log.

Storage keys (`src/shared/visits.ts`): `visits:<site>` (the index), `visit:<id>` (the journey),
`visitSites` and `openVisits`.

## Permissions

- At install: DY's own hosts only (listed in `static/manifest.json`), and `browsingData` for
  **New visitor** (it clears only the site you're on, and only when you click it or start a run
  as a new visitor). `unlimitedStorage` (from 0.7.1, no prompt) lets earlier visits go past
  Chrome's 10 MB limit for extension storage.
- A customer site only when you click **Allow** and confirm Chrome's prompt. It asks for the whole
  site (`*.example.com`) over https and http, because DY's cookies sit on the root domain and
  Chrome only shows an extension the cookies of domains it may read. Cookies set without Secure
  map to http, so without http they would stay hidden.
- **Stop running on _site_**, at the foot of the Log page, removes that site again.

## Develop

```sh
npm ci
npm run build      # dist/
npm run watch      # rebuild on change
npm run typecheck
npm test           # node --test, no browser needed
npm run check      # all three
npm run smoke      # the build in Chrome against a stand-in shop (see below)
npm run smoke:replay   # a QA run replayed end to end on another stand-in shop
npm run smoke:file     # opening a HAR and a saved log in the panel
npm run smoke:visits   # earlier visits: kept, ended, opened, restarted and deleted
npm run smoke:report   # Wrong?: picking, the pack, and the pack opened again
npm run smoke:tabs     # switching tabs: straight from one tab's view to the next, each tab's page and scroll kept
npm run smoke:accounts # My accounts: built from visits, counts, order, add, notes, open fixes, merge
npm run guide          # render guides/record-a-har.html to static/guides/ (PDF and PNG)
```

- `src/background/` service worker: watches requests and cookies, keeps each tab's log.
- `src/content/watcher.ts` runs in the page's own context from `document_start`, before DY's script.
- `src/content/bridge.ts` carries the watcher's notes to the worker, notes your clicks and runs
  the scripted click (`selector.ts` names the clicked element).
- `src/checks/` the checks: `setup.ts` (one page load), `context.ts` (the load shown, and the
  visit for the category map), `events.ts`, `api.ts`, `experiences.ts` and `identity.ts` (the
  whole visit), with `signals.ts` decoding what DY received (uia `ctx`, dpx `props`). Pure functions over the log, tested with
  crafted logs in `test/*.test.ts` (`test/fixtures.ts` builds them).
- `src/panel/` the side panel (Preact): `setup-page.tsx`, `context-page.tsx`, `events-page.tsx`,
  `api-page.tsx`, `experiences-page.tsx`, `identity-page.tsx`, `parts.tsx`, and the Log in
  `main.tsx`. `summary.ts` and `view.ts` are pure
  and tested.
- Switching tabs: each tab gets a panel of its own (`TabPanel` in `main.tsx`). It reads the tab's
  log, findings opened, QA journey and whether the site is allowed together (`useTabData`), and is
  shown only once that, and whatever its page reads through `useStored` (the `LoadGate` in
  `parts.tsx`), has arrived; until then the last tab's panel stays on screen. The last four are
  kept, hidden with `content-visibility` so they keep their layout, and hold still (`LiveContext`)
  until their tab is back; each tab's page and scroll are put back. `src/panel/tabs.ts` decides
  which panels are kept and which is shown.
- Replay: `src/checks/recording.ts` (a QA run's journey, `journeyOf`), `src/content/replay.ts` (finding an element again by several cues, clicking it, the test login,
  bot checks and sold-out wording, in the page), `src/panel/runner.ts` (the run, driven from the
  panel; saves the replay as the next QA run), `src/panel/reset.ts` and `src/panel/new-visitor.tsx`
  (New visitor).
  `src/shared/recheck.ts` holds the types and the address helpers.
- Opening a file: `src/shared/har.ts` turns a HAR (or a saved log) into the same log the watcher
  builds, with `src/shared/html-head.ts` reading the page's HTML in place of the watcher; the
  checks say what a HAR can't show (`isHarLoad` and `HAR_ONLY` in `src/checks/setup.ts`). The
  panel's file view is `FileView` in `main.tsx`.
- `src/shared/dy.ts` holds everything known about DY's hosts and paths, so a change on DY's side
  is a one-file fix. `src/shared/api.ts` reads Experience API requests and answers, and works out
  the control bucket; `hash.ts` is the request fingerprint.
- `test/smoke/run.mjs` loads `dist/` in Chrome for Testing, opens a stand-in shop on localhost (a
  category page, then a product page, each calling Choose and Engagement after DY's script runs)
  and checks the log and every page of the panel at 440 and 360 pixels wide, with screenshots in
  `test/smoke/out/`. It answers DY's hosts itself, so nothing is sent to DY. It needs Playwright
  (`PLAYWRIGHT_DIR`, default the global npm folder) and a Chrome that accepts `--load-extension`
  (`CHROME_PATH`, default `/usr/bin/google-chrome`).
- The developers' guide: its source is `guides/record-a-har.html` (fonts from `node_modules`);
  `scripts/guide.mjs` (`npm run guide`) renders it to `static/guides/record-a-har.pdf` and `.png`,
  and stops if anything doesn't fit the one A4 page. The rendered files are committed, so a plain
  build ships them.
- `test/smoke/open-file.mjs` opens a HAR of the stand-in shop in the panel (recorded by `run.mjs`
  with `SMOKE_HAR=<path>` first, unless you pass one), checks the banner, the rail and every page,
  saves it as an Atomiser log, drops that on the panel, and closes it. `test/smoke/har-compare.mjs
  <HAR> [--sanitize]` compares the checks read from that HAR with those the watched tab showed
  (`<HAR>.live.json`, saved beside it); `--sanitize` drops the cookies first, as Chrome's default
  export does.
- `test/smoke/replay.mjs` starts a QA run as a new visitor on another stand-in shop and browses
  it as a TAM would (cookie banner, a size then Add to bag, the cart, a test order, a sign-in,
  withdrawing consent), plants a change and moves the button, replays the run (it pauses and
  learns the button, hands over the order, and is saved as the next run with the compare filled
  in), replays again skipping the order, and uses New visitor from Home.
- `test/smoke/visits.mjs` browses a stand-in shop in one tab and follows another from the panel:
  the first tab's visit is kept while it is open, ends when the tab closes, and opens from Home
  like a saved log; New visitor ends the second tab's visit and removes its cookie from the tab's
  cookie store; moving to another allowed site (127.0.0.1) ends the visit there; Chrome is started
  again on the same profile and the visit still open is closed as restarted; then one visit and
  all of them are deleted. Playwright can't open incognito windows, so the incognito paths run in
  a normal window.
- `test/smoke/tabs.mjs` opens tabs on two allowed sites (localhost and 127.0.0.1) and a tab with
  no site, and runs the panel in a window of its own that follows the shop's window, noting what it
  shows on every animation frame. Each switch must go straight from one tab's view to the next
  (no empty screen, no "Reload", no site's data under another's name), and each tab must come back
  on its own page at its own scroll, also after closing a tab and moving a tab to another site.
  `SMOKE_EVENTS=300` makes the logs as long as a real site's; it prints how long each switch took.

The `dsi-` CSS classes come from the design system, named before the tool was.

### The atomise animation

From 0.7.17 the logo moves while the panel waits. `src/panel/atomise.ts` draws it on one canvas
with its own projection (no library, no image), from the logo's own measurements and the panel's
colours, and `Atomise` in `parts.tsx` runs it. There are three loops:

- **lattice** (6.4 s), on the screen shown before the panel watches a site: the tile tips into a
  3D slab and spins, lifts apart into three fanned layers, each layer breaks into nine, then it
  rebuilds in one movement and spins back to the logo.
- **layers** (4.8 s), where a page says "Waiting for the page to load…" (Setup, Experiences, Log):
  the same, without breaking the layers up.
- **spin** (2.4 s a turn), for a moment too short for either, such as the Context page's
  "Checking…" note: the tipped tile turning on its axis.

Lattice and layers start and end each loop on the exact logo. With the computer's reduced motion
setting on, the logo stays still and its violet dots fade in turn. It draws only while its canvas
is on screen. It isn't on the card shown while a file is read: parsing a large HAR holds the panel
up, and a canvas would freeze with it. `test/atomise.test.ts` checks the timeline: the loops close
on the logo, everything is shut before the tile lies flat, and the lattice's rebuild never stops
between its steps.

From 0.7.18 a click on the logo, top left, plays the layers loop once in its place. The canvas is
drawn with the panel logo's own measurements (`PANEL_LOGO`), so it starts and ends exactly on the
still logo, and it takes no room: nothing around the logo moves.

## Third-party

Preact (MIT). Inter and JetBrains Mono (SIL Open Font License 1.1; the licences ship in
`dist/fonts/`).
