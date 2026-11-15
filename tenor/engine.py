"""One refresh: download chains, fit smiles, rank, record, lock Monday's list, mark old picks, write the data files.

The download, the ranking and the database writes are the refresh. Everything else (the rate, the
market gauges, earnings dates, stored IV history, the chain and history files) is best effort: a
failure there is noted in the result and the refresh carries on without that piece.
"""
from __future__ import annotations

import json
import random
import threading
import time as clock
from datetime import date, datetime, timedelta

import numpy as np
import pandas as pd

from . import chains, config, history, rank, store, surface

FIELDS = ["ticker", "expiry", "cp", "strike", "dte", "spot", "bid", "ask", "cost", "edge_pct", "iv_ask",
          "iv_fit", "hv", "delta", "breakeven_pct", "score"]
CHAIN_COLS = ["expiry", "dte", "cp", "strike", "bid", "ask", "last", "volume", "oi", "iv_mid", "iv_ask", "iv_fit",
              "delta", "model", "edge_pct", "T", "x"]
GAUGES = (("^VIX", "VIX"), ("^TNX", "10-year yield"), ("^IRX", "13-week T-bill"))     # Yahoo symbol, name shown


def monday_of(d: date) -> str:
    return (d - timedelta(days=d.weekday())).isoformat()


def market_open(now: datetime | None = None) -> bool:
    now = now or chains.now_et()
    if now.weekday() >= 5:
        return False
    try:
        import exchange_calendars as xc
        if not xc.get_calendar("XNYS").is_session(pd.Timestamp(now.date())):
            return False
    except Exception:
        pass
    mins = now.hour * 60 + now.minute
    return 9 * 60 + 30 <= mins < 16 * 60


def can_lock(now: datetime | None = None) -> bool:
    """Monday's list is frozen on the first refresh at or after 9:45 New York time, Monday only."""
    now = now or chains.now_et()
    return now.weekday() == 0 and market_open(now) and (now.hour, now.minute) >= (config.LOCK_HOUR, config.LOCK_MIN)


def _payload(r) -> dict:
    d = {k: (_f(r[k], 5) if isinstance(r[k], float) else r[k].item() if hasattr(r[k], "item") else r[k]) for k in FIELDS}
    d["reason"] = rank.reason(r)
    d["key"] = r["key"]
    return d


def _mark(c, ann: pd.DataFrame, now: datetime) -> None:
    """Update the latest bid on every open locked contract; settle expired ones at intrinsic value."""
    rows = c.execute("select * from picks where settled=0").fetchall()
    if not rows:
        return
    lut = {}
    if not ann.empty:
        for t, e, cp, k, bid in zip(ann.ticker, ann.expiry, ann.cp, ann.strike, ann.bid):
            lut[f"{t}|{e}|{cp}|{k:g}"] = float(bid)
    for r in rows:
        p = json.loads(r["payload"])
        expired = date.fromisoformat(p["expiry"]) < now.date() or (
            date.fromisoformat(p["expiry"]) == now.date() and now.hour >= 17)
        if expired:
            px = chains.settle_price(p["ticker"], p["expiry"])
            if px is not None:
                sign = 1.0 if p["cp"] == "C" else -1.0
                c.execute("update picks set settled=1, exit_value=?, mark_ts=? where week=? and grp=? and key=?",
                          (max(sign * (px - p["strike"]), 0.0), now.isoformat(), r["week"], r["grp"], r["key"]))
        elif r["key"] in lut:
            c.execute("update picks set mark_bid=?, mark_ts=? where week=? and grp=? and key=?",
                      (lut[r["key"]], now.isoformat(), r["week"], r["grp"], r["key"]))


def _f(v, d: int = 4):
    """Rounded for JSON: None when not a finite number, an int when the value is whole (shorter in the file)."""
    return history._r(v, d)


def _col(a, d: int) -> list:
    """A numeric column rounded for JSON, as _f does it for one value."""
    v = np.round(np.asarray(a, float), d)
    return [(int(x) if x == int(x) else x) if ok else None for x, ok in zip(v.tolist(), np.isfinite(v).tolist())]


