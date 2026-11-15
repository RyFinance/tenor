// Overview — one ticker at a glance: price with the implied cone, the realised-vol cone, implied vs realised, its best contracts.
import { S, f, esc, volRow, history, select, pref, go } from "../core.js";
import { table, chips, kv, panel, bind, clabel, loading } from "../ui.js";
import * as C from "../charts.js";

let span = pref("ov.span") || "6M";
const SPANS = { "1M": 21, "3M": 63, "6M": 126, "1Y": 252, "2Y": 504 };

function header(v) {
  const next = (v.term || []).find(t => t.d >= 1 && t.em != null), mo = (v.term || []).find(t => t.d >= 25 && t.em != null);
  return kv([
    { k: "Last", v: f.px(v.spot), sub: `<span class="${f.cls(v.chg1d)}">${f.spct(v.chg1d, 2)}</span>` },
    { k: "5 days", v: f.spct(v.chg5d), cls: f.cls(v.chg5d) }, { k: "1 month", v: f.spct(v.chg1m), cls: f.cls(v.chg1m) },
    { k: "52w range", v: `${f.num(v.lo52, 0)}–${f.num(v.hi52, 0)}`, sub: v.hi52 && v.lo52 ? f.pct((v.spot - v.lo52) / (v.hi52 - v.lo52), 0) : "" },
    { k: "IV 30d", v: f.iv(v.atm30) }, { k: "RV 21d", v: f.iv(v.hv) },
    { k: "IV / RV", v: f.x(v.iv_rv), cls: v.iv_rv < 0.9 ? "up" : v.iv_rv > 1.2 ? "down" : "" },
    { k: "IV rank", v: v.iv_rank != null ? f.pct(v.iv_rank, 0) : `${v.iv_days || 0}/20`, title: "Needs 20 sessions of stored IV" },
    { k: "Skew 5%", v: f.pts(v.skew) },
    { k: "Move " + (next ? f.date(next.e) : ""), v: next ? "±" + f.pct(next.em) : f.DASH, sub: next ? "±" + f.px(next.em * v.spot) : "" },
    { k: "Move ~1m", v: mo ? "±" + f.pct(mo.em) : f.DASH, sub: mo ? f.date(mo.e) : "" },
    { k: "Earnings", v: v.earn ? f.date(v.earn) : f.DASH, sub: v.earn_d != null ? v.earn_d + "d" : "", cls: v.earn_d != null && v.earn_d <= 14 ? "amb" : "" },
  ], { cls: "tight" });
}

