// Monitor — the landing page: market strip, the two ranked boards, implied vs realised, cheapest by name.
import { S, f, esc, volRow, select, pref, go } from "../core.js";
import { table, chips, kv, panel, bind, heat, clabel, symLink } from "../ui.js";
import * as C from "../charts.js";

const mode = { top: pref("mon.top") || "live", weekly: pref("mon.weekly") || "live" };

function strip() {
  const lt = S.latest, items = [];
  for (const s of ["SPY", "QQQ", "IWM", "DIA"]) {
    const v = volRow(s);
    if (v) items.push({ k: s, v: f.px(v.spot), sub: `<span class="${f.cls(v.chg1d)}">${f.spct(v.chg1d, 2)}</span>` });
  }
  for (const m of lt.market || []) {
    if (m.sym === "^IRX") continue;
    items.push({ k: m.name, v: f.num(m.last, 2) + (m.sym === "^TNX" ? "%" : ""), sub: `<span class="${f.cls(m.chg1d)}">${m.sym === "^TNX" ? f.snum((m.last - m.prev) * 100, 0) + "bp" : f.spct(m.chg1d, 1)}</span>` });
  }
  const sc = lt.screener || [], cheap = sc.filter(r => r.edge_pct > 0 && !r.check).length;
  items.push({ k: "Candidates", v: f.int(sc.length), sub: `${f.int(cheap)} cheap`, title: "Contracts that passed the liquidity filters, and how many are priced below their smile" });
  items.push({ k: "Median IV / RV", v: f.x(med(lt.vol.map(v => v.iv_rv))), title: "Across the 30 names: implied 30-day vol over 21-day realised vol" });
  return kv(items, { cls: "tight" });
}
const med = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; };

const trail = t => {
  if (!t || t.filter(x => x != null).length < 2) return "";
  return C.spark(t.map(x => (x == null ? null : -x)), { w: 44, h: 14, color: "acc" });
};

function boardCols(locked) {
  const cols = [
    { k: "rank", label: "#", w: 30, fmt: (v, r) => `<b>${v}</b>` },
    { k: "move", label: "Δ", title: "Places moved since the previous hourly refresh", sort: false,
      fmt: (v, r) => (r.new ? `<span class="tag acc">new</span>` : v > 0 ? `<span class="up">▲${v}</span>` : v < 0 ? `<span class="down">▼${-v}</span>` : `<span class="faint">·</span>`), hide: locked },
    { k: "trail", label: "Trail", title: "Rank over the last refreshes", sort: false, fmt: v => trail(v), hide: locked },
    { k: "ticker", label: "Contract", l: true, fmt: (v, r) => clabel(r) },
    { k: "dte", label: "DTE" },
    { k: "bid", label: "Bid", fmt: v => f.px(v) },
    { k: "ask", label: "Ask", fmt: v => f.px(v) },
    { k: "edge_pct", label: "Edge", title: "Smile value minus the ask, as a share of the ask", fmt: v => f.spct(v), cls: v => f.cls(v), heat: v => heat(v, -0.08, 0.08, { mid: 0 }) },
    { k: "iv_ask", label: "IV ask", fmt: v => f.iv(v) },
    { k: "iv_fit", label: "Smile", title: "The fitted smile's vol at this strike", fmt: v => f.iv(v) },
    { k: "hv", label: "RV", title: "21-day realised vol (bipower)", fmt: v => f.iv(v) },
    { k: "delta", label: "Δ", title: "Delta", fmt: v => f.delta(v) },
    { k: "breakeven_pct", label: "B/E", title: "Move needed in the option's direction to break even at expiry", fmt: v => f.spct(v) },
  ];
  if (locked) cols.push(
    { k: "entry_ask", label: "Entry", fmt: v => f.px(v) }, { k: "mark_bid", label: "Mark", fmt: v => f.px(v) },
    { k: "ret", label: "Return", fmt: v => f.spct(v), cls: v => f.cls(v) });
  else cols.push({ k: "score", label: "Score", title: "0–100: 70% cheapness to the smile, 30% implied below realised", fmt: v => f.int(v) });
  return cols;
}