def _wait(box: dict, seconds: float):
    """The result of a chains.background() call, or None if it failed or is not back within the wait."""
    box["done"].wait(seconds)
    return box.get("value")


def _rate(g: dict | None) -> tuple[float, str]:
    """The refresh's risk-free rate: the 13-week T-bill yield when Yahoo has a plausible one, else the default."""
    try:
        pct = g["med"] if abs(g["last"] - g["med"]) > 1.0 else g["last"]     # a print a full point off the week's median is a bad one
        lo, hi = config.RATE_RANGE
        if np.isfinite(pct) and lo - 0.01 <= pct / 100 <= hi + 0.03:
            return round(float(np.clip(pct / 100, lo, hi)), 5), "13-week T-bill"
    except Exception:
        pass
    return config.RATE, f"default {config.RATE:.0%}"


def _market(gauges: dict) -> list[dict]:
    """VIX and Treasury yields as quoted (index points; yields in percent), with the day's change as a fraction."""
    out = []
    for sym, name in GAUGES:
        g = gauges.get(sym)
        if g and g.get("prev"):
            out.append({"sym": sym, "name": name, "last": _f(g["last"], 3), "chg1d": _f(g["last"] / g["prev"] - 1),
                        "prev": _f(g["prev"], 3), "day": g["day"]})
    return out


def _earnings(uni: dict, now: datetime) -> dict[str, str]:
    """Next earnings date per stock (ETFs have none).

    The company calendar is asked at most once a day per ticker and kept in data/earnings.json;
    where it has no date ahead, the one Yahoo sends with the option chain is used.
    """
    today, ts = now.date().isoformat(), now.isoformat()
    try:
        cache = json.loads(config.EARNINGS.read_text())
        assert isinstance(cache, dict)
    except Exception:
        cache = {}

    def due(t: str) -> bool:
        try:
            hours = (now - datetime.fromisoformat(cache[t]["ts"])).total_seconds() / 3600
            return hours >= (config.EARNINGS_HOURS if cache[t]["dates"] is not None else 2)    # a failed request is retried sooner
        except Exception:
            return True

    ask = [t for t in uni if t not in config.ETFS and due(t)]
    if ask:
        gate = threading.Semaphore(4)

        def one(t: str):
            with gate:
                return chains.calendar_earnings(t)

        boxes = {t: chains.background(one, t) for t in ask}
        deadline = clock.monotonic() + 12
        for t, b in boxes.items():
            got = _wait(b, max(0.0, deadline - clock.monotonic()))
            old = cache.get(t) if isinstance(cache.get(t), dict) else {}
            cache[t] = {"ts": ts, "dates": got if got is not None else old.get("dates")}
        try:
            config.EARNINGS.parent.mkdir(parents=True, exist_ok=True)
            tmp = config.EARNINGS.with_suffix(".tmp")
            tmp.write_text(store.dumps(cache))
            tmp.replace(config.EARNINGS)
        except Exception:
            pass
    out = {}
    for t, d in uni.items():
        if t in config.ETFS:
            continue
        try:
            ahead = [x for x in (cache.get(t) or {}).get("dates") or [] if x >= today]
            if not ahead:
                stamps = (d.get("quote") or {}).get("earn") or []
                ahead = [x for x in (datetime.fromtimestamp(s, chains.ET).date().isoformat() for s in stamps) if x >= today]
            if ahead:
                out[t] = min(ahead)
        except Exception:
            continue
    return out


def _session_volume(a: pd.DataFrame) -> pd.Series:
    """Contracts traded in the latest session. Yahoo keeps showing a contract's volume from the last day
    it traded, so volume only counts where that day is the ticker's most recent one."""
    try:
        day = a.traded.dt.tz_convert(chains.ET).dt.date
        return a.volume.where(day == day.max(), 0.0)
    except Exception:
        return a.volume


