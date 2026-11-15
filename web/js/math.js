// Option maths shared by every page: Black-76 on the forward, greeks, probabilities, the smile,
// the implied density and strategy figures. Pure functions, no DOM. Conventions are SPEC section 2:
// vols are decimals, T is in years, cp is "C" or "P", a contract is 100 shares.

const SQRT2PI = 2.5066282746310002;
const MULT = 100;
const sgn = cp => (cp === "P" ? -1 : 1);

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** n evenly spaced values from a to b inclusive. */
export function linspace(a, b, n) {
  if (n < 2) return [a];
  const out = new Array(n), st = (b - a) / (n - 1);
  for (let i = 0; i < n; i++) out[i] = a + st * i;
  out[n - 1] = b;
  return out;
}

/** Linear interpolation on ascending xs, held flat beyond the ends. */
export function interp(xs, ys, x) {
  const n = xs.length;
  if (!n) return NaN;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
  const w = (x - xs[lo]) / (xs[hi] - xs[lo]);
  return ys[lo] + w * (ys[hi] - ys[lo]);
}

const finite = arr => (arr || []).filter(v => typeof v === "number" && Number.isFinite(v));

/** Share of the values at or below v (0–1), ties counted half; NaN for an empty list. */
export function percentileRank(arr, v) {
  const a = finite(arr);
  if (!a.length || !Number.isFinite(v)) return NaN;
  let below = 0, same = 0;
  for (const x of a) { if (x < v) below++; else if (x === v) same++; }
  return (below + same / 2) / a.length;
}

/** The p-quantile (p in 0–1) with linear interpolation between order statistics. */
export function quantile(arr, p) {
  const a = finite(arr).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const i = clamp(p, 0, 1) * (a.length - 1), lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}

// ---------- the normal distribution ----------

export const npdf = x => Math.exp(-0.5 * x * x) / SQRT2PI;

/** Standard normal CDF (Hart's rational approximation, about 1e-15 absolute). */
export function ncdf(x) {
  if (Number.isNaN(x)) return NaN;
  const a = Math.abs(x);
  let c = 0;
  if (a < 37) {
    const e = Math.exp(-0.5 * a * a);
    if (a < 7.07106781186547) {
      let n = 3.52624965998911e-2 * a + 0.700383064443688;
      n = n * a + 6.37396220353165; n = n * a + 33.912866078383; n = n * a + 112.079291497871;
      n = n * a + 221.213596169931; n = n * a + 220.206867912376;
      let d = 8.83883476483184e-2 * a + 1.75566716318264;
      d = d * a + 16.064177579207; d = d * a + 86.7807322029461; d = d * a + 296.564248779674;
      d = d * a + 637.333633378831; d = d * a + 793.826512519948; d = d * a + 440.413735824752;
      c = e * n / d;
    } else {
      c = e / (a + 1 / (a + 2 / (a + 3 / (a + 4 / (a + 0.65))))) / SQRT2PI;
    }
  }
  return x > 0 ? 1 - c : c;
}

