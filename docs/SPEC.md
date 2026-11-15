# Tenor — build spec

Tenor is a Mac app (a WKWebView around a local Python engine) for options traders and quants.
It downloads free, delayed option chains for 30 liquid US tickers, fits each expiry's volatility
smile, and shows what is cheap or rich against that fit. This file is the contract between the
engine, the shared frontend code and the pages. If code and this file disagree, fix one of them.

## 1. Product and look

The reference is LSE Terminal: a dark graphite desktop trading terminal. Dense, calm, exact.

- Graphite surfaces (`--bg`, `--panel`, `--panel-2`), hairline borders, 6px radii, no shadows on panels.
- System fonts only (no network fonts): SF Pro for labels, SF Mono (`var(--mono)`) for every number.
- Labels are small uppercase with wide tracking; numbers are tabular and right-aligned.
- Colour carries meaning only: green `--up`, red `--down`, amber `--amber` (warnings, at-the-money,
  "check this quote"), blue `--acc` (selection, links, interactive focus). Nothing decorative.
- Tables are the main surface: 24px rows, sticky headers, sortable, heat-shaded where it helps.
- Every number a trader would question has its unit and its basis nearby (bid/ask/mid, which vol).
- Plain, exact wording. No hype, no emoji, no exclamation marks. Sentence case in prose.
- Never invent data. If something is missing or not yet measurable (for example IV rank before
  20 sessions of history), show "—" or say what is missing. Honest empty states.
- Light theme exists (same tokens, `:root[data-theme="light"]`); every colour must come from a token.

Design tokens and the shared component classes live in `web/style.css`. Read it before writing UI.

## 2. Quant conventions (engine and frontend must agree)

- All volatilities are decimals (0.25 = 25%). All probabilities are 0–1. Returns and edges are fractions.
- `T` = years from now to 4pm New York on the expiry date, ACT/365, floored at one hour.
- `dte` = calendar days to expiry (integer).
- Forward `F` per expiry comes from put-call parity near the money (captures dividends and borrow).
  `par: false` means parity could not pin it and `F = S·e^{rT}` was used.
- Pricing is Black-76 on the forward: `C = e^{-rT}[F·N(d1) − K·N(d2)]`, `d1 = (ln(F/K) + σ²T/2)/(σ√T)`.
  The dividend-adjusted spot is `Se = F·e^{-rT}`.
- `iv_mid` / `iv_ask`: implied vol of the mid / the ask. `iv_fit`: the smile's value at that strike from
  a leave-one-out local quadratic fit of total variance in log-moneyness `x = ln(K/F)`.
- `model` = Black price at `iv_fit` (fair value per share). `edge_pct = (model − ask) / ask`.
  Positive edge: the ask is below the smile's value. Edges above 15% are flagged `check` (usually a
  stale quote or a dividend effect) and never ranked.
- Greeks: delta per share w.r.t. `Se` (calls 0…1, puts −1…0); gamma per $1; theta per calendar day
  (negative for long options); vega per one vol point (0.01).
- Risk-neutral probabilities use the lognormal with the contract's own vol: `P(S_T > K) = N(d2)`.
- A contract is 100 shares. Fees default to $0.65 per contract per side.
- Contract key: `TICKER|YYYY-MM-DD|C or P|strike` with the strike formatted `%g` (`NVDA|2026-12-18|C|150`).
- Realised vol `hv` on the boards is 21-day bipower variation (robust to one earnings gap).

## 3. API (all JSON, served by `tenor/server.py`; `api_get` / `api_post` are the only routers)

Numbers may be `null` wherever a value could not be computed. Clients must tolerate `null` anywhere
and tolerate missing optional keys (older data files).