def _price_stats(d: dict) -> dict:
    """Changes, the 52-week range and realised-vol figures of one underlying from its daily bars."""
    h, S = d["hist"], d["spot"]
    q, c = h.close.to_numpy(), h.c.to_numpy()          # as quoted; adjusted for dividends (the basis for realised vol)
    ago = lambda n: float(q[-1 - n]) if len(q) > n else None
    chg = lambda n: _f(S / ago(n) - 1) if ago(n) else None
    return {"prev_close": _f(ago(1), 2), "chg1d": chg(1), "chg5d": chg(5), "chg1m": chg(21),
            "hi52": _f(h.high.iloc[-252:].max(), 2), "lo52": _f(h.low.iloc[-252:].min(), 2),
            "hv10": _f(history.last(history.close_to_close(c, 10))), "hv63": _f(history.last(history.close_to_close(c, 63))),
            "hv_pct": _f(history.pct_rank(history.bipower_series(c)[-252:]))}


def _vol_row(t: str, g: pd.DataFrame, d: dict, mine: pd.DataFrame, earn: str | None, today: date) -> dict:
    S, hv = d["spot"], d["hv"]
    row = {"ticker": t, "spot": _f(S, 2), "prev_close": None, "chg1d": None, "chg5d": None, "chg1m": None, "hi52": None,
           "lo52": None, "hv": _f(hv), "hv10": None, "hv63": None, "hv_pct": None, "atm30": None, "back_dte": None,
           "front": None, "front_dte": None, "iv_rv": None, "iv_rank": None, "iv_pct": None, "iv_days": None,
           "skew": None, "rr25": None, "bf25": None, "term": []}
    try:
        row.update(_price_stats(d))
    except Exception:
        pass
    exp = g.groupby("expiry").agg(dte=("dte", "first"), T=("T", "first"), F=("F", "first"), par=("parity", "first"),
                                  atm=("atm_iv", "first")).sort_values("dte")
    exp = exp[np.isfinite(exp.atm)]
    if len(exp):
        front = exp[exp.dte >= 5].head(1)
        back = exp.iloc[(exp.dte - 30).abs().argsort()[:1]]
        atm30 = float(back.atm.iloc[0])
        w = surface.wings(g[g.expiry == back.index[0]])
        row.update({"atm30": _f(atm30), "back_dte": int(back.dte.iloc[0]),
                    "front": _f(front.atm.iloc[0]) if len(front) else None,
                    "front_dte": int(front.dte.iloc[0]) if len(front) else None,
                    "iv_rv": _f(atm30 / hv) if hv and np.isfinite(hv) else None,
                    "skew": _f(w["skew"]), "rr25": _f(w["rr25"]), "bf25": _f(w["bf25"]),
                    "term": [{"e": e, "d": int(x.dte), "T": _f(x["T"], 5), "iv": _f(x.atm), "F": _f(x.F, 3), "par": bool(x.par),
                              "em": _f(x.atm * np.sqrt(x["T"]))} for e, x in exp.iterrows()]})
    calls, puts = g[g.cp == "C"], g[g.cp == "P"]
    cvol, pvol = float(calls.volume.sum()), float(puts.volume.sum())
    row.update({"cheap": int((mine.edge_pct > 0).sum()) if len(mine) else 0, "checked": int(len(mine)),
                "best": _f(mine.edge_pct.max()) if len(mine) else None,
                "n_quotes": int(len(g)), "oi": int(g.oi.sum()), "volume": int(cvol + pvol),
                "pc_oi": _f(puts.oi.sum() / max(calls.oi.sum(), 1), 3),
                "cvol": int(cvol), "pvol": int(pvol), "pc_vol": _f(pvol / cvol, 3) if cvol else None,
                "prem_c": _f(calls.prem.sum(), 0), "prem_p": _f(puts.prem.sum(), 0),
                "earn": earn, "earn_d": (date.fromisoformat(earn) - today).days if earn else None,
                "parity": bool(g.parity.any())})
    return row


def _vol_board(ann: pd.DataFrame, uni: dict, cands: pd.DataFrame, earn: dict, today: date, notes: list) -> list[dict]:
    """Per ticker: price changes, implied vs realised, term structure, skew, flow totals, and how many contracts look cheap."""
    out = []
    for t, g in ann.groupby("ticker"):
        mine = cands[cands.ticker == t] if not cands.empty else cands
        try:
            out.append(_vol_row(t, g, uni[t], mine, earn.get(t), today))
        except Exception as e:      # one odd ticker must not empty the board
            notes.append(f"vol row {t}: {type(e).__name__}: {e}")
            out.append({"ticker": t, "spot": _f(uni[t]["spot"], 2), "hv": _f(uni[t]["hv"]), "term": []})
    return sorted(out, key=lambda r: r["ticker"])


