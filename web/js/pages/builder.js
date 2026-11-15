// Builder — multi-leg strategies on the selected ticker: legs, presets, payoff, figures, scenario grid.
import { S, f, esc, chain, setLegs, addLeg, bookDo, fee, volRow, isMonthly, go } from "../core.js";
import { table, chips, panel, bind, kv, btn, toast, empty, loading, sep, heat } from "../ui.js";
import * as M from "../math.js";
import * as C from "../charts.js";

let exp = null, exp2 = null, expSym = null, width = 1;

const PRESETS = [
  ["lc", "Long call"], ["lp", "Long put"], ["bcs", "Bull call spread"], ["bps", "Bear put spread"], ["pcs", "Bull put credit"],
  ["ccs", "Bear call credit"], ["str", "Straddle"], ["stg", "Strangle"], ["ic", "Iron condor"], ["bf", "Butterfly"], ["cal", "Calendar"], ["rr", "Risk reversal"],
];

/** Strike nearest to F·e^(n·σ√T·0.5) on that side: n steps of half a standard deviation. */
function strikeAt(g, F, sd, n) {
  const target = F * Math.exp(n * 0.5 * sd);
  return g.strikes.reduce((a, k) => (Math.abs(k - target) < Math.abs(a - target) ? k : a), g.strikes[0]);
}

function preset(id, ch) {
  const g = ch.byExp.get(exp);
  if (!g) return;
  const m = g.meta, F = m.F ?? ch.spot, iv = m.iv ?? volRow(ch.sym)?.atm30 ?? 0.3, sd = iv * Math.sqrt(m.T), w = width;
  const K = n => strikeAt(g, F, sd, n);
  const c = k => g.calls.get(k), p = k => g.puts.get(k);
  const legs = [];
  const add = (x, q) => { if (x) legs.push([x, q]); };
  switch (id) {
    case "lc": add(c(K(0)), 1); break;
    case "lp": add(p(K(0)), 1); break;
    case "bcs": add(c(K(0)), 1); add(c(K(w * 1.5)), -1); break;
    case "bps": add(p(K(0)), 1); add(p(K(-w * 1.5)), -1); break;
    case "pcs": add(p(K(-w)), -1); add(p(K(-w * 2)), 1); break;
    case "ccs": add(c(K(w)), -1); add(c(K(w * 2)), 1); break;
    case "str": add(c(K(0)), 1); add(p(K(0)), 1); break;
    case "stg": add(c(K(w)), 1); add(p(K(-w)), 1); break;
    case "ic": add(p(K(-w * 2)), 1); add(p(K(-w)), -1); add(c(K(w)), -1); add(c(K(w * 2)), 1); break;
    case "bf": add(c(K(-w)), 1); add(c(K(0)), -2); add(c(K(w)), 1); break;
    case "rr": add(c(K(w)), 1); add(p(K(-w)), -1); break;
    case "cal": {
      const g2 = ch.byExp.get(exp2 && exp2 !== exp ? exp2 : (ch.expiries.find(e => e.d > m.d + 20) || {}).e);
      if (!g2) { toast("No later expiry for a calendar", "bad"); return; }
      const k = K(0);
      add(c(k), -1); add(g2.calls.get(k) || g2.calls.get(g2.strikes.reduce((a, x) => (Math.abs(x - k) < Math.abs(a - k) ? x : a), g2.strikes[0])), 1);
      break;
    }
  }
  setLegs([]);
  for (const [x, q] of legs) addLeg(x, q);
}

function legsWithLive(ch) {
  return S.legs.map(l => {
    const c = ch.get(l.key);
    return { ...l, c, T: c?.T ?? l.T, iv: c?.ivf ?? c?.iv ?? l.iv, F: c?.F ?? l.F, bid: c?.bid, ask: c?.ask, delta: c?.delta };
  });
}

function figures(root, legs, ch) {
  const r = ch.rate, S0 = ch.spot, fees = Math.abs(legs.reduce((a, l) => a + Math.abs(l.qty), 0)) * fee();
  const st = M.strategyStats(legs.map(l => ({ cp: l.cp, k: l.k, qty: l.qty, px: l.px, T: l.T, iv: l.iv, F: l.F })), S0, r);
  const g = legs.reduce((a, l) => {
    if (!l.iv || !l.T) return a;
    const x = M.greeks(l.F ?? S0, l.k, l.T, r, l.iv, l.cp);
    a.d += x.delta * 100 * l.qty; a.g += x.gamma * 100 * l.qty; a.t += x.theta * 100 * l.qty; a.v += x.vega * 100 * l.qty;
    return a;
  }, { d: 0, g: 0, t: 0, v: 0 });
  const debit = st.debit;
  root.querySelector("#bd-kv").innerHTML = kv([
    { k: debit >= 0 ? "Net debit" : "Net credit", v: f.usd(Math.abs(debit), 0), sub: `+ ${f.usd(fees, 2)} fees`, cls: debit >= 0 ? "" : "up" },
    { k: "Max profit", v: st.maxProfit === Infinity ? "Unlimited" : f.usd(st.maxProfit, 0), cls: "up" },
    { k: "Max loss", v: st.maxLoss === Infinity || st.maxLoss === -Infinity ? "Unlimited" : f.usd(Math.abs(st.maxLoss), 0), cls: "down" },
    { k: "Break-even", v: st.breakevens.length ? st.breakevens.map(b => f.num(b, 2)).join(" / ") : f.DASH },
    { k: "P(profit)", v: f.pct(st.pop, 0), title: "Risk-neutral probability of a profit at the first expiry, lognormal" },
    { k: "Delta", v: f.num(g.d, 1), title: "Net share-equivalent delta" }, { k: "Gamma", v: f.num(g.g, 2) },
    { k: "Theta / day", v: f.usd(g.t, 2), cls: f.cls(g.t) }, { k: "Vega / pt", v: f.usd(g.v, 2) },
  ], { cls: "tight" });
  return st;
}

