// Book — paper positions: totals, open positions with marks and greeks, risk by ticker, closed trades.
import { S, f, esc, bookDo, select, go } from "../core.js";
import { table, panel, bind, kv, clabel, toast, symLink, csv } from "../ui.js";
import * as C from "../charts.js";

const posCols = open => [
  { k: "ticker", label: "Name", l: true, fmt: v => symLink(v) },
  { k: "expiry", label: "Contract", l: true, fmt: (v, r) => clabel(r, { noSym: true }) + (r.note ? ` <span class="faint" title="${esc(r.note)}">· ${esc(r.note.slice(0, 18))}</span>` : "") },
  { k: "qty", label: "Qty", fmt: v => `<b class="${v > 0 ? "up" : "down"}">${v > 0 ? "+" + v : v}</b>` },
  { k: "dte", label: "DTE", hide: !open },
  { k: "entry", label: "Entry", fmt: v => f.px(v) },
  { k: open ? "mark" : "exit", label: open ? "Mark" : "Exit", title: open ? "Bid for a long, ask for a short: what closing would fetch" : "", fmt: v => f.px(v) },
  { k: "spot", label: "Spot", fmt: v => f.px(v), hide: !open },
  { k: "iv", label: "IV", fmt: v => f.iv(v), hide: !open },
  { k: "cost", label: "Cost", fmt: v => f.susd(v, 0) },
  { k: "value", label: "Value", fmt: v => f.susd(v, 0), hide: !open },
  { k: "pnl", label: "P&L", title: "Dollars after fees", fmt: v => f.susd(v, 0), cls: v => f.cls(v) },
  { k: "pnl_pct", label: "%", fmt: v => f.spct(v, 1), cls: v => f.cls(v) },
  { k: "delta", label: "Δ", title: "Position delta in shares", fmt: v => f.num(v, 1), hide: !open },
  { k: "theta", label: "Θ/day", fmt: v => f.usd(v, 2), cls: v => f.cls(v), hide: !open },
  { k: "vega", label: "Vega", fmt: v => f.usd(v, 2), hide: !open },
  { k: "act", label: "", sort: false, fmt: (v, r) => (open ? `<button class="btn" data-act="close" data-id="${r.id}">Close</button> ` : "") + `<button class="btn ghost" data-act="del" data-id="${r.id}" title="Delete the record">×</button>` },
];

export default {
  id: "book",
  deps: ["book", "sel"],
  async render(root, ctx) {
    const b = S.book;
    if (!root.querySelector("#bk-open")) {
      root.innerHTML = `<section class="pnl"><div class="ph"><h3>Paper book</h3><span class="s">fills at the delayed ask (buy) or bid (sell) · ${f.usd(b?.fee ?? 0.65, 2)} a contract each way · nothing is sent to a broker</span><div class="r"><button class="btn" data-act="csv">CSV</button></div></div><div id="bk-kv"></div></section>
        ${panel({ title: "Open positions", flush: true, body: `<div id="bk-open"></div>` })}
        <div class="cols2">${panel({ title: "Risk by name", sub: "net delta in dollars per 1% move", flush: true, body: `<div id="bk-risk" style="padding:8px 10px 4px"></div>` })}
          ${panel({ title: "Closed and settled", flush: true, body: `<div id="bk-closed"></div>` })}</div>`;
      bind(root, {
        "act:close": async el => { const r = await bookDo({ action: "close", id: +el.dataset.id }); toast(r.error || "Closed at the delayed quote", r.error ? "bad" : ""); },
        "act:del": async el => { const r = await bookDo({ action: "delete", id: +el.dataset.id }); toast(r.error || "Deleted", r.error ? "bad" : ""); },
        "act:csv": () => csv("tenor-book.csv", ["id", "ticker", "expiry", "cp", "strike", "qty", "entry", "mark", "exit", "cost", "value", "pnl", "pnl_pct", "delta", "theta", "vega", "ts", "closed_ts", "note"].map(k => ({ k })), [...(b?.open || []), ...(b?.closed || [])]),
      });
    }
    if (!b) { root.querySelector("#bk-kv").innerHTML = `<div class="note">The paper book did not load.</div>`; return; }
    const t = b.totals || {};
    root.querySelector("#bk-kv").innerHTML = kv([
      { k: "Positions", v: f.int(t.n) }, { k: "Cost", v: f.susd(t.cost, 0) }, { k: "Value", v: f.susd(t.value, 0) },
      { k: "Open P&L", v: f.susd(t.pnl, 0), sub: f.spct(t.pnl_pct), cls: f.cls(t.pnl) },
      { k: "Realised", v: f.susd((b.closed || []).reduce((a, p) => a + (p.pnl || 0), 0), 0), cls: f.cls((b.closed || []).reduce((a, p) => a + (p.pnl || 0), 0)) },
      { k: "Delta", v: f.num(t.delta, 1) }, { k: "Gamma", v: f.num(t.gamma, 2) }, { k: "Theta / day", v: f.usd(t.theta, 2), cls: f.cls(t.theta) },
      { k: "Vega / pt", v: f.usd(t.vega, 2) }, { k: "Fees paid", v: f.usd(t.fees, 2) },
    ], { cls: "tight" });
    const keyed = a => (a || []).map(p => ({ ...p, key: p.key, rid: p.id }));
    table(root.querySelector("#bk-open"), { id: "bk-open", rows: keyed(b.open), cols: posCols(true), key: r => r.key, sel: S.sel?.key, sort: { k: "expiry", dir: 1 },
      empty: "No open positions. Use Buy or Sell on any contract's ticket, or Track in book from the builder.", onRow: r => select(r) });
    table(root.querySelector("#bk-closed"), { id: "bk-closed", rows: keyed(b.closed), cols: posCols(false), key: r => "c" + r.id, sort: { k: "closed_ts", dir: -1 }, maxH: 300, nav: false, empty: "Nothing closed yet" });
    const by = new Map();
    for (const p of b.open || []) by.set(p.ticker, (by.get(p.ticker) || 0) + (p.delta || 0) * (p.spot || 0) * 0.01);
    const cats = [...by.keys()];
    if (cats.length) C.bars(root.querySelector("#bk-risk"), { h: 200, horizontal: true, cats, series: [{ name: "$ per 1%", vals: cats.map(c => by.get(c)), color: "acc" }], y: { fmt: v => f.susd(v, 0) }, onClick: c => go("overview", c) });
    else root.querySelector("#bk-risk").innerHTML = `<div class="empty"><span>No open risk</span></div>`;
  },
};
