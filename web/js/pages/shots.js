// Long shots — "put $X in, make $Y": the cheapest way to a target multiple, with the market's own odds.
import { S, f, select, pref, fee } from "../core.js";
import { table, chips, field, bind, sep, clabel, kv, csv, parseNum, debounce, symLink } from "../ui.js";
import * as M from "../math.js";

const U = Object.assign({ budget: 100, goal: 10000, when: "month", side: "all", mine: false, per: true }, pref("shots") || {});
const save = () => pref("shots", U);

function rows() {
  const r = S.latest.rate ?? 0.04, out = [], fe = fee();
  for (const o of S.latest.longshots || []) {
    if ((U.when === "week" && o.d > 7) || (U.when === "month" && o.d > 31)) continue;
    if (U.side !== "all" && o.cp !== U.side) continue;
    if (U.mine && o.t !== S.sym) continue;
    if (o.a < 0.05 || (o.f && o.f / o.a < 0.8)) continue;
    const C = o.a * 100, n = Math.floor(U.budget / (C + fe));
    if (n < 1 || n > 500) continue;
    const call = o.cp === "C", need = U.goal / (100 * n), Sreq = call ? o.k + need : o.k - need;
    if (Sreq <= 0) continue;
    const F = o.F ?? o.S * Math.exp(r * o.T), be = call ? o.k + o.a : o.k - o.a;
    out.push({ ...o, key: `${o.t}|${o.e}|${o.cp}|${o.k}`, n, spend: n * (C + fe), Sreq, move: Sreq / o.S - 1,
      p: M.probITM(F, Sreq, o.T, o.v, o.cp), pp: be > 0 ? M.probITM(F, be, o.T, o.v, o.cp) : null, be, disc: o.f ? o.f / o.a - 1 : null });
  }
  out.sort((a, b) => b.p - a.p);
  if (!U.per) return out;
  const seen = {}, top = [];
  for (const x of out) if ((seen[x.t] = (seen[x.t] || 0) + 1) <= 2) top.push(x);
  return top;
}

const COLS = [
  { k: "t", label: "Name", l: true, fmt: v => symLink(v, "chain") },
  { k: "e", label: "Contract", l: true, fmt: (v, r) => clabel(r, { noSym: true }) },
  { k: "d", label: "DTE" },
  { k: "n", label: "Qty", title: "Contracts your budget buys at the ask, after fees" },
  { k: "spend", label: "You pay", title: "Contracts × ask × 100 + fees", fmt: v => f.usd(v, 0) },
  { k: "Sreq", label: "Needs", title: "Where the stock must be at expiry for the contracts to be worth your target", fmt: v => f.px(v) },
  { k: "move", label: "Move", fmt: v => f.spct(v), cls: v => f.cls(v) },
  { k: "p", label: "Odds", title: "Market-implied (risk-neutral) probability of reaching the target, lognormal with this strike's smile vol", fmt: v => `<b>${f.odds(v)}</b>` },
  { k: "pp", label: "Any profit", title: "Probability of finishing beyond break-even", fmt: v => f.odds(v) },
  { k: "a", label: "Ask", fmt: v => f.px(v) },
  { k: "f", label: "Fair", fmt: v => f.px(v) },
  { k: "disc", label: "vs fair", title: "Fair value over the ask, minus one: positive = below fair", fmt: v => f.spct(v, 0), cls: v => f.cls(v) },
  { k: "oi", label: "OI", fmt: v => f.compact(v) },
];

function controls(ctx, root) {
  const mult = Math.round(U.goal / U.budget);
  ctx.sub.innerHTML = field("budget", U.budget, { label: "Put in", pre: "$", w: 56 }) + field("goal", U.goal, { label: "Make", pre: "$", w: 70 })
    + chips("mult", [10, 25, 50, 100].map(m => ({ v: m, label: m + "×" })), mult) + sep()
    + chips("when", [{ v: "week", label: "This week" }, { v: "month", label: "This month" }, { v: "all", label: "≤ 45 days" }], U.when) + sep()
    + chips("side", [{ v: "all", label: "Either way" }, { v: "C", label: "Up" }, { v: "P", label: "Down" }], U.side) + sep()
    + chips("mine", [{ v: "1", label: `${S.sym} only` }], U.mine ? "1" : "") + chips("per", [{ v: "1", label: "Two per name" }], U.per ? "1" : "");
  ctx.bar.innerHTML = `<button class="btn" data-act="csv">CSV</button>`;
  const redraw = () => { save(); controls(ctx, root); draw(root); };
  const typed = debounce(() => { save(); draw(root); }, 250);
  bind(ctx.sub, {
    "input:budget": v => { const n = parseNum(v); if (n > 0) { U.budget = n; typed(); } },
    "input:goal": v => { const n = parseNum(v); if (n > 0) { U.goal = n; typed(); } },
    "change:budget": () => redraw(), "change:goal": () => redraw(),
    "chip:mult": v => { U.goal = U.budget * +v; redraw(); },
    "chip:when": v => { U.when = v; redraw(); }, "chip:side": v => { U.side = v; redraw(); },
    "chip:mine": () => { U.mine = !U.mine; redraw(); }, "chip:per": () => { U.per = !U.per; redraw(); },
  });
  bind(ctx.bar, { "act:csv": () => csv("tenor-long-shots.csv", COLS.map(c => ({ k: c.k })), rows()) });
}

function draw(root) {
  const rs = rows(), b = rs[0];
  root.querySelector("#ls-kv").innerHTML = kv([
    { k: "Target", v: `${f.usd(U.budget)} → ${f.usd(U.goal)}`, sub: Math.round(U.goal / U.budget) + "×" },
    { k: "Tickets that fit", v: f.int(rs.length) },
    { k: "Best odds", v: b ? f.odds(b.p) : f.DASH, sub: b ? `${b.t} ${f.strike(b.k)}${b.cp}` : "" },
    { k: "Needs", v: b ? f.spct(b.move) : f.DASH, sub: b ? `to ${f.px(b.Sreq)} by ${f.date(b.e)}` : "" },
    { k: "Fair-odds payout", v: b ? f.x(U.goal / b.spend, 0) : f.DASH, title: "At fair odds a ticket returning N× should win about 1 time in N" },
  ], { cls: "tight" });
  table(root.querySelector("#ls-tbl"), { id: "shots", rows: rs, cols: COLS, sel: S.sel?.key, sort: { k: "p", dir: -1 }, limit: 200,
    empty: "Nothing fits. Raise the amount you put in, lower the target, or allow a longer time frame.", onRow: r => select(r) });
}

export default {
  id: "shots",
  deps: ["sel", "sym", "prefs"],
  async render(root, ctx) {
    if (!root.querySelector("#ls-tbl")) {
      root.className = "page fill";
      root.innerHTML = `<section class="pnl"><div class="strip warn"><b>Long shots.</b> A 1-in-200 ticket loses everything about 199 times in 200. The odds come from the options market itself, so they are fair, not favourable. Fees of ${f.usd(fee(), 2)} a contract are included; pennies under $0.05 and tickets more than 25% above fair value are left out.</div><div id="ls-kv"></div></section>
        <section class="pnl grow"><div class="ph"><h3>Cheapest route to the target</h3><span class="s">sorted by odds · out-of-the-money contracts up to 45 days</span></div><div id="ls-tbl" class="grow tbl-host"></div></section>`;
    }
    if (ctx.reason !== "sel") controls(ctx, root);
    draw(root);
  },
};
