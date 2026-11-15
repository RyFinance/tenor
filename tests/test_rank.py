"""Which contracts may be ranked, the "check" flag and the two-per-ticker cap."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tenor import config, rank  # noqa: E402

SPOTS = {"AAA": 100.0, "BBB": 50.0, "CCC": 200.0, "DDD": 80.0}
HVS = {"AAA": 0.30, "BBB": 0.30, "CCC": 0.30, "DDD": 0.30}


def good(board: str = "top", **over) -> dict:
    """One annotated quote that passes every filter of the board, whatever the thresholds are set to."""
    b = config.BOARDS[board]
    ask = max(4 * b["min_ask"], 1.0)
    bid = ask * (1 - b["max_spread"] / 4)
    row = {"ticker": "AAA", "expiry": "2026-12-18", "cp": "C", "strike": 105.0, "bid": bid, "ask": ask,
           "oi": 10.0 * config.MIN_OI, "volume": 50.0, "dte": int(sum(b["dte"]) // 2), "delta": sum(b["delta"]) / 2,
           "edge_pct": 0.02, "iv_ask": 0.26, "iv_fit": 0.265, "atm_iv": 0.27, "otm": True, "parity": True, "x": 0.05}
    row.update(over)
    return row


def frame(rows: list[dict]) -> pd.DataFrame:
    df = pd.DataFrame(rows)
    if "mid" not in df:
        df["mid"] = (df.bid + df.ask) / 2
    return df


def cands(rows: list[dict], board: str = "top") -> pd.DataFrame:
    return rank.candidates(frame(rows), SPOTS, HVS, board)


class Filters(unittest.TestCase):
    def one(self, board: str = "top", **over) -> int:
        """How many of [a passing quote, the same quote with `over`] are candidates: 2 if `over` passes, 1 if not."""
        return len(cands([good(board), good(board, strike=110.0, **over)], board))

    def test_a_good_quote_passes(self):
        c = cands([good()])
        self.assertEqual(len(c), 1)
        r = c.iloc[0]
        self.assertEqual(r.key, "AAA|2026-12-18|C|105")
        self.assertEqual(r.board, "top")
        self.assertAlmostEqual(r.cost, r.ask * 100)
        self.assertAlmostEqual(r.breakeven_pct, (105.0 + r.ask - 100.0) / 100.0)
        self.assertEqual((r.spot, r.hv), (100.0, 0.30))
        self.assertFalse(r.check)
        self.assertEqual(self.one(), 2)

    def test_put_breakeven_is_a_move_down(self):
        r = cands([good(cp="P", strike=95.0, delta=-good()["delta"], x=-0.05)]).iloc[0]
        self.assertEqual(r.key, "AAA|2026-12-18|P|95")
        self.assertAlmostEqual(r.breakeven_pct, (100.0 - (95.0 - r.ask)) / 100.0)

    def test_open_interest(self):
        self.assertEqual(self.one(oi=config.MIN_OI - 1), 1)
        self.assertEqual(self.one(oi=config.MIN_OI), 2)

    def test_spread(self):
        for board, b in config.BOARDS.items():
            ask = good(board)["ask"]
            wide = ask * (1 - b["max_spread"] / 2) / (1 + b["max_spread"] / 2)     # spread / mid exactly at the limit
            self.assertEqual(self.one(board, bid=wide * 0.97), 1, board)
            self.assertEqual(self.one(board, bid=wide * 1.01), 2, board)
        self.assertEqual(self.one(bid=0.0), 1)

    def test_minimum_ask(self):
        for board, b in config.BOARDS.items():
            lo = b["min_ask"]
            self.assertEqual(self.one(board, ask=lo - 0.01, bid=(lo - 0.01) * 0.99), 1, board)
            self.assertEqual(self.one(board, ask=lo, bid=lo * 0.99), 2, board)

    def test_days_to_expiry(self):
        for board, b in config.BOARDS.items():
            lo, hi = b["dte"]
            self.assertEqual([self.one(board, dte=d) for d in (lo - 1, lo, hi, hi + 1)], [1, 2, 2, 1], board)

    def test_delta_band_is_on_the_absolute_delta(self):
        for board, b in config.BOARDS.items():
            lo, hi = b["delta"]
            self.assertEqual([self.one(board, delta=d) for d in (lo - 0.01, lo + 0.01, hi - 0.01, hi + 0.01)], [1, 2, 2, 1], board)
            self.assertEqual([self.one(board, cp="P", delta=-d) for d in (lo - 0.01, lo + 0.01, hi - 0.01, hi + 0.01)], [1, 2, 2, 1], board)

    def test_in_the_money_is_out(self):
        self.assertEqual(self.one(otm=False), 1)

    def test_no_fitted_value_no_candidate(self):
        for col in ("edge_pct", "iv_fit", "iv_ask"):
            self.assertEqual(self.one(**{col: np.nan}), 1, col)

    def test_near_the_money_needs_a_parity_forward(self):
        self.assertEqual(self.one(parity=False, x=0.03), 1)
        self.assertEqual(self.one(parity=False, x=-0.03), 1)
        self.assertEqual(self.one(parity=False, x=0.05), 2)
        self.assertEqual(self.one(parity=True, x=0.01), 2)

    def test_boards_do_not_overlap(self):
        top, weekly = good("top"), good("weekly")
        self.assertEqual(len(cands([top, weekly], "top")), 1)
        self.assertEqual(len(cands([top, weekly], "weekly")), 1)
        self.assertEqual(cands([top, weekly], "weekly").iloc[0].board, "weekly")

    def test_empty(self):
        empty = pd.DataFrame()
        self.assertTrue(rank.candidates(empty, SPOTS, HVS).empty)
        self.assertTrue(cands([good(oi=0.0)]).empty)
        self.assertTrue(rank.top(cands([good(oi=0.0)])).empty)


class Check(unittest.TestCase):
    def test_flag_above_15_percent(self):
        self.assertEqual(config.MAX_EDGE, 0.15)             # SPEC section 2
        c = cands([good(strike=100 + i, edge_pct=e) for i, e in enumerate((-0.05, 0.0, 0.149, 0.15, 0.151, 0.40))])
        flags = dict(zip(c.edge_pct.round(3), c.check))
        self.assertEqual(flags, {-0.05: False, 0.0: False, 0.149: False, 0.15: False, 0.151: True, 0.4: True})

    def test_flagged_quotes_are_listed_but_never_ranked(self):
        c = cands([good(strike=105.0, edge_pct=0.30), good(strike=106.0, edge_pct=0.03), good(ticker="BBB", edge_pct=0.16)])
        self.assertEqual(len(c), 3)                         # the screener still shows them
        t = rank.top(c)
        self.assertEqual(list(t.key), ["AAA|2026-12-18|C|106"])
        self.assertFalse(t.check.any())


class Top(unittest.TestCase):
    def book(self) -> pd.DataFrame:
        rows = [good(strike=101.0 + i, edge_pct=0.14 - 0.01 * i) for i in range(5)]                 # AAA holds the five best
        rows += [good(ticker="BBB", strike=50.0 + i, edge_pct=0.08 - 0.01 * i) for i in range(3)]
        rows += [good(ticker="CCC", edge_pct=0.05), good(ticker="DDD", edge_pct=-0.02)]
        return cands(rows)

    def test_candidates_are_sorted_best_first(self):
        c = self.book()
        self.assertEqual(len(c), 10)
        self.assertEqual(list(c.edge_pct), sorted(c.edge_pct, reverse=True))        # same vol picture: edge decides
        self.assertTrue(c.score.between(0, 100).all())
        self.assertEqual(c.score.iloc[0], 100)

    def test_two_per_ticker(self):
        t = rank.top(self.book())
        self.assertEqual(t.ticker.value_counts().to_dict(), {"AAA": 2, "BBB": 2, "CCC": 1, "DDD": 1})
        self.assertEqual(list(t["rank"]), [1, 2, 3, 4, 5, 6])
        self.assertEqual(list(t.key[:4]), ["AAA|2026-12-18|C|101", "AAA|2026-12-18|C|102",
                                           "BBB|2026-12-18|C|50", "BBB|2026-12-18|C|51"])           # each name's best two
        self.assertEqual(list(t.edge_pct), sorted(t.edge_pct, reverse=True))

    def test_cap_and_length_are_arguments(self):
        c = self.book()
        self.assertEqual(rank.top(c, per=1).ticker.tolist(), ["AAA", "BBB", "CCC", "DDD"])
        self.assertEqual(rank.top(c, n=3).ticker.tolist(), ["AAA", "AAA", "BBB"])
        self.assertEqual(len(rank.top(c, n=50, per=50)), 10)
        self.assertEqual((config.MAX_PER_TICKER, rank.top.__defaults__[1]), (2, 2))

    def test_a_flagged_quote_does_not_use_up_a_slot(self):
        rows = [good(strike=101.0, edge_pct=0.25), good(strike=102.0, edge_pct=0.10), good(strike=103.0, edge_pct=0.09),
                good(strike=104.0, edge_pct=0.08)]
        t = rank.top(cands(rows))
        self.assertEqual(list(t.strike), [102.0, 103.0])


if __name__ == "__main__":
    unittest.main()
