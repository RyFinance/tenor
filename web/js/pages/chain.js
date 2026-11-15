// Chain — the option chain of the selected ticker: calls | strike | puts, mirrored, with the smile's verdict.
import { S, f, esc, chain, select, addLeg, pref, isMonthly, volRow } from "../core.js";
import { chips, kv, bind, heat, toast, sep, empty, loading, csv } from "../ui.js";
import * as M from "../math.js";
import { useCss } from "../ui.js";
useCss("chain");

let exp = null, expSym = null;
const st = { win: pref("chain.win") || "10", view: pref("chain.view") || "value" };

const VIEWS = {
  value: [["oi", "OI", v => f.compact(v)], ["iv", "IV mid", v => f.iv(v)], ["ivf", "Smile", v => f.iv(v)], ["edge", "Edge", null], ["bid", "Bid", v => f.px(v)], ["ask", "Ask", v => f.px(v)]],
  greeks: [["delta", "Delta", v => f.delta(v)], ["gamma", "Gamma", v => f.num(v, 4)], ["theta", "Theta", v => f.num(v, 3)], ["vega", "Vega", v => f.num(v, 3)], ["bid", "Bid", v => f.px(v)], ["ask", "Ask", v => f.px(v)]],
  activity: [["vol", "Volume", v => f.compact(v)], ["oi", "OI", v => f.compact(v)], ["voi", "Vol/OI", v => f.num(v, 2)], ["last", "Last", v => f.px(v)], ["bid", "Bid", v => f.px(v)], ["ask", "Ask", v => f.px(v)]],
};

function edgeCell(c) {
  if (!c || c.edge == null) return `<span class="faint">—</span>`;
  if (c.edge > 0.15) return `<span class="tag amb" title="Over 15% under the smile: usually a stale quote">check</span>`;
  return `<span class="ed ${c.edge > 0 ? "p" : "n"}">${f.spct(c.edge)}</span>`;
}

function enrich(c, r) {
  if (!c || c._g) return c;
  const s = c.iv ?? c.ivf;
  if (s && c.T && c.F) { const g = M.greeks(c.F, c.k, c.T, r, s, c.cp); c.gamma = g.gamma; c.theta = g.theta; c.vega = g.vega; if (c.delta == null) c.delta = g.delta; }
  c.voi = c.oi ? c.vol / c.oi : null;
  c._g = true;
  return c;
}

function cell(c, col, side) {
  if (!c) return `<td class="q"></td>`;
  const [k, , fmt] = col;
  const v = c[k];
  const txt = k === "edge" ? edgeCell(c) : fmt(v);
  const style = k === "iv" || k === "ivf" ? "" : k === "vol" ? heat(v, 0, 5000, { max: 22 }) : k === "oi" ? heat(v, 0, 20000, { max: 18, color: "--violet" }) : "";
  return `<td class="q${c.itm ? " itm" : ""}${S.sel?.key === c.key ? " pick" : ""}" data-key="${esc(c.key)}"${style ? ` style="${style}"` : ""}>${txt}</td>`;
}

function body(root, ch) {
  const g = ch.byExp.get(exp);
  const host = root.querySelector("#ch-tbl");
  if (!g) { host.innerHTML = empty("No quotes for this expiry"); return; }
  const m = g.meta, F = m.F ?? ch.spot, cols = VIEWS[st.view];
  const w = st.win === "all" ? Infinity : +st.win / 100;
  const strikes = g.strikes.filter(k => Math.abs(Math.log(k / F)) <= w + 1e-9);
  const atmK = g.strikes.reduce((a, k) => (Math.abs(k - F) < Math.abs(a - F) ? k : a), g.strikes[0]);
  let h = `<table class="t"><thead><tr class="side-h"><th colspan="${cols.length}">Calls</th><th class="mid"></th><th colspan="${cols.length}">Puts</th></tr><tr class="cols">`;
  h += cols.map(c => `<th class="nosort">${c[1]}</th>`).join("") + `<th class="mid nosort">Strike</th>` + cols.slice().reverse().map(c => `<th class="nosort">${c[1]}</th>`).join("") + `</tr></thead><tbody>`;
  for (const k of strikes) {
    const c = enrich(g.calls.get(k), ch.rate), p = enrich(g.puts.get(k), ch.rate);
    if (c) c.itm = k < F;
    if (p) p.itm = k > F;
    h += `<tr class="${k === atmK ? "atm" : ""}">` + cols.map(col => cell(c, col)).join("")
      + `<td class="mid">${f.strike(k)}</td>` + cols.slice().reverse().map(col => cell(p, col)).join("") + `</tr>`;
  }
  if (!strikes.length) h += `<tr class="none"><td colspan="${cols.length * 2 + 1}">No strikes inside this window</td></tr>`;
  host.innerHTML = `<div class="tbl-wrap" data-scroll>${h}</tbody></table></div>`;
  const atm = host.querySelector("tr.atm");
  if (atm && host.__exp !== exp + st.win) { host.__exp = exp + st.win; const wr = host.firstChild; wr.scrollTop = Math.max(0, atm.offsetTop - wr.clientHeight / 2); }
  host.onclick = e => {
    const td = e.target.closest("td[data-key]");
    if (!td) return;
    const c = ch.get(td.dataset.key);
    if (!c) return;
    if (e.shiftKey || e.altKey) { addLeg(c, e.altKey ? -1 : 1); toast(`${e.altKey ? "Sold" : "Bought"} 1 ${c.t} ${f.strike(c.k)}${c.cp} in the builder`); return; }
    select(c);
  };
  host.ondblclick = e => {
    const td = e.target.closest("td[data-key]");
    const c = td && ch.get(td.dataset.key);
    if (c) { addLeg(c, 1); toast(`Added 1 ${c.t} ${f.strike(c.k)}${c.cp} to the builder`); }
  };
  // summary strip for the expiry
  let oiC = 0, oiP = 0, vC = 0, vP = 0;
  for (const c of g.calls.values()) { oiC += c.oi || 0; vC += c.vol || 0; }
  for (const p of g.puts.values()) { oiP += p.oi || 0; vP += p.vol || 0; }
  const iv = m.iv ?? volRow(ch.sym)?.term?.find(t => t.e === exp)?.iv ?? null;
  const em = iv && m.T ? M.expectedMove(iv, m.T) : null;
  const maxPain = painOf(g);
  root.querySelector("#ch-kv").innerHTML = kv([
    { k: "Expiry", v: f.date(exp), sub: `${f.dow(exp)} · ${f.dte(m.d)}` },
    { k: "Forward", v: f.px(F), sub: m.par ? "parity" : "estimated", title: m.par ? "Forward pinned by put-call parity" : "Parity could not pin the forward; spot × e^rT is used" },
    { k: "ATM IV", v: f.iv(iv) },
    { k: "Exp. move", v: em ? "±" + f.pct(em) : f.DASH, sub: em ? "±" + f.px(em * ch.spot) : "", title: "One standard deviation: ATM IV × √T" },
    { k: "Range ±1σ", v: em ? `${f.num(ch.spot * (1 - em), 0)}–${f.num(ch.spot * (1 + em), 0)}` : f.DASH },
    { k: "Open int.", v: f.compact(oiC + oiP), sub: `P/C ${f.num(oiP / Math.max(oiC, 1))}` },
    { k: "Volume", v: f.compact(vC + vP), sub: `P/C ${f.num(vP / Math.max(vC, 1))}` },
    { k: "Max pain", v: maxPain ? f.strike(maxPain) : f.DASH, title: "Strike where option holders' total intrinsic value at expiry is smallest" },
  ], { cls: "tight" });
}

