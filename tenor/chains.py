"""Download option chains, two years of daily prices and a few market gauges (free, delayed quotes)."""
from __future__ import annotations

import threading
import time as clock
import warnings
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import yfinance as yf

from . import config, history

warnings.filterwarnings("ignore")
ET = ZoneInfo("America/New_York")


def now_et() -> datetime:
    return datetime.now(ET)


def _years_to_close(expiry: date, now: datetime) -> float:
    close = datetime.combine(expiry, time(16, 0), ET)
    return max((close - now).total_seconds(), 3600.0) / (365.0 * 86400.0)


def _retry(fn, tries: int = 2, pause: float = 0.8):
    """Call fn again after a short pause when Yahoo refuses; the last error is raised."""
    for i in range(tries):
        try:
            return fn()
        except Exception:
            if i == tries - 1:
                raise
            clock.sleep(pause * (i + 1))


def _history(tk) -> pd.DataFrame:
    """About two years of daily bars from one request, indexed by "YYYY-MM-DD".

    o/h/l/c are adjusted for splits and dividends (the basis for realised vol, so an ex-dividend
    drop is not counted as a move); close/high/low are the prices as quoted (spot, 52-week range).
    """
    h = tk.history(period="2y", auto_adjust=False)
    h = h[np.isfinite(h["Close"]) & (h["Close"] > 0)]
    k = (h["Adj Close"] / h["Close"]).fillna(1.0) if "Adj Close" in h else 1.0
    out = pd.DataFrame({"o": h["Open"] * k, "h": h["High"] * k, "l": h["Low"] * k, "c": h["Close"] * k,
                        "v": h["Volume"].fillna(0), "close": h["Close"], "high": h["High"], "low": h["Low"]})
    out.index = [d.date().isoformat() for d in h.index]
    return out[~out.index.duplicated(keep="last")]


def _quote(u: dict | None) -> dict:
    """The few fields kept from the underlying quote Yahoo sends with every chain."""
    u = u or {}
    return {"price": u.get("regularMarketPrice"), "prev": u.get("regularMarketPreviousClose"),
            "name": u.get("shortName"), "state": u.get("marketState"), "time": u.get("regularMarketTime"),
            "earn": [u[k] for k in ("earningsTimestampStart", "earningsTimestampEnd", "earningsTimestamp") if u.get(k)],
            "earn_est": u.get("isEarningsDateEstimate")}


def fetch_ticker(t: str) -> dict | None:
    """Spot, 21-day realised vol, two years of daily bars and every option row inside the download window.

    Expiries are asked for nearest first and one that Yahoo refuses is skipped (listed in "missed"),
    so a throttled download still returns the short-dated chains the boards are built from.
    """
    try:
        tk = yf.Ticker(t)
        hist = _retry(lambda: _history(tk))
        if len(hist) < 25:
            return None
        hv = history.bipower(hist.c.to_numpy())
        now = now_et()
        rows, missed, quote, fails = [], [], {}, 0
        wanted = [e for e in _retry(lambda: tk.options)
                  if config.FETCH_DTE[0] <= (date.fromisoformat(e) - now.date()).days <= config.FETCH_DTE[1]]
        for i, e in enumerate(wanted):
            ed = date.fromisoformat(e)
            try:
                ch = _retry(lambda: tk.option_chain(e))
                T, part = _years_to_close(ed, now), []
                for cp, df in (("C", ch.calls), ("P", ch.puts)):
                    d = df[["strike", "bid", "ask", "lastPrice", "volume", "openInterest", "lastTradeDate"]].copy()
                    d.columns = ["strike", "bid", "ask", "last", "volume", "oi", "traded"]
                    d["cp"], d["expiry"], d["dte"], d["T"], d["ticker"] = cp, e, (ed - now.date()).days, T, t
                    part.append(d)
            except Exception:
                missed.append(e)
                fails += 1
                if fails >= 3:          # Yahoo is refusing: stop asking and keep what we have
                    missed += wanted[i + 1:]
                    break
                continue
            fails = 0
            rows += part
            quote = quote or _quote(ch.underlying)
        if not rows:
            return None
        df = pd.concat(rows, ignore_index=True)
        num = ["bid", "ask", "last", "volume", "oi"]
        df[num] = df[num].fillna(0).astype(float)
        df["mid"] = (df.bid + df.ask) / 2
        spot = float(hist.close.iloc[-1])           # last quoted close: today's delayed price while the market is open
        return {"ticker": t, "spot": spot, "hv": hv, "rows": df, "hist": hist, "quote": quote, "missed": missed}
    except Exception:
        return None


def fetch_universe(tickers=None, progress=None) -> dict[str, dict]:
    tickers = tickers or config.UNIVERSE
    out: dict[str, dict] = {}
    done = 0
    with ThreadPoolExecutor(max_workers=6) as ex:
        for r in ex.map(fetch_ticker, tickers):
            done += 1
            if r:
                out[r["ticker"]] = r
            if progress:
                progress(done, len(tickers))
    return out


def gauge(sym: str) -> dict | None:
    """Last and previous close of an index or a yield (one small request), or None."""
    try:
        c = yf.Ticker(sym).history(period="1mo", auto_adjust=False)["Close"].dropna()
        if len(c) < 2:
            return None
        return {"last": float(c.iloc[-1]), "prev": float(c.iloc[-2]), "med": float(c.iloc[-5:].median()),
                "day": c.index[-1].date().isoformat()}
    except Exception:
        return None


def calendar_earnings(t: str) -> list[str] | None:
    """Upcoming earnings dates from the company calendar (one request); None when the request failed."""
    try:
        return sorted(d.isoformat() for d in (yf.Ticker(t).calendar or {}).get("Earnings Date", []))
    except Exception:
        return None


def background(fn, *args) -> dict:
    """Run fn on a daemon thread and return a box that receives its result under "value".

    Best-effort fetches run this way: the refresh waits for them only as long as it chooses to,
    and a request that hangs can neither fail the refresh nor keep the process alive.
    """
    box: dict = {}

    def run():
        try:
            box["value"] = fn(*args)
        except Exception as e:
            box["error"] = f"{type(e).__name__}: {e}"
        box["done"].set()

    box["done"] = threading.Event()
    threading.Thread(target=run, daemon=True).start()
    return box


def settle_price(t: str, expiry: str) -> float | None:
    """Underlying close on the expiry date, for expired contracts."""
    try:
        ed = date.fromisoformat(expiry)
        h = yf.Ticker(t).history(start=ed, end=ed + timedelta(days=4), auto_adjust=False)
        h = h[h.index.date == ed]
        return float(h["Close"].iloc[0]) if len(h) else None
    except Exception:
        return None
