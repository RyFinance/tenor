"""Local web app: `python -m tenor serve` -> http://127.0.0.1:8770

Keeps the ranking fresh while it runs: hourly while the market is open, every few hours
outside it, plus one refresh right after Monday 9:45 New York time to lock the week's list.
"""
from __future__ import annotations

import json
import threading
import time
import traceback
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import chains, config, engine, store

WEB = config.ROOT / "web"
PORT = 8770


class Refresher:
    def __init__(self):
        self.busy = False
        self.progress = ""
        self.error = ""
        self.lock = threading.Lock()

    def start(self) -> bool:
        with self.lock:
            if self.busy:
                return False
            self.busy, self.error, self.progress = True, "", "starting"
        threading.Thread(target=self._run, daemon=True).start()
        return True

    def _run(self):
        try:
            engine.refresh(progress=lambda d, n: setattr(self, "progress", f"{d}/{n}"))
        except Exception as e:
            traceback.print_exc()
            self.error = f"{type(e).__name__}: {e}"
        finally:
            self.busy, self.progress = False, ""

    def due(self) -> bool:
        now = chains.now_et()
        with store.db() as c:
            lr = store.last_run(c)
            lock = c.execute("select 1 from locks where week=?", (engine.monday_of(now.date()),)).fetchone()
        if not lr:
            return True
        age = (now - datetime.fromisoformat(lr["ts"])).total_seconds() / 60
        if engine.can_lock(now) and not lock and age >= 5:
            return True
        return age >= (config.LIVE_EVERY_MIN if engine.market_open(now) else config.IDLE_EVERY_MIN)

    def loop(self):
        while True:
            try:
                if not self.busy and self.due():
                    self.start()
            except Exception:
                traceback.print_exc()
            time.sleep(30)


R = Refresher()


def _ret(row) -> float | None:
    exit_v = row["exit_value"] if row["settled"] else row["mark_bid"]
    if exit_v is None or not row["entry_ask"]:
        return None
    return exit_v / row["entry_ask"] - 1


def _next_lock(now: datetime) -> str:
    d = now.date()
    days = (7 - d.weekday()) % 7
    if days == 0 and (now.hour, now.minute) >= (config.LOCK_HOUR, config.LOCK_MIN):
        days = 7
    t = d + timedelta(days=days)
    return f"{t.strftime('%a %b %-d')}, {config.LOCK_HOUR}:{config.LOCK_MIN:02d} ET"


def state() -> dict:
    now = chains.now_et()
    week = engine.monday_of(now.date())
    live, locked = {}, {}
    with store.db() as c:
        lr = store.last_run(c)
        pr = store.prev_run(c) if lr else None
        lock = c.execute("select * from locks where week=?", (week,)).fetchone()
        for b, cfg in config.BOARDS.items():
            L = store.ranks_of(c, lr["id"], b) if lr else []
            prev = {x["key"]: x["rank"] for x in store.ranks_of(c, pr["id"], b)} if pr else {}
            for x in L:
                x["move"] = (prev[x["key"]] - x["rank"]) if x["key"] in prev else None
                x["new"] = bool(prev) and x["key"] not in prev
            live[b] = L
            live_rank = {x["key"]: x["rank"] for x in L}
            locked[b] = []
            for r in c.execute("select * from picks where week=? and grp=? order by rank", (week, cfg["pick"])):
                p = json.loads(r["payload"])
                p.update(rank=r["rank"], entry_ask=r["entry_ask"], mark_bid=r["mark_bid"], ret=_ret(r),
                         settled=bool(r["settled"]), rank_now=live_rank.get(r["key"]))
                locked[b].append(p)
    return {
        "now": now.isoformat(), "market_open": engine.market_open(now),
        "refreshing": R.busy, "progress": R.progress, "error": R.error,
        "last_run": lr["ts"] if lr else None, "candidates": lr["n_cands"] if lr else 0,
        "week": {"start": week, "locked": bool(lock), "lock_ts": lock["ts"] if lock else None,
                 "next_lock": _next_lock(now), "lock_today": engine.can_lock(now)},
        "live": live, "locked": locked,
    }


def scoreboard() -> dict:
    out = []
    with store.db() as c:
        weeks = [r["week"] for r in c.execute("select week from locks order by week desc")]
        for w in weeks:
            row = {"week": w}
            for grp in ("pick", "base", "wpick", "wbase"):
                rets = [x for x in (_ret(r) for r in c.execute("select * from picks where week=? and grp=?", (w, grp))) if x is not None]
                srt = sorted(rets)
                row[grp] = {"n": len(rets), "avg": sum(rets) / len(rets) if rets else None,
                            "median": srt[len(srt) // 2] if srt else None,
                            "win": sum(1 for x in rets if x > 0) / len(rets) if rets else None,
                            "best": srt[-1] if srt else None, "worst": srt[0] if srt else None}
            out.append(row)
    return {"weeks": out, "next_lock": _next_lock(chains.now_et())}


def _dump(obj) -> bytes:
    return json.dumps(obj, default=lambda v: None).encode()


def _file(path) -> bytes:
    return path.read_bytes() if path.exists() else b"{}"


def _sym(p: str) -> str:
    t = p.rsplit("/", 1)[1].upper()
    return t if t.replace("-", "").replace("^", "").isalnum() else "_"


def api_get(path: str, query: dict | None = None) -> tuple[int, bytes] | None:
    """Every GET route in one place. Returns (status, json bytes), or None when the path is not an API route.
    The server and the `python -m tenor api` command (used by tools/snap) both call this."""
    query = query or {}
    if path == "/api/state":
        return 200, _dump(state())
    if path == "/api/scoreboard":
        return 200, _dump(scoreboard())
    if path == "/api/latest":
        return 200, _file(config.LATEST)
    if path.startswith("/api/chain/"):
        return 200, _file(config.DATA / "chains" / f"{_sym(path)}.json")
    if path.startswith("/api/history/"):
        return 200, _file(config.DATA / "history" / f"{_sym(path)}.json")
    if path == "/api/book":
        from . import book
        return 200, _dump(book.get(query))
    return None


def api_post(path: str, body: dict | None = None, cli: bool = False) -> tuple[int, bytes]:
    """Every POST route in one place."""
    body = body or {}
    if path == "/api/refresh":
        return 200, _dump({"started": False if cli else R.start()})
    if path == "/api/book":
        from . import book
        return 200, _dump(book.post(body))
    return 404, _dump({"error": "not found"})


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(WEB), **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send(self, code: int, body: bytes):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        try:
            r = api_get(u.path, {k: v[-1] for k, v in parse_qs(u.query).items()})
        except Exception as e:
            traceback.print_exc()
            r = 500, _dump({"error": f"{type(e).__name__}: {e}"})
        if r is None:
            return super().do_GET()
        self._send(*r)

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}") if n else {}
            r = api_post(urlparse(self.path).path, body)
        except Exception as e:
            traceback.print_exc()
            r = 500, _dump({"error": f"{type(e).__name__}: {e}"})
        self._send(*r)


def serve(port: int = PORT):
    threading.Thread(target=R.loop, daemon=True).start()
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Tenor on http://127.0.0.1:{port}", flush=True)
    httpd.serve_forever()