def _iv_history(vol: list[dict], uni: dict, now: datetime) -> dict[str, list]:
    """Store each ticker's implied-vol point for its latest session, fill iv_rank, iv_pct and iv_days on the
    vol rows, and return the stored points per ticker for the history files."""
    ts, today = now.isoformat(), now.date().isoformat()
    day = {v["ticker"]: uni[v["ticker"]]["hist"].index[-1] for v in vol}
    with store.db() as c:
        for v in vol:
            if v.get("atm30") is not None:
                # Quotes read after the session's date are the closing quotes with less time left, which
                # reads as a higher vol: such a point fills a missing session but never replaces a stored one.
                store.iv_put(c, v["ticker"], day[v["ticker"]], v["atm30"], v.get("hv"), v.get("spot"), v.get("skew"), ts,
                             overwrite=day[v["ticker"]] == today)
        pts = store.iv_points(c)
    out = {}
    for v in vol:
        p = pts.get(v["ticker"], [])
        v["iv_days"] = len(p)
        out[v["ticker"]] = [[r["day"], _f(r["atm30"]), _f(r["hv"]), _f(r["spot"], 2)] for r in p]
        if v.get("atm30") is not None and len(p) >= config.IV_MIN_DAYS:
            vals = [r["atm30"] for r in p if r["day"] < day[v["ticker"]]][-251:] + [v["atm30"]]
            v["iv_rank"], v["iv_pct"] = _f(history.range_rank(vals)), _f(history.pct_rank(vals))
    return out


def _screener(boards: dict[str, pd.DataFrame]) -> list[dict]:
    rows = []
    for b, c in boards.items():
        for r in c.itertuples():
            rows.append({"key": r.key, "board": b, "ticker": r.ticker, "expiry": r.expiry, "dte": int(r.dte), "T": _f(r.T, 5),
                         "cp": r.cp, "strike": _f(r.strike, 3), "spot": _f(r.spot, 2), "bid": _f(r.bid, 2), "ask": _f(r.ask, 2),
                         "model": _f(r.model, 3), "edge_pct": _f(r.edge_pct), "iv_ask": _f(r.iv_ask), "iv_fit": _f(r.iv_fit),
                         "hv": _f(r.hv), "delta": _f(r.delta, 3), "oi": int(r.oi), "volume": int(r.volume),
                         "breakeven_pct": _f(r.breakeven_pct), "score": _f(r.score, 1), "check": bool(r.check)})
    return rows


def _longshots(ann: pd.DataFrame, spots) -> list[dict]:
    """Cheap out-of-the-money tickets (up to $5 a share) with what's needed to price their odds."""
    a = ann
    spread = (a.ask - a.bid) / a.mid.replace(0, np.nan)
    sig = np.where(np.isfinite(a.iv_fit), a.iv_fit, a.iv_mid)
    lo, hi = config.SHOT_DTE
    ok = (a.fit & a.otm & (a.bid > 0) & (a.ask >= 0.02) & (a.ask <= 5) & (a.oi >= 25) & (a.dte >= lo) & (a.dte <= hi)
          & (a.x.abs() < 0.6) & (spread <= 0.6) & np.isfinite(sig) & (sig > 0.01))
    # where the smile gives no value the odds use the quote's own vol, and at that vol the fair value is the mid
    s = a[ok].assign(sig=sig[ok], fair=np.where(np.isfinite(a.model), a.model, a.mid)[ok])
    return [{"t": r.ticker, "e": r.expiry, "d": int(r.dte), "T": _f(r.T, 5), "cp": r.cp, "k": _f(r.strike, 3),
             "b": _f(r.bid, 2), "a": _f(r.ask, 2), "v": _f(r.sig), "f": _f(r.fair, 3), "S": _f(spots[r.ticker], 2),
             "F": _f(r.F, 2), "oi": int(r.oi)} for r in s.itertuples()]


