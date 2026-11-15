"""SQLite: every refresh, the ranked list at that moment, each week's locked list and its marks,
and one implied-vol point per ticker per session."""
from __future__ import annotations

import json
import math
import sqlite3
from contextlib import contextmanager

from . import config

# Tables are only ever added to (create if not exists, add column): data/tenor.db holds live history.
SCHEMA = """
create table if not exists runs(id integer primary key, ts text, n_cands integer);
create table if not exists ranks(run_id integer, rank integer, key text, payload text);
create table if not exists locks(week text primary key, ts text);
create table if not exists picks(
  week text, grp text, rank integer, key text, payload text,
  entry_ask real, mark_bid real, mark_ts text, settled integer default 0, exit_value real,
  primary key(week, grp, key));
create table if not exists ivhist(
  ticker text, day text, atm30 real, hv real, spot real, skew real, ts text,
  primary key(ticker, day));
create index if not exists ranks_run on ranks(run_id);
"""


@contextmanager
def db():
    config.DB.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(config.DB, timeout=30)
    c.row_factory = sqlite3.Row
    c.executescript(SCHEMA)
    if "board" not in [r[1] for r in c.execute("pragma table_info(ranks)")]:
        c.execute("alter table ranks add column board text default 'top'")
    try:
        yield c
        c.commit()
    finally:
        c.close()


def _clean(o):
    """o with every NaN or infinity replaced by None (JSON has neither)."""
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    return o


def _plain(v):
    """A numpy scalar as a Python number; None when it is not a finite number."""
    try:
        v = v.item() if hasattr(v, "item") else float(v)
    except Exception:
        return None
    return None if isinstance(v, float) and not math.isfinite(v) else v


def dumps(o) -> str:
    """Compact, strictly valid JSON: numpy numbers become plain ones, NaN and infinity become null."""
    try:
        return json.dumps(o, default=_plain, separators=(",", ":"), allow_nan=False)
    except ValueError:      # a NaN slipped through as a plain float
        return json.dumps(_clean(json.loads(json.dumps(o, default=_plain))), separators=(",", ":"), allow_nan=False)


def last_run(c):
    return c.execute("select * from runs order by id desc limit 1").fetchone()


def prev_run(c):
    return c.execute("select * from runs order by id desc limit 1 offset 1").fetchone()


def ranks_of(c, run_id, board="top"):
    return [dict(json.loads(r["payload"]), rank=r["rank"]) for r in
            c.execute("select * from ranks where run_id=? and coalesce(board,'top')=? order by rank", (run_id, board))]


def trails(c, board: str = "top", n: int = config.TRAIL_N) -> tuple[list[int], dict[str, dict[int, int]]]:
    """The last n refreshes (run ids, oldest first) and, per contract key, its rank on this board in each of them."""
    ids = [r["id"] for r in c.execute("select id from runs order by id desc limit ?", (n,))][::-1]
    seen: dict[str, dict[int, int]] = {}
    if ids:
        q = f"select run_id, rank, key from ranks where coalesce(board,'top')=? and run_id in ({','.join('?' * len(ids))})"
        for r in c.execute(q, (board, *ids)):
            seen.setdefault(r["key"], {})[r["run_id"]] = r["rank"]
    return ids, seen


def iv_put(c, ticker: str, day: str, atm30: float, hv, spot, skew, ts: str, overwrite: bool) -> None:
    """Store a ticker's implied-vol point for a session. With overwrite the newer point replaces the stored one
    (the last refresh of the day wins); without it a point already stored for that session is kept."""
    tail = ("do update set atm30=excluded.atm30, hv=excluded.hv, spot=excluded.spot, skew=excluded.skew, ts=excluded.ts"
            if overwrite else "do nothing")
    c.execute(f"insert into ivhist(ticker,day,atm30,hv,spot,skew,ts) values(?,?,?,?,?,?,?) on conflict(ticker,day) {tail}",
              (ticker, day, atm30, hv, spot, skew, ts))


def iv_points(c) -> dict[str, list[sqlite3.Row]]:
    """Every stored implied-vol point, per ticker, oldest first."""
    out: dict[str, list] = {}
    for r in c.execute("select * from ivhist order by ticker, day"):
        out.setdefault(r["ticker"], []).append(r)
    return out
