// ticket.js — the right-hand panel: the selected contract in full, or the selected ticker's snapshot.
import { S, f, esc, volRow, addLeg, bookDo, go, select, fee, chain } from "./core.js";
import { bind, btn, toast, copy, kv } from "./ui.js";
import * as M from "./math.js";
import * as C from "./charts.js";

let qty = 1;

function snapshot(el) {
  const v = volRow(S.sym);
  if (!v) { el.innerHTML = `<div class="empty"><b>${esc(S.sym)}</b><span>No data for this ticker.</span></div>`; return; }
  const next = (v.term || []).find(t => t.d >= 1);
  el.innerHTML = `<div class="tk-h"><div class="sym">${esc(S.sym)}<small>${f.px(v.spot)}</small><small class="${f.cls(v.chg1d)}">${f.spct(v.chg1d, 2)}</small></div>
      <div class="sub2">Select any contract to see its ticket.</div></div>
    <div class="tk-sec"><h4>Volatility</h4><div class="row3">
      <div><span>IV 30d</span><b>${f.iv(v.atm30)}</b></div><div><span>Realised 21d</span><b>${f.iv(v.hv)}</b></div><div><span>IV / RV</span><b class="${v.iv_rv > 1.15 ? "down" : v.iv_rv < 0.9 ? "up" : ""}">${f.x(v.iv_rv)}</b></div>
      <div><span>IV rank</span><b>${v.iv_rank != null ? f.pct(v.iv_rank, 0) : f.DASH}</b></div><div><span>RV pctile</span><b>${f.pct(v.hv_pct, 0)}</b></div><div><span>Skew 5%</span><b>${f.pts(v.skew)}</b></div>
      <div><span>25Δ RR</span><b>${f.pts(v.rr25)}</b></div><div><span>25Δ fly</span><b>${f.pts(v.bf25)}</b></div><div><span>P/C OI</span><b>${f.num(v.pc_oi)}</b></div>
    </div></div>
    <div class="tk-sec"><h4>Expected move <em>${next ? f.date(next.e) : ""}</em></h4><div class="row3">
      <div><span>Next expiry</span><b>${next ? "±" + f.pct(next.em) : f.DASH}</b></div><div><span>In dollars</span><b>${next ? "±" + f.px(next.em * v.spot) : f.DASH}</b></div><div><span>Earnings</span><b>${v.earn ? f.date(v.earn) : f.DASH}</b></div>
    </div></div>
    <div class="tk-sec"><h4>Today's activity</h4><div class="row3">
      <div><span>Call vol</span><b>${f.compact(v.cvol)}</b></div><div><span>Put vol</span><b>${f.compact(v.pvol)}</b></div><div><span>Cheap</span><b class="up">${f.int(v.cheap)}</b></div>
    </div></div>
    <div class="tk-sec" style="border:0"><h4>Open</h4><div style="display:flex;gap:6px;flex-wrap:wrap">
      ${btn("go-overview", "Overview")}${btn("go-chain", "Chain")}${btn("go-surface", "Surface")}${btn("go-builder", "Builder")}</div></div>`;
  bind(el, {
    "act:go-overview": () => go("overview"), "act:go-chain": () => go("chain"),
    "act:go-surface": () => go("surface"), "act:go-builder": () => go("builder"),
  });
}

function verdict(c) {
  if (c.edge == null) return { cls: "", text: "No fair value: the smile could not be fitted around this strike, so it is shown at market only." };
  if (c.edge > 0.15) return { cls: "check", text: `<b>Check the quote.</b> The ask is ${f.pct(c.edge, 0)} under the smile. That is usually a stale quote or a dividend effect, not a gift.` };
  if (c.edge > 0.02) return { cls: "good", text: `<b>Cheap.</b> The ask is ${f.pct(c.edge)} below what neighbouring strikes say it is worth (${f.px(c.model)}).` };
  if (c.edge > -0.03) return { cls: "", text: `<b>Fair.</b> The ask is within a few percent of the smile's value (${f.px(c.model)}).` };
  return { cls: "bad", text: `<b>Rich.</b> You would pay ${f.pct(-c.edge)} more than the smile's value of ${f.px(c.model)}. The spread is part of that.` };
}