def _flow(ann: pd.DataFrame, spots) -> list[dict]:
    """The most active contracts of the latest session by premium traded (volume x last price x 100)."""
    a = ann[ann.volume >= config.FLOW_MIN_VOL].nlargest(config.FLOW_N, "prem")
    return [{"t": r.ticker, "e": r.expiry, "d": int(r.dte), "cp": r.cp, "k": _f(r.strike, 3), "b": _f(r.bid, 2),
             "a": _f(r.ask, 2), "last": _f(r.last, 2), "vol": int(r.volume), "oi": int(r.oi),
             "voi": _f(r.volume / r.oi, 2) if r.oi > 0 else None, "prem": _f(r.prem, 0),
             "iv": _f(r.iv_mid if np.isfinite(r.iv_mid) else r.iv_fit), "delta": _f(r.delta, 3), "S": _f(spots[r.ticker], 2),
             "x": _f(r.x), "edge": _f(r.edge_pct)} for r in a.itertuples()]


def _chain(t: str, g: pd.DataFrame, d: dict, ts: str, rate: float) -> dict:
    """data/chains/<T>.json: every downloaded row with its vols, fair value and edge, and one line per expiry."""
    g = g.sort_values(["dte", "strike", "cp"], kind="stable")
    exps = [{"e": e, "d": int(x.dte.iloc[0]), "T": _f(x["T"].iloc[0], 5), "F": _f(x.F.iloc[0], 3), "par": bool(x.parity.iloc[0]),
             "iv": _f(x.atm_iv.iloc[0]), "n": int(len(x)), "fit": bool(x.fit.iloc[0])} for e, x in g.groupby("expiry", sort=False)]
    digits = {"strike": 3, "bid": 3, "ask": 3, "last": 3, "volume": 0, "oi": 0, "iv_mid": 4, "iv_ask": 4, "iv_fit": 4,
              "delta": 4, "model": 4, "edge_pct": 4, "T": 5, "x": 5}
    cols = [_col(g[k], digits[k]) if k in digits else g[k].tolist() for k in CHAIN_COLS]
    return {"ticker": t, "ts": ts, "spot": _f(d["spot"], 3), "hv": _f(d["hv"]), "rate": rate, "expiries": exps,
            "cols": CHAIN_COLS, "rows": [list(r) for r in zip(*cols)]}


