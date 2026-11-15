// core.js — shared state, data loading, events, routing and formatters.
// Everything a page needs to know about "what is selected" and "what data do we have" is here.
// No page markup is built in this file.

/* ---------- pages and watchlist groups ---------- */

// group: "market" (whole universe), "sym" (about the selected ticker), "desk" (your own records), "hidden" (no tab)
export const PAGES = [
  { id: "monitor", label: "Monitor", key: "1", group: "market" },
  { id: "vol", label: "Vol", key: "2", group: "market" },
  { id: "screener", label: "Screener", key: "3", group: "market" },
  { id: "shots", label: "Long shots", key: "4", group: "market" },
  { id: "flow", label: "Flow", key: "5", group: "market" },
  { id: "overview", label: "Overview", key: "6", group: "sym" },
  { id: "chain", label: "Chain", key: "7", group: "sym" },
  { id: "surface", label: "Surface", key: "8", group: "sym" },
  { id: "builder", label: "Builder", key: "9", group: "sym" },
  { id: "book", label: "Book", key: "0", group: "desk" },
  { id: "record", label: "Record", key: "", group: "desk" },
  { id: "help", label: "Help", key: "", group: "hidden" },
];
export const pageOf = id => PAGES.find(p => p.id === id) || null;

export const GROUPS = [
  ["Index & macro", ["SPY", "QQQ", "IWM", "DIA", "GLD", "TLT"]],
  ["Mega-cap tech", ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AVGO", "AMD", "NFLX"]],
  ["Financials & energy", ["JPM", "BAC", "XOM", "CVX"]],
  ["Health & consumer", ["UNH", "LLY", "COST", "WMT", "DIS", "BA"]],
  ["High vol", ["INTC", "PLTR", "COIN", "MSTR"]],
];

/* ---------- persistence ---------- */

const LS = "tn2_";
export function load(k, d) {
  try { const v = localStorage.getItem(LS + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
}
export function save(k, v) {
  try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch (e) { /* private mode: keep going in memory */ }
}

/* ---------- state ---------- */

export const S = {
  page: "monitor",          // id of the visible page
  sym: load("sym", "SPY"),  // selected ticker
  state: null,              // GET /api/state
  latest: null,             // GET /api/latest
  score: null,              // GET /api/scoreboard
  book: null,               // GET /api/book
  sel: null,                // selected Contract (shown in the ticket), or null
  legs: load("legs", []),   // strategy builder legs: [{key,t,e,cp,k,qty,px,T,iv,F,d}]
  prefs: Object.assign({ fee: 0.65, starred: [], collapsed: {}, budget: 100, goal: 10000 }, load("prefs", {})),
  err: "",                  // last engine error text
};

/* ---------- events ---------- */
// "data"  new refresh loaded (state, latest, score, book all current)     "tick"  state polled, nothing new
// "page"  visible page changed     "sym"  selected ticker changed          "sel"   selected contract changed
// "legs"  builder legs changed     "book" paper book changed               "prefs" a preference changed
// "theme" light/dark switched

const subs = new Map();
export function on(evt, fn) {
  if (!subs.has(evt)) subs.set(evt, new Set());
  subs.get(evt).add(fn);
  return () => subs.get(evt).delete(fn);
}
export function emit(evt, detail) {
  for (const fn of [...(subs.get(evt) || [])]) {
    try { fn(detail); } catch (e) { console.error(`listener for "${evt}" failed`, e); }
  }
}

/* ---------- preferences ---------- */

export function pref(k, v) {
  if (v === undefined) return S.prefs[k];
  S.prefs[k] = v;
  save("prefs", S.prefs);
  emit("prefs", k);
  return v;
}
export const fee = () => +S.prefs.fee || 0;
export function toggleStar(sym) {
  const s = new Set(S.prefs.starred || []);
  s.has(sym) ? s.delete(sym) : s.add(sym);
  pref("starred", [...s]);
  return s.has(sym);
}
export const isStarred = sym => (S.prefs.starred || []).includes(sym);

/* ---------- API ---------- */

export async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: "no-store" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} answered ${r.status}`);
  return r.json();
}

let stamp = null;                       // the last_run our caches belong to
const chains = new Map(), hists = new Map();
let volIndex = new Map();

/** Poll the engine. Loads everything again when a new refresh has landed, then emits "data"; otherwise "tick". */
export async function refreshState() {
  const st = await api("/api/state");
  S.state = st;
  S.err = st.error || "";
  if (st.last_run !== stamp || !S.latest) {
    const [lt, sb, bk] = await Promise.all([
      api("/api/latest").catch(() => null), api("/api/scoreboard").catch(() => null), api("/api/book").catch(() => null)]);
    if (lt && Array.isArray(lt.vol)) {
      S.latest = lt;
      volIndex = new Map(lt.vol.map(r => [r.ticker, r]));
    }
    if (sb) S.score = sb;
    if (bk && Array.isArray(bk.open)) S.book = bk;
    stamp = st.last_run;
    chains.clear();
    hists.clear();
    if (volIndex.size && !volIndex.has(S.sym)) S.sym = volIndex.has("SPY") ? "SPY" : lt.vol[0].ticker;
    emit("data");
    rehydrate();
  } else {
    emit("tick");
  }
  return st;
}

/** The vol-board row of a ticker (spot, IV, realised vol, term structure …) or null. */
export const volRow = sym => volIndex.get(sym) || null;
export const tickers = () => [...volIndex.keys()];
export const isTicker = s => volIndex.has(String(s).toUpperCase());

export const ckey = (t, e, cp, k) => `${t}|${e}|${cp}|${+k}`;

function parseChain(sym, j) {
  const v = volRow(sym);
  const out = { sym, ts: j?.ts ?? null, spot: j?.spot ?? v?.spot ?? null, hv: j?.hv ?? v?.hv ?? null,
    rate: j?.rate ?? S.latest?.rate ?? 0.04, expiries: [], rows: [], byExp: new Map(), empty: true, get: () => null };
  if (!j || !Array.isArray(j.rows) || !j.rows.length) return out;
  const ix = Object.fromEntries(j.cols.map((c, i) => [c, i]));
  const meta = new Map((j.expiries || []).map(x => [x.e, { ...x }]));
  const byKey = new Map();
  for (const r of j.rows) {
    const e = r[ix.expiry], T = r[ix.T];
    let m = meta.get(e);
    if (!m) {            // older file without the expiry table: rebuild what we can
      m = { e, d: r[ix.dte], T, F: out.spot != null ? out.spot * Math.exp(out.rate * T) : null, par: false, iv: null, n: 0, fit: false, derived: true };
      meta.set(e, m);
    }
    if (m.derived) { m.n++; if (r[ix.iv_fit] != null) m.fit = true; }
    const bid = r[ix.bid], ask = r[ix.ask], cp = r[ix.cp], k = r[ix.strike];
    const c = { key: ckey(sym, e, cp, k), t: sym, e, cp, k, d: r[ix.dte], T, bid, ask,
      mid: ask > 0 ? ((bid || 0) + ask) / 2 : null, last: r[ix.last] || null, vol: r[ix.volume] || 0, oi: r[ix.oi] || 0,
      iv: r[ix.iv_mid], iva: r[ix.iv_ask], ivf: r[ix.iv_fit], delta: r[ix.delta], model: r[ix.model], edge: r[ix.edge_pct],
      x: r[ix.x], S: out.spot, F: m.F, par: !!m.par };
    out.rows.push(c);
    byKey.set(c.key, c);
    let g = out.byExp.get(e);
    if (!g) out.byExp.set(e, g = { meta: m, calls: new Map(), puts: new Map(), strikes: [] });
    (cp === "C" ? g.calls : g.puts).set(k, c);
  }
  for (const g of out.byExp.values()) g.strikes = [...new Set([...g.calls.keys(), ...g.puts.keys()])].sort((a, b) => a - b);
  out.expiries = [...meta.values()].filter(m => out.byExp.has(m.e)).sort((a, b) => a.d - b.d);
  out.get = key => byKey.get(key) || null;
  out.empty = false;
  return out;
}

/** The full option chain of a ticker, parsed. Cached until the next refresh.
 *  → { sym, ts, spot, hv, rate, empty, expiries: [{e,d,T,F,par,iv,n,fit}], rows: [Contract],
 *      byExp: Map(expiry → { meta, calls: Map(strike → Contract), puts: Map(strike → Contract), strikes: [] }),
 *      get(key) → Contract | null } */
export function chain(sym) {
  sym = String(sym).toUpperCase();
  if (!chains.has(sym)) {
    chains.set(sym, api("/api/chain/" + sym).then(j => parseChain(sym, j)).catch(e => { chains.delete(sym); throw e; }));
  }
  return chains.get(sym);
}

/** Underlying history of a ticker (SPEC: GET /api/history). Cached until the next refresh. `empty: true` if none. */
export function history(sym) {
  sym = String(sym).toUpperCase();
  if (!hists.has(sym)) {
    hists.set(sym, api("/api/history/" + sym)
      .then(j => (j && Array.isArray(j.dates) && j.dates.length ? j : { ticker: sym, empty: true, dates: [], o: [], h: [], l: [], c: [], v: [], hv21: [], cone: null, ivh: [] }))
      .catch(e => { hists.delete(sym); throw e; }));
  }
  return hists.get(sym);
}

/* ---------- contracts ---------- */

/** Turn any row the API returns (board pick, screener row, long shot, flow row, book position, chain row)
 *  into one shape:
 *  { key, t, e, cp, k, d, T, bid, ask, mid, last, vol, oi, iv (mid), iva (ask), ivf (fitted), delta,
 *    model (fair value per share), edge (fraction), x, S (spot), F (forward), par, partial? }
 *  Rows that did not come from a chain are marked partial; select() then fills them in from the chain. */
export function contract(x) {
  if (!x) return null;
  if (x.t && x.key && "mid" in x && "ivf" in x) return x;
  const t = x.t ?? x.ticker, e = x.e ?? x.expiry, k = x.k ?? x.strike, cp = x.cp;
  const bid = x.bid ?? x.b ?? null, ask = x.ask ?? x.a ?? null;
  return {
    key: x.key ?? ckey(t, e, cp, k), t, e, cp, k, d: x.d ?? x.dte ?? null, T: x.T ?? null, bid, ask,
    mid: ask > 0 ? ((bid || 0) + ask) / 2 : null, last: x.last ?? null,
    vol: x.volume ?? (typeof x.vol === "number" ? x.vol : null), oi: x.oi ?? null,
    iv: x.iv ?? x.iv_mid ?? null, iva: x.iva ?? x.iv_ask ?? null, ivf: x.ivf ?? x.iv_fit ?? x.v ?? null,
    delta: x.delta ?? null, model: x.model ?? x.f ?? null, edge: x.edge ?? x.edge_pct ?? null, x: x.x ?? null,
    S: x.S ?? x.spot ?? null, F: x.F ?? null, par: x.par ?? null, partial: true,
  };
}

/** Select a contract (anything contract() accepts) for the ticket, or null to clear. */
export function select(x) {
  const c = contract(x);
  S.sel = c;
  emit("sel");
  if (c && c.partial) rehydrate();
}

function rehydrate() {
  const c = S.sel;
  if (!c) return;
  chain(c.t).then(ch => {
    const full = ch.get(c.key);
    if (full && S.sel && S.sel.key === c.key && S.sel !== full) { S.sel = full; emit("sel"); }
  }).catch(() => {});
}

/* ---------- selection of ticker and page ---------- */

export function setSym(sym) {
  sym = String(sym || "").toUpperCase();
  if (!sym || sym === S.sym || (volIndex.size && !volIndex.has(sym))) return false;
  S.sym = sym;
  save("sym", sym);
  if (S.sel && S.sel.t !== sym) { S.sel = null; emit("sel"); }
  emit("sym");
  return true;
}

export const routeFor = (page, sym) => (pageOf(page)?.group === "sym" ? `#/${page}/${sym || S.sym}` : `#/${page}`);

/** Go to a page, optionally changing the ticker. The shell listens to the hash and does the switching. */
export function go(page, sym) {
  if (sym) setSym(sym);
  const h = routeFor(page, S.sym);
  if (location.hash !== h) location.hash = h;
  else emit("route");
}

export function parseRoute(hash = location.hash) {
  const [page, sym] = hash.replace(/^#\/?/, "").split("/");
  return { page: pageOf(page) ? page : null, sym: sym ? decodeURIComponent(sym).toUpperCase() : null };
}

/* ---------- strategy builder legs ---------- */

/** Add a contract to the strategy builder. qty is signed contracts (+ buy, − sell). Buys fill at the ask, sells at the bid.
 *  Legs are for one ticker at a time: adding a leg of another ticker starts a new strategy. Returns the legs. */
export function addLeg(x, qty = 1) {
  const c = contract(x);
  if (!c || !qty) return S.legs;
  let legs = S.legs.length && S.legs[0].t !== c.t ? [] : S.legs.slice();
  const i = legs.findIndex(l => l.key === c.key);
  if (i >= 0) {
    const q = legs[i].qty + qty;
    if (q === 0) legs.splice(i, 1); else legs[i] = { ...legs[i], qty: q, px: legPx(c, q) ?? legs[i].px };
  } else {
    legs.push({ key: c.key, t: c.t, e: c.e, cp: c.cp, k: c.k, qty, px: legPx(c, qty), T: c.T, iv: c.ivf ?? c.iv ?? null, F: c.F, d: c.d });
  }
  return setLegs(legs);
}
const legPx = (c, qty) => (qty > 0 ? (c.ask > 0 ? c.ask : c.mid) : (c.bid > 0 ? c.bid : c.mid)) ?? null;
export function setLegs(legs) {
  S.legs = legs;
  save("legs", legs);
  emit("legs");
  return legs;
}

/* ---------- paper book ---------- */

/** POST to the paper book: bookDo({action:"open", key, qty}) etc. Returns the response; `error` is set if refused. */
export async function bookDo(body) {
  let r;
  try { r = await api("/api/book", body); } catch (e) { return { error: "The engine did not answer." }; }
  if (r && Array.isArray(r.open)) { S.book = r; emit("book"); }
  return r || { error: "No answer." };
}

/* ---------- theme and the native app ---------- */

export const isDark = () => document.documentElement.dataset.theme !== "light";
export function setTheme(mode) {
  if (mode === "light") document.documentElement.dataset.theme = "light"; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem("tn_theme", mode); } catch (e) { /* ignore */ }
  emit("theme", mode);
  tellApp();
}
/** Tell the Mac app (if we are inside it) the title-strip colour and the window title. */
export function tellApp(extra) {
  try {
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--panel").trim();
    window.webkit?.messageHandlers?.app?.postMessage({ bg, dark: isDark(), title: document.title, ...(extra || {}) });
  } catch (e) { /* not in the app */ }
}
export const inApp = () => !!window.webkit?.messageHandlers?.app && document.documentElement.classList.contains("in-app");

/* ---------- formatters: every number on screen goes through one of these ---------- */

const ok = v => v != null && v !== "" && Number.isFinite(+v);
const DASH = "—";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ymd = e => { const [y, m, d] = String(e).slice(0, 10).split("-").map(Number); return { y, m, d }; };
const grp = (v, dp) => Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const sign = v => (v > 0 ? "+" : v < 0 ? "−" : "");

export const f = {
  ok, DASH,
  /** 1,234.57 */
  num: (v, dp = 2) => (ok(v) ? (v < 0 ? "−" : "") + grp(+v, dp) : DASH),
  /** +1,234.57 / −1,234.57 */
  snum: (v, dp = 2) => (ok(v) ? sign(+v) + grp(+v, dp) : DASH),
  /** 1,235 */
  int: v => (ok(v) ? (v < 0 ? "−" : "") + grp(Math.round(+v), 0) : DASH),
  /** option or share price: 1.25 */
  px: (v, dp = 2) => (ok(v) ? (v < 0 ? "−" : "") + grp(+v, dp) : DASH),
  /** $1,235 (dp = 2 → $1,234.57) */
  usd: (v, dp = 0) => (ok(v) ? (v < 0 ? "−$" : "$") + grp(+v, dp) : DASH),
  /** +$1,235 / −$1,235 */
  susd: (v, dp = 0) => (ok(v) ? sign(+v) + "$" + grp(+v, dp) : DASH),
  /** fraction → 12.3% */
  pct: (v, dp = 1) => (ok(v) ? (v < 0 ? "−" : "") + Math.abs(v * 100).toFixed(dp) + "%" : DASH),
  /** fraction → +12.3% / −12.3% */
  spct: (v, dp = 1) => (ok(v) ? sign(+v) + Math.abs(v * 100).toFixed(dp) + "%" : DASH),
  /** volatility as a fraction → 21.5% */
  iv: (v, dp = 1) => (ok(v) ? (v * 100).toFixed(dp) + "%" : DASH),
  /** vol points difference: +1.2 */
  pts: (v, dp = 1) => (ok(v) ? sign(+v) + Math.abs(v * 100).toFixed(dp) : DASH),
  /** ratio: 0.82× */
  x: (v, dp = 2) => (ok(v) ? (+v).toFixed(dp) + "×" : DASH),
  delta: (v, dp = 2) => (ok(v) ? (v < 0 ? "−" : "") + Math.abs(v).toFixed(dp) : DASH),
  /** 12.3K, 4.5M, 1.2B */
  compact: v => {
    if (!ok(v)) return DASH;
    const a = Math.abs(v), s = v < 0 ? "−" : "";
    if (a >= 1e9) return s + (a / 1e9).toFixed(a >= 1e10 ? 1 : 2) + "B";
    if (a >= 1e6) return s + (a / 1e6).toFixed(a >= 1e7 ? 1 : 2) + "M";
    if (a >= 1e3) return s + (a / 1e3).toFixed(a >= 1e4 ? 0 : 1) + "K";
    return s + String(Math.round(a));
  },
  /** $12.3K, $4.5M */
  cusd: v => (ok(v) ? (v < 0 ? "−$" : "$") + f.compact(Math.abs(v)) : DASH),
  /** strike without trailing zeros: 150, 152.5 */
  strike: k => (ok(k) ? String(+(+k).toFixed(3)) : DASH),
  /** "2026-11-20" → Nov 20 */
  date: e => { if (!e) return DASH; const p = ymd(e); return `${MON[p.m - 1]} ${p.d}`; },
  /** → Nov 20 '26 */
  dateY: e => { if (!e) return DASH; const p = ymd(e); return `${MON[p.m - 1]} ${p.d} '${String(p.y).slice(2)}`; },
  /** → Fri */
  dow: e => { if (!e) return DASH; const p = ymd(e); return DOW[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()]; },
  /** 34d */
  dte: d => (ok(d) ? `${d}d` : DASH),
  /** probability → "1 in 262" (or a percentage when it is 10% or more) */
  odds: p => (!ok(p) || p <= 0 ? DASH : p >= 0.1 ? (p * 100).toFixed(0) + "%" : "1 in " + grp(Math.round(1 / p), 0)),
  /** "up" / "down" / "" for colouring a signed number */
  cls: v => (ok(v) ? (v > 0 ? "up" : v < 0 ? "down" : "") : ""),
  /** ISO timestamp from the engine (New York time) → 09:45 */
  time: ts => (ts ? String(ts).slice(11, 16) : DASH),
  /** → "12m ago", "3h ago", "2d ago" */
  ago: ts => {
    if (!ts) return DASH;
    const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
    return s < 90 ? "just now" : s < 5400 ? Math.round(s / 60) + "m ago" : s < 129600 ? Math.round(s / 3600) + "h ago" : Math.round(s / 86400) + "d ago";
  },
  cp: cp => (cp === "C" ? "call" : "put"),
};

/** Third Friday of the month (standard monthly expiry)? */
export function isMonthly(e) {
  const p = ymd(e), dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  return dow === 5 && p.d >= 15 && p.d <= 21;
}

/** Calendar days from today (New York date of the last refresh) to a date string. */
export function daysTo(e) {
  const base = (S.state?.now || new Date().toISOString()).slice(0, 10), a = ymd(base), b = ymd(e);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
}

export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
