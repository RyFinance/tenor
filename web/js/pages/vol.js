// Vol — the volatility board: one row per ticker, a term-structure matrix, and the selected ticker's term structure.
import { S, f, esc, volRow, setSym, pref, go } from "../core.js";
import { table, chips, panel, bind, heat, symLink, csv, kv } from "../ui.js";
import * as C from "../charts.js";

const TENORS = [[7, "1w"], [14, "2w"], [30, "1m"], [60, "2m"], [91, "3m"], [182, "6m"]];
let mtx = pref("vol.mtx") || "level";

/** ATM IV at a tenor, interpolated linearly in total variance between the fitted expiries (no extrapolation). */
function ivAt(term, d) {
  const p = (term || []).filter(t => t.iv != null && t.T > 0);
  if (!p.length) return null;
  const T = d / 365;
  if (T < p[0].T * 0.8 || T > p[p.length - 1].T * 1.15) return null;
  if (T <= p[0].T) return p[0].iv;
  if (T >= p[p.length - 1].T) return p[p.length - 1].iv;
  for (let i = 1; i < p.length; i++) if (p[i].T >= T) {
    const a = p[i - 1], b = p[i], w = (T - a.T) / (b.T - a.T);
    return Math.sqrt((a.iv * a.iv * a.T * (1 - w) + b.iv * b.iv * b.T * w) / T);
  }
  return null;
}
const nextEm = (v, monthly) => {
  const t = (v.term || []).find(x => x.d >= 1 && (!monthly || isThirdFri(x.e)) && x.em != null);
  return t ? t.em : null;
};
const isThirdFri = e => { const d = new Date(e + "T12:00:00Z"); return d.getUTCDay() === 5 && d.getUTCDate() >= 15 && d.getUTCDate() <= 21; };

function rows() {
  return S.latest.vol.map(v => {
    const i1 = ivAt(v.term, 30), i3 = ivAt(v.term, 91);
    return { ...v, key: v.ticker, slope: i1 && i3 ? i3 - i1 : null, em_w: nextEm(v, false), em_m: nextEm(v, true), vrp: v.atm30 && v.hv ? v.atm30 - v.hv : null };
  });
}

const COLS = [
  { k: "ticker", label: "Name", l: true, fmt: v => `<b>${esc(v)}</b>` },
  { k: "spot", label: "Last", fmt: v => f.px(v) },
  { k: "chg1d", label: "1d", fmt: v => f.spct(v), cls: v => f.cls(v) },
  { k: "chg1m", label: "1m", fmt: v => f.spct(v, 0), cls: v => f.cls(v) },
  { k: "atm30", label: "IV 30d", title: "At-the-money implied vol of the expiry nearest 30 days", fmt: v => f.iv(v), heat: v => heat(v, 0.1, 0.8, { max: 30 }) },
  { k: "hv", label: "RV 21d", title: "21-day realised vol, bipower (robust to one gap)", fmt: v => f.iv(v) },
  { k: "iv_rv", label: "IV/RV", title: "Implied 30d over realised 21d. Below 1: options cheap to recent movement", fmt: v => f.x(v), heat: v => heat(v, 0.6, 1.6, { mid: 1, flip: true }) },
  { k: "vrp", label: "IV−RV", title: "Implied minus realised, vol points", fmt: v => f.pts(v), cls: v => (v < 0 ? "up" : "") },
  { k: "iv_rank", label: "IV rank", title: "Where today's 30d IV sits in its own stored range (needs 20 sessions of history)", fmt: (v, r) => (v != null ? f.pct(v, 0) : `<span class="faint" title="${r.iv_days || 0} of 20 sessions stored">${r.iv_days || 0}/20</span>`) },
  { k: "hv_pct", label: "RV pct", title: "Percentile of today's 21d realised vol within the last year", fmt: v => f.pct(v, 0), heat: v => heat(v, 0, 1, { max: 22, color: "--amber" }) },
  { k: "front", label: "Front", title: "ATM IV of the first expiry at least 5 days out", fmt: (v, r) => `${f.iv(v)}<span class="faint"> ${r.front_dte ?? ""}d</span>` },
  { k: "slope", label: "3m−1m", title: "Term slope: 3-month minus 1-month ATM IV. Negative = inverted (stress or event)", fmt: v => f.pts(v), cls: v => (v < 0 ? "down" : "") },
  { k: "skew", label: "Skew", title: "Smile IV 5% below the forward minus 5% above, ~30d expiry", fmt: v => f.pts(v) },
  { k: "rr25", label: "25Δ RR", title: "25-delta call IV minus 25-delta put IV, ~30d", fmt: v => f.pts(v), cls: v => f.cls(v) },
  { k: "bf25", label: "25Δ fly", title: "Average of 25-delta wings minus ATM, ~30d", fmt: v => f.pts(v) },
  { k: "em_w", label: "Move wk", title: "Implied ±1σ move to the next expiry", fmt: v => (v != null ? "±" + f.pct(v) : f.DASH) },
  { k: "em_m", label: "Move mo", title: "Implied ±1σ move to the next monthly expiry", fmt: v => (v != null ? "±" + f.pct(v) : f.DASH) },
  { k: "pc_oi", label: "P/C OI", title: "Put over call open interest", fmt: v => f.num(v), heat: v => heat(v, 0.4, 2, { mid: 1, flip: true, max: 20 }) },
  { k: "volume", label: "Opt vol", fmt: v => f.compact(v) },
  { k: "earn_d", label: "Earn", title: "Days to the next earnings date", fmt: (v, r) => (v != null && v >= 0 ? `<span class="${v <= 14 ? "amb" : ""}" title="${r.earn}">${v}d</span>` : f.DASH) },
  { k: "cheap", label: "Cheap", title: "Contracts priced below their smile", fmt: v => (v ? `<span class="up">${v}</span>` : `<span class="faint">0</span>`) },
];