function payoffChart(root, legs, ch, st) {
  const S0 = ch.spot, r = ch.rate, ivs = legs.map(l => l.iv).filter(Boolean), iv = ivs.length ? ivs.reduce((a, b) => a + b) / ivs.length : 0.3;
  const Tmin = Math.min(...legs.map(l => l.T || 1)), sd = iv * Math.sqrt(Tmin);
  const ks = legs.map(l => l.k), lo = Math.min(S0 * Math.exp(-2.6 * sd), ...ks.map(k => k * 0.97)), hi = Math.max(S0 * Math.exp(2.6 * sd), ...ks.map(k => k * 1.03));
  const xs = M.linspace(lo, hi, 200), L = legs.map(l => ({ cp: l.cp, k: l.k, qty: l.qty, px: l.px, T: l.T, iv: l.iv, F: l.F }));
  const days = Math.round(Tmin * 365);
  C.payoff(root.querySelector("#bd-pay"), { h: 300, xs, spot: S0, breakevens: st.breakevens,
    bands: [{ x0: S0 * Math.exp(-sd), x1: S0 * Math.exp(sd), color: "acc", opacity: 0.06, label: "±1σ" }],
    series: [{ name: `At expiry (${days}d)`, ys: xs.map(x => M.valueAt(L, x, days, r, S0)) },
      { name: "Today", ys: xs.map(x => M.valueAt(L, x, 0, r, S0)), color: "acc", dash: true },
      { name: `In ${Math.round(days / 2)}d`, ys: xs.map(x => M.valueAt(L, x, Math.round(days / 2), r, S0)), color: "violet", dash: true }],
    x: { fmt: x => f.num(x, 0) }, y: { fmt: y => f.compact(y) } });
  // scenario grid: underlying move × days forward
  const moves = [-0.15, -0.1, -0.05, -0.025, 0, 0.025, 0.05, 0.1, 0.15], dts = [0, Math.round(days * 0.25), Math.round(days * 0.5), Math.round(days * 0.75), days].filter((d, i, a) => a.indexOf(d) === i);
  const vals = dts.map(d => moves.map(m => M.valueAt(L, S0 * (1 + m), d, r, S0)));
  const mx = Math.max(1, ...vals.flat().map(Math.abs));
  root.querySelector("#bd-grid").innerHTML = `<table class="t"><thead><tr><th class="l nosort">Days ahead</th>${moves.map(m => `<th class="nosort">${f.spct(m, m % 0.05 ? 1 : 0)}</th>`).join("")}</tr></thead><tbody>`
    + dts.map((d, i) => `<tr><td class="l">${d === days ? `${d}d · expiry` : d + "d"}</td>${vals[i].map(v => `<td style="${heat(v, -mx, mx, { mid: 0 })}" class="${f.cls(v)}">${f.susd(v, 0)}</td>`).join("")}</tr>`).join("")
    + `</tbody></table>`;
}

function legTable(root, legs) {
  table(root.querySelector("#bd-legs"), { id: "bd-legs", rows: legs, nav: false, sort: { k: "k", dir: 1 }, empty: "No legs yet. Pick a preset, or add contracts from the chain (double-click) or the ticket.",
    cols: [
      { k: "qty", label: "Qty", sort: false, fmt: (v, r) => `<button class="btn ghost" data-act="dec" data-key="${esc(r.key)}">−</button><b class="${v > 0 ? "up" : "down"}">${v > 0 ? "+" + v : v}</b><button class="btn ghost" data-act="inc" data-key="${esc(r.key)}">+</button>` },
      { k: "cp", label: "Type", c: true, fmt: v => `<span class="cp ${v}">${v}</span>` },
      { k: "e", label: "Expiry", l: true, fmt: (v, r) => `${f.date(v)} <span class="faint">${r.d ?? ""}d</span>` },
      { k: "k", label: "Strike", fmt: v => f.strike(v) },
      { k: "px", label: "Price", title: "Entry per share: ask when buying, bid when selling", fmt: v => f.px(v) },
      { k: "bid", label: "Bid", fmt: v => f.px(v) }, { k: "ask", label: "Ask", fmt: v => f.px(v) },
      { k: "iv", label: "IV", fmt: v => f.iv(v) }, { k: "delta", label: "Δ", fmt: v => f.delta(v) },
      { k: "cost", label: "Cost", val: r => r.px * 100 * r.qty, fmt: v => f.susd(v, 0) },
      { k: "x", label: "", sort: false, fmt: (v, r) => `<button class="btn ghost" data-act="del" data-key="${esc(r.key)}" title="Remove">×</button>` },
    ] });
}