### GET /api/state — small, polled every 15 s
```
{ now, market_open, refreshing, progress ("12/30"), error, last_run (ISO), candidates,
  week: { start, locked, lock_ts, next_lock, lock_today },
  live:   { top: [Pick], weekly: [Pick] },
  locked: { top: [LockedPick], weekly: [LockedPick] } }

Pick: { key, ticker, expiry, cp, strike, dte, spot, bid, ask, cost (ask·100), edge_pct, iv_ask, iv_fit,
        hv, delta, breakeven_pct, score (0–100), reason (sentence),
        rank, move (places gained since the previous refresh | null), new (bool),
        trail: [rank | null, …] }      // this contract's rank over the last ≤12 refreshes, oldest first, last = now
LockedPick: Pick as it was at the lock + { entry_ask, mark_bid, ret, settled, rank_now }
```
Boards: `top` = 8–45 days to expiry, `weekly` = 1–7 days. Both lock at the first refresh after
Monday 9:45 New York and are scored against 20 random contracts that passed the same filters.

### GET /api/latest — everything from the last refresh (≈1–2 MB; reload when `state.last_run` changes)
```
{ ts, rate, rate_src ("13-week T-bill" | "default 4%"),
  counts: { tickers, quotes, expiries },
  market: [ { sym, name, last, chg1d } ],          // VIX, 10-year yield, …; best effort, may be []
  vol: [VolRow], screener: [ScreenRow], longshots: [Shot], flow: [FlowRow] }

VolRow (one per ticker, sorted by ticker): {
  ticker, spot, prev_close, chg1d, chg5d, chg1m, hi52, lo52,
  hv            21-day bipower realised vol (the one used everywhere),
  hv10, hv63    close-to-close realised vol over 10 and 63 sessions,
  hv_pct        percentile (0–1) of today's 21-day realised vol within its own last 252 sessions,
  atm30         at-the-money IV of the expiry nearest 30 days,   back_dte  that expiry's dte,
  front         ATM IV of the first expiry with dte ≥ 5,         front_dte,
  iv_rv         atm30 / hv,
  iv_rank, iv_pct   0–1, from stored daily atm30 history; null until 20 sessions exist,   iv_days  sessions stored,
  skew          iv_fit(x = −5%) − iv_fit(x = +5%) on the ~30-day expiry,
  rr25, bf25    25-delta risk reversal (call − put) and butterfly on the ~30-day expiry, or null,
  term: [ { e, d, T, iv, F, par, em } ]   // every fitted expiry in dte order; em = iv·√T (one-sd move, fraction)
  cheap         candidates with edge > 0,   checked  candidates,   best  best edge among them,
  n_quotes, oi, volume, pc_oi, cvol, pvol, pc_vol, prem_c, prem_p,   // prem = Σ volume·price·100, dollars
  earn          next earnings date "YYYY-MM-DD" or null,   earn_d  days until it or null,
  parity        true if any expiry's forward was pinned by parity }

ScreenRow (every contract that passed a board's filters): {
  key, board ("top" | "weekly"), ticker, expiry, dte, T, cp, strike, spot, bid, ask, model, edge_pct,
  iv_ask, iv_fit, hv, delta, oi, volume, breakeven_pct, score, check (bool) }

Shot (cheap out-of-the-money tickets, compact keys): {
  t, e, d, T, cp, k, b (bid), a (ask), v (vol used for odds), f (fair value), S (spot), F (forward), oi }

FlowRow (most active contracts, top ≈250 by premium, volume ≥ 50): {
  t, e, d, cp, k, b, a, last, vol, oi, voi (vol / oi, null if oi = 0), prem (dollars), iv, delta, S, x, edge }
```

### GET /api/chain/<TICKER> — the full annotated chain (fetched on demand)
```
{ ticker, ts, spot, hv, rate,
  expiries: [ { e, d, T, F, par, iv (ATM, null if not fitted), n (rows), fit (bool) } ],
  cols: ["expiry","dte","cp","strike","bid","ask","last","volume","oi","iv_mid","iv_ask","iv_fit","delta","model","edge_pct","T","x"],
  rows: [[…], …] }      // sorted by dte, strike, cp. Expiries the smile could not be fitted on are included with nulls.
```

