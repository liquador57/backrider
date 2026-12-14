"""Task 2: cursor stepping over real M1 times."""
import pandas as pd
import pytest

from replay.clock import clamp_jump, next_cursor, step
from replay.data import BarStore, from_epoch, to_epoch
from tests.replay_fixtures import write_years


@pytest.fixture
def store(tmp_path):
    write_years(tmp_path / "XAUUSD")
    return BarStore(tmp_path, spread_by_hour=())


def T(s):
    return to_epoch(pd.Timestamp(s))


def test_step_completes_partial_bar(store):
    cur, revealed, done = step(store, T("2014-12-30 14:37"), "H1")
    assert cur == T("2014-12-30 15:00") and not done
    assert revealed[0] == T("2014-12-30 14:37") and revealed[-1] == T("2014-12-30 14:59")
    assert len(revealed) == 23


def test_step_m1_reveals_one_bar(store):
    cur, revealed, _ = step(store, T("2014-12-30 14:37"), "M1")
    assert cur == T("2014-12-30 14:38") and revealed == [T("2014-12-30 14:37")]


def test_next_cursor_skips_weekend(store):
    fri_end = T("2015-01-03 00:00")                      # last Friday bar 23:59 revealed
    assert from_epoch(next_cursor(store, fri_end, "H1")) == pd.Timestamp("2015-01-05 01:00")
    cur, revealed, _ = step(store, fri_end, "H1")
    assert from_epoch(revealed[0]) == pd.Timestamp("2015-01-05 00:00")


def test_step_crosses_year_file(store):
    cur, revealed, _ = step(store, T("2014-12-31 23:30"), "H1")
    assert cur == T("2015-01-01 00:00") and len(revealed) == 30
    cur, revealed, _ = step(store, cur, "H1")
    assert cur == T("2015-01-01 01:00") and from_epoch(revealed[0]).year == 2015


def test_step_at_end_done(store):
    end = store.last + 60
    cur, revealed, done = step(store, end, "H1")
    assert done and cur == end and revealed == []
    assert next_cursor(store, end, "M1") is None


def test_step_n_bars(store):
    cur, revealed, _ = step(store, T("2014-12-30 10:00"), "M15", n=4)
    assert cur == T("2014-12-30 11:00") and len(revealed) == 60


def test_switch_tf_keeps_cursor(store):
    cur, _, _ = step(store, T("2014-12-30 10:13"), "H4")
    assert store.bars("M1", cur, 1)[-1]["time"] == cur - 60


def test_clamp_jump(store):
    assert clamp_jump(store, T("2015-01-03 12:00")) == T("2015-01-05 00:00")
    assert clamp_jump(store, T("2020-01-01")) == store.last + 60
