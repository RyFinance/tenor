// Flow — where the option volume is: totals, call vs put by name, and the most active contracts.
import { S, f, select, pref, setSym } from "../core.js";
import { table, chips, bind, sep, clabel, kv, panel, heat, csv, symLink } from "../ui.js";
import * as C from "../charts.js";

const F = Object.assign({ cp: "all", mine: false, dte: "all" }, pref("flow") || {});

const COLS = [
  { k: "t", label: "Name", l: true, fmt: v => symLink(v, "chain") },
  { k: "e", label: "Contract", l: true, fmt: (v, r) => clabel(r, { noSym: true }) },
  { k: "d", label: "DTE" },
  { k: "x", label: "Money", title: "Log-moneyness ln(K/F): negative = below the forward", fmt: v => f.spct(v, 1) },
  { k: "vol", label: "Volume", fmt: v => f.compact(v), heat: v => heat(Math.log10(v || 1), 2, 5, { max: 26 }) },
  { k: "oi", label: "OI", fmt: v => f.compact(v) },
  { k: "voi", label: "Vol/OI", title: "Volume over open interest. Above 1 suggests new positions opened today", fmt: v => f.num(v, 2), heat: v => heat(v, 0.5, 4, { max: 26, color: "--amber" }) },
  { k: "prem", label: "Premium", title: "Volume × last price × 100", fmt: v => f.cusd(v) },
  { k: "last", label: "Last", fmt: v => f.px(v) },
  { k: "b", label: "Bid", fmt: v => f.px(v) },
  { k: "a", label: "Ask", fmt: v => f.px(v) },
  { k: "iv", label: "IV", fmt: v => f.iv(v) },
  { k: "delta", label: "Delta", fmt: v => f.delta(v) },
  { k: "edge", label: "Edge", fmt: v => f.spct(v), cls: v => f.cls(v) },
];

function filtered() {
  return (S.latest.flow || []).map(r => ({ ...r, key: `${r.t}|${r.e}|${r.cp}|${r.k}` })).filter(r => (F.cp === "all" || r.cp === F.cp)
    && (!F.mine || r.t === S.sym) && (F.dte === "all" || (F.dte === "w" ? r.d <= 7 : r.d > 7)));
}

function controls(ctx, root) {
  ctx.sub.innerHTML = chips("cp", [{ v: "all", label: "Both" }, { v: "C", label: "Calls" }, { v: "P", label: "Puts" }], F.cp) + sep()
    + chips("dte", [{ v: "all", label: "Any expiry" }, { v: "w", label: "≤ 7d" }, { v: "m", label: "> 7d" }], F.dte) + sep()
    + chips("mine", [{ v: "1", label: `${S.sym} only` }], F.mine ? "1" : "");
  ctx.bar.innerHTML = `<button class="btn" data-act="csv">CSV</button>`;
  const redraw = () => { pref("flow", F); controls(ctx, root); draw(root); };
  bind(ctx.sub, { "chip:cp": v => { F.cp = v; redraw(); }, "chip:dte": v => { F.dte = v; redraw(); }, "chip:mine": () => { F.mine = !F.mine; redraw(); } });
  bind(ctx.bar, { "act:csv": () => csv("tenor-flow.csv", COLS.map(c => ({ k: c.k })), filtered()) });
}

function draw(root) {
  const vol = S.latest.vol;
  const cv = sum(vol, "cvol"), pv = sum(vol, "pvol"), cp = sum(vol, "prem_c"), pp = sum(vol, "prem_p");
  root.querySelector("#fl-kv").innerHTML = kv([
    { k: "Call volume", v: f.compact(cv), cls: "up" }, { k: "Put volume", v: f.compact(pv), cls: "down" },
    { k: "Put / call", v: f.num(pv / Math.max(cv, 1)) },
    { k: "Call premium", v: f.cusd(cp) }, { k: "Put premium", v: f.cusd(pp) },
    { k: "Most active", v: [...vol].sort((a, b) => (b.volume || 0) - (a.volume || 0))[0]?.ticker || f.DASH },
  ], { cls: "tight" });
  const by = [...vol].sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, 20);
  C.bars(root.querySelector("#fl-bars"), { h: 250, stacked: true, cats: by.map(v => v.ticker),
    series: [{ name: "Calls", color: "up", vals: by.map(v => v.cvol || 0) }, { name: "Puts", color: "down", vals: by.map(v => v.pvol || 0) }],
    y: { fmt: v => f.compact(v) }, onClick: c => setSym(c) });
  table(root.querySelector("#fl-tbl"), { id: "flow", rows: filtered(), cols: COLS, sel: S.sel?.key, sort: { k: "prem", dir: -1 }, limit: 150,
    empty: "No active contracts match", onRow: r => select(r) });
}
const sum = (a, k) => a.reduce((s, v) => s + (v[k] || 0), 0);

export default {
  id: "flow",
  deps: ["sel", "sym"],
  async render(root, ctx) {
    if (!root.querySelector("#fl-tbl")) {
      root.innerHTML = `<section class="pnl"><div class="strip">Totals are the last session's, from delayed data. Volume says how much traded, not who bought or sold, so it is not a directional signal on its own.</div><div id="fl-kv"></div></section>
        ${panel({ title: "Volume by name", sub: "calls and puts, top 20 · click a bar to focus the name", flush: true, body: `<div id="fl-bars" style="padding:8px 10px 4px"></div>` })}
        ${panel({ title: "Most active contracts", sub: "by premium traded, volume ≥ 50", flush: true, body: `<div id="fl-tbl"></div>` })}`;
    }
    if (ctx.reason !== "sel") controls(ctx, root);
    draw(root);
  },
};