### GET /api/history/<TICKER> — underlying history (fetched on demand)
```
{ ticker, dates: ["YYYY-MM-DD"], o: [], h: [], l: [], c: [], v: [],        // ≈2 years of sessions, adjusted
  hv21: [ … ],                       // rolling 21-session close-to-close realised vol, null for the first 21
  cone: { win: [5,10,21,63,126], min: [], p10: [], p25: [], med: [], p75: [], p90: [], max: [], now: [] },
  ivh: [ [day, atm30, hv, spot], … ] }   // one stored point per session since tracking began (short at first)
```

### GET /api/scoreboard
```
{ next_lock, weeks: [ { week, pick: Stats, base: Stats, wpick: Stats, wbase: Stats,
                        detail: { pick: [LockedPick + exit_value], wpick: [...] } } ] }
Stats: { n, avg, median, win, best, worst }      // returns as fractions; null when nothing is marked yet
```
`pick`/`base` = the 8–45 day list and its random baseline; `wpick`/`wbase` = weeklies.

### /api/book — paper positions (module `tenor/book.py`)
```
GET  → { open: [Pos], closed: [Pos], totals: { n, cost, value, pnl, pnl_pct, delta, gamma, theta, vega, fees }, fee }
POST { action: "open", key, qty (signed: + long, − short), price?, note? }   // price defaults to ask (long) / bid (short)
POST { action: "close", id, price? }                                         // defaults to bid (long) / ask (short)
POST { action: "delete", id }   |   { action: "note", id, note }
     → same shape as GET, plus `error: "…"` when the action could not be done.

Pos: { id, key, ticker, expiry, cp, strike, qty, entry (per share), ts, note,
       dte, spot, bid, ask, mid, iv, mark (bid if long, ask if short, null without a quote),
       cost (entry·100·qty), value (mark·100·qty), fees, pnl (dollars, after fees), pnl_pct,
       delta, gamma, theta, vega        // position greeks: per-share greek · 100 · qty
       settled (bool), exit (per share once closed or settled), closed_ts }
```
Expired positions settle at intrinsic value on the next refresh.

### POST /api/refresh → `{ started: bool }`

## 4. Frontend files

```
web/index.html          shell markup (owner: lead)
web/style.css           design tokens + shared components (owner: lead)
web/js/core.js          state, data loading, events, routing, formatters (owner: lead)
web/js/ui.js            table, chips, key-value strips, panels, CSV (owner: lead)
web/js/shell.js         header tabs, command bar, watchlist, footer, palette, gestures, keys (owner: lead)
web/js/math.js          Black-76, greeks, probabilities, smile, density, strategy maths (pure, no DOM)
web/js/charts.js        SVG charts (line, scatter, bars, heat, candles, payoff, spark)
web/css/charts.css      chart styles
web/js/ticket.js        right-hand contract ticket
web/js/pages/<id>.js    one module per page;  web/css/<id>.css  optional page styles (auto-loaded)
web/dev/                development-only pages (galleries, harness checks)
```
Pages never edit shared files. If a page needs something from a shared file, it reports that in
its hand-off and works around it locally in the meantime.

