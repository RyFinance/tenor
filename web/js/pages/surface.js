// Surface — the volatility surface of one ticker: smiles, strike × expiry heat map, skew table, implied distribution.
import { S, f, esc, chain, select, pref, isMonthly, volRow } from "../core.js";
import { table, chips, panel, bind, kv, loading, empty, sep } from "../ui.js";
import * as M from "../math.js";
import * as C from "../charts.js";

let axis = pref("surf.axis") || "money", focus = null, focusSym = null, wired = false;
const COLORS = ["acc", "amber", "violet", "cyan", "up", "down"];

/** A smooth smile: least-squares quartic of implied variance in x = ln(K/F) through the fitted points,
 *  held flat beyond the outermost points. The per-strike leave-one-out values are slightly noisy, and a
 *  density (a second derivative) magnifies noise, so the distribution and the wings use this curve. */
function polySmile(pts, F) {
  const xs = pts.map(p => Math.log(p.k / F)), ys = pts.map(p => p.iv * p.iv), n = Math.min(4, xs.length - 1);
  const A = Array.from({ length: n + 1 }, () => new Array(n + 2).fill(0));
  for (let i = 0; i < xs.length; i++) {
    const w = Math.exp(-0.5 * (xs[i] / 0.25) ** 2) + 0.2, pw = [];
    for (let j = 0; j <= 2 * n; j++) pw.push(xs[i] ** j);
    for (let r = 0; r <= n; r++) { for (let c = 0; c <= n; c++) A[r][c] += w * pw[r + c]; A[r][n + 1] += w * pw[r] * ys[i]; }
  }
  for (let c = 0; c <= n; c++) {                       // Gaussian elimination with partial pivoting
    let piv = c;
    for (let r = c + 1; r <= n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    if (Math.abs(A[c][c]) < 1e-14) return null;
    for (let r = 0; r <= n; r++) if (r !== c) { const m = A[r][c] / A[c][c]; for (let k = c; k <= n + 1; k++) A[r][k] -= m * A[c][k]; }
  }
  const b = A.map((row, i) => row[n + 1] / row[i]), lo = Math.min(...xs), hi = Math.max(...xs);
  const v = x => { x = Math.max(lo, Math.min(hi, x)); let s = 0; for (let j = b.length - 1; j >= 0; j--) s = s * x + b[j]; return s; };
  if ([lo, hi, 0].some(x => !(v(x) > 0))) return null;
  return K => Math.sqrt(Math.max(v(Math.log(K / F)), 1e-6));
}

/** Per expiry: fitted smile points (OTM side), quote points, ATM, 25-delta wings. */
function perExpiry(ch) {
  const out = [];
  for (const m of ch.expiries) {
    const g = ch.byExp.get(m.e);
    if (!g || !m.T) continue;
    const F = m.F ?? ch.spot, otm = [];
    for (const k of g.strikes) {
      const c = k >= F ? g.calls.get(k) : g.puts.get(k);
      if (c) otm.push(c);
    }
    const fit = otm.filter(c => c.ivf != null).map(c => ({ k: c.k, iv: c.ivf, c }));
    const q = otm.filter(c => c.iv != null && Math.abs(Math.log(c.k / F)) < 0.35);
    if (fit.length < 3) { out.push({ m, F, fit, q, ok: false }); continue; }
    const smile = polySmile(fit, F) || M.makeSmile(fit.map(p => ({ k: p.k, iv: p.iv })));
    const atm = smile ? smile(F) : null;
    // 25-delta strikes found on the smile by bisection in strike
    const at = (cp, target) => {
      let lo = F * Math.exp(-4 * (atm || 0.3) * Math.sqrt(m.T)), hi = F * Math.exp(4 * (atm || 0.3) * Math.sqrt(m.T));
      if (cp === "P") hi = F; else lo = F;
      for (let i = 0; i < 50; i++) {
        const k = (lo + hi) / 2, d = M.greeks(F, k, m.T, ch.rate, smile(k), cp).delta;
        if (cp === "C") { if (d > target) lo = k; else hi = k; } else { if (d < -target) hi = k; else lo = k; }
      }
      const k = (lo + hi) / 2;
      return { k, iv: smile(k) };
    };
    const c25 = smile && atm ? at("C", 0.25) : null, p25 = smile && atm ? at("P", 0.25) : null;
    const lo = Math.min(...fit.map(p => p.k)), hi = Math.max(...fit.map(p => p.k));
    const inRange = w => w && w.k >= lo && w.k <= hi;
    const err = q.filter(c => c.ivf != null).map(c => Math.abs(c.iv - c.ivf));
    out.push({ m, F, fit, q, smile, atm, ok: true, c25: inRange(c25) ? c25 : null, p25: inRange(p25) ? p25 : null,
      rmse: err.length ? Math.sqrt(err.reduce((a, b) => a + b * b, 0) / err.length) : null });
  }
  return out;
}

const xOf = (k, F, iv, T, cp) => (axis === "strike" ? k : axis === "money" ? Math.log(k / F) : null);

function smiles(el, ex, ch) {
  const shown = ex.filter(e => e.ok).filter((e, i, a) => e.m.e === focus || pickSet(a).has(e.m.e));
  const series = shown.map((e, i) => ({
    name: `${f.date(e.m.e)} · ${e.m.d}d`, color: e.m.e === focus ? "acc" : COLORS[(i % 5) + 1], width: e.m.e === focus ? 2 : 1.2,
    pts: e.fit.filter(p => Math.abs(Math.log(p.k / e.F)) < 0.3).map(p => [xOf(p.k, e.F), p.iv]),
  }));
  const fe = ex.find(e => e.m.e === focus);
  const dots = fe ? fe.q.map(c => ({ x: xOf(c.k, fe.F), y: c.iv, trusted: c.bid > 0 && c.mid >= 0.1 && (c.ask - c.bid) / c.mid <= 0.35 })) : [];
  if (dots.length) {
    series.push({ name: "Quotes (mid)", color: "tx-2", width: 0, pts: dots.filter(d => d.trusted).map(d => [d.x, d.y]), dots: true });
    series.push({ name: "Thin quotes", color: "faint", width: 0, pts: dots.filter(d => !d.trusted).map(d => [d.x, d.y]), dots: true });
  }
  C.line(el, { h: 300, legend: true, series,
    marks: [{ x: axis === "strike" ? ch.spot : 0, label: axis === "strike" ? `Spot ${f.px(ch.spot)}` : "Forward", color: "amber" }],
    x: { type: "num", label: axis === "strike" ? "Strike" : "Log-moneyness ln(K/F)", fmt: x => (axis === "strike" ? f.num(x, 0) : f.spct(x, 0)) },
    y: { fmt: y => f.pct(y, 0) } });
}

function pickSet(ex) {
  const s = new Set(), want = [7, 30, 60, 120];
  for (const d of want) {
    const e = ex.reduce((a, b) => (!a || Math.abs(b.m.d - d) < Math.abs(a.m.d - d) ? b : a), null);
    if (e) s.add(e.m.e);
  }
  return s;
}

function heatmap(el, ex, ch) {
  const ok = ex.filter(e => e.ok && e.smile);
  if (!ok.length) { el.innerHTML = empty("No fitted expiries"); return; }
  const mons = [-0.2, -0.15, -0.1, -0.05, -0.025, 0, 0.025, 0.05, 0.1, 0.15, 0.2];
  const z = ok.map(e => mons.map(x => {
    const k = e.F * Math.exp(x), lo = e.fit[0].k, hi = e.fit[e.fit.length - 1].k;
    return k >= lo && k <= hi ? e.smile(k) : null;
  }));
  C.heat(el, { rows: ok.map(e => `${f.date(e.m.e)} ${e.m.d}d`), cols: mons.map(x => (x === 0 ? "ATM" : f.spct(x, x % 0.05 ? 1 : 0))), z,
    fmt: v => (v * 100).toFixed(0), rowW: 84, cellH: 18, scale: "seq", onCell: r => { focus = ok[r].m.e; document.dispatchEvent(new CustomEvent("surf-focus")); } });
}

function skewTable(el, ex) {
  const rows = ex.filter(e => e.ok).map(e => ({ key: e.m.e, e: e.m.e, d: e.m.d, atm: e.atm, p25: e.p25?.iv ?? null, c25: e.c25?.iv ?? null,
    rr: e.c25 && e.p25 ? e.c25.iv - e.p25.iv : null, bf: e.c25 && e.p25 && e.atm ? (e.c25.iv + e.p25.iv) / 2 - e.atm : null, rmse: e.rmse, n: e.q.length, par: e.m.par }));
  table(el, { id: "surf-skew", rows, sel: focus, sort: { k: "d", dir: 1 }, maxH: 330, nav: false,
    cols: [{ k: "e", label: "Expiry", l: true, fmt: (x, r) => `${f.date(x)}${isMonthly(x) ? ` <span class="faint">M</span>` : ""}` }, { k: "d", label: "DTE" },
      { k: "atm", label: "ATM", fmt: x => f.iv(x) }, { k: "p25", label: "25Δ put", fmt: x => f.iv(x) }, { k: "c25", label: "25Δ call", fmt: x => f.iv(x) },
      { k: "rr", label: "RR", title: "25Δ call minus 25Δ put", fmt: x => f.pts(x), cls: x => f.cls(x) }, { k: "bf", label: "Fly", title: "Average of the 25Δ wings minus ATM", fmt: x => f.pts(x) },
      { k: "rmse", label: "Fit err", title: "Root-mean-square gap between quote mids and the fitted smile, vol points", fmt: x => (x != null ? (x * 100).toFixed(2) : f.DASH) },
      { k: "n", label: "Quotes" }, { k: "par", label: "Fwd", c: true, fmt: x => (x ? "parity" : `<span class="faint">est</span>`) }],
    onRow: r => { focus = r.e; document.dispatchEvent(new CustomEvent("surf-focus")); } });
}

function distribution(root, ex, ch) {
  const e = ex.find(x => x.m.e === focus && x.ok && x.smile);
  const el = root.querySelector("#sf-dist"), kvEl = root.querySelector("#sf-dkv");
  root.querySelector("#sf-dist-h").textContent = e ? `Implied distribution · ${f.date(e.m.e)}` : "Implied distribution";
  if (!e) { el.innerHTML = empty("Pick a fitted expiry"); kvEl.innerHTML = ""; return; }
  const sd = (e.atm || 0.3) * Math.sqrt(e.m.T), lo = e.F * Math.exp(-3.2 * sd), hi = e.F * Math.exp(3.2 * sd);
  const d = M.density(e.smile, e.F, e.m.T, ch.rate, lo, hi, 220);
  const ln = M.lognormalDensity(e.F, e.m.T, e.atm || 0.3, d.map(p => p.k));
  const st = M.densityStats(d);
  const tail = (a, b) => { let s = 0; for (let i = 1; i < d.length; i++) { const k = (d[i].k + d[i - 1].k) / 2; if (k >= a && k < b) s += (d[i].pdf + d[i - 1].pdf) / 2 * (d[i].k - d[i - 1].k); } return s; };
  C.line(el, { h: 230, legend: true,
    series: [{ name: "Market (from the smile)", pts: d.map(p => [p.k, p.pdf]), color: "acc", area: true, width: 1.8 },
      { name: "Lognormal at ATM vol", pts: ln.map(p => [p.k, p.pdf]), color: "mut", dash: true }],
    marks: [{ x: ch.spot, label: "Spot", color: "amber" }],
    x: { type: "num", fmt: x => f.num(x, 0) }, y: { fmt: () => "" } });
  kvEl.innerHTML = kv([
    { k: "Median", v: f.px(st.p50) }, { k: "5%–95%", v: `${f.num(st.p05, 0)}–${f.num(st.p95, 0)}` },
    { k: "Skewness", v: f.num(st.skew, 2), title: "Negative: a fatter left tail than the lognormal" },
    { k: `Below −${f.pct(1.5 * sd, 0)}`, v: f.pct(tail(0, e.F * Math.exp(-1.5 * sd)), 1), title: "Probability of a fall beyond 1.5σ" },
    { k: `Above +${f.pct(1.5 * sd, 0)}`, v: f.pct(tail(e.F * Math.exp(1.5 * sd), Infinity), 1), title: "Probability of a rise beyond 1.5σ" },
  ], { cls: "tight" });
}

export default {
  id: "surface",
  deps: [],
  async render(root, ctx) {
    if (root.dataset.sym !== S.sym || !root.querySelector("#sf-smile")) {
      root.dataset.sym = S.sym;
      root.innerHTML = `${panel({ title: `${esc(S.sym)} smiles`, sub: "fitted curves for ~1w, 1m, 2m, 4m and the focused expiry · dots: quote mids of the focused expiry, faint = thin", flush: true, body: `<div id="sf-smile" style="padding:8px 10px 4px">${loading("Loading the chain")}</div>` })}
        <div class="cols2">
          ${panel({ title: "Surface", sub: "fitted IV by moneyness and expiry · click a row to focus it", flush: true, body: `<div id="sf-heat" style="padding:8px 10px"></div>` })}
          <section class="pnl"><div class="ph"><h3 id="sf-dist-h">Implied distribution</h3><span class="s">Breeden–Litzenberger from the smile</span></div><div id="sf-dkv"></div><div id="sf-dist" style="padding:8px 10px 4px"></div></section>
        </div>
        ${panel({ title: "Skew by expiry", sub: "from each fitted smile", flush: true, body: `<div id="sf-skew"></div>` })}`;
      if (!wired) { wired = true; document.addEventListener("surf-focus", () => { if (S.page === "surface") this.render(root, { ...ctx, reason: "focus" }); }); }
    }
    const ch = await chain(S.sym);
    if (ch.empty) { root.querySelector("#sf-smile").innerHTML = empty("No chain for " + S.sym); return; }
    const ex = perExpiry(ch);
    if (focusSym !== S.sym || !ex.some(e => e.m.e === focus && e.ok)) {
      focusSym = S.sym;
      focus = (ex.find(e => e.ok && e.m.d >= 20) || ex.find(e => e.ok) || {}).m?.e ?? null;
    }
    const okEx = ex.filter(e => e.ok);
    ctx.sub.innerHTML = chips("focus", okEx.map(e => ({ v: e.m.e, label: f.date(e.m.e), sub: e.m.d + "d" })), focus, { label: "Focus" });
    ctx.bar.innerHTML = chips("axis", [{ v: "money", label: "Moneyness" }, { v: "strike", label: "Strike" }], axis, { label: "X axis" });
    bind(ctx.sub, { "chip:focus": v => { focus = v; this.render(root, { ...ctx, reason: "focus" }); } });
    bind(ctx.bar, { "chip:axis": v => { axis = v; pref("surf.axis", v); this.render(root, { ...ctx, reason: "focus" }); } });
    smiles(root.querySelector("#sf-smile"), ex, ch);
    heatmap(root.querySelector("#sf-heat"), ex, ch);
    skewTable(root.querySelector("#sf-skew"), ex);
    distribution(root, ex, ch);
  },
};