export default {
  id: "builder",
  deps: ["legs"],
  async render(root, ctx) {
    if (!root.querySelector("#bd-legs")) {
      root.innerHTML = `<section class="pnl"><div class="ph"><h3 id="bd-h">Strategy</h3><span class="s" id="bd-s"></span><div class="r">${btn("track", "Track in book", { cls: "pri" })}${btn("clear", "Clear")}</div></div><div id="bd-kv"></div><div id="bd-legs"></div></section>
        ${panel({ title: "Payoff", sub: "profit in dollars against the price at each date · amber dots: break-evens", flush: true, body: `<div id="bd-pay" style="padding:8px 10px 4px"></div>` })}
        ${panel({ title: "Scenarios", sub: "P&L in dollars by move in the underlying and days ahead, implied vol unchanged", flush: true, body: `<div id="bd-grid" class="tbl-wrap"></div>` })}`;
      bind(root, {
        "act:clear": () => setLegs([]),
        "act:del": el => setLegs(S.legs.filter(l => l.key !== el.dataset.key)),
        "act:inc": el => { const l = S.legs.find(x => x.key === el.dataset.key); if (l) addLeg(l, 1); },
        "act:dec": el => { const l = S.legs.find(x => x.key === el.dataset.key); if (l) addLeg(l, -1); },
        "act:track": async () => {
          if (!S.legs.length) return toast("Add legs first", "bad");
          let n = 0;
          for (const l of S.legs) { const res = await bookDo({ action: "open", key: l.key, qty: l.qty, note: "builder" }); if (res.error) { toast(res.error, "bad"); return; } n++; }
          toast(`${n} leg${n === 1 ? "" : "s"} opened in the paper book`);
        },
      });
    }
    const ch = await chain(S.sym);
    if (ch.empty) { root.querySelector("#bd-legs").innerHTML = empty("No chain for " + S.sym); return; }
    if (expSym !== S.sym || !ch.byExp.has(exp)) { expSym = S.sym; exp = (ch.expiries.find(m => m.d >= 20 && isMonthly(m.e)) || ch.expiries.find(m => m.d >= 14) || ch.expiries[0]).e; }
    if (S.legs.length && S.legs[0].t !== S.sym) {
      root.querySelector("#bd-h").textContent = `Strategy · ${S.legs[0].t}`;
      root.querySelector("#bd-s").innerHTML = `these legs are on ${esc(S.legs[0].t)} · <a class="link" data-sym="${esc(S.legs[0].t)}" data-go="builder">open ${esc(S.legs[0].t)}</a> or pick a preset to start on ${esc(S.sym)}`;
    } else {
      root.querySelector("#bd-h").textContent = `Strategy · ${S.sym}`;
      root.querySelector("#bd-s").textContent = `spot ${f.px(ch.spot)} · prices are delayed bid/ask`;
    }
    ctx.sub.innerHTML = chips("preset", PRESETS.map(([v, label]) => ({ v, label })), null, { label: "Preset" });
    ctx.bar.innerHTML = `<span class="lbl">Expiry</span><select class="sel" data-input="exp">${ch.expiries.map(m => `<option value="${m.e}"${m.e === exp ? " selected" : ""}>${f.date(m.e)} · ${m.d}d</option>`).join("")}</select>`
      + chips("w", [{ v: 0.5, label: "Narrow" }, { v: 1, label: "Normal" }, { v: 2, label: "Wide" }], width);
    bind(ctx.sub, { "chip:preset": v => preset(v, ch) });
    bind(ctx.bar, { "change:exp": v => { exp = v; }, "chip:w": v => { width = +v; ctx.bar.querySelectorAll("[data-chip=w]").forEach(b => b.classList.toggle("on", b.dataset.v === v)); } });
    const lch = S.legs.length && S.legs[0].t !== S.sym ? await chain(S.legs[0].t) : ch;
    const legs = legsWithLive(lch);
    legTable(root, legs);
    if (!legs.length) {
      root.querySelector("#bd-kv").innerHTML = "";
      root.querySelector("#bd-pay").innerHTML = empty("No strategy yet", "Choose a preset above. Strikes are placed by the expiry's implied move.");
      root.querySelector("#bd-grid").innerHTML = "";
      return;
    }
    const st = figures(root, legs, lch);
    payoffChart(root, legs, lch, st);
  },
};