function painOf(g) {
  let best = null, bv = Infinity;
  for (const K of g.strikes) {
    let v = 0;
    for (const [k, c] of g.calls) v += Math.max(K - k, 0) * (c.oi || 0);
    for (const [k, p] of g.puts) v += Math.max(k - K, 0) * (p.oi || 0);
    if (v < bv) { bv = v; best = K; }
  }
  return best;
}

function bar(ctx, ch) {
  const items = ch.expiries.map(m => ({ v: m.e, label: f.date(m.e), sub: `${m.d}d${isMonthly(m.e) ? " M" : ""}`, title: `${f.dow(m.e)} ${f.dateY(m.e)} · ${m.d} days${isMonthly(m.e) ? " · monthly" : ""}${m.fit ? "" : " · smile not fitted"}` }));
  ctx.sub.innerHTML = chips("exp", items, exp);
  ctx.bar.innerHTML = chips("win", [{ v: "5", label: "±5%" }, { v: "10", label: "±10%" }, { v: "20", label: "±20%" }, { v: "all", label: "All" }], st.win)
    + sep() + chips("view", [{ v: "value", label: "Value" }, { v: "greeks", label: "Greeks" }, { v: "activity", label: "Activity" }], st.view)
    + sep() + `<button class="btn" data-act="csv">CSV</button>`;
  ctx.sub.querySelector(".chip.on")?.scrollIntoView({ inline: "center", block: "nearest" });
}

export default {
  id: "chain",
  deps: ["sel"],
  async render(root, ctx) {
    if (!root.querySelector("#ch-tbl") || root.dataset.sym !== S.sym) {
      root.dataset.sym = S.sym;
      root.className = "page fill";
      root.innerHTML = `<section class="pnl"><div id="ch-kv"></div></section>
        <section class="pnl grow chain"><div class="ph"><h3>${esc(S.sym)} chain</h3><span class="s">Click a quote to open its ticket · double-click or Shift-click to buy it in the builder · Alt-click to sell</span></div><div id="ch-tbl" class="tbl-host grow">${loading("Loading the chain")}</div></section>`;
    }
    const ch = await chain(S.sym);
    if (ch.empty) { root.querySelector("#ch-tbl").innerHTML = empty("No chain for " + S.sym, "The last refresh returned no option quotes for it."); return; }
    if (expSym !== S.sym || !ch.byExp.has(exp)) {
      expSym = S.sym;
      exp = (ch.expiries.find(m => m.d >= 7 && isMonthly(m.e)) || ch.expiries.find(m => m.d >= 5) || ch.expiries[0]).e;
    }
    if (ctx.reason !== "sel") bar(ctx, ch);
    const redraw = () => { bar(ctx, ch); body(root, ch); };
    bind(ctx.sub, { "chip:exp": v => { exp = v; redraw(); } });
    bind(ctx.bar, {
      "chip:win": v => { st.win = v; pref("chain.win", v); redraw(); },
      "chip:view": v => { st.view = v; pref("chain.view", v); redraw(); },
      "act:csv": () => {
        const g = ch.byExp.get(exp), rows = [...g.calls.values(), ...g.puts.values()];
        csv(`${S.sym}-${exp}-chain.csv`, ["t", "e", "cp", "k", "bid", "ask", "last", "vol", "oi", "iv", "iva", "ivf", "delta", "model", "edge"].map(k => ({ k })), rows);
      },
    });
    body(root, ch);
  },
  key(e) {
    if (e.key !== "," && e.key !== ".") return false;
    chain(S.sym).then(ch => {
      const i = ch.expiries.findIndex(m => m.e === exp), j = Math.max(0, Math.min(ch.expiries.length - 1, i + (e.key === "." ? 1 : -1)));
      exp = ch.expiries[j].e;
      document.querySelector(`#sub [data-chip="exp"][data-v="${exp}"]`)?.click();
    });
    return true;
  },
};
