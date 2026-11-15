"""Turn annotated chains into the ranked list of options to buy.

A contract is a candidate if it is liquid (open interest, tight spread, real premium), out of
the money by a sensible amount, and fits on a fitted smile. The score blends two kinds of
cheapness: how far the ask sits under the smile (70%) and how far the smile sits under what the
stock has actually been doing (30%). At most two picks per stock.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import config


def _z(s: pd.Series, lo: float, hi: float) -> pd.Series:
    c = s.clip(lo, hi)
    sd = c.std()
    return (c - c.mean()) / (sd if sd and np.isfinite(sd) else 1.0)


def key(r) -> str:
    return f"{r['ticker']}|{r['expiry']}|{r['cp']}|{r['strike']:g}"


def candidates(annotated: pd.DataFrame, spots: dict[str, float], hvs: dict[str, float], board: str = "top") -> pd.DataFrame:
    a = annotated
    if a.empty:
        return a
    b = config.BOARDS[board]
    spread = (a.ask - a.bid) / a.mid.replace(0, np.nan)
    ok = (
        a.otm & (a.oi >= config.MIN_OI) & (spread <= b["max_spread"]) & (a.ask >= b["min_ask"])
        & (a.dte >= b["dte"][0]) & (a.dte <= b["dte"][1])
        & (a.delta.abs() >= b["delta"][0]) & (a.delta.abs() <= b["delta"][1])
        & np.isfinite(a.edge_pct) & np.isfinite(a.iv_ask) & np.isfinite(a.iv_fit)
        # near the money the call/put seam is only trustworthy when parity pinned the forward
        & (a.parity | (a.x.abs() > 0.04))
    )
    c = a[ok].copy()
    if c.empty:
        return c
    # an edge this large is usually a stale quote or a dividend effect: shown, flagged, not ranked
    c["check"] = c.edge_pct > config.MAX_EDGE
    c["spot"] = c.ticker.map(spots)
    c["hv"] = c.ticker.map(hvs)
    c["vrp"] = (1 - c.atm_iv / c.hv).clip(-0.5, 0.5)
    c["raw"] = 0.7 * _z(c.edge_pct, -0.2, 0.3) + 0.3 * _z(c.vrp, -0.5, 0.5)
    c["score"] = c.raw.rank(pct=True) * 100
    c["key"] = c.apply(key, axis=1)
    c["cost"] = c.ask * 100
    c["board"] = board
    sign = np.where(c.cp == "C", 1.0, -1.0)
    be = c.strike + sign * c.ask
    c["breakeven_pct"] = (be - c.spot) / c.spot * sign        # move needed, in the option's direction
    return c.sort_values("raw", ascending=False).reset_index(drop=True)


def top(c: pd.DataFrame, n: int = config.TOP_N, per: int = config.MAX_PER_TICKER) -> pd.DataFrame:
    if c.empty:
        return c
    picked, seen = [], {}
    for i, r in c.iterrows():
        if r.check or seen.get(r.ticker, 0) >= per:
            continue
        seen[r.ticker] = seen.get(r.ticker, 0) + 1
        picked.append(i)
        if len(picked) >= n:
            break
    out = c.loc[picked].copy()
    out.insert(0, "rank", range(1, len(out) + 1))
    return out


def reason(r) -> str:
    side = "call" if r.cp == "C" else "put"
    s = f"Buying at the ask implies {r.iv_ask:.0%} volatility; the smile says {r.iv_fit:.0%}."
    if r.hv and np.isfinite(r.hv):
        s += f" {r.ticker} has recently moved at {r.hv:.0%}."
    return s
