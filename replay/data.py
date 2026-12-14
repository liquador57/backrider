"""Bars from per-year M1 files, revealed only up to the replay cursor.

Times are epoch seconds of broker server wall time written as if UTC (chart time = broker clock).
cursor is exclusive: every M1 bar with open time < cursor is revealed. The bucket that contains
cursor-1 is partial and built only from revealed M1 bars.
"""
from collections import OrderedDict
from pathlib import Path

import numpy as np
import pandas as pd

TF: dict[str, int] = {"M1": 60, "M5": 300, "M15": 900, "M30": 1800, "H1": 3600, "H4": 14400, "D1": 86400,
                      "W1": 604800}
DEFAULT_ROOT = Path(__file__).resolve().parent.parent / "data" / "history" / "replay"
_COLS = ("o", "h", "l", "c", "s", "v")


def to_epoch(ts) -> int:
    return int(pd.Timestamp(ts).value // 1_000_000_000)


def from_epoch(sec: int) -> pd.Timestamp:
    return pd.Timestamp(int(sec), unit="s")


def bucket_start(sec, tf: str):
    """Bucket open on the server-midnight grid; W1 floors to Monday 00:00. Works on ints and int arrays."""
    if tf == "W1":
        day = sec // 86400
        return (day - (day + 3) % 7) * 86400          # 1970-01-01 was a Thursday
    n = TF[tf]
    return sec - sec % n


def _aggregate(t: np.ndarray, a: dict, tf: str) -> dict:
    """M1 arrays -> bucket arrays (time, o, h, l, c, s = spread at bucket's first M1, v)."""
    if len(t) == 0:
        return {"t": t, **{k: np.empty(0, np.float32) for k in _COLS}}
    b = bucket_start(t, tf)
    idx = np.flatnonzero(np.r_[True, b[1:] != b[:-1]])
    last = np.r_[idx[1:] - 1, len(t) - 1]
    return {"t": b[idx], "o": a["o"][idx], "h": np.maximum.reduceat(a["h"], idx),
            "l": np.minimum.reduceat(a["l"], idx), "c": a["c"][last], "s": a["s"][idx],
            "v": np.add.reduceat(a["v"].astype(np.float64), idx).astype(np.float32)}


def _merge_same_time(parts: list[dict]) -> dict:
    """Concatenate bucket arrays in time order, merging a bucket split across two year files (W1)."""
    parts = [p for p in parts if len(p["t"])]
    if not parts:
        return _aggregate(np.empty(0, np.int64), {}, "M1")
    out = {k: [parts[0][k]] for k in parts[0]}
    for p in parts[1:]:
        if out["t"][-1][-1] == p["t"][0]:              # same bucket continues in the next file
            j = 0
            out["h"][-1] = out["h"][-1].copy(); out["l"][-1] = out["l"][-1].copy()
            out["c"][-1] = out["c"][-1].copy(); out["v"][-1] = out["v"][-1].copy()
            out["h"][-1][-1] = max(out["h"][-1][-1], p["h"][j])
            out["l"][-1][-1] = min(out["l"][-1][-1], p["l"][j])
            out["c"][-1][-1] = p["c"][j]
            out["v"][-1][-1] = out["v"][-1][-1] + p["v"][j]
            p = {k: v[1:] for k, v in p.items()}
        for k in out:
            out[k].append(p[k])
    return {k: np.concatenate(v) for k, v in out.items()}


class BarStore:
    """Lazy per-year M1 store for one symbol. root/<symbol>/m1_<YYYY>.parquet."""

    def __init__(self, root: Path = DEFAULT_ROOT, symbol: str = "XAUUSD", cache_years: int = 4,
                 spread_by_hour=None):
        self.dir = Path(root) / symbol
        self.symbol = symbol
        self.cache_years = cache_years
        if spread_by_hour is None:
            from config import load
            spread_by_hour = getattr(load(), "COST_SPREAD_BY_HOUR", ())
        self.table = np.asarray(spread_by_hour, dtype=np.float32) if len(spread_by_hour) else None
        self.files = {int(p.stem.split("_")[1]): p for p in sorted(self.dir.glob("m1_*.parquet"))}
        self.years = sorted(self.files)
        self._m1: OrderedDict[int, dict] = OrderedDict()
        self._agg: dict[tuple[int, str], dict] = {}
        if self.years:
            self.first = int(self._year(self.years[0])["t"][0])
            self.last = int(self._year(self.years[-1])["t"][-1])
        else:
            self.first = self.last = 0

    # ------------------------------------------------------------------ loading
    def _year(self, y: int) -> dict:
        if y in self._m1:
            self._m1.move_to_end(y)
            return self._m1[y]
        df = pd.read_parquet(self.files[y])
        t = (df.index.asi8 // 1_000_000_000 if df.index.dtype == "datetime64[s]" else
             df.index.as_unit("s").asi8).astype(np.int64)
        a = {"t": t, "o": df["open"].to_numpy(np.float32), "h": df["high"].to_numpy(np.float32),
             "l": df["low"].to_numpy(np.float32), "c": df["close"].to_numpy(np.float32),
             "s": df["spread"].to_numpy(np.float32),
             "v": (df["volume"] if "volume" in df else pd.Series(0.0, index=df.index)).to_numpy(np.float32)}
        if self.table is not None:
            a["s"] = np.maximum(a["s"], self.table[(t // 3600) % 24])
        self._m1[y] = a
        while len(self._m1) > self.cache_years:
            old, _ = self._m1.popitem(last=False)
            for tf in ("M1", "M5", "M15", "M30", "H1"):    # big per-year aggregates follow the M1 LRU;
                self._agg.pop((old, tf), None)             # H4/D1/W1 are small and stay for levels
        return a

    def _agg_year(self, y: int, tf: str) -> dict:
        key = (y, tf)
        if key not in self._agg:
            a = self._year(y)
            self._agg[key] = a if tf == "M1" else _aggregate(a["t"], a, tf)
        return self._agg[key]

    def _year_of(self, sec: int) -> int:
        return from_epoch(sec).year

    # ------------------------------------------------------------------ queries
    def m1_arrays(self, start: int, end: int) -> dict:
        """M1 arrays with start <= t < end, across year files."""
        parts = []
        for y in self.years:
            if y < self._year_of(start) or y > self._year_of(max(end - 1, start)):
                continue
            a = self._year(y)
            i, j = np.searchsorted(a["t"], [start, end])
            if j > i:
                parts.append({k: v[i:j] for k, v in a.items()})
        if not parts:
            return {"t": np.empty(0, np.int64), **{k: np.empty(0, np.float32) for k in _COLS}}
        return {k: np.concatenate([p[k] for p in parts]) for k in parts[0]}

    def m1_between(self, start: int, end: int) -> pd.DataFrame:
        a = self.m1_arrays(start, end)
        return pd.DataFrame({"open": a["o"], "high": a["h"], "low": a["l"], "close": a["c"],
                             "spread": a["s"], "volume": a["v"]},
                            index=pd.to_datetime(a["t"], unit="s"))

    def m1_after(self, t: int, n: int) -> np.ndarray:
        out = []
        for y in self.years:
            if y < self._year_of(t):
                continue
            a = self._year(y)
            i = np.searchsorted(a["t"], t)
            out.append(a["t"][i:i + n - sum(len(x) for x in out)])
            if sum(len(x) for x in out) >= n:
                break
        return np.concatenate(out) if out else np.empty(0, np.int64)

    def bars(self, tf: str, cursor: int, count: int) -> list[dict]:
        if tf not in TF:
            raise ValueError(f"unknown timeframe {tf!r}")
        if not self.years or cursor <= self.first:
            return []
        b0 = int(bucket_start(cursor - 1, tf))
        partial = _aggregate(*(lambda a: (a["t"], a))(self.m1_arrays(b0, cursor)), tf) if tf != "M1" else \
            self.m1_arrays(b0, cursor)
        need = count - len(partial["t"])
        parts = []
        have = 0
        for y in reversed([y for y in self.years if y <= self._year_of(b0 if tf != "W1" else b0 + 6 * 86400)]):
            g = self._agg_year(y, tf)
            j = np.searchsorted(g["t"], b0)                 # complete buckets: time < b0
            if j:
                parts.append({k: v[:j] for k, v in g.items()})
                have += j
            if have > need + 1:                             # +1: a W1 bucket may be split across files
                break
        parts.reverse()
        full = _merge_same_time(parts + [partial])
        k = max(len(full["t"]) - count, 0)
        sl = {x: v[k:] for x, v in full.items()}
        if self.table is not None and tf != "M1":
            sl["s"] = np.maximum(sl["s"], self.table[(sl["t"] // 3600) % 24])
        return [{"time": int(t), "open": float(o), "high": float(h), "low": float(lo), "close": float(c),
                 "spread": float(s), "volume": float(v)}
                for t, o, h, lo, c, s, v in zip(sl["t"], sl["o"], sl["h"], sl["l"], sl["c"], sl["s"], sl["v"])]

    def levels(self, cursor: int, start: int, end: int) -> list[dict]:
        """Per server day in [start, end) that has begun before cursor: previous closed day/week high-low,
        this day's and week's first open (only if already revealed)."""
        lo_y, hi_y = self._year_of(start - 8 * 86400), self._year_of(min(end, cursor))
        ys = [y for y in self.years if lo_y <= y <= hi_y]
        d1 = _merge_same_time([self._agg_year(y, "D1") for y in ys])
        w1 = _merge_same_time([self._agg_year(y, "W1") for y in ys])
        out = []
        today = int(bucket_start(cursor - 1, "D1"))       # earlier days have fully passed: first bar revealed
        for i, day in enumerate(d1["t"]):
            day = int(day)
            if day < start or day >= end or day >= cursor:
                continue
            if day >= today:
                first_bar = self.m1_after(day, 1)
                if not len(first_bar) or first_bar[0] >= cursor:   # day's first bar not revealed yet
                    continue
            wk = int(bucket_start(day, "W1"))
            wi = np.searchsorted(w1["t"], wk)               # this week's bucket index
            prev_w = wi - 1 if wi > 0 and w1["t"][wi - 1] == wk - TF["W1"] else None
            out.append({"day": day,
                        "pdh": float(d1["h"][i - 1]) if i > 0 else None,
                        "pdl": float(d1["l"][i - 1]) if i > 0 else None,
                        "pwh": float(w1["h"][prev_w]) if prev_w is not None else None,
                        "pwl": float(w1["l"][prev_w]) if prev_w is not None else None,
                        "dopen": float(d1["o"][i]),
                        "wopen": float(w1["o"][wi]) if wi < len(w1["t"]) and w1["t"][wi] == wk else None})
        return out
