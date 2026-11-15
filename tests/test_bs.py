"""Black-Scholes price, greeks and implied vol: identities, finite differences, edge cases."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tenor import bs  # noqa: E402

R = 0.04
# a grid of spots, strikes, terms and vols, each as call and put
S, K, T, V, CP = (a.ravel() for a in np.meshgrid([80.0, 100.0, 131.5], [70.0, 100.0, 120.0], [0.02, 0.25, 1.5],
                                                 [0.12, 0.35, 0.9], [1.0, -1.0], indexing="ij"))


class Price(unittest.TestCase):
    def test_put_call_parity(self):
        c, p = bs.price(S, K, T, R, V, 1.0), bs.price(S, K, T, R, V, -1.0)
        np.testing.assert_allclose(c - p, S - K * np.exp(-R * T), atol=1e-10)

    def test_known_value(self):
        # Hull's textbook case: S 42, K 40, r 10%, vol 20%, six months
        self.assertAlmostEqual(float(bs.price(42.0, 40.0, 0.5, 0.10, 0.20, 1.0)), 4.759, places=3)
        self.assertAlmostEqual(float(bs.price(42.0, 40.0, 0.5, 0.10, 0.20, -1.0)), 0.8086, places=3)

    def test_black76_on_the_forward(self):
        # SPEC: C = e^{-rT}[F N(d1) - K N(d2)] with S = Se = F e^{-rT}
        from scipy.special import ndtr
        F, k, t, s = 103.0, 110.0, 0.4, 0.3
        d1 = (np.log(F / k) + 0.5 * s * s * t) / (s * np.sqrt(t))
        want = np.exp(-R * t) * (F * ndtr(d1) - k * ndtr(d1 - s * np.sqrt(t)))
        self.assertAlmostEqual(float(bs.price(F * np.exp(-R * t), k, t, R, s, 1.0)), float(want), places=12)

    def test_bounds_and_monotone_in_vol(self):
        p = bs.price(S, K, T, R, V, CP)
        intrinsic = np.maximum(CP * (S - K * np.exp(-R * T)), 0)
        self.assertTrue(np.all(p >= intrinsic - 1e-9))
        self.assertTrue(np.all(p <= np.where(CP > 0, S, K * np.exp(-R * T)) + 1e-9))
        up = bs.price(S, K, T, R, V + 0.05, CP)
        self.assertTrue(np.all(up >= p))
        self.assertTrue(np.all(up[p - intrinsic > 1e-6] > p[p - intrinsic > 1e-6]))

    def test_scalars_and_arrays_agree(self):
        vec = bs.price(S, K, T, R, V, CP)
        for i in (0, 17, 53, len(S) - 1):
            self.assertAlmostEqual(float(bs.price(S[i], K[i], T[i], R, V[i], CP[i])), float(vec[i]), places=12)


class Greeks(unittest.TestCase):
    def test_delta_against_finite_difference(self):
        h = 1e-4 * S
        fd = (bs.price(S + h, K, T, R, V, CP) - bs.price(S - h, K, T, R, V, CP)) / (2 * h)
        np.testing.assert_allclose(bs.delta(S, K, T, R, V, CP), fd, rtol=1e-5, atol=1e-8)

    def test_gamma_against_finite_difference(self):
        h = 1e-4 * S
        fd = (bs.delta(S + h, K, T, R, V, CP) - bs.delta(S - h, K, T, R, V, CP)) / (2 * h)
        np.testing.assert_allclose(bs.gamma(S, K, T, R, V), fd, rtol=1e-5, atol=1e-8)

    def test_theta_against_finite_difference(self):
        h = 1e-6
        fd = -(bs.price(S, K, T + h, R, V, CP) - bs.price(S, K, T - h, R, V, CP)) / (2 * h) / 365.0
        np.testing.assert_allclose(bs.theta(S, K, T, R, V, CP), fd, rtol=1e-5, atol=1e-8)

    def test_vega_against_finite_difference(self):
        h = 1e-5
        fd = (bs.price(S, K, T, R, V + h, CP) - bs.price(S, K, T, R, V - h, CP)) / (2 * h) * 0.01
        np.testing.assert_allclose(bs.vega(S, K, T, R, V), fd, rtol=1e-5, atol=1e-8)

    def test_units(self):
        # one day of decay and one vol point, checked as actual repricing rather than as derivatives
        s, k, t, v = 100.0, 100.0, 0.25, 0.30
        day = float(bs.price(s, k, t - 1 / 365, R, v, 1.0) - bs.price(s, k, t, R, v, 1.0))
        self.assertAlmostEqual(float(bs.theta(s, k, t, R, v, 1.0)), day, delta=0.02 * abs(day))
        point = float(bs.price(s, k, t, R, v + 0.01, 1.0) - bs.price(s, k, t, R, v, 1.0))
        self.assertAlmostEqual(float(bs.vega(s, k, t, R, v)), point, delta=0.01 * point)

    def test_signs_and_delta_bounds(self):
        d = bs.delta(S, K, T, R, V, CP)
        self.assertTrue(np.all((d[CP > 0] >= 0) & (d[CP > 0] <= 1)))
        self.assertTrue(np.all((d[CP < 0] >= -1) & (d[CP < 0] <= 0)))
        np.testing.assert_allclose(bs.delta(S, K, T, R, V, 1.0) - bs.delta(S, K, T, R, V, -1.0), 1.0, atol=1e-12)
        self.assertTrue(np.all(bs.gamma(S, K, T, R, V) >= 0))
        self.assertTrue(np.all(bs.vega(S, K, T, R, V) >= 0))
        self.assertTrue(np.all(bs.theta(S, K, T, R, V, 1.0) < 0))          # a long call always decays
        atm = np.abs(np.log(S / K)) < 0.01
        self.assertTrue(np.all(bs.theta(S, K, T, R, V, CP)[atm] < 0))      # so does a put at the money

    def test_greeks_bundle_matches_the_single_functions(self):
        g = bs.greeks(S, K, T, R, V, CP)
        self.assertEqual(set(g), {"price", "delta", "gamma", "theta", "vega"})
        for name, want in (("price", bs.price(S, K, T, R, V, CP)), ("delta", bs.delta(S, K, T, R, V, CP)),
                           ("gamma", bs.gamma(S, K, T, R, V)), ("theta", bs.theta(S, K, T, R, V, CP)),
                           ("vega", bs.vega(S, K, T, R, V))):
            np.testing.assert_allclose(g[name], want, rtol=0, atol=1e-13, err_msg=name)
        one = bs.greeks(100.0, 105.0, 0.1, R, 0.25, -1.0)
        self.assertTrue(all(np.ndim(v) == 0 and np.isfinite(v) for v in one.values()))


class Edges(unittest.TestCase):
    HOUR = 1 / (365 * 24)       # the SPEC's floor on T

    def test_deep_in_and_out_of_the_money(self):
        for cp in (1.0, -1.0):
            itm, otm = (100.0, 20.0) if cp > 0 else (20.0, 100.0)
            g = bs.greeks(itm, otm, 0.1, R, 0.3, cp)       # S far through the strike
            self.assertAlmostEqual(float(g["price"]), cp * (itm - otm * np.exp(-R * 0.1)), places=9)
            self.assertAlmostEqual(float(g["delta"]), cp, places=9)
            g = bs.greeks(otm, itm, 0.1, R, 0.3, cp)       # S far short of it
            for name in ("price", "delta", "gamma", "theta", "vega"):
                self.assertAlmostEqual(float(g[name]), 0.0, places=9, msg=name)

    def test_tiny_T_is_finite(self):
        k = np.array([50.0, 99.0, 100.0, 101.0, 200.0])
        for cp in (1.0, -1.0):
            g = bs.greeks(100.0, k, self.HOUR, R, 0.4, cp)
            for name, v in g.items():
                self.assertTrue(np.all(np.isfinite(v)), name)
            np.testing.assert_allclose(g["price"][[0, 4]], np.maximum(cp * (100.0 - k[[0, 4]] * np.exp(-R * self.HOUR)), 0), atol=1e-9)
            self.assertTrue(-1 <= g["delta"].min() and g["delta"].max() <= 1)
        # at the money with an hour left: all gamma and decay, about half a delta
        g = bs.greeks(100.0, 100.0, self.HOUR, R, 0.4, 1.0)
        self.assertAlmostEqual(float(g["delta"]), 0.5, delta=0.01)
        self.assertGreater(float(g["gamma"]), 0.5)
        self.assertLess(float(g["theta"]), -1.0)


class Implied(unittest.TestCase):
    def test_round_trip(self):
        p = bs.price(S, K, T, R, V, CP)
        iv = bs.implied(p, S, K, T, R, CP)
        # only where the price carries information about the vol (time value well above rounding)
        ok = p - np.maximum(CP * (S - K * np.exp(-R * T)), 0) > 1e-4
        self.assertGreater(ok.sum(), 100)
        np.testing.assert_allclose(iv[ok], V[ok], atol=1e-6)

    def test_round_trip_tiny_T(self):
        t = Edges.HOUR
        k = np.array([99.5, 100.0, 100.5])
        for cp in (1.0, -1.0):
            iv = bs.implied(bs.price(100.0, k, t, R, 0.45, cp), 100.0, k, t, R, np.full(3, cp))
            np.testing.assert_allclose(iv, 0.45, atol=1e-5)

    def test_nan_when_no_vol_fits(self):
        k, cp, t = np.array([90.0, 90.0, 110.0, 100.0]), np.array([1.0, 1.0, -1.0, 1.0]), 0.25
        intrinsic = np.maximum(cp * (100.0 - k * np.exp(-R * t)), 0)
        p = np.array([intrinsic[0] - 0.5,       # below intrinsic
                      intrinsic[1],             # exactly intrinsic: no time value
                      np.nan,                   # no quote
                      99.9])                    # a call priced at almost the whole stock: beyond the 490% cap
        self.assertTrue(np.all(np.isnan(bs.implied(p, 100.0, k, t, R, cp))))
        self.assertTrue(np.isnan(bs.implied(np.array([0.0]), 100.0, np.array([120.0]), t, R, np.array([1.0]))[0]))

    def test_higher_price_higher_vol(self):
        p = bs.price(100.0, 105.0, 0.2, R, np.array([0.2, 0.3, 0.4]), 1.0)
        iv = bs.implied(p, 100.0, np.full(3, 105.0), 0.2, R, np.ones(3))
        self.assertTrue(iv[0] < iv[1] < iv[2])


if __name__ == "__main__":
    unittest.main()