function board(el, b) {
  const st = S.state, locked = mode[b] === "locked";
  const rows = (locked ? st.locked[b] : st.live[b]) || [];
  const w = st.week || {};
  table(el, { id: "mon-" + b + (locked ? "-l" : ""), rows, cols: boardCols(locked), sel: S.sel?.key, sort: { k: "rank", dir: 1 }, nav: true,
    empty: locked ? (w.locked ? "Nothing was locked for this board" : `This week's list locks ${w.next_lock || "on Monday at 9:45 ET"}`) : "No contracts pass the filters right now",
    onRow: r => select(r) });
}

export default {
  id: "monitor",
  deps: ["sel"],
  async render(root, ctx) {
    if (!root.querySelector("#mon-top")) {
      root.innerHTML = `<div id="mon-strip"></div>
        ${panel({ title: "Best value · 8–45 days", sub: "ranked hourly against each expiry's fitted smile", right: `<span id="mon-sw-top"></span>`, flush: true, body: `<div id="mon-top"></div>` })}
        ${panel({ title: "Weeklies · 1–7 days", sub: "cheapest short-dated contracts", right: `<span id="mon-sw-weekly"></span>`, flush: true, body: `<div id="mon-weekly"></div>` })}
        <div class="cols2 w32">
          ${panel({ title: "Implied vs realised", sub: "30-day ATM IV against 21-day realised · click a name to open it", flush: true, body: `<div id="mon-sc" style="padding:8px 10px 4px"></div>` })}
          ${panel({ title: "Cheapest by name", sub: "best clean edge per ticker", flush: true, body: `<div id="mon-names"></div>` })}
        </div>`;
      bind(root, { "chip:mode": (v, el) => { const b = el.closest("[id^=mon-sw-]").id.slice(7); mode[b] = v; pref("mon." + b, v); this.render(root, ctx); } });
    }
    root.querySelector("#mon-strip").innerHTML = `<section class="pnl">${strip()}</section>`;
    for (const b of ["top", "weekly"]) {
      const n = (S.state.locked[b] || []).length;
      root.querySelector("#mon-sw-" + b).innerHTML = chips("mode", [{ v: "live", label: "Live" }, { v: "locked", label: "This week", sub: n || "" }], mode[b]);
      board(root.querySelector("#mon-" + b), b);
    }
    const vol = S.latest.vol.filter(v => v.hv && v.atm30);
    C.scatter(root.querySelector("#mon-sc"), {
      h: 280, diag: true, labels: true,
      pts: vol.map(v => ({ x: v.hv, y: v.atm30, label: v.ticker, data: v.ticker, color: v.iv_rv < 0.9 ? "up" : v.iv_rv > 1.2 ? "down" : "acc" })),
      x: { label: "Realised 21d", fmt: x => f.pct(x, 0) }, y: { label: "Implied 30d", fmt: y => f.pct(y, 0) },
      onClick: p => go("overview", p.data),
    });
    const best = new Map();
    for (const r of S.latest.screener) if (!r.check && r.edge_pct > 0 && (!best.has(r.ticker) || r.edge_pct > best.get(r.ticker).edge_pct)) best.set(r.ticker, r);
    table(root.querySelector("#mon-names"), { id: "mon-names", rows: [...best.values()], sel: S.sel?.key, sort: { k: "edge_pct", dir: -1 }, maxH: 280, nav: false,
      cols: [{ k: "ticker", label: "Name", l: true, fmt: v => symLink(v, "chain") }, { k: "expiry", label: "Contract", l: true, fmt: (v, r) => clabel(r, { noSym: true }) },
        { k: "ask", label: "Ask", fmt: v => f.px(v) }, { k: "edge_pct", label: "Edge", fmt: v => f.spct(v), cls: "up" }],
      onRow: r => select(r) });
  },
};
