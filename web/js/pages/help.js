// Help — keys, commands, method, limits, roadmap.
import { S, f } from "../core.js";
import { panel } from "../ui.js";

const KEYS = [
  ["1 – 9, 0", "Pages: Monitor, Vol, Screener, Long shots, Flow, Overview, Chain, Surface, Builder, Book"],
  ["← → or [ ]", "Previous / next page (or swipe sideways with two fingers)"],
  ["↑ ↓ or j k", "Move through the main table; the ticket follows"],
  ["/", "Command bar: type a ticker (NVDA), a page (VOL), or both (NVDA CHAIN)"],
  ["⌘K", "Command palette (or pull down with two fingers at the top of a page)"],
  [", .", "Chain: previous / next expiry"],
  ["Shift-click", "Chain: buy one in the builder. Alt-click sells. Double-click also buys"],
  ["S", "Pin or unpin the selected ticker in the watchlist (or right-click it)"],
  ["R", "Download fresh chains now"], ["T", "Light or dark theme"], ["Esc", "Clear the selected contract"], ["?", "This page"],
];

export default {
  id: "help",
  async render(root) {
    root.innerHTML = `<div class="cols2">
      ${panel({ title: "Keys and gestures", flush: true, body: `<table class="t"><tbody>${KEYS.map(([k, d]) => `<tr><td class="l" style="width:130px"><b>${k}</b></td><td class="l" style="font-family:var(--sans);white-space:normal">${d}</td></tr>`).join("")}</tbody></table>` })}
      ${panel({ title: "How prices are judged", body: `<div class="note" style="padding:0;font-size:12px;color:var(--tx-2)">
        <p><b>Forward.</b> For each expiry the forward is taken from put-call parity on tight near-the-money pairs, so dividends and borrow are inside it and calls are not biased against puts. Where parity cannot pin it, spot × e<sup>rT</sup> is used and marked "est".</p>
        <p><b>Smile.</b> Each expiry's implied variance is fitted with a local quadratic in log-moneyness through liquid out-of-the-money quotes, weighted by tightness. A quote never sets its own fair value (leave-one-out), and a strike with too few neighbours gets none.</p>
        <p><b>Edge.</b> Fair value is the Black price at the smile's vol; edge is fair minus the ask, over the ask. Above 15% is flagged <span class="tag amb">check</span>: usually a stale quote or a dividend effect, never ranked.</p>
        <p><b>Ranking.</b> 70% cheapness to the smile, 30% implied below realised (21-day bipower). Open interest ≥ 100, spread ≤ 12% (15% for weeklies), delta 0.12–0.60, at most two per name.</p>
        <p><b>Odds.</b> Risk-neutral, lognormal with the strike's own smile vol and the forward. They price the market's view, not a forecast. Rate: ${f.pct(S.latest?.rate, 2)} (${S.latest?.rate_src || "default"}).</p></div>` })}
    </div>
    <div class="cols2">
      ${panel({ title: "What the data cannot tell you", body: `<div class="note" style="padding:0;font-size:12px;color:var(--tx-2)">
        <p>Quotes are free and delayed about 15 minutes, and outside market hours they are the last session's. Weekend bid/ask can be stale or crossed.</p>
        <p>Volume shows how much traded, not who bought. Open interest updates once a day.</p>
        <p>Small edges are within the noise of the fit. The track record is the only test of whether the ranking adds anything. Not investment advice.</p></div>` })}
      ${panel({ title: "Roadmap", body: `<div class="note" style="padding:0;font-size:12px;color:var(--tx-2)">
        <p>Four more desks, each shipped only after its model passes an out-of-sample test:</p>
        <p><b>Default risk from options</b>: deep put prices as an implied probability of collapse, per name. <b>Credit</b>: equity-implied credit spreads against bond-ETF pricing. <b>Central-bank text</b>: statements scored for tone and surprise, against rate and vol moves. <b>Dispersion</b>: index implied correlation from index vs component vol.</p></div>` })}
    </div>`;
  },
};
