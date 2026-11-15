// Screener — every contract that passed the liquidity filters, filterable, sortable, exportable.
import { S, f, select, pref } from "../core.js";
import { table, chips, field, bind, heat, clabel, sep, csv, kv, parseNum, debounce, symLink } from "../ui.js";

const F = Object.assign({ board: "all", cp: "all", mine: false, minEdge: "", delta: "all", maxCost: "", flagged: false }, pref("scr") || {});
const save = () => pref("scr", F);

const COLS = [
  { k: "ticker", label: "Name", l: true, fmt: v => symLink(v, "chain") },
  { k: "expiry", label: "Contract", l: true, fmt: (v, r) => clabel(r, { noSym: true }) + (r.check ? ` <span class="tag amb" title="Edge above 15%: usually a stale quote or a dividend effect">check</span>` : "") },
  { k: "dte", label: "DTE" },
  { k: "spot", label: "Spot", fmt: v => f.px(v) },
  { k: "moneyness", label: "OTM", title: "How far out of the money: strike against spot", val: r => (r.cp === "C" ? r.strike / r.spot - 1 : 1 - r.strike / r.spot), fmt: v => f.pct(v, 1) },
  { k: "bid", label: "Bid", fmt: v => f.px(v) },
  { k: "ask", label: "Ask", fmt: v => f.px(v) },
  { k: "spread", label: "Spread", title: "Bid-ask spread as a share of the mid", val: r => (r.ask - r.bid) / ((r.ask + r.bid) / 2), fmt: v => f.pct(v, 0) },
  { k: "model", label: "Fair", title: "Black price at the smile's vol", fmt: v => f.px(v) },
  { k: "edge_pct", label: "Edge", title: "Smile value minus the ask, over the ask", fmt: v => f.spct(v), cls: v => f.cls(v), heat: v => heat(v, -0.1, 0.1, { mid: 0 }) },
  { k: "iv_ask", label: "IV ask", fmt: v => f.iv(v) },
  { k: "iv_fit", label: "Smile", fmt: v => f.iv(v) },
  { k: "vsrv", label: "Smile/RV", title: "Smile vol over 21-day realised vol", val: r => (r.hv ? r.iv_fit / r.hv : null), fmt: v => f.x(v), heat: v => heat(v, 0.6, 1.6, { mid: 1, flip: true, max: 22 }) },
  { k: "delta", label: "Delta", fmt: v => f.delta(v) },
  { k: "breakeven_pct", label: "B/E", title: "Move needed to break even at expiry", fmt: v => f.spct(v) },
  { k: "oi", label: "OI", fmt: v => f.compact(v) },
  { k: "volume", label: "Vol", fmt: v => f.compact(v) },
  { k: "cost", label: "Cost", title: "One contract at the ask", val: r => r.ask * 100, fmt: v => f.usd(v) },
  { k: "score", label: "Score", fmt: v => f.int(v) },
];

function filtered() {
  const me = parseNum(F.minEdge), mc = parseNum(F.maxCost);
  const [dlo, dhi] = { all: [0, 1], lo: [0, 0.25], mid: [0.25, 0.45], hi: [0.45, 1] }[F.delta];
  return S.latest.screener.filter(r => (F.board === "all" || r.board === F.board) && (F.cp === "all" || r.cp === F.cp)
    && (!F.mine || r.ticker === S.sym) && (me == null || r.edge_pct * 100 >= me) && (mc == null || r.ask * 100 <= mc)
    && Math.abs(r.delta) >= dlo && Math.abs(r.delta) < dhi && (F.flagged || !r.check));
}

