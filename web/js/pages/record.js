// Record — the weekly test: each Monday's locked list against 20 random contracts that passed the same filters.
import { S, f, select } from "../core.js";
import { table, panel, kv, clabel, chips, bind } from "../ui.js";
import * as C from "../charts.js";

let board = "top";

const stat = (s, k, fmt) => (s && s[k] != null ? fmt(s[k]) : f.DASH);

export default {
  id: "record",
  deps: ["sel"],
  async render(root, ctx) {
    const sb = S.score || { weeks: [] }, weeks = sb.weeks || [], w = S.state.week || {};
    const P = board === "top" ? "pick" : "wpick", B = board === "top" ? "base" : "wbase";
    root.innerHTML = `<section class="pnl"><div class="ph"><h3>Track record</h3><span class="s">the honest test of the ranking</span></div>
        <div class="strip">Every Monday at the first refresh after 9:45 New York time, the top ten of each board are frozen. Each is bought at the ask and valued at the bid (or at expiry value), next to 20 random contracts that passed the same filters. If the ranking has skill, the list beats its baseline over many weeks. One week proves nothing.</div>
        ${kv([{ k: "Weeks scored", v: f.int(weeks.length) }, { k: "This week", v: w.locked ? "Locked" : "Not locked yet", sub: w.locked ? f.time(w.lock_ts) : "" },
          { k: "Next lock", v: sb.next_lock || w.next_lock || f.DASH },
          { k: "Picks beat baseline", v: weeks.length ? `${weeks.filter(x => x[P]?.avg != null && x[B]?.avg != null && x[P].avg > x[B].avg).length} / ${weeks.filter(x => x[P]?.avg != null).length}` : f.DASH, title: "Weeks where the average pick return beat the average baseline return" }], { cls: "tight" })}</section>
      <div id="rc-body"></div>`;
    ctx.sub.innerHTML = chips("board", [{ v: "top", label: "Best value 8–45d" }, { v: "weekly", label: "Weeklies 1–7d" }], board, { label: "Board" });
    bind(ctx.sub, { "chip:board": v => { board = v; this.render(root, ctx); } });
    const body = root.querySelector("#rc-body");
    if (!weeks.length) {
      const cur = S.state.locked?.[board] || [];
      body.innerHTML = panel({ title: "No locked week yet", sub: `the first list locks ${w.next_lock || "on Monday at 9:45 ET"}`, flush: true,
        body: `<div class="note">Until then there is nothing to score. Keep Tenor running (or open it) on Monday morning so the lock happens; the engine refreshes hourly while the market is open.${cur.length ? "" : " The live ranking on the Monitor is what will be frozen."}</div>` });
      return;
    }
    body.innerHTML = `${panel({ title: "Picks vs baseline", sub: "average return per week, bought at the ask", flush: true, body: `<div id="rc-ch" style="padding:8px 10px 4px"></div>` })}
      ${panel({ title: "Weeks", flush: true, body: `<div id="rc-weeks"></div>` })}
      ${panel({ title: "Latest locked list", sub: weeks[0].week, flush: true, body: `<div id="rc-det"></div>` })}`;
    const ws = [...weeks].reverse();
    C.bars(root.querySelector("#rc-ch"), { h: 220, cats: ws.map(x => x.week.slice(5)), series: [{ name: "Picks", color: "acc", vals: ws.map(x => x[P]?.avg ?? null) }, { name: "Baseline", color: "mut", vals: ws.map(x => x[B]?.avg ?? null) }], y: { fmt: v => f.pct(v, 0) } });
    table(root.querySelector("#rc-weeks"), { id: "rc-weeks", rows: weeks.map(x => ({ ...x, key: x.week })), sort: { k: "week", dir: -1 }, nav: false,
      cols: [{ k: "week", label: "Week of", l: true }, { k: "pa", label: "Picks avg", val: x => x[P]?.avg, fmt: v => f.spct(v), cls: v => f.cls(v) },
        { k: "pm", label: "Median", val: x => x[P]?.median, fmt: v => f.spct(v) }, { k: "pw", label: "Win rate", val: x => x[P]?.win, fmt: v => f.pct(v, 0) },
        { k: "ba", label: "Baseline avg", val: x => x[B]?.avg, fmt: v => f.spct(v), cls: v => f.cls(v) }, { k: "bw", label: "Base win", val: x => x[B]?.win, fmt: v => f.pct(v, 0) },
        { k: "sp", label: "Picks − base", val: x => (x[P]?.avg != null && x[B]?.avg != null ? x[P].avg - x[B].avg : null), fmt: v => f.spct(v), cls: v => f.cls(v) },
        { k: "best", label: "Best", val: x => x[P]?.best, fmt: v => f.spct(v, 0) }, { k: "worst", label: "Worst", val: x => x[P]?.worst, fmt: v => f.spct(v, 0) }] });
    const det = (weeks[0].detail || {})[P] || [];
    table(root.querySelector("#rc-det"), { id: "rc-det", rows: det, sel: S.sel?.key, sort: { k: "rank", dir: 1 }, nav: false, empty: "No detail stored for this week",
      cols: [{ k: "rank", label: "#" }, { k: "ticker", label: "Contract", l: true, fmt: (v, r) => clabel(r) }, { k: "entry_ask", label: "Entry", fmt: v => f.px(v) },
        { k: "mark_bid", label: "Mark", fmt: v => f.px(v) }, { k: "ret", label: "Return", fmt: v => f.spct(v), cls: v => f.cls(v) }, { k: "settled", label: "Status", c: true, fmt: v => (v ? "settled" : "open") }],
      onRow: r => select(r) });
  },
};