### math.js (pure functions; vols decimal, T years, `cp` is "C" or "P")
```
ncdf(x)  npdf(x)  ninv(p)
black(F, K, T, r, s, cp)                 price per share (discounted)
greeks(F, K, T, r, s, cp)                { price, delta, gamma, theta, vega, d1, d2 }   conventions in section 2
impliedVol(price, F, K, T, r, cp)        bisection; NaN below intrinsic or when nothing fits
probAbove(F, K, T, s)  probBelow(F, K, T, s)  probITM(F, K, T, s, cp)
probTouch(F, K, T, s)                    ≈ min(1, 2·P(finish beyond K)); reflection approximation
expectedMove(iv, T)                      iv·√T
makeSmile(points)                        points [{k, iv}] → fn(K) → iv, linear in total variance against ln K,
                                         flat beyond the ends; null if fewer than 2 usable points
density(smile, F, T, r, lo, hi, n=200)   Breeden–Litzenberger from call prices on the smile → [{k, pdf}],
                                         clipped at 0 and normalised to integrate to 1 over [lo, hi]
lognormalDensity(F, T, s, ks)            reference density at flat vol → [{k, pdf}]
densityStats(d)                          { mean, sd, skew, p05, p25, p50, p75, p95 }
Leg: { cp, k, qty (signed contracts), px (entry price per share), T, iv, F }
payoffAtExpiry(legs, ST)                 dollars of profit at a common expiry (all legs at intrinsic), net of entry cost
valueAt(legs, S, days, r, S0)            dollars of profit with the underlying at S after `days` calendar days:
                                         each leg re-priced by Black with its forward scaled by S/S0, its own iv,
                                         its remaining T (intrinsic once expired)
strategyStats(legs, S0, r)               { debit (positive = pay), maxProfit, maxLoss (Infinity when unbounded),
                                           breakevens: [], pop, delta, gamma, theta, vega }
                                         evaluated at the nearest leg expiry; pop is lognormal with the ATM-most leg's iv
breakevens(fn, lo, hi, n=600)            zero crossings of fn on [lo, hi]
linspace(a, b, n)  clamp(v, a, b)  interp(xs, ys, x)  percentileRank(arr, v)  quantile(arr, p)
```

### charts.js (inline SVG, themed only with CSS variables, redraws itself when its container resizes)
Every chart function takes a container element and an options object and returns `{ update(opts), destroy() }`.
Calling a chart function again on the same element replaces the previous chart cleanly.
```
line(el, { series: [{ name, pts: [[x, y]], color, width, dash, area, dots (false | true | "last"), step }],
           x: { type: "num" | "date" | "cat", fmt, label, min, max, ticks, cats },
           y: { fmt, label, min, max, zero, ticks },
           h, marks: [{ x, label, color, dash }], hmarks: [{ y, label, color, dash }],
           bands: [{ x0, x1, color, opacity }], ribbons: [{ lo: [[x, y]], hi: [[x, y]], color, opacity }],
           hover, legend, onClick(x) })
scatter(el, { pts: [{ x, y, label, color, r, data }], x, y, h, diag, labels, hover, onClick(pt) })
bars(el, { cats: [], series: [{ name, color, vals: [] }], stacked, horizontal, y: { fmt }, h, onClick(cat, i) })
heat(el, { rows: [], cols: [], z: [[]], fmt, scale: "seq" | "div", mid, min, max, rowW, cellH, onCell(r, c) })
candles(el, { dates, o, h, l, c, v }, { h, last (sessions shown), overlays: [{ name, ys: [], color }],
           cone: [{ d (calendar days ahead), up, dn }], marks: [{ date, label, color }], hover })
payoff(el, { xs: [], series: [{ name, ys: [], color, dash }], spot, breakevens: [], bands, h, x: { fmt }, y: { fmt } })
spark(values, { w, h, color, fill, zero })      → SVG string for table cells
bar(value, { min, max, w, h, color, mid })      → HTML string: a small horizontal bar for table cells
```
Dates on a "date" axis are "YYYY-MM-DD" strings. `x.type: "date"` spaces by calendar time; candles space by session.

## 5. Development harness

`tools/snap` renders any page headlessly and prints console output and JavaScript errors. It needs
no server: files come from `web/`, `/api/*` is answered by `python -m tenor api` against the real
data folder. WebKit cannot start inside the command sandbox, so run it with the sandbox disabled.

```
tools/snap "index.html#/chain/NVDA" /path/out.png --text
tools/snap "index.html#/vol" out.png --js "document.querySelector('th').click()" --after 0.8
tools/snap "dev/charts.html" out.png --h 2000 --eval "document.querySelectorAll('svg').length"
```
Options: `--w --h --scale --wait --pre --js --after --eval --text --light --strict` (see the top of
`tools/snap.swift`). A page signals it is ready by setting `window.__tenorReady = true` (the shell does
this for `index.html`). Look at the PNG you produce; check both themes; check a narrow width (`--w 1100`).

