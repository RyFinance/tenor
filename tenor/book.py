"""Paper positions: opened at the delayed ask or bid, marked against the latest chain files, settled at expiry.

A long (qty > 0) is opened at the ask and marked at the bid; a short (qty < 0) is opened at the bid
and marked at the ask. Dollar figures are signed like the quantity (cost = entry * 100 * qty, so a
short shows a negative cost: the credit), which makes P&L value - cost - fees on either side.
Quotes, implied vols and forwards are the ones the last refresh wrote to data/chains/<TICKER>.json.
"""
from __future__ import annotations

import json
import math
import sqlite3
import traceback
from datetime import date, datetime, time

from . import bs, chains, config, store

FEE = 0.65      # dollars per contract per side: at entry, and at exit when closed by hand (not at settlement)
MULT = 100      # shares per contract

SCHEMA = """create table if not exists book(
  id integer primary key autoincrement, key text, ticker text, expiry text, cp text, strike real,
  qty integer, entry real, ts text, note text default '',
  exit real, closed_ts text, settled integer default 0)"""

GREEKS = ("delta", "gamma", "theta", "vega")
_cache: dict[str, tuple] = {}       # path -> ((mtime, size), parsed)


def _num(v) -> float | None:
    """A finite float, or None."""
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _r(v, d: int) -> float | None:
    v = _num(v)
    return None if v is None else round(v, d)


def _int(v) -> int | None:
    """A whole number sent as 3, 3.0 or "3"; None for anything else (booleans included)."""
    if isinstance(v, bool):
        return None
    f = _num(v)
    return int(f) if f is not None and f == int(f) else None


def _cached(path, parse):
    """parse(json) of a data file, read again only when the file changes; None if missing or unreadable."""
    try:
        st = path.stat()
    except OSError:
        return None
    sig = (st.st_mtime_ns, st.st_size)
    hit = _cache.get(str(path))
    if hit and hit[0] == sig:
        return hit[1]
    try:
        out = parse(json.loads(path.read_text()))
    except Exception:
        out = None
    _cache[str(path)] = (sig, out)
    return out


def _parse_chain(d: dict) -> dict:
    """Index a chain file by "expiry|cp|strike". Older files hold only cols and rows."""
    cols, quotes = d.get("cols") or [], {}
    for row in d.get("rows") or []:
        q = dict(zip(cols, row))
        try:
            quotes[f"{q['expiry']}|{q['cp']}|{float(q['strike']):g}"] = q
        except (KeyError, TypeError, ValueError):
            continue
    exps = {e.get("e"): e for e in d.get("expiries") or [] if isinstance(e, dict)}
    return {"spot": _num(d.get("spot")), "rate": _num(d.get("rate")), "exps": exps, "quotes": quotes}


def _parse_spots(d: dict) -> dict:
    return {r.get("ticker"): _num(r.get("spot")) for r in d.get("vol") or [] if isinstance(r, dict)}


def _years(expiry: str, now: datetime) -> float:
    close = datetime.combine(date.fromisoformat(expiry), time(16, 0), chains.ET)
    return max((close - now).total_seconds(), 3600.0) / (365.0 * 86400.0)


def _expired(expiry: str, now: datetime) -> bool:
    """Past its expiry date, or on it after 5pm New York (the close is published by then)."""
    try:
        d = date.fromisoformat(expiry)
    except (TypeError, ValueError):
        return False
    return d < now.date() or (d == now.date() and now.hour >= 17)


