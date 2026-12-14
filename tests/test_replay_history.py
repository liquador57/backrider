"""Task 0: per-year replay history built from cached Dukascopy daily M1 files (no network)."""
import importlib.util
import lzma
from pathlib import Path

import numpy as np
import pandas as pd

from feeds.history import build_parquet

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("build_replay_history", ROOT / "scripts" / "build_replay_history.py")
brh = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(brh)

DT = np.dtype([("t", ">i4"), ("o", ">i4"), ("c", ">i4"), ("l", ">i4"), ("h", ">i4"), ("v", ">f4")])


def _blob(minutes, price=2000.0, vol=1.5):
    """Dukascopy daily candle file: one record per minute offset (seconds from UTC midnight)."""
    a = np.zeros(len(minutes), dtype=DT)
    a["t"] = [m * 60 for m in minutes]
    p = int(price * 1000)
    a["o"], a["c"], a["l"], a["h"] = p, p + 100, p - 200, p + 300
    a["v"] = vol
    return lzma.compress(a.tobytes())


def _write_day(raw: Path, day: str, minutes, price=2000.0, vol=1.5, ask_offset=0.3):
    y = day[:4]
    (raw / y).mkdir(parents=True, exist_ok=True)
    (raw / y / f"{day}_BID.bi5").write_bytes(_blob(minutes, price, vol))
    (raw / y / f"{day}_ASK.bi5").write_bytes(_blob(minutes, price + ask_offset, vol))


def test_build_years_splits_by_server_year(tmp_path):
    raw = tmp_path / "raw"
    # 2014-12-31 UTC 21:00-22:59 = NY 16:00-17:59 = server 23:00 Dec 31 .. 00:59 Jan 1 (winter: UTC-5, server NY+7)
    _write_day(raw, "2014-12-31", range(21 * 60, 23 * 60))
    out = tmp_path / "out"
    rows = brh.build_years(raw, out, [2014, 2015])
    a, b = pd.read_parquet(out / "m1_2014.parquet"), pd.read_parquet(out / "m1_2015.parquet")
    assert rows == {2014: 60, 2015: 60}
    assert a.index.max() == pd.Timestamp("2014-12-31 23:59")
    assert b.index.min() == pd.Timestamp("2015-01-01 00:00")


def test_volume_and_spread_kept(tmp_path):
    raw = tmp_path / "raw"
    _write_day(raw, "2015-03-03", range(600, 660), vol=2.5, ask_offset=0.4)
    brh.build_years(raw, tmp_path / "out", [2015])
    df = pd.read_parquet(tmp_path / "out" / "m1_2015.parquet")
    assert list(df.columns) == ["open", "high", "low", "close", "spread", "volume"]
    assert all(str(t) == "float32" for t in df.dtypes)
    assert np.allclose(df["volume"], 2.5) and np.allclose(df["spread"], 0.4, atol=1e-3)


def test_backtest_parquet_unchanged(tmp_path):
    raw = tmp_path / "raw"
    _write_day(raw, "2015-03-03", range(600, 610))
    df = build_parquet(raw, tmp_path / "x.parquet")
    assert list(df.columns) == ["open", "high", "low", "close", "spread"]


def test_seed_from_frame_fills_missing_years_only(tmp_path):
    out = tmp_path / "out"
    out.mkdir()
    idx = pd.DatetimeIndex(["2021-06-01 10:00", "2021-06-01 10:01", "2022-03-01 09:00"])
    df = pd.DataFrame({"open": 1.0, "high": 2.0, "low": 0.5, "close": 1.5, "spread": 0.2}, index=idx)
    pd.DataFrame({c: [9.0] for c in brh.COLS}, index=pd.DatetimeIndex(["2022-01-03"])).astype("float32") \
        .to_parquet(out / "m1_2022.parquet")                         # an existing (Dukascopy) year stays
    rows = brh.seed_from_frame(df, out)
    assert rows == {2021: 2}
    a = pd.read_parquet(out / "m1_2021.parquet")
    assert list(a.columns) == brh.COLS and float(a["volume"].sum()) == 0.0 and str(a["open"].dtype) == "float32"
    assert float(pd.read_parquet(out / "m1_2022.parquet")["open"].iloc[0]) == 9.0


def test_first_available_year_uses_probe():
    seen = []

    def probe(year, month):
        seen.append((year, month))
        return year >= 2003

    assert brh.first_available_year(probe=probe, start=2000) == 2003
    assert (2002, 10) in seen          # all four probe months of an empty year were tried