Engine: `.venv/bin/python -W ignore -m tenor refresh` downloads everything (2–4 minutes, needs network)
and rewrites `data/`. `.venv/bin/python -W ignore -m tenor api GET /api/state` answers one route.
Tests: `.venv/bin/python -m unittest discover -s tests -v` and `node --test tests/js/`.

## 6. Frontend architecture (shared code is the source of truth: read `web/js/core.js` and `web/js/ui.js`)

The shell (`shell.js`) owns the frame: header tabs, command bar, watchlist (left), ticket (right), footer.
It loads `web/js/pages/<id>.js` on demand and gives each page its own `<div class="page">` inside `#main`.

### A page module
```js
import { S, on, f, chain, history, volRow, select, setSym, go, addLeg, bookDo, contract, pref, fee, esc } from "../core.js";
import { table, chips, field, selectBox, btn, kv, panel, bind, heat, clabel, cpTag, symLink, empty, loading, csv, toast, sep, lbl, useCss, parseNum, debounce } from "../ui.js";
import * as M from "../math.js";
import * as C from "../charts.js";
useCss("chain");                       // only if the page has web/css/chain.css

export default {
  id: "chain",
  deps: ["sel"],                       // events besides "data" that should redraw this page while it is visible:
                                       // "sym" (automatic for symbol pages), "sel", "legs", "book", "prefs"
  async render(root, ctx) { … },       // ctx = { reason: "show" | "data" | "sym" | "sel" | "legs" | "book" | "prefs",
                                       //         sub: the #sub element (page controls, left), bar: the #bar-r element (right) }
  leave() { … },                       // optional: the page was hidden
  key(e) { … return true; },           // optional: page-specific key; return true if handled
};
```
Rules for `render`:
- It is called on first show, every time the page becomes visible again, when a new refresh lands, and for each
  event in `deps`. It must be idempotent and may be async (the shell awaits it, up to 10 s).
- `S.latest` and `S.state` are guaranteed non-null when it runs. Everything else can be missing: handle `null`
  fields, empty lists, `chain().empty`, `history().empty`, and say so on screen.
- Keep the page's own UI state (filters, chosen expiry, sort …) in module-level variables; persist what is worth
  keeping across launches with `pref(key, value)` (namespaced, e.g. `pref("chain.view")`).
- Build the page skeleton once (when `root` is empty or the layout must change), then update the parts. Do not
  rebuild the controls in `ctx.sub` while someone is typing in them: rebuild `ctx.sub` on `show` / `sym`,
  and redraw only the body when a filter changes. The shell empties `ctx.sub` and `ctx.bar` when the page changes.
- Wire events with `bind(element, map)` from ui.js (delegated, safe to call on every render). Never add listeners
  in a render path with `addEventListener` unless the element is created in that same call.
- Tables go through `table()` from ui.js. It keeps sort, scroll and "show more" across redraws.
  To highlight the selected contract use `sel: S.sel?.key`, with `"sel"` in `deps`, or keep the handle and call `setSel`.
- Charts go through `web/js/charts.js`. Chart containers need a width (block element) before the chart is drawn.
- Selecting a contract anywhere: `select(row)` (any API row shape). The ticket on the right shows it.
  Opening a ticker: markup `symLink("NVDA")` or any element with `data-sym="NVDA"` (optionally `data-go="chain"`);
  the shell handles the click. Page links: `data-go="vol"`.
- Every number goes through `f.*` (core.js). Never print raw floats, never use a hyphen for minus by hand.
- Text is plain and exact. Labels in sentence case (CSS uppercases the small ones). Tooltips (`title`) say what a
  number is and its basis ("Implied volatility of the ask price").