def _quote(ticker: str, expiry: str, cp: str, strike: float, now: datetime) -> dict | None:
    """The contract's stored quote with its vol and per-share greeks; None if the chain file does not list it.

    bid and ask are None when there is no market (Yahoo sends 0 / 0 for a dead quote); a bid of 0
    under a real ask is kept as 0.
    """
    ch = _cached(config.DATA / "chains" / f"{ticker}.json", _parse_chain)
    q = ch["quotes"].get(f"{expiry}|{cp}|{strike:g}") if ch else None
    if not q:
        return None
    bid, ask = _num(q.get("bid")), _num(q.get("ask"))
    live = ask is not None and ask > 0
    out = {"bid": max(bid or 0.0, 0.0) if live else None, "ask": ask if live else None, **dict.fromkeys(GREEKS)}
    out["mid"] = (out["bid"] + ask) / 2 if live else None
    spot = ch["spot"] or (_cached(config.LATEST, _parse_spots) or {}).get(ticker)
    r = ch["rate"] if ch["rate"] is not None else config.RATE
    T = _num(q.get("T")) or _years(expiry, now)
    # the forward the smile was fitted on: as stored, else rebuilt from the row's x = ln(K/F), else spot carried at r
    F, x = _num((ch["exps"].get(expiry) or {}).get("F")), _num(q.get("x"))
    if not F or F <= 0:
        F = strike * math.exp(-x) if x is not None else (spot * math.exp(r * T) if spot else None)
    iv = next((v for v in (_num(q.get("iv_mid")), _num(q.get("iv_fit"))) if v and v > 0), None)
    out.update(spot=spot, iv=iv)
    if iv and F and strike > 0:
        g = bs.greeks(F * math.exp(-r * T), strike, T, r, iv, 1.0 if cp == "C" else -1.0)
        out.update({k: _num(g[k]) for k in GREEKS})
    return out


def _pos(r, now: datetime) -> dict:
    qty, entry, closed = int(r["qty"]), float(r["entry"]), r["exit"] is not None
    q = _quote(r["ticker"], r["expiry"], r["cp"], r["strike"], now) or {}
    mark = r["exit"] if closed else q.get("bid" if qty > 0 else "ask")
    cost = entry * MULT * qty
    fees = FEE * abs(qty) * (2 if closed and not r["settled"] else 1)
    value = None if mark is None else mark * MULT * qty
    pnl = None if value is None else value - cost - fees
    try:
        dte = max((date.fromisoformat(r["expiry"]) - now.date()).days, 0)
    except (TypeError, ValueError):
        dte = None
    out = {"id": r["id"], "key": r["key"], "ticker": r["ticker"], "expiry": r["expiry"], "cp": r["cp"],
           "strike": _r(r["strike"], 4), "qty": qty, "entry": _r(entry, 4), "ts": r["ts"], "note": r["note"] or "",
           "dte": dte, "spot": _r(q.get("spot"), 4), "bid": _r(q.get("bid"), 4), "ask": _r(q.get("ask"), 4),
           "mid": _r(q.get("mid"), 4), "iv": _r(q.get("iv"), 5), "mark": _r(mark, 4),
           "cost": _r(cost, 2), "value": _r(value, 2), "fees": _r(fees, 2), "pnl": _r(pnl, 2),
           "pnl_pct": _r(pnl / abs(cost), 5) if pnl is not None and cost else None}
    for k in GREEKS:        # a closed position carries no exposure
        out[k] = None if closed or q.get(k) is None else _r(q[k] * MULT * qty, 4)
    out.update(settled=bool(r["settled"]), exit=_r(r["exit"], 4), closed_ts=r["closed_ts"])
    return out


def _sum(ps: list[dict], k: str, d: int) -> float:
    return round(sum(p[k] for p in ps if p[k] is not None), d)


def _book(c) -> dict:
    c.execute(SCHEMA)
    now = chains.now_et()
    ps = [_pos(r, now) for r in c.execute("select * from book order by id")]
    op = [p for p in ps if p["exit"] is None]
    cl = sorted((p for p in ps if p["exit"] is not None), key=lambda p: (p["closed_ts"] or "", p["id"]), reverse=True)
    marked = [p for p in op if p["pnl"] is not None]
    base = sum(abs(p["cost"]) for p in marked)      # P&L is only known where there is a mark
    tot = {"n": len(op), "cost": _sum(op, "cost", 2), "value": _sum(op, "value", 2), "pnl": _sum(op, "pnl", 2)}
    tot["pnl_pct"] = round(tot["pnl"] / base, 5) if base else None
    tot.update({k: _sum(op, k, 4) for k in GREEKS}, fees=_sum(op, "fees", 2))
    return {"open": op, "closed": cl, "totals": tot, "fee": FEE}


