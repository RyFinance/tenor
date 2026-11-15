// Tests for web/js/math.js.  Run: node --test tests/js/
import { test } from "node:test";
import assert from "node:assert/strict";
import * as M from "../../web/js/math.js";

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || "value"}: ${a} vs ${b} (tolerance ${tol})`);
const leg = (cp, k, qty, px, T = 30 / 365, iv = 0.25, F = 100) => ({ cp, k, qty, px, T, iv, F });

// [F, K, T, r, s, call, put, call delta, put delta] from the Python engine:
// tenor.bs.price / tenor.bs.delta with S = F·exp(−rT) and cp = +1 / −1.
const ENGINE = [
  [100, 100, 0.25, 0.04, 0.2, 3.9480822810875225, 3.9480822810875154, 0.5199388058383723, -0.4800611941616278],
  [187.3, 200, 0.0932, 0.0385, 0.42, 4.797582685574554, 17.452094205263123, 0.3272376989749082, -0.6727623010250918],
  [187.3, 150, 0.0932, 0.0385, 0.61, 38.933116822391696, 1.7667168472434618, 0.9007137338604263, -0.09928626613957364],
  [52.1, 40, 1.5, 0.05, 0.35, 14.169494728851138, 2.943798544275646, 0.7969759196800363, -0.20302408031996372],
  [410, 415, 0.011, 0.04, 0.18, 1.2253578409341799, 6.2231583248632205, 0.26348734156678333, -0.7365126584332167],
  [95, 130, 0.5, 0.0, 0.8, 11.173566240642533, 46.17356624064253, 0.3929529747477285, -0.6070470252522715],
];

test("normal distribution matches scipy and inverts", () => {
  const xs = [-8, -3.5, -1, 0.3, 2.2, 7.5];
  const ref = [6.22096057427174e-16, 0.00023262907903552502, 0.15865525393145707, 0.6179114221889526, 0.9860965524865014, 0.9999999999999681];
  xs.forEach((x, i) => near(M.ncdf(x), ref[i], 1e-14 + ref[i] * 1e-9, `ncdf(${x})`));
  assert.equal(M.ncdf(0), 0.5);
  near(M.npdf(0), 0.3989422804014327, 1e-15, "npdf(0)");
  const ps = [1e-9, 0.001, 0.3, 0.975, 0.999999], inv = [-5.9978070150076865, -3.090232306167813, -0.5244005127080409, 1.959963984540054, 4.753424308817087];
  ps.forEach((p, i) => near(M.ninv(p), inv[i], 1e-8, `ninv(${p})`));
  for (const p of [1e-6, 0.01, 0.2, 0.5, 0.8, 0.99]) near(M.ncdf(M.ninv(p)), p, 1e-12, `ncdf(ninv(${p}))`);
  assert.ok(Number.isNaN(M.ninv(1.2)));
});

test("black and greeks agree with the Python engine", () => {
  for (const [F, K, T, r, s, c, p, dc, dp] of ENGINE) {
    near(M.black(F, K, T, r, s, "C"), c, 1e-9, "call price");
    near(M.black(F, K, T, r, s, "P"), p, 1e-9, "put price");
    near(M.greeks(F, K, T, r, s, "C").delta, dc, 1e-10, "call delta");
    near(M.greeks(F, K, T, r, s, "P").delta, dp, 1e-10, "put delta");
    near(M.greeks(F, K, T, r, s, "C").price, c, 1e-9, "greeks price");
  }
});

test("put-call parity on the forward", () => {
  for (const [F, K, T, r, s] of ENGINE) {
    near(M.black(F, K, T, r, s, "C") - M.black(F, K, T, r, s, "P"), Math.exp(-r * T) * (F - K), 1e-10, "C − P");
  }
});

test("price falls back to discounted intrinsic with no time or no vol", () => {
  near(M.black(110, 100, 0, 0.04, 0.3, "C"), 10, 1e-12);
  near(M.black(110, 100, 0.5, 0.04, 0, "P"), 0, 1e-12);
  near(M.black(90, 100, 0.5, 0.04, 0, "P"), 10 * Math.exp(-0.02), 1e-12);
  const g = M.greeks(110, 100, 0, 0.04, 0.3, "C");
  assert.deepEqual([g.delta, g.gamma, g.theta, g.vega], [1, 0, 0, 0]);
});

test("greeks match finite differences in the SPEC's units", () => {
  for (const [F, K, T, r, s] of ENGINE) for (const cp of ["C", "P"]) {
    const g = M.greeks(F, K, T, r, s, cp), df = Math.exp(-r * T), Se = F * df;
    const atSe = x => M.black(x / df, K, T, r, s, cp);                       // price as a function of the adjusted spot
    const atT = t => M.black(Se * Math.exp(r * t), K, t, r, s, cp);          // Se held still while time passes
    const h = Se * 1e-4, dt = 1e-5;
    near(g.delta, (atSe(Se + h) - atSe(Se - h)) / (2 * h), 1e-6, `${cp} delta`);
    near(g.gamma, (atSe(Se + h) - 2 * atSe(Se) + atSe(Se - h)) / (h * h), 1e-5, `${cp} gamma`);
    near(g.theta, -(atT(T + dt) - atT(T - dt)) / (2 * dt) / 365, 1e-6, `${cp} theta per day`);
    near(g.vega, (M.black(F, K, T, r, s + 1e-4, cp) - M.black(F, K, T, r, s - 1e-4, cp)) / 2e-4 / 100, 1e-6, `${cp} vega per point`);
    if (cp === "C") assert.ok(g.delta > 0 && g.delta < 1); else assert.ok(g.delta < 0 && g.delta > -1);
    assert.ok(g.gamma > 0 && g.vega > 0);
  }
  assert.ok(M.greeks(100, 100, 0.25, 0.04, 0.2, "C").theta < 0, "a long option loses value with time");
});

test("implied vol round trips and rejects prices nothing fits", () => {
  for (const [F, K, T, r] of ENGINE) for (const cp of ["C", "P"]) for (const s of [0.08, 0.25, 0.9, 2.4]) {
    const px = M.black(F, K, T, r, s, cp), intr = Math.exp(-r * T) * Math.max((cp === "C" ? 1 : -1) * (F - K), 0);
    if (px - intr < 1e-6) continue;        // no time value left to invert
    near(M.impliedVol(px, F, K, T, r, cp), s, 1e-6, `${cp} K=${K} iv`);
  }
  assert.ok(Number.isNaN(M.impliedVol(9.9, 110, 100, 0.25, 0, "C")), "below intrinsic");
  assert.ok(Number.isNaN(M.impliedVol(120, 110, 100, 0.25, 0, "C")), "above the forward");
  assert.ok(Number.isNaN(M.impliedVol(null, 110, 100, 0.25, 0, "C")));
});

test("probabilities", () => {
  for (const [F, K, T, , s] of ENGINE) {
    near(M.probAbove(F, K, T, s) + M.probBelow(F, K, T, s), 1, 1e-15, "above + below");
    near(M.probITM(F, K, T, s, "C") + M.probITM(F, K, T, s, "P"), 1, 1e-15, "call ITM + put ITM");
    near(M.probAbove(F, K, T, s), M.ncdf(M.greeks(F, K, T, 0, s, "C").d2), 1e-15, "N(d2)");
    const t = M.probTouch(F, K, T, s);
    assert.ok(t >= M.probITM(F, K, T, s, K >= F ? "C" : "P") && t <= 1);
  }
  near(M.probTouch(100, 70, 0.25, 0.3), 2 * M.probBelow(100, 70, 0.25, 0.3), 1e-15);
  assert.equal(M.probTouch(100, 99, 2, 0.6), 1, "capped at one");
  near(M.probTouch(100, 130, 0.25, 0.3), 2 * M.probAbove(100, 130, 0.25, 0.3), 1e-15);
  near(M.expectedMove(0.32, 0.25), 0.16, 1e-15);
  assert.equal(M.probAbove(100, 90, 0, 0.3), 1);
});

test("makeSmile interpolates variance in log strike and is flat outside", () => {
  assert.equal(M.makeSmile([{ k: 100, iv: 0.3 }]), null);
  assert.equal(M.makeSmile([{ k: 100, iv: 0.3 }, { k: 110, iv: null }, { k: 0, iv: 0.2 }]), null);
  const sm = M.makeSmile([{ k: 120, iv: 0.2 }, { k: 80, iv: 0.4 }, { k: 100, iv: 0.3 }, { k: 90, iv: NaN }]);
  near(sm(80), 0.4, 1e-12); near(sm(100), 0.3, 1e-12); near(sm(120), 0.2, 1e-12);
  near(sm(50), 0.4, 1e-12, "flat below"); near(sm(500), 0.2, 1e-12, "flat above");
  const k = Math.sqrt(100 * 120);          // halfway in log strike
  near(sm(k) ** 2, (0.09 + 0.04) / 2, 1e-12, "variance is linear in ln K");
});

test("density of a flat smile is the lognormal, integrates to one, mean near F", () => {
  const F = 187.3, T = 34 / 365, r = 0.0385, s = 0.42, flat = () => s;
  const sd = F * s * Math.sqrt(T), lo = F - 6 * sd, hi = F + 8 * sd;
  const d = M.density(flat, F, T, r, lo, hi, 400);
  assert.equal(d.length, 400);
  let area = 0;
  for (let i = 1; i < d.length; i++) area += 0.5 * (d[i].pdf + d[i - 1].pdf) * (d[i].k - d[i - 1].k);
  near(area, 1, 1e-9, "area");
  const ref = M.lognormalDensity(F, T, s, d.map(p => p.k)), peak = Math.max(...ref.map(p => p.pdf));
  d.forEach((p, i) => near(p.pdf, ref[i].pdf, 0.01 * peak, `pdf at ${p.k.toFixed(1)}`));
  const st = M.densityStats(d);
  near(st.mean, F, 0.002 * F, "mean");
  near(st.sd, F * Math.sqrt(Math.exp(s * s * T) - 1), 0.02 * sd, "sd");
  near(st.p50, F * Math.exp(-0.5 * s * s * T), 0.003 * F, "median");
  near(st.p05, F * Math.exp(-0.5 * s * s * T + s * Math.sqrt(T) * M.ninv(0.05)), 0.006 * F, "5th percentile");
  near(st.p95, F * Math.exp(-0.5 * s * s * T + s * Math.sqrt(T) * M.ninv(0.95)), 0.006 * F, "95th percentile");
  assert.ok(st.skew > 0 && st.p25 < st.p50 && st.p50 < st.p75);
});

test("density on a skewed smile stays a density", () => {
  const F = 100, T = 0.12, pts = M.linspace(60, 150, 19).map(k => ({ k, iv: 0.3 - 0.25 * Math.log(k / F) + 0.3 * Math.log(k / F) ** 2 }));
  const d = M.density(M.makeSmile(pts), F, T, 0.04, 55, 160, 300), st = M.densityStats(d);
  assert.ok(d.every(p => p.pdf >= 0 && Number.isFinite(p.pdf)));
  let area = 0;
  for (let i = 1; i < d.length; i++) area += 0.5 * (d[i].pdf + d[i - 1].pdf) * (d[i].k - d[i - 1].k);
  near(area, 1, 1e-9, "area");
  near(st.mean, F, 0.01 * F, "mean");
  assert.ok(st.skew < 0, "a put skew leans the distribution left");
  assert.deepEqual(M.density(null, F, T, 0.04, 55, 160), []);
  assert.ok(Number.isNaN(M.densityStats([]).mean));
});

test("strategyStats: long call", () => {
  const legs = [leg("C", 100, 1, 3)], s = M.strategyStats(legs, 100, 0);
  near(s.debit, 300, 1e-9); near(s.maxLoss, 300, 1e-9);
  assert.equal(s.maxProfit, Infinity);
  assert.equal(s.breakevens.length, 1); near(s.breakevens[0], 103, 1e-6);
  near(s.pop, M.probAbove(100, 103, 30 / 365, 0.25), 1e-9, "pop");
  const g = M.greeks(100, 100, 30 / 365, 0, 0.25, "C");
  near(s.delta, g.delta * 100, 1e-9); near(s.gamma, g.gamma * 100, 1e-9); near(s.theta, g.theta * 100, 1e-9); near(s.vega, g.vega * 100, 1e-9);
});

test("strategyStats: call vertical", () => {
  const s = M.strategyStats([leg("C", 100, 1, 5), leg("C", 110, -1, 2)], 102, 0.04);
  near(s.debit, 300, 1e-9); near(s.maxProfit, 700, 1e-9); near(s.maxLoss, 300, 1e-9);
  assert.equal(s.breakevens.length, 1); near(s.breakevens[0], 103, 1e-6);
  assert.ok(s.pop > 0 && s.pop < 1 && s.delta > 0);
});

test("strategyStats: long straddle", () => {
  const s = M.strategyStats([leg("C", 100, 2, 4), leg("P", 100, 2, 3.5)], 100, 0);
  near(s.debit, 1500, 1e-9); near(s.maxLoss, 1500, 1e-9);
  assert.equal(s.maxProfit, Infinity);
  assert.equal(s.breakevens.length, 2); near(s.breakevens[0], 92.5, 1e-6); near(s.breakevens[1], 107.5, 1e-6);
  near(s.pop, M.probBelow(100, 92.5, 30 / 365, 0.25) + M.probAbove(100, 107.5, 30 / 365, 0.25), 1e-9, "pop");
});

test("strategyStats: short iron condor", () => {
  const s = M.strategyStats([leg("P", 90, 1, 0.6), leg("P", 95, -1, 1.5), leg("C", 105, -1, 1.4), leg("C", 110, 1, 0.5)], 100, 0);
  near(s.debit, -180, 1e-9); near(s.maxProfit, 180, 1e-9); near(s.maxLoss, 320, 1e-9);
  assert.equal(s.breakevens.length, 2); near(s.breakevens[0], 93.2, 1e-6); near(s.breakevens[1], 106.8, 1e-6);
  near(s.pop, M.probBelow(100, 106.8, 30 / 365, 0.25) - M.probBelow(100, 93.2, 30 / 365, 0.25), 1e-9, "pop");
});

test("strategyStats: short call is unbounded on the loss side", () => {
  const s = M.strategyStats([leg("C", 105, -1, 1.4)], 100, 0);
  assert.equal(s.maxLoss, Infinity); near(s.maxProfit, 140, 1e-9); near(s.debit, -140, 1e-9);
});

test("strategyStats: calendar is evaluated at the near expiry", () => {
  const Tn = 30 / 365, Tf = 60 / 365, iv = 0.25;
  const pn = M.black(100, 100, Tn, 0, iv, "C"), pf = M.black(100, 100, Tf, 0, iv, "C");
  const legs = [leg("C", 100, -1, pn, Tn, iv), leg("C", 100, 1, pf, Tf, iv)], s = M.strategyStats(legs, 100, 0);
  near(s.debit, (pf - pn) * 100, 1e-9, "debit");
  near(s.maxProfit, (M.black(100, 100, Tf - Tn, 0, iv, "C") - (pf - pn)) * 100, 1e-6, "max profit is at the strike");
  near(s.maxLoss, s.debit, 0.01, "max loss is the debit");
  assert.equal(s.breakevens.length, 2);
  assert.ok(s.breakevens[0] < 100 && s.breakevens[1] > 100);
  for (const b of s.breakevens) near(M.valueAt(legs, b, 30, 0, 100), 0, 1e-6, "profit at a breakeven");
  assert.ok(s.theta > 0 && s.vega > 0, "a long calendar earns theta and is long vega");
});

test("valueAt: today it is the mark, on the last day it is the payoff", () => {
  const T = 45 / 365, r = 0.04, S0 = 100, F = S0 * Math.exp(r * T);
  const px = (cp, k) => M.black(F, k, T, r, 0.3, cp);
  const legs = [leg("C", 100, 1, px("C", 100), T, 0.3, F), leg("C", 110, -2, px("C", 110), T, 0.3, F), leg("P", 95, 1, px("P", 95), T, 0.3, F)];
  near(M.valueAt(legs, S0, 0, r, S0), 0, 1e-9, "no profit at entry");
  for (const S of [60, 95, 100, 104.5, 110, 150]) {
    near(M.valueAt(legs, S, T * 365, r, S0), M.payoffAtExpiry(legs, S), 1e-9, `S=${S}`);
    near(M.valueAt(legs, S, 400, r, S0), M.payoffAtExpiry(legs, S), 1e-9, `S=${S} after expiry`);
  }
  near(M.payoffAtExpiry([leg("C", 100, 1, 3)], 110), 700, 1e-9);
  near(M.payoffAtExpiry([leg("P", 100, -3, 2)], 90), -2400, 1e-9);
  assert.equal(M.payoffAtExpiry([], 100), 0);
});

test("breakevens finds every crossing", () => {
  const z = M.breakevens(x => (x - 1) * (x - 2.5) * (x - 4), 0, 5);
  assert.equal(z.length, 3);
  [1, 2.5, 4].forEach((v, i) => near(z[i], v, 1e-9));
  assert.deepEqual(M.breakevens(x => x * x + 1, -3, 3), []);
  assert.deepEqual(M.breakevens(() => 0, 0, 1), []);
  const flat = M.breakevens(x => (x < 1 ? -1 : x <= 2 ? 0 : 1), 0, 3, 300);   // sits on zero between 1 and 2
  assert.equal(flat.length, 1); near(flat[0], 1, 0.011);
});

test("helpers", () => {
  assert.deepEqual(M.linspace(0, 1, 5), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(M.linspace(3, 9, 1), [3]);
  assert.equal(M.clamp(5, 0, 3), 3); assert.equal(M.clamp(-1, 0, 3), 0); assert.equal(M.clamp(2, 0, 3), 2);
  assert.equal(M.interp([1, 2, 4], [10, 20, 40], 3), 30);
  assert.equal(M.interp([1, 2, 4], [10, 20, 40], 0), 10);
  assert.equal(M.interp([1, 2, 4], [10, 20, 40], 9), 40);
  assert.ok(Number.isNaN(M.interp([], [], 1)));
  assert.equal(M.quantile([4, 1, 3, 2, null], 0.5), 2.5);
  assert.equal(M.quantile([4, 1, 3, 2], 0), 1); assert.equal(M.quantile([4, 1, 3, 2], 1), 4);
  assert.ok(Number.isNaN(M.quantile([], 0.5)));
  assert.equal(M.percentileRank([1, 2, 3, 4], 5), 1);
  assert.equal(M.percentileRank([1, 2, 3, 4], 0), 0);
  assert.equal(M.percentileRank([1, 2, 3, 4, null, NaN], 3), 0.625);
  assert.ok(Number.isNaN(M.percentileRank([], 1)));
});