function matrix(el, rs) {
  const tick = rs.map(r => r.ticker), z = rs.map(r => TENORS.map(([d]) => {
    const v = ivAt(r.term, d);
    if (mtx === "level") return v;
    const b = ivAt(r.term, 30);
    return v != null && b ? v / b : null;
  }));
  C.heat(el, { rows: tick, cols: TENORS.map(t => t[1]), z, scale: mtx === "level" ? "seq" : "div", mid: mtx === "level" ? undefined : 1,
    fmt: v => (mtx === "level" ? (v * 100).toFixed(0) : v.toFixed(2)), rowW: 52, cellH: 17, onCell: r => setSym(tick[r]) });
}

function detail(root) {
  const v = volRow(S.sym);
  root.querySelector("#vol-dt-h").textContent = `${S.sym} term structure`;
  if (!v) return;
  const pts = (v.term || []).filter(t => t.iv != null);
  C.line(root.querySelector("#vol-term"), {
    h: 200, legend: true,
    series: [{ name: "ATM IV", pts: pts.map(t => [t.d, t.iv]), color: "acc", dots: true, width: 1.8 }],
    hmarks: [{ y: v.hv, label: `RV 21d ${f.iv(v.hv)}`, color: "amber" }, v.hv63 ? { y: v.hv63, label: `RV 63d ${f.iv(v.hv63)}`, color: "mut" } : null].filter(Boolean),
    x: { type: "num", label: "Days to expiry", fmt: x => x + "d" }, y: { fmt: y => f.pct(y, 0) },
  });
  table(root.querySelector("#vol-exp"), { id: "vol-exp", rows: v.term.map(t => ({ ...t, key: t.e })), maxH: 230, nav: false, sort: { k: "d", dir: 1 },
    cols: [{ k: "e", label: "Expiry", l: true, fmt: (x, r) => `${f.date(x)} <span class="faint">${f.dow(x)}${isThirdFri(x) ? " · M" : ""}</span>` }, { k: "d", label: "DTE" },
      { k: "iv", label: "ATM IV", fmt: x => f.iv(x) }, { k: "em", label: "±1σ", fmt: x => (x != null ? f.pct(x) : f.DASH) },
      { k: "em$", label: "±$", val: r => (r.em != null ? r.em * v.spot : null), fmt: x => f.px(x) },
      { k: "F", label: "Forward", fmt: x => f.px(x) }, { k: "par", label: "Parity", c: true, fmt: x => (x ? `<span class="up">✓</span>` : `<span class="faint" title="Forward estimated, not pinned by parity">est</span>`) }],
    onRow: r => go("chain") });
  root.querySelector("#vol-kv").innerHTML = kv([
    { k: "IV 30d", v: f.iv(v.atm30) }, { k: "RV 10d", v: f.iv(v.hv10) }, { k: "RV 63d", v: f.iv(v.hv63) },
    { k: "52w range", v: `${f.num(v.lo52, 0)}–${f.num(v.hi52, 0)}` }, { k: "Earnings", v: v.earn ? f.date(v.earn) : f.DASH, sub: v.earn_d != null ? v.earn_d + "d" : "" },
  ], { cls: "tight" });
}

export default {
  id: "vol",
  deps: ["sym"],
  async render(root, ctx) {
    if (!root.querySelector("#vol-tbl")) {
      root.innerHTML = `${panel({ title: "Volatility board", sub: "30 names · implied from the last refresh, realised from daily closes · click a row to focus it", right: `<button class="btn" data-act="csv">CSV</button>`, flush: true, body: `<div id="vol-tbl"></div>` })}
        <div class="cols2">
          ${panel({ title: "Term-structure matrix", sub: "ATM IV by tenor, interpolated in total variance", right: `<span id="vol-mtx-sw"></span>`, flush: true, body: `<div id="vol-mtx" style="padding:8px 10px"></div>` })}
          <section class="pnl"><div class="ph"><h3 id="vol-dt-h"></h3><span class="s">realised vol for reference</span></div><div id="vol-kv"></div><div id="vol-term" style="padding:8px 10px 0"></div><div id="vol-exp"></div></section>
        </div>`;
      bind(root, {
        "act:csv": () => csv("tenor-vol-board.csv", COLS.map(c => ({ k: c.k })), rows()),
        "chip:mtx": v => { mtx = v; pref("vol.mtx", v); root.querySelector("#vol-mtx-sw").innerHTML = chips("mtx", [{ v: "level", label: "Level" }, { v: "ratio", label: "÷ 1m" }], mtx); matrix(root.querySelector("#vol-mtx"), rows()); },
      });
    }
    const rs = rows();
    table(root.querySelector("#vol-tbl"), { id: "vol", rows: rs, cols: COLS, sel: S.sym, sort: { k: "ticker", dir: 1 }, maxH: 470, onRow: r => setSym(r.ticker), onDbl: r => go("overview", r.ticker) });
    root.querySelector("#vol-mtx-sw").innerHTML = chips("mtx", [{ v: "level", label: "Level" }, { v: "ratio", label: "÷ 1m" }], mtx);
    matrix(root.querySelector("#vol-mtx"), rs);
    detail(root);
  },
};
