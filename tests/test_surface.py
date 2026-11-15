"""The smile fit on a synthetic chain priced at one known vol with a known dividend yield."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tenor import bs, surface  # noqa: E402

S, R, DIV, VOL = 100.0, 0.04, 0.03, 0.25
EXP, DTE = "2026-12-18", 30
T = DTE / 365
F = S * np.exp((R - DIV) * T)       # the dividend puts the forward a quarter below S * e^{rT}
SPREAD = 0.01                       # bid and ask sit half a percent either side of the true price


def chain(expiry: str = EXP, dte: int = DTE, strikes=np.arange(70.0, 131.0), put_spread: float = SPREAD) -> pd.DataFrame:
    """Calls and puts at every strike, quoted around the Black price at VOL on the true forward."""
    t = dte / 365
    f = S * np.exp((R - DIV) * t)
    rows = []
    for k in strikes:
        for cp, sign, w in (("C", 1.0, SPREAD), ("P", -1.0, put_spread)):
            px = float(bs.price(f * np.exp(-R * t), k, t, R, VOL, sign))
            rows.append({"ticker": "TST", "expiry": expiry, "cp": cp, "strike": float(k), "bid": px * (1 - w / 2),
                         "ask": px * (1 + w / 2), "last": px, "volume": 5.0, "oi": 200.0, "dte": dte, "T": t})
    df = pd.DataFrame(rows)
    df["mid"] = (df.bid + df.ask) / 2
    return df


def near(a: pd.DataFrame, width: float = 0.08) -> pd.DataFrame:
    """The strikes well inside the quoted smile, where a fair value must exist."""
    return a[a.x.abs() < width]


class FlatSmile(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = chain()
        cls.a = surface.annotate(cls.rows, S, R)

    def test_every_quote_comes_back_once(self):
        got = sorted(zip(self.a.cp, self.a.strike))
        self.assertEqual(got, sorted(zip(self.rows.cp, self.rows.strike)))

    def test_forward_from_parity(self):
        fwd = self.a.strike * np.exp(-self.a.x)                 # x = ln(K / F)
        np.testing.assert_allclose(fwd, F, rtol=1e-8)
        self.assertGreater(S * np.exp(R * T) - F, 0.2)          # so this is not just spot carried at the rate
        self.assertTrue(self.a.parity.all())

    def test_implied_vol_of_the_mid(self):
        n = near(self.a)
        np.testing.assert_allclose(n.iv_mid, VOL, atol=1e-6)
        self.assertTrue((n.iv_ask > n.iv_mid).all())

    def test_fit_recovers_the_vol(self):
        n = near(self.a)
        self.assertGreater(len(n), 20)
        self.assertTrue(np.isfinite(n.iv_fit).all())
        np.testing.assert_allclose(n.iv_fit, VOL, atol=1e-4)
        fitted = self.a[np.isfinite(self.a.iv_fit)]
        np.testing.assert_allclose(fitted.iv_fit, VOL, atol=1e-3)       # and nowhere does it wander off

    def test_edges_near_zero(self):
        n = near(self.a)
        # fair value is the true price, the ask is half a spread above it
        np.testing.assert_allclose(n.edge_pct, 1 / (1 + SPREAD / 2) - 1, atol=1e-3)
        self.assertLess(self.a.edge_pct.abs().max(), 0.02)
        np.testing.assert_allclose(n.model, n.mid, rtol=2e-3)

    def test_delta_bounds(self):
        c, p = self.a[self.a.cp == "C"], self.a[self.a.cp == "P"]
        self.assertTrue(((c.delta >= 0) & (c.delta <= 1)).all())
        self.assertTrue(((p.delta >= -1) & (p.delta <= 0)).all())
        atm = c.iloc[(c.strike - F).abs().argsort()[:1]]
        self.assertAlmostEqual(float(atm.delta.iloc[0]), 0.5, delta=0.06)

    def test_no_fair_value_far_from_any_trusted_quote(self):
        # the last strikes are worth less than a dime: untrusted, so nothing is extrapolated out to them
        far = self.a[self.a.x.abs() > 0.22]
        self.assertGreater(len(far), 0)
        self.assertTrue(far.iv_fit.isna().all())
        self.assertTrue(far.edge_pct.isna().all())


class LeaveOneOut(unittest.TestCase):
    def setUp(self):
        rows = chain()
        self.cheap = (rows.cp == "C") & (rows.strike == 105.0)          # an out-of-the-money call
        rows.loc[self.cheap, ["bid", "ask", "mid"]] *= 0.90
        self.a = surface.annotate(rows, S, R)
        self.hit = (self.a.cp == "C") & (self.a.strike == 105.0)

    def test_the_cheap_quote_shows_its_edge(self):
        r = self.a[self.hit].iloc[0]
        self.assertLess(r.iv_mid, VOL - 0.005)                          # its own price says a lower vol
        self.assertAlmostEqual(r.iv_fit, VOL, delta=1e-3)               # its fair value does not listen to it
        self.assertAlmostEqual(r.edge_pct, 1 / (0.90 * (1 + SPREAD / 2)) - 1, delta=0.01)
        self.assertGreater(r.edge_pct, 0.08)

    def test_and_only_that_one(self):
        rest = self.a[~self.hit]
        self.assertEqual(len(rest), len(self.a) - 1)
        self.assertLess(rest.edge_pct.max(), 0.02)   # neighbours move a little when one quote is off
        # the neighbours do hear it: their fair values are pulled down a little, never up
        nb = rest[(rest.strike >= 103) & (rest.strike <= 107)]
        self.assertTrue((nb.iv_fit < VOL - 2e-4).all())
        self.assertTrue((nb.edge_pct < 1 / (1 + SPREAD / 2) - 1).all())

    def test_forward_survives_one_bad_quote(self):
        np.testing.assert_allclose(self.a.strike * np.exp(-self.a.x), F, rtol=1e-8)


class Expiries(unittest.TestCase):
    def test_parity_cannot_pin_wide_puts(self):
        a = surface.annotate(chain(put_spread=0.20), S, R)
        self.assertFalse(a.parity.any())
        np.testing.assert_allclose(a.strike * np.exp(-a.x), S * np.exp(R * T), rtol=1e-8)       # SPEC: F = S e^{rT} then

    def test_expiries_are_fitted_separately(self):
        both = pd.concat([chain(), chain("2027-01-15", 58)], ignore_index=True)
        a = surface.annotate(both, S, R)
        self.assertEqual(len(a), len(both))
        for e, dte in ((EXP, DTE), ("2027-01-15", 58)):
            g = a[a.expiry == e]
            np.testing.assert_allclose(g.strike * np.exp(-g.x), S * np.exp((R - DIV) * dte / 365), rtol=1e-8)
            np.testing.assert_allclose(near(g).iv_fit, VOL, atol=1e-4)

    def test_unfitted_expiry_keeps_its_rows_without_a_fair_value(self):
        thin = chain("2026-11-20", 4, strikes=np.array([99.0, 100.0, 101.0]))      # too few quotes for a smile
        a = surface.annotate(pd.concat([chain(), thin], ignore_index=True), S, R)
        g = a[a.expiry == "2026-11-20"]
        self.assertEqual(len(g), len(thin))                 # SPEC: included, with nulls
        for col in ("iv_fit", "model", "edge_pct"):
            self.assertTrue(g[col].isna().all(), col)
        self.assertTrue(np.isfinite(g.iv_mid).all())        # what can be said about each quote still is
        np.testing.assert_allclose(near(a[a.expiry == EXP]).iv_fit, VOL, atol=1e-4)

    def test_nothing_fittable_gives_no_fair_values(self):
        thin = chain(strikes=np.array([99.0, 100.0, 101.0]))
        a = surface.annotate(thin, S, R)
        if len(a):
            self.assertTrue(a.edge_pct.isna().all())
            self.assertTrue(a.iv_fit.isna().all())


if __name__ == "__main__":
    unittest.main()