export default {
  id: "overview",
  deps: [],
  async render(root, ctx) {
    const sym = S.sym, v = volRow(sym);
    if (!v) { root.innerHTML = `<div class="empty"><b>No data for ${esc(sym)}</b></div>`; return; }
    if (root.dataset.sym !== sym || !root.querySelector("#ov-px")) {
      root.dataset.sym = sym;
      root.innerHTML = `<section class="pnl"><div class="ph"><h3>${esc(sym)}</h3><span class="s">overview</span><div class="r"><a class="link" data-go="chain">Chain</a>&nbsp;·&nbsp;<a class="link" data-go="surface">Surface</a>&nbsp;·&nbsp;<a class="link" data-go="builder">Builder</a></div></div><div id="ov-kv"></div></section>
        ${panel({ title: "Price", sub: "daily, adjusted · dashed lines: the options market's ±1σ range to each expiry", right: `<span id="ov-span"></span>`, flush: true, body: `<div id="ov-px" style="padding:8px 10px 4px">${loading("Loading history")}</div>` })}
        <div class="cols2">
          ${panel({ title: "Volatility cone", sub: "realised vol by window over two years · blue: implied term structure today", flush: true, body: `<div id="ov-cone" style="padding:8px 10px 4px"></div>` })}
          ${panel({ title: "Implied vs realised", sub: "21-day realised vol over two years · amber: 30d implied", flush: true, body: `<div id="ov-ivh" style="padding:8px 10px 4px"></div>` })}
        </div>
        <div class="cols2">
          ${panel({ title: "Cheapest contracts", sub: "below their smile", flush: true, body: `<div id="ov-cheap"></div>` })}
          ${panel({ title: "Most active", sub: "by premium", flush: true, body: `<div id="ov-act"></div>` })}
        </div>`;
      bind(root, { "chip:span": val => { span = val; pref("ov.span", val); this.render(root, ctx); } });
    }
    root.querySelector("#ov-kv").innerHTML = header(v);
    root.querySelector("#ov-span").innerHTML = chips("span", Object.keys(SPANS), span);
    const h = await history(sym);
    if (S.sym !== sym) return;
    if (h.empty) root.querySelector("#ov-px").innerHTML = `<div class="empty"><b>No price history</b><span>The next refresh downloads it.</span></div>`;
    else {
      const cone = (v.term || []).filter(t => t.em != null && t.d <= Math.max(10, SPANS[span] * 0.7)).map(t => ({ d: t.d, up: v.spot * Math.exp(t.em), dn: v.spot * Math.exp(-t.em) }));
      const n = h.c.length, sma = k => h.c.map((_, i) => (i + 1 >= k ? h.c.slice(i + 1 - k, i + 1).reduce((a, b) => a + b, 0) / k : null));
      C.candles(root.querySelector("#ov-px"), { dates: h.dates, o: h.o, h: h.h, l: h.l, c: h.c, v: h.v },
        { h: 300, last: SPANS[span], overlays: [{ name: "50d", ys: sma(50), color: "amber" }, { name: "200d", ys: sma(200), color: "violet" }], cone,
          marks: v.earn ? [] : [] });
      if (h.cone) {
        const c = h.cone, w = c.win;
        C.line(root.querySelector("#ov-cone"), { h: 220, legend: true,
          ribbons: [{ lo: w.map((d, i) => [d, c.min[i]]), hi: w.map((d, i) => [d, c.max[i]]), color: "mut", opacity: 0.08 },
            { lo: w.map((d, i) => [d, c.p25[i]]), hi: w.map((d, i) => [d, c.p75[i]]), color: "mut", opacity: 0.14 }],
          series: [{ name: "Median", pts: w.map((d, i) => [d, c.med[i]]), color: "mut", dash: true },
            { name: "Realised now", pts: w.map((d, i) => [d, c.now[i]]), color: "amber", dots: true },
            { name: "Implied", pts: (v.term || []).filter(t => t.iv != null && t.d <= 130).map(t => [t.d, t.iv]), color: "acc", width: 1.8 }],
          x: { type: "num", label: "Window / days to expiry", fmt: x => x + "d" }, y: { fmt: y => f.pct(y, 0) } });
      }
      const pts = h.dates.map((d, i) => [d, h.hv21[i]]).filter(p => p[1] != null);
      const ivp = (h.ivh || []).map(p => [p[0], p[1]]);
      C.line(root.querySelector("#ov-ivh"), { h: 220, legend: true,
        series: [{ name: "Realised 21d", pts, color: "tx-2", width: 1.2 }, { name: "Implied 30d", pts: ivp, color: "amber", dots: ivp.length < 30 ? true : "last", width: 1.8 }],
        hmarks: [{ y: v.atm30, label: `IV now ${f.iv(v.atm30)}`, color: "amber" }],
        x: { type: "date" }, y: { fmt: y => f.pct(y, 0) } });
    }
    const cheap = S.latest.screener.filter(r => r.ticker === sym && !r.check && r.edge_pct > 0);
    table(root.querySelector("#ov-cheap"), { id: "ov-cheap", rows: cheap, sel: S.sel?.key, sort: { k: "edge_pct", dir: -1 }, maxH: 300, nav: false, empty: "Nothing priced below its smile",
      cols: [{ k: "expiry", label: "Contract", l: true, fmt: (x, r) => clabel(r, { noSym: true }) }, { k: "dte", label: "DTE" }, { k: "ask", label: "Ask", fmt: x => f.px(x) },
        { k: "model", label: "Fair", fmt: x => f.px(x) }, { k: "edge_pct", label: "Edge", fmt: x => f.spct(x), cls: "up" }, { k: "delta", label: "Δ", fmt: x => f.delta(x) }],
      onRow: r => select(r) });
    const act = (S.latest.flow || []).filter(r => r.t === sym).map(r => ({ ...r, key: `${r.t}|${r.e}|${r.cp}|${r.k}` }));
    table(root.querySelector("#ov-act"), { id: "ov-act", rows: act, sel: S.sel?.key, sort: { k: "prem", dir: -1 }, maxH: 300, nav: false, empty: "No contract traded 50+ today",
      cols: [{ k: "e", label: "Contract", l: true, fmt: (x, r) => clabel(r, { noSym: true }) }, { k: "vol", label: "Volume", fmt: x => f.compact(x) }, { k: "oi", label: "OI", fmt: x => f.compact(x) },
        { k: "prem", label: "Premium", fmt: x => f.cusd(x) }, { k: "iv", label: "IV", fmt: x => f.iv(x) }],
      onRow: r => select(r) });
  },
};