function controls(ctx, root) {
  ctx.sub.innerHTML = chips("board", [{ v: "all", label: "All" }, { v: "top", label: "8–45d" }, { v: "weekly", label: "1–7d" }], F.board, { label: "Tenor" })
    + sep() + chips("cp", [{ v: "all", label: "Both" }, { v: "C", label: "Calls" }, { v: "P", label: "Puts" }], F.cp)
    + sep() + chips("delta", [{ v: "all", label: "Any Δ" }, { v: "lo", label: "<.25" }, { v: "mid", label: ".25–.45" }, { v: "hi", label: ">.45" }], F.delta)
    + sep() + field("minEdge", F.minEdge, { label: "Edge ≥", suf: "%", w: 36 }) + field("maxCost", F.maxCost, { label: "Cost ≤", pre: "$", w: 52 })
    + sep() + chips("mine", [{ v: "1", label: `${S.sym} only` }], F.mine ? "1" : "") + chips("flag", [{ v: "1", label: "Show flagged" }], F.flagged ? "1" : "");
  ctx.bar.innerHTML = `<button class="btn" data-act="reset">Reset</button><button class="btn" data-act="csv">CSV</button>`;
  const redraw = () => { save(); controls(ctx, root); draw(root); };
  const typed = debounce(() => { save(); draw(root); }, 200);
  bind(ctx.sub, {
    "chip:board": v => { F.board = v; redraw(); }, "chip:cp": v => { F.cp = v; redraw(); }, "chip:delta": v => { F.delta = v; redraw(); },
    "chip:mine": () => { F.mine = !F.mine; redraw(); }, "chip:flag": () => { F.flagged = !F.flagged; redraw(); },
    "input:minEdge": v => { F.minEdge = v; typed(); }, "input:maxCost": v => { F.maxCost = v; typed(); },
  });
  bind(ctx.bar, {
    "act:reset": () => { Object.assign(F, { board: "all", cp: "all", mine: false, minEdge: "", delta: "all", maxCost: "", flagged: false }); redraw(); },
    "act:csv": () => csv("tenor-screener.csv", COLS.map(c => ({ k: c.k, val: c.val })), filtered()),
  });
}

function draw(root) {
  const rows = filtered(), pos = rows.filter(r => r.edge_pct > 0);
  const best = rows.reduce((a, r) => (!a || r.edge_pct > a.edge_pct ? r : a), null);
  root.querySelector("#scr-kv").innerHTML = kv([
    { k: "Showing", v: f.int(rows.length), sub: `of ${f.int(S.latest.screener.length)}` },
    { k: "Below smile", v: f.int(pos.length), sub: rows.length ? f.pct(pos.length / rows.length, 0) : "", cls: "up" },
    { k: "Median edge", v: f.spct(med(rows.map(r => r.edge_pct))) },
    { k: "Best", v: best ? f.spct(best.edge_pct) : f.DASH, sub: best ? `${best.ticker} ${f.strike(best.strike)}${best.cp}` : "", cls: "up" },
    { k: "Calls / puts", v: `${f.int(rows.filter(r => r.cp === "C").length)} / ${f.int(rows.filter(r => r.cp === "P").length)}` },
    { k: "Flagged hidden", v: F.flagged ? "0" : f.int(S.latest.screener.filter(r => r.check).length), title: "Edges above 15% are usually stale quotes" },
  ], { cls: "tight" });
  table(root.querySelector("#scr-tbl"), { id: "screener", rows, cols: COLS, sel: S.sel?.key, sort: { k: "edge_pct", dir: -1 }, limit: 300,
    empty: "No contract passes these filters", onRow: r => select(r) });
}
const med = a => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; };

export default {
  id: "screener",
  deps: ["sel", "sym"],
  async render(root, ctx) {
    if (!root.querySelector("#scr-tbl")) {
      root.className = "page fill";
      root.innerHTML = `<section class="pnl"><div id="scr-kv"></div></section>
        <section class="pnl grow"><div class="ph"><h3>Screener</h3><span class="s">contracts with open interest ≥ 100, tight spreads and a fitted smile · priced at the ask</span></div><div id="scr-tbl" class="grow tbl-host"></div></section>`;
    }
    if (ctx.reason !== "sel") controls(ctx, root);
    draw(root);
  },
};
