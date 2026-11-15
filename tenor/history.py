"""Realised volatility of the underlying: the 21-day figure the boards use, rolling series, the
volatility cone, percentile ranks, and the per-ticker history file the charts read."""
from __future__ import annotations

import numpy as np

CONE = (5, 10, 21, 63, 126)     # sessions


def _returns(c) -> np.ndarray:
    return np.diff(np.log(np.asarray(c, float)))


def bipower(c, n: int = 21) -> float:
    """Annualised bipower variation of the last n daily returns: realised vol that one earnings gap can't inflate."""
    a = np.abs(_returns(c))[-n:]
    return float(np.sqrt(252 * (np.pi / 2) * np.mean(a[1:] * a[:-1])))


def bipower_series(c, n: int = 21) -> np.ndarray:
    """bipower() as it stood at every close; NaN until n returns exist."""
    a = np.abs(_returns(c))
    out = np.full(len(a) + 1, np.nan)
    if len(a) >= n:
        cs = np.concatenate([[0.0], np.cumsum(a[1:] * a[:-1])])
        out[n:] = np.sqrt(252 * (np.pi / 2) * (cs[n - 1:] - cs[:len(cs) - n + 1]) / (n - 1))
    return out


def close_to_close(c, n: int) -> np.ndarray:
    """Rolling realised vol: sample standard deviation of the last n daily log returns, annualised.
    One value per close, NaN for the first n."""
    r = _returns(c)
    out = np.full(len(r) + 1, np.nan)
    if len(r) >= n and n >= 2:
        out[n:] = np.lib.stride_tricks.sliding_window_view(r, n).std(axis=1, ddof=1) * np.sqrt(252)
    return out


def last(a) -> float | None:
    """The latest value of a series, or None when it is not known yet."""
    return float(a[-1]) if len(a) and np.isfinite(a[-1]) else None


def pct_rank(a) -> float | None:
    """Where the latest value stands among the ones before it: the share of them that were lower (0-1)."""
    a = np.asarray(a, float)
    a = a[np.isfinite(a)]
    return float((a[:-1] < a[-1]).mean()) if len(a) >= 2 else None


def range_rank(a) -> float | None:
    """The latest value's position between the lowest and the highest of the series (0-1)."""
    a = np.asarray(a, float)
    a = a[np.isfinite(a)]
    if len(a) < 2 or a.max() <= a.min():
        return None
    return float((a[-1] - a.min()) / (a.max() - a.min()))


def cone(c, wins=CONE) -> dict:
    """Volatility cone: how realised vol over each window has been distributed across the history, and where it is now."""
    out: dict = {"win": list(wins), "min": [], "p10": [], "p25": [], "med": [], "p75": [], "p90": [], "max": [], "now": []}
    for w in wins:
        s = close_to_close(c, w)
        ok = s[np.isfinite(s)]
        qs = np.percentile(ok, [0, 10, 25, 50, 75, 90, 100]) if len(ok) else [np.nan] * 7
        for k, v in zip(("min", "p10", "p25", "med", "p75", "p90", "max"), qs):
            out[k].append(_r(v, 4))
        out["now"].append(_r(s[-1], 4) if len(s) else None)
    return out


def _r(v, d: int):
    """Rounded for JSON: None when not finite, an int when the value is whole (shorter in the file)."""
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None
    if not np.isfinite(v):
        return None
    v = round(v, d)
    return int(v) if v == int(v) else v


def payload(ticker: str, hist, ivh: list) -> dict:
    """data/history/<T>.json: adjusted daily bars, rolling 21-session realised vol, the cone, stored IV history."""
    c = hist.c.to_numpy()
    return {"ticker": ticker, "dates": list(hist.index),
            "o": [_r(v, 3) for v in hist.o], "h": [_r(v, 3) for v in hist.h], "l": [_r(v, 3) for v in hist.l],
            "c": [_r(v, 3) for v in c], "v": [_r(v, 0) for v in hist.v],
            "hv21": [_r(v, 4) for v in close_to_close(c, 21)], "cone": cone(c), "ivh": ivh}