/** Inverse normal CDF: Acklam's approximation polished with one Halley step. */
export function ninv(p) {
  if (!(p > 0 && p < 1)) return p === 0 ? -Infinity : p === 1 ? Infinity : NaN;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  let x;
  if (p < 0.02425 || p > 1 - 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p < 0.5 ? p : 1 - p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    if (p > 0.5) x = -x;
  } else {
    const q = p - 0.5, r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const e = ncdf(x) - p, u = e * SQRT2PI * Math.exp(0.5 * x * x);
  return x - u / (1 + 0.5 * x * u);
}

// ---------- Black-76 ----------

const d12 = (F, K, T, s) => {
  const sq = s * Math.sqrt(T), d1 = (Math.log(F / K) + 0.5 * sq * sq) / sq;
  return [d1, d1 - sq];
};
const live = (F, K, T, s) => F > 0 && K > 0 && T > 0 && s > 0;

/** Black-76 price per share, discounted. With no time or no vol left it is the discounted intrinsic value. */
export function black(F, K, T, r, s, cp) {
  const w = sgn(cp), df = Math.exp(-r * Math.max(T, 0));
  if (!live(F, K, T, s)) return df * Math.max(w * (F - K), 0);
  const [d1, d2] = d12(F, K, T, s);
  return df * w * (F * ncdf(w * d1) - K * ncdf(w * d2));
}

/** Price and greeks. Delta and gamma are with respect to the dividend-adjusted spot Se = F·e^(−rT);
    theta is per calendar day with Se held still; vega is per one vol point (0.01). */
export function greeks(F, K, T, r, s, cp) {
  const w = sgn(cp), price = black(F, K, T, r, s, cp);
  if (!live(F, K, T, s)) {
    const itm = w * (F - K) > 0;
    return { price, delta: itm ? w : 0, gamma: 0, theta: 0, vega: 0, d1: NaN, d2: NaN };
  }
  const [d1, d2] = d12(F, K, T, s), df = Math.exp(-r * T), Se = F * df, sqT = Math.sqrt(T), pd = npdf(d1);
  return {
    price,
    delta: w * ncdf(w * d1),
    gamma: pd / (Se * s * sqT),
    theta: (-Se * pd * s / (2 * sqT) - w * r * K * df * ncdf(w * d2)) / 365,
    vega: Se * pd * sqT / 100,
    d1, d2,
  };
}

/** Implied vol by bisection on [0.0001, 5]. NaN at or below intrinsic, or when no vol in range fits. */
export function impliedVol(price, F, K, T, r, cp) {
  if (!(price > 0) || !(F > 0 && K > 0 && T > 0)) return NaN;
  const w = sgn(cp), df = Math.exp(-r * T);
  if (price <= df * Math.max(w * (F - K), 0) + 1e-9) return NaN;
  let lo = 1e-4, hi = 5;
  if (black(F, K, T, r, hi, cp) < price || black(F, K, T, r, lo, cp) > price) return NaN;
  for (let i = 0; i < 60; i++) {
    const m = 0.5 * (lo + hi);
    if (black(F, K, T, r, m, cp) < price) lo = m; else hi = m;
  }
  return 0.5 * (lo + hi);
}

// ---------- probabilities (risk-neutral lognormal at the given vol) ----------

/** P(S_T > K) = N(d2). */
export function probAbove(F, K, T, s) {
  if (!(F > 0) || !(K > 0)) return K <= 0 ? 1 : NaN;
  if (!(T > 0 && s > 0)) return F > K ? 1 : F < K ? 0 : 0.5;
  return ncdf(d12(F, K, T, s)[1]);
}
export const probBelow = (F, K, T, s) => 1 - probAbove(F, K, T, s);
export const probITM = (F, K, T, s, cp) => (cp === "P" ? probBelow(F, K, T, s) : probAbove(F, K, T, s));

/** Chance of touching K before expiry: twice the chance of finishing beyond it (reflection), capped at 1. */
export function probTouch(F, K, T, s) {
  const p = K >= F ? probAbove(F, K, T, s) : probBelow(F, K, T, s);
  return Math.min(1, 2 * p);
}

/** One-standard-deviation move as a fraction of the forward. */
export const expectedMove = (iv, T) => iv * Math.sqrt(Math.max(T, 0));

// ---------- smile and implied density ----------

/** points [{k, iv}] → fn(K) → iv. Linear in variance against ln K (one expiry, so the same as total
    variance), flat beyond the ends. null with fewer than two usable points. */
export function makeSmile(points) {
  const by = new Map();
  for (const p of points || []) {
    if (!p || !(p.k > 0) || !(p.iv > 0) || !Number.isFinite(p.iv)) continue;
    const e = by.get(p.k) || [0, 0];
    e[0] += p.iv * p.iv; e[1]++;
    by.set(p.k, e);
  }
  if (by.size < 2) return null;
  const ks = [...by.keys()].sort((a, b) => a - b);
  const xs = ks.map(Math.log), ws = ks.map(k => by.get(k)[0] / by.get(k)[1]);
  return K => (K > 0 ? Math.sqrt(interp(xs, ws, Math.log(K))) : Math.sqrt(ws[0]));
}

const trapz = (xs, ys) => { let a = 0; for (let i = 1; i < xs.length; i++) a += 0.5 * (ys[i] + ys[i - 1]) * (xs[i] - xs[i - 1]); return a; };

/** Breeden–Litzenberger: the risk-neutral density is e^(rT)·∂²C/∂K² of call prices on the smile.
    Returns [{k, pdf}] on n strikes from lo to hi, clipped at zero and normalised to integrate to 1 there. */
export function density(smile, F, T, r, lo, hi, n = 200) {
  if (typeof smile !== "function" || !(F > 0 && T > 0) || !(hi > lo) || n < 3) return [];
  lo = Math.max(lo, F * 1e-4);
  const ks = linspace(lo, hi, n), gap = (hi - lo) / (n - 1), grow = Math.exp(r * T);
  // The difference step is wider than the grid: a piecewise-linear smile has kinks at its knots, and a
  // second difference no wider than a kink turns each one into a spike. A tenth of a standard deviation
  // spreads them out and widens a smooth density by well under 1%.
  const atm = smile(F), step = Math.max(gap, 0.1 * F * (atm > 0 ? atm : 0.2) * Math.sqrt(T));
  const call = k => black(F, k, T, r, smile(k), "C");
  const pdf = ks.map(k => {
    const h = Math.min(step, 0.5 * k);
    return Math.max(0, grow * (call(k - h) - 2 * call(k) + call(k + h)) / (h * h));
  });
  const area = trapz(ks, pdf);
  if (!(area > 0)) return [];
  return ks.map((k, i) => ({ k, pdf: pdf[i] / area }));
}

/** The lognormal density of S_T at flat vol s on the strikes ks → [{k, pdf}] (not renormalised). */
export function lognormalDensity(F, T, s, ks) {
  const sq = s * Math.sqrt(T);
  return (ks || []).map(k => {
    if (!(k > 0) || !(sq > 0) || !(F > 0)) return { k, pdf: 0 };
    const d2 = (Math.log(F / k) - 0.5 * sq * sq) / sq;
    return { k, pdf: npdf(d2) / (k * sq) };
  });
}

/** Moments and percentiles of a density [{k, pdf}] (trapezoid rule; the density need not be normalised). */
export function densityStats(d) {
  const none = { mean: NaN, sd: NaN, skew: NaN, p05: NaN, p25: NaN, p50: NaN, p75: NaN, p95: NaN };
  if (!d || d.length < 2) return none;
  const ks = d.map(p => p.k), ps = d.map(p => p.pdf), area = trapz(ks, ps);
  if (!(area > 0)) return none;
  const mom = g => trapz(ks, ks.map((k, i) => g(k) * ps[i])) / area;
  const mean = mom(k => k), v = mom(k => (k - mean) ** 2), sd = Math.sqrt(v);
  const cdf = [0];
  for (let i = 1; i < ks.length; i++) cdf.push(cdf[i - 1] + 0.5 * (ps[i] + ps[i - 1]) * (ks[i] - ks[i - 1]) / area);
  const pct = p => {
    let i = 1;
    while (i < cdf.length - 1 && cdf[i] < p) i++;
    const span = cdf[i] - cdf[i - 1];
    return span > 0 ? ks[i - 1] + (ks[i] - ks[i - 1]) * clamp((p - cdf[i - 1]) / span, 0, 1) : ks[i];
  };
  return { mean, sd, skew: sd > 0 ? mom(k => (k - mean) ** 3) / sd ** 3 : NaN, p05: pct(0.05), p25: pct(0.25), p50: pct(0.5), p75: pct(0.75), p95: pct(0.95) };
}

// ---------- strategies.  Leg: { cp, k, qty (signed contracts), px (entry per share), T, iv, F } ----------

const intrinsic = (leg, S) => Math.max(sgn(leg.cp) * (S - leg.k), 0);
const EXPIRED = 1e-6;   // years (about half a minute): below this a leg is worth its intrinsic value

/** Dollars of profit with every leg at intrinsic value and the underlying at ST, net of entry cost. */
export function payoffAtExpiry(legs, ST) {
  let p = 0;
  for (const l of legs || []) p += l.qty * MULT * (intrinsic(l, ST) - l.px);
  return p;
}

/** Dollars of profit with the underlying at S after `days` calendar days. Each leg is re-priced by Black
    with its forward scaled by S/S0, its own iv and its remaining time; expired legs are at intrinsic. */
export function valueAt(legs, S, days, r, S0) {
  let p = 0;
  for (const l of legs || []) {
    const T = l.T - days / 365;
    const v = T > EXPIRED && l.iv > 0 ? black((l.F > 0 ? l.F : S0) * S / S0, l.k, T, r, l.iv, l.cp) : intrinsic(l, S);
    p += l.qty * MULT * (v - l.px);
  }
  return p;
}

/** Zero crossings of fn on [lo, hi]: n even steps, each sign change refined by bisection. */
export function breakevens(fn, lo, hi, n = 600) {
  const out = [];
  if (!(hi > lo)) return out;
  let px = lo, pv = fn(lo), sign = Math.sign(pv), zero = pv === 0 ? lo : null;
  for (let i = 1; i <= n; i++) {
    const x = i === n ? hi : lo + (hi - lo) * i / n, v = fn(x), s = Math.sign(v);
    if (s === 0) { if (zero === null) zero = x; }
    else {
      if (sign !== 0 && s !== sign) {
        if (zero !== null) out.push(zero);     // it ran along zero before changing side: report where it landed
        else {
          let a = px, b = x, fa = pv;
          for (let j = 0; j < 50; j++) {
            const m = 0.5 * (a + b), fm = fn(m);
            if (fm === 0) { a = b = m; break; }
            if (Math.sign(fm) === Math.sign(fa)) { a = m; fa = fm; } else b = m;
          }
          out.push(0.5 * (a + b));
        }
      }
      sign = s; zero = null;
    }
    px = x; pv = v;
  }
  return out;
}

/** Figures for a set of legs, evaluated at the nearest leg expiry.
    debit is positive when you pay; maxProfit and maxLoss are positive dollar amounts, Infinity when unbounded;
    pop is the lognormal chance of any profit, using the forward and the iv of the leg nearest the money;
    the greeks are today's position greeks (per-share greek · 100 · quantity). */
export function strategyStats(legs, S0, r) {
  legs = (legs || []).filter(l => l && l.qty && l.k > 0);
  const none = { debit: 0, maxProfit: 0, maxLoss: 0, breakevens: [], pop: NaN, delta: 0, gamma: 0, theta: 0, vega: 0 };
  if (!legs.length || !(S0 > 0)) return none;
  const Tn = Math.min(...legs.map(l => l.T)), days = Tn * 365;
  const pnl = S => valueAt(legs, S, days, r, S0);
  const ks = legs.map(l => l.k), top = Math.max(4 * S0, 2 * Math.max(...ks)), floor = S0 * 1e-6;
  // Every kink is at a strike, so the strikes are checked exactly; the even grid is for legs that still have time left.
  let best = -Infinity, worst = Infinity;
  for (const S of [floor, ...ks, ...linspace(floor, top, 2401)]) { const v = pnl(S); if (v > best) best = v; if (v < worst) worst = v; }
  // Far above every strike the puts are dead and each call moves one for one, so the net call count decides the tail.
  const tail = legs.reduce((a, l) => a + (l.cp === "C" ? l.qty : 0), 0);
  const be = breakevens(pnl, floor, top, 2400);
  const atm = legs.reduce((a, l) => (Math.abs(l.k - S0) < Math.abs(a.k - S0) ? l : a));
  const near = legs.find(l => l.T === Tn && l.F > 0), F = near ? near.F : atm.F > 0 ? atm.F : S0;
  let pop = NaN;
  if (atm.iv > 0) {
    const cdf = x => (x <= floor ? 0 : x === Infinity ? 1 : probBelow(F, x, Tn, atm.iv)), cuts = [0, ...be, Infinity];
    pop = 0;
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1], b = cuts[i], mid = b === Infinity ? Math.max(top, a) * 1.5 : 0.5 * (a + b);
      const v = b === Infinity && tail !== 0 ? tail : pnl(Math.max(mid, floor));
      if (v > 0) pop += cdf(b) - cdf(a);
    }
    pop = clamp(pop, 0, 1);
  }
  const g = { delta: 0, gamma: 0, theta: 0, vega: 0 };
  for (const l of legs) {
    const x = greeks(l.F > 0 ? l.F : S0, l.k, l.T, r, l.iv, l.cp), m = l.qty * MULT;
    g.delta += x.delta * m; g.gamma += x.gamma * m; g.theta += x.theta * m; g.vega += x.vega * m;
  }
  return {
    debit: legs.reduce((a, l) => a + l.qty * l.px * MULT, 0),
    maxProfit: tail > 0 ? Infinity : Math.max(best, 0),
    maxLoss: tail < 0 ? Infinity : Math.max(-worst, 0),
    breakevens: be, pop, ...g,
  };
}
