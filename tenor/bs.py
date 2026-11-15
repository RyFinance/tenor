"""Black-Scholes price, greeks and implied volatility, vectorised.

S is the dividend-adjusted spot Se = F*exp(-rT), so every formula is Black-76 on the expiry's
forward written in spot form. cp = +1 for a call, -1 for a put.
"""
from __future__ import annotations

import numpy as np
from scipy.special import ndtr


def _d(S, K, T, r, s):
    sq = s * np.sqrt(T)
    d1 = (np.log(S / K) + (r + 0.5 * s * s) * T) / sq
    return d1, d1 - sq


def _pdf(x):
    return np.exp(-0.5 * x * x) / np.sqrt(2 * np.pi)


def price(S, K, T, r, s, cp):
    """cp = +1 for a call, -1 for a put."""
    d1, d2 = _d(S, K, T, r, s)
    return cp * (S * ndtr(cp * d1) - K * np.exp(-r * T) * ndtr(cp * d2))


def delta(S, K, T, r, s, cp):
    d1, _ = _d(S, K, T, r, s)
    return cp * ndtr(cp * d1)


def gamma(S, K, T, r, s):
    """Change in delta per $1 of S; the same for calls and puts."""
    d1, _ = _d(S, K, T, r, s)
    return _pdf(d1) / (S * s * np.sqrt(T))


def theta(S, K, T, r, s, cp):
    """Price change over one calendar day with S and the vol held still (negative for most long options)."""
    d1, d2 = _d(S, K, T, r, s)
    return (-S * _pdf(d1) * s / (2 * np.sqrt(T)) - cp * r * K * np.exp(-r * T) * ndtr(cp * d2)) / 365.0


def vega(S, K, T, r, s):
    """Price change for one vol point (0.01); the same for calls and puts."""
    d1, _ = _d(S, K, T, r, s)
    return S * _pdf(d1) * np.sqrt(T) * 0.01


def greeks(S, K, T, r, s, cp) -> dict:
    """price, delta, gamma, theta and vega in one pass, per share."""
    d1, d2 = _d(S, K, T, r, s)
    pdf, sqT, disc = _pdf(d1), np.sqrt(T), K * np.exp(-r * T)
    return {"price": cp * (S * ndtr(cp * d1) - disc * ndtr(cp * d2)),
            "delta": cp * ndtr(cp * d1),
            "gamma": pdf / (S * s * sqT),
            "theta": (-S * pdf * s / (2 * sqT) - cp * r * disc * ndtr(cp * d2)) / 365.0,
            "vega": S * pdf * sqT * 0.01}


def implied(p, S, K, T, r, cp):
    """Implied vol by bisection; NaN where the price is below intrinsic or no vol fits."""
    p = np.asarray(p, float)
    K = np.asarray(K, float)
    cp = np.asarray(cp, float)
    T = np.broadcast_to(np.asarray(T, float), p.shape)
    lo = np.full(p.shape, 1e-3)
    hi = np.full(p.shape, 5.0)
    for _ in range(50):
        mid = (lo + hi) / 2
        low = price(S, K, T, r, mid, cp) < p
        lo = np.where(low, mid, lo)
        hi = np.where(low, hi, mid)
    iv = (lo + hi) / 2
    intrinsic = np.maximum(cp * (S - K * np.exp(-r * T)), 0)
    bad = (p <= intrinsic + 1e-6) | (iv > 4.9) | ~np.isfinite(p)
    return np.where(bad, np.nan, iv)
