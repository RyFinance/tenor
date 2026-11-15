"""Settings in one place."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
DB = Path(os.environ.get("TENOR_DB", DATA / "tenor.db"))

# Liquid names with deep option markets
UNIVERSE = [
    "SPY", "QQQ", "IWM", "DIA", "GLD", "TLT",
    "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD", "AVGO", "NFLX",
    "JPM", "BAC", "XOM", "CVX", "UNH", "LLY", "COST", "WMT", "DIS", "BA", "INTC", "PLTR", "COIN", "MSTR",
]

ETFS = {"SPY", "QQQ", "IWM", "DIA", "GLD", "TLT"}      # no earnings dates

RATE = 0.04                 # risk-free rate when the 13-week T-bill yield cannot be read
RATE_RANGE = (0.0, 0.12)    # a T-bill yield is clamped into this; far outside it is treated as a bad print
FETCH_DTE = (1, 190)        # expiries downloaded: term structures reach about six months
PICK_DTE = (8, 45)          # expiries that can be picked on the main board
SHOT_DTE = (1, 45)          # expiries listed as long shots

# boards: main (8-45 days) and weeklies (expiring within a week)
BOARDS = {
    "top": {"dte": (8, 45), "min_ask": 0.30, "max_spread": 0.12, "delta": (0.12, 0.60), "pick": "pick", "base": "base"},
    "weekly": {"dte": (1, 7), "min_ask": 0.10, "max_spread": 0.15, "delta": (0.10, 0.60), "pick": "wpick", "base": "wbase"},
}
LATEST = DATA / "latest.json"   # vol board, screener, long shots and flow from the last refresh
EARNINGS = DATA / "earnings.json"   # next earnings dates, asked for once a day
EARNINGS_HOURS = 24
FLOW_N, FLOW_MIN_VOL = 250, 50  # most active contracts kept, and the volume a contract needs to be one
TRAIL_N = 12                    # refreshes shown in a pick's rank trail
IV_MIN_DAYS = 20                # sessions of stored IV before a rank or percentile is quoted
TOP_N = 10
MAX_PER_TICKER = 2
BASELINE_N = 20             # random same-filter contracts tracked beside each week's list

# a contract must pass all of these to be ranked
MAX_EDGE = 0.15             # edges above this are flagged "check the quote" and kept off the boards
MIN_OI = 100
MAX_SPREAD = 0.12           # (ask - bid) / mid
MIN_ASK = 0.30
DELTA_RANGE = (0.12, 0.60)  # absolute delta

LOCK_HOUR, LOCK_MIN = 9, 45     # Monday, New York time
LIVE_EVERY_MIN = 60             # live ranking refresh while the market is open
IDLE_EVERY_MIN = 360            # outside market hours