- No page may throw on missing data. A page that cannot show something says what is missing and why.
- Layout helpers from style.css: `.page.fill` (page whose main panel fills the height; children `flex`),
  `.grow`, `.cols2` / `.cols3` (+ `.w32`, `.w21`, `.stretch`), `.pnl` / `.ph` / `.pb`, `.kv`, `.strip.warn`, `.note`,
  `.tag`, `.empty`. A full-height table: `<section class="pnl grow">` with the table host inside a `.page.fill`.

### State and helpers (core.js)
```
S.page  S.sym  S.state  S.latest  S.score  S.book  S.sel  S.legs  S.prefs
on(evt, fn) → off      events: data, tick, page, sym, sel, legs, book, prefs, theme
chain(sym) → Promise<Chain>       Chain: { sym, ts, spot, hv, rate, empty, expiries: [{e,d,T,F,par,iv,n,fit}], rows: [Contract],
                                           byExp: Map(expiry → { meta, calls: Map(strike → Contract), puts: Map, strikes: [] }), get(key) }
history(sym) → Promise<History>   SPEC section 3 shape, plus `empty: true` when there is none
volRow(sym) → VolRow | null       tickers() → [sym]       isTicker(s)
contract(row) → Contract          Contract: { key, t, e, cp, k, d, T, bid, ask, mid, last, vol, oi, iv, iva, ivf, delta, model, edge, x, S, F, par }
select(row | null)   setSym(sym)   go(page, sym?)   addLeg(row, ±qty)   setLegs(legs)   bookDo({action, …}) → Promise<book | {error}>
pref(key, value?)   fee()   toggleStar(sym)   isStarred(sym)   isMonthly(expiry)   daysTo(date)
f.num f.snum f.int f.px f.usd f.susd f.cusd f.pct f.spct f.iv f.pts f.x f.delta f.compact f.strike f.date f.dateY f.dow f.dte f.odds f.cls f.time f.ago
```
A builder leg (`S.legs`): `{ key, t, e, cp, k, qty (signed contracts), px (entry per share), T, iv, F, d }`. Legs are for
one ticker at a time.

### Ticket module
`web/js/ticket.js` exports `default { render(el, ctx) }`; the shell calls it on data / sym / sel / legs / book / prefs.

## 7. Pages

Tabs: Monitor, Vol, Screener, Long shots, Flow | <SYM> Overview, Chain, Surface, Builder | Book, Record. Help has no tab (`?`).
Market pages cover the whole universe; symbol pages follow `S.sym`.

**monitor** — the landing page: what is cheap right now. A market strip (index ETFs with change, VIX, 10-year yield,
candidates, how many are priced below their smile, data age). Two ranked boards, "Best value, 8–45 days" and
"Weeklies, 1–7 days", each with a Live / Locked-this-week switch: rank (with places moved, NEW tag and a small
rank trail), contract, bid, ask, fair value, edge, IV at the ask vs the smile, realised vol, delta, break-even move,
score; locked view adds entry, mark and return. An "implied vs realised" scatter of the 30 names (click = open the
ticker). A compact "cheapest by name" list. Clicking a row selects the contract.

**vol** — the volatility board: one row per ticker with last, change, IV 30d, realised 21d, IV/realised, IV rank
(or how many sessions are still missing), realised-vol percentile, front IV, term slope, skew, 25-delta risk reversal
and butterfly, expected move to the next weekly and monthly expiry, put/call open interest and volume, earnings,
cheap count; heat-shaded, sortable, CSV. A term-structure matrix (tickers × tenors 1w 2w 1m 2m 3m 6m, ATM IV
interpolated in total variance, level or ratio to 30d). For the selected ticker: its term-structure chart with
realised vol as a reference and the per-expiry table (ATM IV, expected move in $ and %, forward, parity).

**screener** — every contract that passed the liquidity filters (≈3,000), with filters in the bar (board, calls/puts,
this ticker only, minimum edge, delta band, maximum cost, hide flagged), a summary strip, a full-height sortable
table and CSV export. Flagged rows (edge > 15%) show a CHECK tag and sink below clean ones by default.