def _open(c, b: dict, now: datetime) -> str | None:
    key = str(b.get("key") or "")
    parts = key.split("|")
    t, e, cp, k = [s.strip().upper() for s in parts] if len(parts) == 4 else ("", "", "", "")
    strike = _num(k)
    if not (t.replace("-", "").replace("^", "").isalnum() and cp in ("C", "P") and strike and strike > 0):
        return f"Unknown contract: {key or '(none)'}."
    q = _quote(t, e, cp, strike, now)
    if q is None:
        return f"Unknown contract: {key} is not in the latest {t} chain."
    if _expired(e, now):
        return f"{key} has expired."
    qty = _int(b.get("qty"))
    if not qty:
        return "Quantity must be a whole number of contracts and not zero (negative to sell short)."
    if b.get("price") in (None, ""):
        px = q["ask"] if qty > 0 else q["bid"]
        if not px:
            return f"No {'ask to buy at' if qty > 0 else 'bid to sell at'} for {key}; give a price."
    else:
        px = _num(b["price"])
        if px is None or px <= 0:
            return "Price must be a number above zero."
    c.execute("insert into book(key,ticker,expiry,cp,strike,qty,entry,ts,note) values(?,?,?,?,?,?,?,?,?)",
              (f"{t}|{e}|{cp}|{strike:g}", t, e, cp, strike, qty, px, now.isoformat(), str(b.get("note") or "")[:500]))
    return None


def _close(c, b: dict, now: datetime) -> str | None:
    r = c.execute("select * from book where id=? and exit is null", (_int(b.get("id")),)).fetchone()
    if not r:
        return f"No open position with id {b.get('id')}."
    if b.get("price") in (None, ""):
        q = _quote(r["ticker"], r["expiry"], r["cp"], r["strike"], now) or {}
        px = q.get("bid" if r["qty"] > 0 else "ask")
        if not px:
            return f"No {'bid to sell at' if r['qty'] > 0 else 'ask to buy back at'} for {r['key']}; give a price."
    else:
        px = _num(b["price"])
        if px is None or px < 0:
            return "Price must be a number, zero or above."
    c.execute("update book set exit=?, closed_ts=?, settled=0 where id=?", (px, now.isoformat(), r["id"]))
    return None


def _act(c, b: dict) -> str | None:
    """Do one action; the reason as a sentence if it could not be done (nothing is written then)."""
    action, now = b.get("action"), chains.now_et()
    if action == "open":
        return _open(c, b, now)
    if action == "close":
        return _close(c, b, now)
    if action == "delete":
        n = c.execute("delete from book where id=?", (_int(b.get("id")),)).rowcount
    elif action == "note":
        n = c.execute("update book set note=? where id=?", (str(b.get("note") or "")[:500], _int(b.get("id")))).rowcount
    else:
        return f"Unknown action: {action}."
    return None if n else f"No position with id {b.get('id')}."


def get(query: dict | None = None) -> dict:
    """GET /api/book: open and closed positions and the totals of the open ones."""
    with store.db() as c:
        return _book(c)


def post(body: dict | None = None) -> dict:
    """POST /api/book: open, close, delete or note. Answers like get(), plus `error` when the action was refused."""
    body = body if isinstance(body, dict) else {}
    try:
        with store.db() as c:
            c.execute("pragma busy_timeout=4000")       # a refresh holds the write lock while it saves: do not hang on it
            c.execute(SCHEMA)
            err = _act(c, body)
            out = _book(c)
    except sqlite3.OperationalError as e:
        if "locked" not in str(e) and "busy" not in str(e):
            raise
        out, err = get(), "The book is busy while a refresh is being saved. Try again in a moment."
    if err:
        out["error"] = err
    return out


def mark(c, ann, now: datetime) -> None:
    """Settle expired open positions at intrinsic value, on the refresh's own connection.

    A position whose closing price is not published yet stays open for the next refresh. Never
    raises: a failure here must not cost the refresh its other writes. `ann` is not needed (live
    marks are read from the chain files when the book is asked for).
    """
    try:
        c.execute(SCHEMA)
        closes: dict[tuple, float | None] = {}
        for r in c.execute("select * from book where exit is null").fetchall():
            if not _expired(r["expiry"], now):
                continue
            k = (r["ticker"], r["expiry"])
            if k not in closes:
                closes[k] = _num(chains.settle_price(*k))
            if closes[k] is None:
                continue
            sign = 1.0 if r["cp"] == "C" else -1.0
            c.execute("update book set exit=?, settled=1, closed_ts=? where id=?",
                      (max(sign * (closes[k] - r["strike"]), 0.0), now.isoformat(), r["id"]))
    except Exception:
        traceback.print_exc()