def _write(path, text: str) -> None:
    """Replace a data file in one step, so a reader never sees half of it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text)
    tmp.replace(path)


def refresh(progress=None) -> dict:
    t0, now, notes = clock.monotonic(), chains.now_et(), []
    ts = now.isoformat()
    gauge_boxes = {sym: chains.background(chains.gauge, sym) for sym, _ in GAUGES}
    uni = chains.fetch_universe(progress=progress)
    t_fetch = clock.monotonic() - t0
    gauges = {sym: _wait(b, 6) for sym, b in gauge_boxes.items()}
    rate, rate_src = _rate(gauges.get("^IRX"))
    earn_box = chains.background(_earnings, uni, now)       # asked while the smiles are fitted

    ann_parts, spots, hvs = [], {}, {}
    for t, d in uni.items():
        try:
            a = surface.annotate(d["rows"], d["spot"], rate)
        except Exception as e:
            notes.append(f"smiles {t}: {type(e).__name__}: {e}")
            continue
        if not a.empty:
            # the fit above trusts a quote by Yahoo's volume as sent; from here on volume means the latest session's
            a["volume"] = _session_volume(a)
            a["prem"] = a.volume * np.where(a["last"] > 0, a["last"], a.mid) * 100
            ann_parts.append(a)
            spots[t], hvs[t] = d["spot"], d["hv"]
    ann = pd.concat(ann_parts, ignore_index=True) if ann_parts else pd.DataFrame()
    boards = {b: (rank.candidates(ann, spots, hvs, b) if not ann.empty else pd.DataFrame()) for b in config.BOARDS}
    tops = {b: (rank.top(c) if not c.empty else pd.DataFrame()) for b, c in boards.items()}
    n_cands = int(sum(len(c) for c in boards.values()))

    # Everything the app reads is built before the run is recorded and written with it: the app reloads
    # the files as soon as it sees the new run, so they must already be the new ones.
    files: list[tuple] = []
    if not ann.empty:
        try:
            full = [x for x in boards.values() if not x.empty]
            allc = pd.concat(full, ignore_index=True) if full else pd.DataFrame()
            vol = _vol_board(ann, uni, allc, _wait(earn_box, 15) or {}, now.date(), notes)
            ivh = {}
            try:
                ivh = _iv_history(vol, uni, now)
            except Exception as e:
                notes.append(f"iv history: {type(e).__name__}: {e}")
            for t, g in ann.groupby("ticker"):
                for folder, build in (("chains", lambda: _chain(t, g, uni[t], ts, rate)),
                                      ("history", lambda: history.payload(t, uni[t]["hist"], ivh.get(t, [])))):
                    try:
                        files.append((config.DATA / folder / f"{t}.json", store.dumps(build())))
                    except Exception as e:
                        notes.append(f"{folder} file {t}: {type(e).__name__}: {e}")
            flow = []
            try:
                flow = _flow(ann, spots)
            except Exception as e:
                notes.append(f"flow: {type(e).__name__}: {e}")
            missed = {t: d["missed"] for t, d in uni.items() if d.get("missed")}
            latest = {"ts": ts, "rate": rate, "rate_src": rate_src,
                      "counts": {"tickers": int(ann.ticker.nunique()), "quotes": int(len(ann)),
                                 "expiries": int(len(ann.drop_duplicates(["ticker", "expiry"])))},
                      "market": _market(gauges), "vol": vol, "screener": _screener(boards),
                      "longshots": _longshots(ann, spots), "flow": flow, "missed": missed, "notes": notes}
            files.append((config.LATEST, store.dumps(latest)))
        except Exception as e:
            notes.append(f"data files: {type(e).__name__}: {e}")

    locked_now = False
    with store.db() as c:
        cur = c.execute("insert into runs(ts, n_cands) values(?,?)", (ts, n_cands))
        run_id = cur.lastrowid
        for b, topn in tops.items():
            for _, r in topn.iterrows():
                c.execute("insert into ranks(run_id,rank,key,payload,board) values(?,?,?,?,?)",
                          (run_id, int(r["rank"]), r["key"], store.dumps(_payload(r)), b))
        week = monday_of(now.date())
        if any(not t.empty for t in tops.values()) and can_lock(now) and not c.execute("select 1 from locks where week=?", (week,)).fetchone():
            c.execute("insert into locks values(?,?)", (week, ts))
            for b, topn in tops.items():
                cfg, cands = config.BOARDS[b], boards[b]
                for _, r in topn.iterrows():
                    c.execute("insert into picks(week,grp,rank,key,payload,entry_ask) values(?,?,?,?,?,?)",
                              (week, cfg["pick"], int(r["rank"]), r["key"], store.dumps(_payload(r)), float(r["ask"])))
                if cands.empty:
                    continue
                rng = random.Random(week + b)
                pool = cands[~cands.key.isin(topn.key)]
                for i, (_, r) in enumerate(pool.iloc[rng.sample(range(len(pool)), min(config.BASELINE_N, len(pool)))].iterrows(), 1):
                    c.execute("insert into picks(week,grp,rank,key,payload,entry_ask) values(?,?,?,?,?,?)",
                              (week, cfg["base"], i, r["key"], store.dumps(_payload(r)), float(r["ask"])))
            locked_now = True
        _mark(c, ann, now)
        try:
            from . import book          # paper positions: settle the expired ones
            book.mark(c, ann, now)
        except ImportError:
            pass
        for path, text in files:        # last, just before the run becomes visible
            try:
                _write(path, text)
            except Exception as e:
                notes.append(f"write {path.name}: {type(e).__name__}: {e}")
    return {"ts": ts, "tickers": len(uni), "candidates": n_cands, "locked": locked_now, "rate": rate, "rate_src": rate_src,
            "seconds": round(clock.monotonic() - t0, 1), "fetch_seconds": round(t_fetch, 1),
            "failed": [t for t in config.UNIVERSE if t not in uni],
            "missed": {t: d["missed"] for t, d in uni.items() if d.get("missed")}, "notes": notes}
