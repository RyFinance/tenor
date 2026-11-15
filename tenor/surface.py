"""Fit each expiry's volatility smile and say how far every quote sits from it.

For each expiry: take out-of-the-money quotes that are liquid enough to trust, then price every
contract against a local quadratic fit of total variance (iv^2 * T) through its neighbours in
log-moneyness. A quote never sets its own fair value (leave-one-out), tight quotes count more,
and a contract with too few neighbours gets no fair value at all instead of an extrapolated one.
The edge is what the contract is worth on the smile minus what it costs to buy at the ask.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.special import ndtr

from . import bs, config

BANDWIDTH = 0.05      # log-moneyness distance over which neighbours count
MIN_WEIGHT = 3.0      # effective neighbours needed for a fair value
MIN_QUOTES = 8        # trusted out-of-the-money quotes an expiry needs before its smile is fitted


def _local(xs, ws, wts, xt, self_idx=None):
    """Weighted local quadratic through (xs, ws), evaluated at each xt. NaN if too few neighbours."""
    u = xs[None, :] - xt[:, None]                                  # (m, n)
    W = np.exp(-0.5 * (u / BANDWIDTH) ** 2) * wts[None, :]
    if self_idx is not None:
        for m, j in enumerate(self_idx):
            if j >= 0:
                W[m, j] = 0.0
    phi = np.stack([np.ones_like(u), u, u * u], axis=-1)           # (m, n, 3)
    A = np.einsum("mn,mni,mnj->mij", W, phi, phi) + 1e-12 * np.eye(3)
    b = np.einsum("mn,mni,n->mi", W, phi, ws)
    try:
        beta = np.linalg.solve(A, b[..., None])[..., 0]
    except np.linalg.LinAlgError:
        return np.full(len(xt), np.nan)
    pred = beta[:, 0]
    eff = W.sum(axis=1) / max(wts.max(), 1e-9)
    pred = np.where((eff >= MIN_WEIGHT) & (pred > 1e-6), pred, np.nan)
    return pred


def _forward(g: pd.DataFrame, S: float, T: float, r: float) -> float:
    """Forward from put-call parity near the money (captures dividends and borrow); else S*e^(rT)."""
    c = g[g.cp == "C"].set_index("strike")
    p = g[g.cp == "P"].set_index("strike")
    k = c.index.intersection(p.index)
    if len(k):
        c, p = c.loc[k], p.loc[k]
        tight = ((c.ask - c.bid) / c.mid.replace(0, np.nan) < 0.10) & ((p.ask - p.bid) / p.mid.replace(0, np.nan) < 0.10)
        near = (np.abs(np.log(k.to_numpy(float) / S)) < 0.06) & tight.to_numpy() & (c.bid > 0).to_numpy() & (p.bid > 0).to_numpy()
        if near.sum() >= 3:
            f = k.to_numpy(float)[near] + np.exp(r * T) * (c.mid.to_numpy()[near] - p.mid.to_numpy()[near])
            F = float(np.median(f))
            if 0.9 * S * np.exp(r * T) < F < 1.1 * S * np.exp(r * T):
                return F
    return -S * np.exp(r * T)   # negative = fallback, not pinned by parity


def annotate(rows: pd.DataFrame, S: float, r: float = config.RATE) -> pd.DataFrame:
    """Add F, parity, x, iv_mid, iv_ask, iv_fit, atm_iv, delta, model, edge_price, edge_pct, otm, used and fit to every row.

    An expiry whose smile cannot be fitted keeps its rows (fit False; iv_fit, atm_iv, model and the
    edge are NaN), so the chain screen can show every expiry. Nothing without a fitted value is ranked.
    """
    parts = []
    for _, g in rows.groupby("expiry"):
        g = g.reset_index(drop=True).copy()
        T = float(g["T"].iloc[0])
        F = _forward(g, S, T, r)
        g["parity"] = F > 0
        F = abs(F)
        g["F"] = F
        Se = F * np.exp(-r * T)          # spot with dividends and carry folded in
        K = g.strike.to_numpy(float)
        cp = np.where(g.cp.to_numpy() == "C", 1.0, -1.0)
        g["x"] = np.log(K / F)
        g["iv_mid"] = bs.implied(g.mid.to_numpy(), Se, K, T, r, cp)
        g["iv_ask"] = bs.implied(g.ask.to_numpy(), Se, K, T, r, cp)
        spread = ((g.ask - g.bid) / g.mid.replace(0, np.nan)).to_numpy()
        otm = ((cp > 0) & (K >= F)) | ((cp < 0) & (K < F))
        use = (otm & (g.bid.to_numpy() > 0) & (g.mid.to_numpy() >= 0.10) & (spread <= 0.35)
               & ((g.oi.to_numpy() >= 10) | (g.volume.to_numpy() >= 1))
               & np.isfinite(g.iv_mid.to_numpy()) & (np.abs(g.x.to_numpy()) < 0.35))
        fit = bool(use.sum() >= MIN_QUOTES)
        pred, atm = np.full(len(g), np.nan), np.nan
        if fit:
            fit_idx = np.flatnonzero(use)
            xs = g.x.to_numpy()[fit_idx]
            ws = (g.iv_mid.to_numpy()[fit_idx] ** 2) * T
            wts = 1.0 / (spread[fit_idx] + 0.05)
            pos = {int(j): n for n, j in enumerate(fit_idx)}
            self_idx = np.array([pos.get(i, -1) for i in range(len(g))])
            pred = _local(xs, ws, wts, g.x.to_numpy(), self_idx)
            atm = _local(xs, ws, wts, np.array([0.0]))[0]
        g["iv_fit"] = np.sqrt(pred / T)
        g["atm_iv"] = np.sqrt(atm / T) if np.isfinite(atm) else np.nan
        d_iv = np.where(np.isfinite(g.iv_mid), g.iv_mid, g.iv_fit)
        g["delta"] = bs.delta(Se, K, T, r, np.where(np.isfinite(d_iv), d_iv, 0.3), cp)
        # no fitted vol, no fair value: a price at a made-up vol would look like one
        g["model"] = np.where(np.isfinite(g.iv_fit), bs.price(Se, K, T, r, np.where(np.isfinite(g.iv_fit), g.iv_fit, 0.3), cp), np.nan)
        g["edge_price"] = g.model - g.ask
        g["edge_pct"] = np.where(g.ask > 0, g.edge_price / g.ask, np.nan)
        g["otm"], g["used"], g["fit"] = otm, use & fit, fit
        parts.append(g)
    if not parts:
        return rows.iloc[0:0]
    return pd.concat(parts, ignore_index=True)


def smile(g: pd.DataFrame):
    """The fitted smile of one annotated expiry: a function from log-moneyness x = ln(K/F) to implied vol,
    NaN where too few trusted quotes are near. None when the expiry was not fitted."""
    u = g[g.used]
    if len(u) < MIN_QUOTES:
        return None
    T = float(g["T"].iloc[0])
    xs, ws = u.x.to_numpy(), (u.iv_mid.to_numpy() ** 2) * T
    wts = 1.0 / (((u.ask - u.bid) / u.mid).to_numpy() + 0.05)
    return lambda x: np.sqrt(_local(xs, ws, wts, np.atleast_1d(np.asarray(x, float))) / T)


def _at_delta(x, nd, iv, target: float) -> float:
    """The smile's vol where the call delta N(d1) falls through target (delta falls as the strike rises); NaN if it never does."""
    for i in np.flatnonzero((nd[:-1] >= target) & (nd[1:] < target)):
        w = (nd[i] - target) / (nd[i] - nd[i + 1])
        return float(iv[i] + w * (iv[i + 1] - iv[i]))
    return np.nan


def wings(g: pd.DataFrame) -> dict:
    """Skew figures of one annotated expiry, read off its fitted smile; NaN where the smile does not reach.

    skew = iv(x = -5%) - iv(x = +5%); rr25 = iv(25-delta call) - iv(25-delta put);
    bf25 = the average of those two wings minus the at-the-money vol.
    """
    out = {"skew": np.nan, "rr25": np.nan, "bf25": np.nan}
    f = smile(g)
    if f is None:
        return out
    T = float(g["T"].iloc[0])
    lo, hi = f([-0.05, 0.05])
    out["skew"] = float(lo - hi)
    x = np.linspace(-0.35, 0.35, 281)
    iv = f(x)
    with np.errstate(invalid="ignore", divide="ignore"):
        nd = ndtr((-x + 0.5 * iv * iv * T) / (iv * np.sqrt(T)))     # call delta on the smile, as in bs.delta
    call, put = _at_delta(x, nd, iv, 0.25), _at_delta(x, nd, iv, 0.75)   # a -0.25 put sits where the call delta is 0.75
    out["rr25"] = call - put
    out["bf25"] = (call + put) / 2 - float(g.atm_iv.iloc[0])
    return out
