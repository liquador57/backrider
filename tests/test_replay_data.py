"""Task 1: bars from M1 up to the cursor (partial last bucket), lazy per-year store, levels."""
import time
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from feeds.mt5_data import resample
from replay.data import TF, BarStore, bucket_start, from_epoch, to_epoch
from tests.replay_fixtures import write_years

REAL = Path(__file__).resolve().parent.parent / "data" / "history" / "replay" / "XAUUSD"


@pytest.fixture
def m1_and_store(tmp_path):
    df = write_years(tmp_path / "XAUUSD")
    return df, BarStore(tmp_path, spread_by_hour=())


def T(s):
    return to_epoch(pd.Timestamp(s))


def test_bucket_start_grid():
    t = T("2025-03-12 14:37")
    assert from_epoch(bucket_start(t, "H4")) == pd.Timestamp("2025-03-12 12:00")
    assert from_epoch(bucket_start(t, "D1")) == pd.Timestamp("2025-03-12 00:00")
    assert from_epoch(bucket_start(t, "W1")) == pd.Timestamp("2025-03-10 00:00")    # Monday
    assert TF["W1"] == 604800


def test_partial_bucket_excludes_future(m1_and_store):
    df, store = m1_and_store
    cur = T("2014-12-30 14:37")
    last = store.bars("H1", cur, 10)[-1]
    assert last["time"] == T("2014-12-30 14:00")
    m = df.loc["2014-12-30 14:00":"2014-12-30 14:36"]
    assert last["high"] == pytest.approx(float(m["high"].max()))
    assert last["low"] == pytest.approx(float(m["low"].min()))
    assert last["close"] == pytest.approx(float(m["close"].iloc[-1]))


def test_partial_bucket_across_year_files(m1_and_store):
    df, store = m1_and_store
    cur = T("2015-01-01 01:37")
    w = store.bars("W1", cur, 5)
    assert len(w) == 1 and w[0]["time"] == T("2014-12-29")
    m = df.loc["2014-12-29":"2015-01-01 01:36"]
    assert w[0]["high"] == pytest.approx(float(m["high"].max()))
    assert w[0]["open"] == pytest.approx(float(m["open"].iloc[0]))
    assert w[0]["close"] == pytest.approx(float(m["close"].iloc[-1]))
    assert w[0]["volume"] == pytest.approx(float(m["volume"].sum()))


def test_closed_buckets_match_resample(m1_and_store):
    df, store = m1_and_store
    cur = T("2015-01-05 10:00")
    bars = store.bars("H1", cur, 10_000)
    ref = resample(df.loc[:"2015-01-05 09:59"].astype(float), "1h")
    assert len(bars) == len(ref)
    got = pd.DataFrame(bars).set_index("time")
    for col in ("open", "high", "low", "close"):
        assert np.allclose(got[col].to_numpy(), ref[col].to_numpy(), atol=1e-3)
    assert list(got.index) == [to_epoch(t) for t in ref.index]


def test_bars_count_spans_years(m1_and_store):
    _, store = m1_and_store
    bars = store.bars("M15", T("2015-01-01 02:00"), 200)
    assert len(bars) == 200
    assert from_epoch(bars[0]["time"]).year == 2014 and from_epoch(bars[-1]["time"]).year == 2015
    assert all(b["time"] < T("2015-01-01 02:00") for b in bars)


def test_cursor_before_data_returns_empty(m1_and_store):
    _, store = m1_and_store
    assert store.bars("H1", T("2014-01-01"), 10) == []


def test_levels_use_closed_days_only(m1_and_store):
    df, store = m1_and_store
    cur = T("2015-01-02 10:00")
    lv = store.levels(cur, T("2015-01-01"), T("2015-01-07"))
    assert [from_epoch(x["day"]) for x in lv] == [pd.Timestamp("2015-01-01"), pd.Timestamp("2015-01-02")]
    jan2 = lv[-1]
    jan1 = df.loc["2015-01-01"]
    assert jan2["pdh"] == pytest.approx(float(jan1["high"].max()))
    assert jan2["pdl"] == pytest.approx(float(jan1["low"].min()))
    assert jan2["dopen"] == pytest.approx(float(df.loc["2015-01-02"]["open"].iloc[0]))
    assert jan2["pwh"] is None                       # week of Dec 22 has no data
    assert jan2["wopen"] == pytest.approx(float(df["open"].iloc[0]))


def test_volume_sums(m1_and_store):
    df, store = m1_and_store
    h = store.bars("H1", T("2014-12-30 05:00"), 1)[0]
    assert h["volume"] == pytest.approx(float(df.loc["2014-12-30 04:00":"2014-12-30 04:59"]["volume"].sum()))


def test_spread_table_applied(tmp_path):
    write_years(tmp_path / "XAUUSD")
    table = tuple([1.0] * 24)
    store = BarStore(tmp_path, spread_by_hour=table)
    assert store.bars("M1", T("2014-12-30 05:00"), 1)[0]["spread"] == pytest.approx(1.0)
    assert float(store.m1_between(T("2014-12-30 05:00"), T("2014-12-30 05:03"))["spread"].min()) == pytest.approx(1.0)


def test_m1_after_crosses_gap(m1_and_store):
    _, store = m1_and_store
    nxt = store.m1_after(T("2015-01-03 00:00"), 2)
    assert [from_epoch(int(x)) for x in nxt] == [pd.Timestamp("2015-01-05 00:00"), pd.Timestamp("2015-01-05 00:01")]


@pytest.mark.skipif(not any(REAL.glob("m1_*.parquet")), reason="real replay history not built yet")
def test_bars_fast():
    store = BarStore(REAL.parent)
    mid = (store.first + store.last) // 2
    for tf in ("M1", "W1"):
        store.bars(tf, mid, 1500)                    # warm
        t0 = time.perf_counter()
        store.bars(tf, mid, 1500)
        assert time.perf_counter() - t0 < 0.2, tf


def test_aggregate_cache_is_bounded(tmp_path):
    df = write_years(tmp_path / "XAUUSD")
    # add a third year so the LRU of 2 has to evict
    third = df.copy()
    third.index = third.index + pd.DateOffset(years=2)
    third.to_parquet(tmp_path / "XAUUSD" / "m1_2016.parquet")
    store = BarStore(tmp_path, cache_years=2, spread_by_hour=())
    for y in ("2014-12-31", "2015-01-02", "2016-12-31", "2017-01-03"):
        for tf in ("M1", "M15", "H1"):
            store.bars(tf, T(y), 50)
    years_m1_h1 = {y for (y, tf) in store._agg if tf in ("M1", "M5", "M15", "M30", "H1")}
    assert len(years_m1_h1) <= 2
