"""The paper book against a temporary database and small synthetic chain files (never the real data)."""
from __future__ import annotations

import json
import math
import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tenor import book, bs, chains, config, store  # noqa: E402

NOW = datetime(2026, 11, 16, 11, 0, tzinfo=chains.ET)       # a Monday morning in New York
EXP = "2026-12-18"
T = (datetime(2026, 12, 18, 16, 0, tzinfo=chains.ET) - NOW).total_seconds() / (365 * 86400)
SPOT, RATE, VOL, DIV = 100.0, 0.05, 0.30, 0.03
F = SPOT * math.exp((RATE - DIV) * T)                       # a dividend puts the forward below spot * e^{rT}
SE = F * math.exp(-RATE * T)
COLS = ["expiry", "dte", "cp", "strike", "bid", "ask", "last", "volume", "oi", "iv_mid", "iv_ask", "iv_fit",
        "delta", "model", "edge_pct", "T", "x"]
FEE = 0.65


def _row(cp: str, k: float, bid=None, ask=None, iv_mid=VOL, iv_fit=VOL) -> list:
    sign = 1.0 if cp == "C" else -1.0
    px = float(bs.price(SE, k, T, RATE, VOL, sign))
    bid = round(max(px - 0.05, 0.0), 2) if bid is None else bid
    ask = round(px + 0.05, 2) if ask is None else ask
    return [EXP, 32, cp, k, bid, ask, round(px, 2), 10.0, 500.0, iv_mid, VOL, iv_fit,
            round(float(bs.delta(SE, k, T, RATE, VOL, sign)), 5), round(px, 5), 0.0, round(T, 5), round(math.log(k / F), 5)]


def chain_doc(old: bool = False, cols=COLS, **over) -> dict:
    """A one-expiry chain at a flat 30% vol. old=True writes the first file shape: cols and rows only."""
    rows = [_row(cp, k) for k in (90.0, 95.0, 97.5, 100.0, 105.0, 110.0) for cp in ("C", "P")]
    rows += [_row("C", 150.0, bid=0.0, ask=0.0, iv_mid=None, iv_fit=None),     # dead quote
             _row("C", 140.0, bid=0.0, ask=0.05),                              # an ask but no bid
             _row("P", 85.0, iv_mid=None, iv_fit=0.28)]                        # no vol at the mid: use the fit
    rows = [[v for c, v in zip(COLS, r) if c in cols] for r in rows]
    doc = {"cols": list(cols), "rows": rows}
    if not old:
        doc = {"ticker": "TST", "ts": NOW.isoformat(), "spot": SPOT, "hv": 0.25, "rate": RATE,
               "expiries": [{"e": EXP, "d": 32, "T": round(T, 5), "F": F, "par": True, "iv": VOL, "n": len(rows), "fit": True}],
               **doc}
    doc.update(over)
    return doc


def quote(cp: str, k: float) -> tuple[float, float]:
    r = _row(cp, k)
    return r[4], r[5]


class BookCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="tenor-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        for name, value in (("DATA", self.tmp), ("DB", self.tmp / "test.db"), ("LATEST", self.tmp / "latest.json")):
            p = mock.patch.object(config, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.clock = mock.patch.object(chains, "now_et", return_value=NOW)
        self.clock.start()
        self.addCleanup(self.clock.stop)
        # the network must never be reached: a test that settles patches this again with a price
        self.settle = mock.patch.object(chains, "settle_price", side_effect=AssertionError("network"))
        self.settle.start()
        self.addCleanup(self.settle.stop)
        book._cache.clear()
        self.write_chain(chain_doc())

    def write_chain(self, doc: dict, ticker: str = "TST"):
        d = self.tmp / "chains"
        d.mkdir(exist_ok=True)
        f = d / f"{ticker}.json"
        f.write_text(json.dumps(doc))
        self._tick = getattr(self, "_tick", 0) + 1
        os.utime(f, ns=(10 ** 18 + self._tick, 10 ** 18 + self._tick))     # every rewrite gets a new modification time

    def open(self, key: str, qty, **kw) -> dict:
        return book.post({"action": "open", "key": key, "qty": qty, **kw})

    def one(self, out: dict, where: str = "open") -> dict:
        self.assertNotIn("error", out)
        self.assertEqual(len(out[where]), 1)
        return out[where][0]

    def assertPlain(self, out: dict):
        """Every value is a JSON type and no number is NaN or infinite."""
        json.dumps(out, allow_nan=False)

        def walk(v):
            if isinstance(v, dict):
                return all(isinstance(k, str) and walk(x) for k, x in v.items())
            if isinstance(v, list):
                return all(walk(x) for x in v)
            return v is None or type(v) in (int, float, str, bool)
        self.assertTrue(walk(out))


class Shape(BookCase):
    def test_empty_book(self):
        out = book.get({})
        self.assertEqual(out["open"], [])
        self.assertEqual(out["closed"], [])
        self.assertEqual(out["fee"], FEE)
        self.assertEqual(set(out["totals"]), {"n", "cost", "value", "pnl", "pnl_pct", "delta", "gamma", "theta", "vega", "fees"})
        self.assertEqual(out["totals"]["n"], 0)
        self.assertEqual(out["totals"]["pnl"], 0)
        self.assertIsNone(out["totals"]["pnl_pct"])
        self.assertNotIn("error", out)
        self.assertPlain(out)

    def test_position_fields(self):
        p = self.one(self.open(f"TST|{EXP}|C|105", 2, note="first"))
        self.assertEqual(set(p), {"id", "key", "ticker", "expiry", "cp", "strike", "qty", "entry", "ts", "note", "dte",
                                  "spot", "bid", "ask", "mid", "iv", "mark", "cost", "value", "fees", "pnl", "pnl_pct",
                                  "delta", "gamma", "theta", "vega", "settled", "exit", "closed_ts"})
        bid, ask = quote("C", 105.0)
        self.assertEqual((p["key"], p["ticker"], p["expiry"], p["cp"], p["strike"], p["qty"]),
                         (f"TST|{EXP}|C|105", "TST", EXP, "C", 105.0, 2))
        self.assertEqual((p["note"], p["ts"], p["dte"], p["spot"]), ("first", NOW.isoformat(), 32, SPOT))
        self.assertEqual((p["bid"], p["ask"], p["iv"]), (bid, ask, VOL))
        self.assertAlmostEqual(p["mid"], (bid + ask) / 2, places=4)
        self.assertEqual((p["settled"], p["exit"], p["closed_ts"]), (False, None, None))
        self.assertPlain(self.open(f"TST|{EXP}|P|95", -1))

    def test_key_is_normalised(self):
        p = self.one(self.open(f"tst|{EXP}|c|105.0", 1))
        self.assertEqual(p["key"], f"TST|{EXP}|C|105")
        book.post({"action": "delete", "id": p["id"]})
        self.assertEqual(self.one(self.open(f"TST|{EXP}|P|97.50", 1))["key"], f"TST|{EXP}|P|97.5")

    def test_server_json_has_no_nan(self):
        self.open(f"TST|{EXP}|C|150", 1, price=0.02)        # dead quote: nothing to mark with
        self.open(f"TST|{EXP}|C|100", 1)
        out = book.get({})
        self.assertPlain(out)
        dead = next(p for p in out["open"] if p["strike"] == 150.0)
        for k in ("bid", "ask", "mid", "iv", "mark", "value", "pnl", "pnl_pct", "delta", "gamma", "theta", "vega"):
            self.assertIsNone(dead[k], k)
        self.assertEqual(dead["cost"], 2.0)


class OpenClose(BookCase):
    def test_long_opens_at_the_ask_and_marks_at_the_bid(self):
        bid, ask = quote("C", 105.0)
        p = self.one(self.open(f"TST|{EXP}|C|105", 3))
        self.assertEqual((p["entry"], p["mark"]), (ask, bid))
        self.assertAlmostEqual(p["cost"], ask * 300, places=2)
        self.assertAlmostEqual(p["value"], bid * 300, places=2)
        self.assertAlmostEqual(p["fees"], 3 * FEE, places=2)
        self.assertAlmostEqual(p["pnl"], (bid - ask) * 300 - 3 * FEE, places=2)       # the spread and one side of fees
        self.assertAlmostEqual(p["pnl_pct"], p["pnl"] / p["cost"], places=4)

    def test_short_opens_at_the_bid_and_marks_at_the_ask(self):
        bid, ask = quote("P", 95.0)
        p = self.one(self.open(f"TST|{EXP}|P|95", -2))
        self.assertEqual((p["qty"], p["entry"], p["mark"]), (-2, bid, ask))
        self.assertAlmostEqual(p["cost"], -bid * 200, places=2)         # a credit
        self.assertAlmostEqual(p["value"], -ask * 200, places=2)        # what buying it back would cost
        self.assertAlmostEqual(p["pnl"], (bid - ask) * 200 - 2 * FEE, places=2)
        self.assertAlmostEqual(p["pnl_pct"], p["pnl"] / (bid * 200), places=4)

    def test_explicit_entry_price(self):
        bid, _ = quote("C", 100.0)
        p = self.one(self.open(f"TST|{EXP}|C|100", 1, price=1.25))
        self.assertEqual(p["entry"], 1.25)
        self.assertAlmostEqual(p["pnl"], (bid - 1.25) * 100 - FEE, places=2)
        # a price makes a contract without a usable quote openable
        self.assertNotIn("error", self.open(f"TST|{EXP}|C|140", -1, price=0.03))
        self.assertNotIn("error", self.open(f"TST|{EXP}|C|150", 1, price="0.02"))

    def test_whole_quantities_in_any_spelling(self):
        for qty, want in ((2.0, 2), ("3", 3), (-4, -4)):
            out = self.open(f"TST|{EXP}|C|100", qty)
            self.assertNotIn("error", out)
            self.assertEqual(out["open"][-1]["qty"], want)
            self.assertIs(type(out["open"][-1]["qty"]), int)

    def test_refusals_leave_the_book_unchanged(self):
        self.open(f"TST|{EXP}|C|100", 1)
        before = book.get({})
        bad = [
            {"key": "TST|2026-12-18|C|101", "qty": 1},              # strike not listed
            {"key": "TST|2027-01-15|C|100", "qty": 1},              # expiry not listed
            {"key": "NOPE|2026-12-18|C|100", "qty": 1},             # no chain file
            {"key": "TST|2026-12-18|X|100", "qty": 1},
            {"key": "TST|2026-12-18|C", "qty": 1},
            {"key": "../x|2026-12-18|C|100", "qty": 1},
            {"key": "", "qty": 1},
            {"qty": 1},
            {"key": f"TST|{EXP}|C|100", "qty": 0},
            {"key": f"TST|{EXP}|C|100", "qty": 1.5},
            {"key": f"TST|{EXP}|C|100", "qty": "two"},
            {"key": f"TST|{EXP}|C|100", "qty": None},
            {"key": f"TST|{EXP}|C|100", "qty": True},
            {"key": f"TST|{EXP}|C|100"},
            {"key": f"TST|{EXP}|C|150", "qty": 1},                  # long, but the ask is zero
            {"key": f"TST|{EXP}|C|150", "qty": -1},                 # short, but the bid is zero
            {"key": f"TST|{EXP}|C|140", "qty": -1},                 # short: an ask exists, the bid is zero
            {"key": f"TST|{EXP}|C|100", "qty": 1, "price": 0},
            {"key": f"TST|{EXP}|C|100", "qty": 1, "price": -1},
            {"key": f"TST|{EXP}|C|100", "qty": 1, "price": "abc"},
            {"key": f"TST|{EXP}|C|100", "qty": 1, "price": float("nan")},
        ]
        for b in bad:
            out = book.post({"action": "open", **b})
            self.assertIsInstance(out.get("error"), str, b)
            self.assertTrue(out["error"].strip(), b)
            out.pop("error")
            self.assertEqual(out, before, b)
        for b in ({}, {"action": "sell"}, {"action": "close", "id": 99}, {"action": "close"}, {"action": "delete", "id": 99},
                  {"action": "note", "id": 99, "note": "x"}, {"action": "delete", "id": "abc"}):
            out = book.post(b)
            self.assertIsInstance(out.get("error"), str, b)
            out.pop("error")
            self.assertEqual(out, before, b)
        self.assertEqual(book.get({}), before)
        self.assertEqual(book.post(None).get("open"), before["open"])

    def test_a_long_can_be_opened_where_only_the_bid_is_missing(self):
        p = self.one(self.open(f"TST|{EXP}|C|140", 1))
        self.assertEqual((p["entry"], p["bid"], p["mark"], p["value"]), (0.05, 0.0, 0.0, 0.0))
        self.assertAlmostEqual(p["pnl"], -5 - FEE, places=2)

    def test_expired_contract_is_refused(self):
        after = datetime(2026, 12, 19, 10, 0, tzinfo=chains.ET)     # the chain file is stale and still lists it
        with mock.patch.object(chains, "now_et", return_value=after):
            out = self.open(f"TST|{EXP}|C|100", 1)
        self.assertIn("error", out)
        self.assertEqual(out["open"], [])

    def test_close_long_at_the_bid(self):
        bid, ask = quote("C", 105.0)
        pid = self.one(self.open(f"TST|{EXP}|C|105", 2))["id"]
        later = datetime(2026, 11, 17, 10, 0, tzinfo=chains.ET)
        with mock.patch.object(chains, "now_et", return_value=later):
            out = book.post({"action": "close", "id": pid})
        self.assertEqual(out["open"], [])
        p = self.one(out, "closed")
        self.assertEqual((p["exit"], p["mark"], p["settled"], p["closed_ts"]), (bid, bid, False, later.isoformat()))
        self.assertAlmostEqual(p["fees"], 2 * 2 * FEE, places=2)                    # both sides
        self.assertAlmostEqual(p["value"], bid * 200, places=2)
        self.assertAlmostEqual(p["pnl"], (bid - ask) * 200 - 4 * FEE, places=2)
        self.assertAlmostEqual(p["pnl_pct"], p["pnl"] / (ask * 200), places=4)
        for k in ("delta", "gamma", "theta", "vega"):
            self.assertIsNone(p[k], k)                                              # closed: no exposure
        self.assertEqual(out["totals"]["n"], 0)
        self.assertEqual((out["totals"]["pnl"], out["totals"]["fees"], out["totals"]["delta"]), (0, 0, 0))

    def test_close_short_at_the_ask(self):
        bid, ask = quote("P", 95.0)
        pid = self.one(self.open(f"TST|{EXP}|P|95", -3))["id"]
        p = self.one(book.post({"action": "close", "id": pid}), "closed")
        self.assertEqual(p["exit"], ask)
        self.assertAlmostEqual(p["pnl"], (bid - ask) * 300 - 6 * FEE, places=2)

    def test_close_at_a_given_price(self):
        pid = self.one(self.open(f"TST|{EXP}|C|100", 1, price=2.00))["id"]
        p = self.one(book.post({"action": "close", "id": pid, "price": 3.10}), "closed")
        self.assertEqual(p["exit"], 3.1)
        self.assertAlmostEqual(p["pnl"], 110 - 2 * FEE, places=2)
        self.assertAlmostEqual(p["pnl_pct"], (110 - 2 * FEE) / 200, places=4)
        short = self.open(f"TST|{EXP}|P|100", -1, price=2.00)["open"][0]["id"]
        p = next(x for x in book.post({"action": "close", "id": short, "price": 0})["closed"] if x["id"] == short)
        self.assertEqual(p["exit"], 0.0)                                            # bought back for nothing
        self.assertAlmostEqual(p["pnl"], 200 - 2 * FEE, places=2)

    def test_close_refusals(self):
        pid = self.one(self.open(f"TST|{EXP}|C|150", 1, price=0.02))["id"]         # dead quote
        out = book.post({"action": "close", "id": pid})
        self.assertIn("error", out)
        self.assertEqual(len(out["open"]), 1)
        self.assertIn("error", book.post({"action": "close", "id": pid, "price": -0.5}))
        self.assertNotIn("error", book.post({"action": "close", "id": pid, "price": 0.01}))
        again = book.post({"action": "close", "id": pid, "price": 5})               # already closed
        self.assertIn("error", again)
        self.assertEqual(self.one({k: v for k, v in again.items() if k != "error"}, "closed")["exit"], 0.01)

    def test_delete_and_note(self):
        a = self.open(f"TST|{EXP}|C|100", 1)["open"][0]["id"]
        b = self.open(f"TST|{EXP}|P|100", 1)["open"][1]["id"]
        self.assertNotEqual(a, b)
        out = book.post({"action": "note", "id": a, "note": "earnings play"})
        self.assertNotIn("error", out)
        self.assertEqual([p["note"] for p in out["open"]], ["earnings play", ""])
        out = book.post({"action": "delete", "id": str(a)})                         # ids may arrive as text
        self.assertEqual([p["id"] for p in out["open"]], [b])
        book.post({"action": "close", "id": b})
        out = book.post({"action": "note", "id": b, "note": "done"})
        self.assertEqual(self.one(out, "closed")["note"], "done")
        out = book.post({"action": "delete", "id": b})
        self.assertEqual((out["open"], out["closed"]), ([], []))

    def test_totals_sum_the_open_positions_only(self):
        self.open(f"TST|{EXP}|C|105", 2)
        self.open(f"TST|{EXP}|P|95", -1)
        gone = self.open(f"TST|{EXP}|C|100", 5)["open"][-1]["id"]
        self.open(f"TST|{EXP}|C|150", 1, price=0.02)        # no quote: counted, but it has no value or P&L
        out = book.post({"action": "close", "id": gone})
        op, t = out["open"], out["totals"]
        self.assertEqual((t["n"], len(op), len(out["closed"])), (3, 3, 1))
        marked = op[:2]
        self.assertAlmostEqual(t["cost"], sum(p["cost"] for p in op), places=2)
        self.assertAlmostEqual(t["fees"], 4 * FEE, places=2)
        self.assertAlmostEqual(t["value"], sum(p["value"] for p in marked), places=2)
        self.assertAlmostEqual(t["pnl"], sum(p["pnl"] for p in marked), places=2)
        self.assertAlmostEqual(t["pnl_pct"], t["pnl"] / sum(abs(p["cost"]) for p in marked), places=4)
        for k in ("delta", "gamma", "theta", "vega"):
            self.assertAlmostEqual(t[k], sum(p[k] for p in marked), places=3, msg=k)


class Greeks(BookCase):
    def test_signs(self):
        want = {("C", 1): (1, 1, -1, 1), ("P", 1): (-1, 1, -1, 1), ("C", -1): (-1, -1, 1, -1), ("P", -1): (1, -1, 1, -1)}
        for (cp, side), signs in want.items():
            out = self.open(f"TST|{EXP}|{cp}|100", 2 * side)
            p = out["open"][-1]
            for name, sign in zip(("delta", "gamma", "theta", "vega"), signs):
                self.assertGreater(p[name] * sign, 0, (cp, side, name))

    def test_values_use_the_mid_vol_and_the_expiry_forward(self):
        p = self.one(self.open(f"TST|{EXP}|P|95", 3))
        g = bs.greeks(SE, 95.0, round(T, 5), RATE, VOL, -1.0)
        for name in ("delta", "gamma", "theta", "vega"):
            self.assertAlmostEqual(p[name], float(g[name]) * 300, places=3, msg=name)
        # the dividend matters: spot carried at the rate would give a visibly different delta
        naive = float(bs.delta(SPOT, 95.0, T, RATE, VOL, -1.0)) * 300
        self.assertGreater(abs(p["delta"] - naive), 0.5)

    def test_fitted_vol_when_the_mid_has_none(self):
        p = self.one(self.open(f"TST|{EXP}|P|85", 1))
        self.assertEqual(p["iv"], 0.28)
        self.assertAlmostEqual(p["delta"], float(bs.delta(SE, 85.0, round(T, 5), RATE, 0.28, -1.0)) * 100, places=3)

    def test_quotes_follow_the_chain_file(self):
        pid = self.one(self.open(f"TST|{EXP}|C|100", 1))["id"]
        doc = chain_doc()
        row = next(r for r in doc["rows"] if r[2] == "C" and r[3] == 100.0)
        row[4], row[5] = 9.0, 9.2                           # the next refresh brings a higher market
        self.write_chain(doc)
        p = self.one(book.get({}))
        self.assertEqual((p["id"], p["bid"], p["ask"], p["mark"]), (pid, 9.0, 9.2, 9.0))
        self.assertAlmostEqual(p["pnl"], (9.0 - p["entry"]) * 100 - FEE, places=2)
        (self.tmp / "chains" / "TST.json").unlink()         # no file at all: the position stays, unmarked
        p = self.one(book.get({}))
        self.assertEqual((p["mark"], p["pnl"], p["delta"], p["spot"]), (None, None, None, None))
        self.assertAlmostEqual(p["cost"], p["entry"] * 100, places=2)


class OldChainFiles(BookCase):
    def test_cols_and_rows_only(self):
        self.write_chain(chain_doc(old=True))
        bid, ask = quote("C", 105.0)
        p = self.one(self.open(f"TST|{EXP}|C|105", 1))
        self.assertEqual((p["entry"], p["mark"], p["iv"]), (ask, bid, VOL))
        self.assertIsNone(p["spot"])                        # the old file does not carry it and nothing else does
        # greeks: the forward comes back from the row's log-moneyness, the rate is the configured one
        g = bs.greeks(F * math.exp(-config.RATE * round(T, 5)), 105.0, round(T, 5), config.RATE, VOL, 1.0)
        for name in ("delta", "gamma", "theta", "vega"):
            self.assertAlmostEqual(p[name], float(g[name]) * 100, delta=2e-3 * abs(float(g[name]) * 100) + 1e-3, msg=name)
        self.assertPlain(book.get({}))

    def test_spot_from_the_last_refresh(self):
        self.write_chain(chain_doc(old=True))
        (self.tmp / "latest.json").write_text(json.dumps({"vol": [{"ticker": "TST", "spot": 101.5}, {"ticker": "ZZZ"}]}))
        self.assertEqual(self.one(self.open(f"TST|{EXP}|C|105", 1))["spot"], 101.5)

    def test_forward_falls_back_to_spot_carried_at_the_rate(self):
        cols = [c for c in COLS if c != "x"]
        self.write_chain(chain_doc(old=True, cols=cols, spot=SPOT))        # no forwards, no log-moneyness
        p = self.one(self.open(f"TST|{EXP}|C|105", 1))
        want = float(bs.delta(SPOT, 105.0, round(T, 5), config.RATE, VOL, 1.0)) * 100     # Se = F e^{-rT} = spot
        self.assertAlmostEqual(p["delta"], want, places=3)
        self.assertEqual(p["spot"], SPOT)

    def test_nothing_to_price_with(self):
        cols = [c for c in COLS if c not in ("x", "T", "iv_mid", "iv_fit")]
        self.write_chain(chain_doc(old=True, cols=cols))
        p = self.one(self.open(f"TST|{EXP}|C|105", 1))
        self.assertEqual((p["iv"], p["delta"], p["gamma"], p["theta"], p["vega"]), (None,) * 5)
        self.assertIsNotNone(p["pnl"])                      # the quote alone is enough for the P&L
        self.assertPlain(book.get({}))

    def test_broken_file(self):
        f = self.tmp / "chains" / "BAD.json"
        f.write_text("{not json")
        self.assertIn("error", self.open(f"BAD|{EXP}|C|105", 1))
        f.write_text(json.dumps({"cols": COLS, "rows": [[EXP], None, "x"], "expiries": [None, 3]}))
        self.assertIn("error", self.open(f"BAD|{EXP}|C|105", 1))


class Settlement(BookCase):
    AFTER = datetime(2026, 12, 21, 9, 50, tzinfo=chains.ET)

    def mark(self, now: datetime, px) -> mock.MagicMock:
        with mock.patch.object(chains, "settle_price", return_value=px) as m, store.db() as c:
            book.mark(c, None, now)
        return m

    def test_settles_at_intrinsic(self):
        self.open(f"TST|{EXP}|C|105", 2, price=1.50)        # finishes 7 in the money
        self.open(f"TST|{EXP}|P|105", 1, price=4.00)        # finishes worthless
        self.open(f"TST|{EXP}|P|110", -1, price=6.00)       # short put, 2 against at the close of 108
        self.open(f"TST|{EXP}|C|110", -3, price=0.50)       # short call expires worthless: keeps the credit
        m = self.mark(self.AFTER, 112.0)
        m.assert_called_once_with("TST", EXP)               # one request per underlying and expiry
        with mock.patch.object(chains, "now_et", return_value=self.AFTER):
            out = book.get({})
        self.assertEqual(out["open"], [])
        self.assertEqual(out["totals"]["n"], 0)
        by = {(p["cp"], p["strike"]): p for p in out["closed"]}
        self.assertEqual(len(by), 4)
        for p in by.values():
            self.assertTrue(p["settled"])
            self.assertEqual(p["closed_ts"], self.AFTER.isoformat())
            self.assertEqual(p["dte"], 0)
            self.assertAlmostEqual(p["fees"], abs(p["qty"]) * FEE, places=2)       # nothing charged at settlement
        self.assertEqual([by[k]["exit"] for k in (("C", 105.0), ("P", 105.0), ("P", 110.0), ("C", 110.0))], [7.0, 0.0, 0.0, 2.0])
        self.assertAlmostEqual(by[("C", 105.0)]["pnl"], (7.0 - 1.5) * 200 - 2 * FEE, places=2)
        self.assertAlmostEqual(by[("C", 105.0)]["pnl_pct"], ((7.0 - 1.5) * 200 - 2 * FEE) / 300, places=4)
        self.assertAlmostEqual(by[("P", 105.0)]["pnl"], -400 - FEE, places=2)
        self.assertAlmostEqual(by[("P", 110.0)]["pnl"], 600 - FEE, places=2)
        self.assertAlmostEqual(by[("C", 110.0)]["pnl"], (0.5 - 2.0) * 300 - 3 * FEE, places=2)
        self.assertPlain(out)

    def test_put_in_the_money(self):
        self.open(f"TST|{EXP}|P|95", 1, price=1.00)
        self.mark(self.AFTER, 91.25)
        p = self.one(book.get({}), "closed")
        self.assertEqual(p["exit"], 3.75)
        self.assertAlmostEqual(p["pnl"], 275 - FEE, places=2)

    def test_stays_open_until_a_close_is_published(self):
        self.open(f"TST|{EXP}|C|105", 1)
        for px in (None, float("nan")):
            self.mark(self.AFTER, px)
            p = self.one(book.get({}))
            self.assertEqual((p["settled"], p["exit"]), (False, None))
        self.mark(self.AFTER, 100.0)
        self.assertEqual(self.one(book.get({}), "closed")["exit"], 0.0)

    def test_expiry_day_waits_for_5pm(self):
        self.open(f"TST|{EXP}|C|105", 1)
        for now in (NOW, datetime(2026, 12, 17, 23, 0, tzinfo=chains.ET), datetime(2026, 12, 18, 16, 59, tzinfo=chains.ET)):
            self.mark(now, 120.0).assert_not_called()
            self.assertEqual(len(book.get({})["open"]), 1)
        five = datetime(2026, 12, 18, 17, 0, tzinfo=chains.ET)
        self.mark(five, 120.0).assert_called_once()
        p = self.one(book.get({}), "closed")
        self.assertEqual((p["exit"], p["settled"], p["closed_ts"]), (15.0, True, five.isoformat()))

    def test_closed_positions_are_left_alone(self):
        pid = self.one(self.open(f"TST|{EXP}|C|105", 1))["id"]
        book.post({"action": "close", "id": pid, "price": 2.0})
        self.mark(self.AFTER, 150.0).assert_not_called()
        p = self.one(book.get({}), "closed")
        self.assertEqual((p["exit"], p["settled"]), (2.0, False))

    def test_never_raises_into_the_refresh(self):
        self.open(f"TST|{EXP}|C|105", 1)
        with mock.patch.object(chains, "settle_price", side_effect=RuntimeError("yahoo")), \
                mock.patch("traceback.print_exc"), store.db() as c:
            c.execute("insert into runs(ts, n_cands) values('x', 1)")       # the refresh's own pending write
            book.mark(c, None, self.AFTER)
        with store.db() as c:
            self.assertEqual(c.execute("select count(*) from runs").fetchone()[0], 1)
        self.assertEqual(len(book.get({})["open"]), 1)

    def test_creates_its_table_on_the_refresh_connection(self):
        with store.db() as c:                               # a database that has never seen the book
            book.mark(c, None, self.AFTER)
            self.assertEqual(c.execute("select count(*) from book").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