**shots** — long shots: "put $X in, make $Y". Budget and target in the bar (with 10× 25× 50× 100× chips), time
frame, direction, optional "this ticker only" and "two per name". A plain warning strip. Table: contract, contracts
bought, cost with fees, the price the stock must reach and the move that is, market-implied odds (1 in N), odds of
any profit, price vs fair value, open interest. Odds are lognormal with the contract's own fitted vol and forward.
Pennies (< $0.05) and tickets priced more than 25% above fair value are left out. Most of these expire worthless:
say so plainly, once.

**flow** — where the volume is: totals (call vs put premium, put/call volume), a per-ticker bar chart of call and
put volume, and the most active contracts (volume, open interest, volume/OI, premium, IV, delta, moneyness, edge)
with filters. State the limits once: last session's totals from delayed data, no trade direction.

**overview** (symbol) — the ticker at a glance: header figures (last, changes, 52-week range, IV 30d, realised,
IV/realised, IV rank, skew, earnings, expected moves); a candle chart (1M 3M 6M 1Y 2Y) with the implied one-sigma
cone projected forward from the term structure; the realised-vol cone with today's implied term structure drawn
over it; implied vs realised history; the ticker's cheapest contracts; its most active contracts; its expiries.

**chain** (symbol) — the option chain. Expiry chips (weekly/monthly marked, dte and ATM IV), strike window
(±5% ±10% ±20% all), view (Value | Greeks | Activity). A strip for the chosen expiry (dte, forward, ATM IV,
expected move, parity, open interest, put/call). The table: calls on the left, strikes in the middle, puts on the
right, mirrored; at-the-money line in amber; in-the-money shading; edge cells coloured, CHECK above 15%.
Click a side to select that contract; double-click (or Shift-click) to add it to the builder.

**surface** (symbol) — the volatility surface: smile overlay for chosen expiries (x = strike, moneyness or delta;
fitted lines, quote dots for the focused expiry with untrusted quotes faint), a strike-by-expiry heat map of fitted
IV, a skew table per expiry (ATM, 25-delta put and call, risk reversal, butterfly, fit quality), and the implied
distribution of the focused expiry (Breeden–Litzenberger density against the lognormal at ATM vol, with the
probabilities of large moves).

**builder** (symbol) — strategy builder: legs (signed quantity, call/put, expiry, strike, price, IV, delta; editable),
presets (long call/put, vertical spreads, straddle, strangle, iron condor, butterfly, calendar, risk reversal),
figures (net debit or credit, max profit, max loss, break-evens, probability of profit, net greeks, fees), the payoff
chart (at expiry, today, halfway; spot, break-evens, one-sigma band), a scenario grid (move × date → P&L), and
"Track in book".

**book** (desk) — paper positions: totals (cost, value, P&L, net delta, gamma, theta per day, vega), open positions
with marks and greeks and close / delete, closed positions, and risk by ticker. Fills are at the delayed ask/bid.

**record** (desk) — the track record: what the weekly lock is and when the next one happens, each locked week's
list against its random baseline (average, median, win rate, best, worst, spread), a chart of picks vs baseline by
week, and the detail of each week's picks. With no locked week yet it says so and shows the countdown.

**help** — keys, gestures, commands; how prices, edges and odds are computed; the guards; what the data cannot
tell you; and the roadmap (four more desks: default risk from options, credit, central-bank text, dispersion).

**ticket** (right panel) — with no contract selected: the selected ticker's snapshot. With one: bid/ask and spread,
fair value and edge with a one-sentence verdict (cheap / fair / rich / check the quote), IV at bid-mid-ask vs the
smile and realised vol, greeks, odds (finishing in the money, any profit, doubling), break-even and the move it
needs against the expected move, size (contracts → cost, fees, maximum loss), a payoff sketch, a what-if grid
(underlying move × days), and actions: add to builder (buy / sell), track in book, open the chain, copy the symbol.