function full(el, c) {
  const v = volRow(c.t), r = S.latest?.rate ?? 0.04, call = c.cp === "C";
  const F = c.F ?? (c.S ?? v?.spot) * Math.exp(r * (c.T || 0)), Sx = c.S ?? v?.spot;
  const s = c.ivf ?? c.iv ?? c.iva, T = c.T;
  const g = s && T ? M.greeks(F, c.k, T, r, s, c.cp) : null;
  const ask = c.ask, be = ask != null ? (call ? c.k + ask : c.k - ask) : null;
  const pItm = s && T ? M.probITM(F, c.k, T, s, c.cp) : null;
  const pBe = s && T && be > 0 ? M.probITM(F, be, T, s, c.cp) : null;
  const dbl = s && T && ask ? M.probITM(F, call ? c.k + 2 * ask : c.k - 2 * ask, T, s, c.cp) : null;
  const em = v && T && v.atm30 ? M.expectedMove(s || v.atm30, T) : null;
  const need = be != null && Sx ? (be / Sx - 1) : null;
  const n = Math.max(1, qty), cost = ask != null ? ask * 100 * n : null, fees = fee() * n;
  const vd = verdict(c), spr = ask > 0 && c.bid != null ? (ask - c.bid) / ((ask + c.bid) / 2) : null;
  el.innerHTML = `<div class="tk-h"><div class="sym">${esc(c.t)} ${f.strike(c.k)} ${call ? "call" : "put"}<small>${f.dateY(c.e)} · ${f.dte(c.d)}</small></div>
      <div class="sub2">${esc(c.t)} ${f.px(Sx)} · ${call ? "above" : "below"} ${f.strike(c.k)} is ${Sx ? f.spct(c.k / Sx - 1) : f.DASH} away${c.oi != null ? ` · OI ${f.compact(c.oi)} · vol ${f.compact(c.vol)}` : ""}</div></div>
    <div class="ba"><div class="bid"><span>BID</span><b>${f.px(c.bid)}</b></div><div class="x" title="Spread as a share of the mid">${f.pct(spr, 0)}</div><div class="ask"><span>ASK</span><b>${f.px(ask)}</b></div></div>
    <div class="verdict ${vd.cls}">${vd.text}</div>
    <div class="tk-sec"><h4>Value <em>edge ${f.spct(c.edge)}</em></h4><div class="row3">
      <div><span>Fair value</span><b>${f.px(c.model)}</b></div><div><span>Mid</span><b>${f.px(c.mid)}</b></div><div><span>Last</span><b>${f.px(c.last)}</b></div>
      <div title="Implied vol of the ask price"><span>IV ask</span><b>${f.iv(c.iva)}</b></div><div title="Implied vol of the mid price"><span>IV mid</span><b>${f.iv(c.iv)}</b></div><div title="The smile's value at this strike"><span>IV smile</span><b class="acc">${f.iv(c.ivf)}</b></div>
      <div><span>Realised 21d</span><b>${f.iv(v?.hv)}</b></div><div><span>IV 30d ATM</span><b>${f.iv(v?.atm30)}</b></div><div><span>Forward</span><b>${f.px(F)}</b></div>
    </div></div>
    <div class="tk-sec"><h4>Greeks <em>per contract</em></h4><div class="row3">
      <div><span>Delta</span><b>${g ? f.num(g.delta * 100, 1) : f.DASH}</b></div><div><span>Gamma</span><b>${g ? f.num(g.gamma * 100, 2) : f.DASH}</b></div><div><span>Theta / day</span><b class="down">${g ? f.usd(g.theta * 100, 2) : f.DASH}</b></div>
      <div><span>Vega / pt</span><b>${g ? f.usd(g.vega * 100, 2) : f.DASH}</b></div><div title="Probability of finishing in the money, risk-neutral"><span>P(ITM)</span><b>${f.pct(pItm, 0)}</b></div><div title="Probability of finishing beyond break-even"><span>P(profit)</span><b>${f.odds(pBe)}</b></div>
    </div></div>
    <div class="tk-sec"><h4>At expiry <em>break-even ${f.px(be)}</em></h4><div class="row3">
      <div><span>Move needed</span><b>${f.spct(need)}</b></div><div title="One standard deviation implied move to this expiry"><span>Implied ±1σ</span><b>${em ? "±" + f.pct(em) : f.DASH}</b></div><div><span>P(double)</span><b>${f.odds(dbl)}</b></div>
    </div><div id="tk-pay" style="margin-top:8px"></div></div>
    <div class="tk-sec"><h4>Size</h4>
      <div style="display:flex;gap:6px;align-items:center;margin-bottom:8px"><label class="fld"><span>Qty</span><input data-input="qty" value="${n}" style="width:44px"></label>
        <span class="m mut" style="font-size:11px">${f.usd(cost)} + ${f.usd(fees, 2)} fees · max loss ${f.usd(cost != null ? cost + fees : null)}</span></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">${btn("buy", `Buy ${n} at ${f.px(ask)}`, { cls: "pri" })}${btn("sell", `Sell ${n} at ${f.px(c.bid)}`)}
        ${btn("track", "Track in book")}${btn("leg", "Add to builder")}${btn("chain", "Open chain")}${btn("copy", "Copy symbol")}</div>
      <div class="note" style="padding:8px 0 0">Buy and sell open a paper position in the book at the delayed quote. Nothing is sent to a broker.</div></div>`;
  if (s && T && ask != null && Sx) {
    const lo = Sx * Math.exp(-3 * s * Math.sqrt(T)), hi = Sx * Math.exp(3 * s * Math.sqrt(T));
    const xs = M.linspace(Math.min(lo, c.k * 0.97), Math.max(hi, c.k * 1.03), 120);
    const leg = [{ cp: c.cp, k: c.k, qty: n, px: ask, T, iv: s, F }];
    C.payoff(el.querySelector("#tk-pay"), { h: 130, xs, spot: Sx, breakevens: be ? [be] : [],
      series: [{ name: "At expiry", ys: xs.map(x => M.payoffAtExpiry(leg, x)) },
        { name: "Today", ys: xs.map(x => M.valueAt(leg, x, 0, r, Sx)), color: "acc", dash: true }],
      x: { fmt: x => f.num(x, 0) }, y: { fmt: y => f.compact(y) } });
  }
  const open = async q => {
    const res = await bookDo({ action: "open", key: c.key, qty: q });
    toast(res.error ? res.error : `${q > 0 ? "Bought" : "Sold"} ${Math.abs(q)} ${c.t} ${f.strike(c.k)}${c.cp} in the paper book`, res.error ? "bad" : "");
  };
  bind(el, {
    "change:qty": val => { qty = Math.max(1, Math.min(999, parseInt(val, 10) || 1)); full(el, c); },
    "enter:qty": val => { qty = Math.max(1, Math.min(999, parseInt(val, 10) || 1)); full(el, c); },
    "act:buy": () => open(n), "act:sell": () => open(-n), "act:track": () => open(n),
    "act:leg": () => { addLeg(c, n); toast(`Added ${n} ${c.t} ${f.strike(c.k)}${c.cp} to the builder`); },
    "act:chain": () => go("chain", c.t),
    "act:copy": () => copy(`${c.t} ${c.e} ${f.strike(c.k)} ${c.cp}`, "Copied the contract"),
  });
}

export default {
  async render(el) {
    const c = S.sel;
    if (!c) return snapshot(el);
    full(el, c);
  },
};
