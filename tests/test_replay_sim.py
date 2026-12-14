"""Task 8: M1 trade simulator with spread, partial closes and multi-TP."""
import numpy as np
import pandas as pd
import pytest

from replay import sim
from replay.data import BarStore, to_epoch


def T(s):
    return to_epoch(pd.Timestamp(s))


def make_store(tmp_path, bars, spread=0.2):
    """bars: list of (time, o, h, l, c). Writes one year file and returns a store with no spread table."""
    idx = pd.DatetimeIndex([b[0] for b in bars])
    df = pd.DataFrame({"open": [b[1] for b in bars], "high": [b[2] for b in bars], "low": [b[3] for b in bars],
                       "close": [b[4] for b in bars], "spread": spread, "volume": 1.0}, index=idx).astype("float32")
    root = tmp_path / "h"
    (root / "XAUUSD").mkdir(parents=True)
    df.to_parquet(root / "XAUUSD" / f"m1_{idx[0].year}.parquet")
    return BarStore(root, spread_by_hour=())


@pytest.fixture(autouse=True)
def no_slip(monkeypatch):
    monkeypatch.setattr(sim, "SLIPPAGE", 0.0)
    monkeypatch.setattr(sim, "minute_points", lambda *a, **k: None)     # 4-point paths only, unless a test overrides


def state():
    return {"orders": [], "positions": [], "trades": []}


def epochs(store, a, b):
    return [int(x) for x in store.m1_arrays(T(a), T(b))["t"]]


BARS = [("2015-03-02 10:00", 2000, 2001, 1999, 2000.5),
        ("2015-03-02 10:01", 2000.5, 2004, 2000, 2003),      # up
        ("2015-03-02 10:02", 2003, 2003.5, 1994, 1995),      # down hard
        ("2015-03-02 10:03", 1995, 2020, 1995, 2018)]        # up hard


def test_market_buy_fills_at_ask_plus_slip(tmp_path, monkeypatch):
    store = make_store(tmp_path, BARS)
    monkeypatch.setattr(sim, "SLIPPAGE", 0.05)
    s = state()
    ev = sim.place(s, {"side": "buy", "type": "market", "sl": 1990, "tps": [{"price": 2010, "pct": 100}], "risk_pct": 1},
                   store, T("2015-03-02 10:01"), 10000)
    assert ev[0]["type"] == "fill"
    pos = s["positions"][0]
    assert pos["entry"] == pytest.approx(2000.5 + 0.2 + 0.05)      # last close (bid) + spread + slippage
    assert pos["lots"] == pytest.approx(0.09)                      # 100 / (10.75 * 100) = 0.093 -> 0.09


def test_buy_sl_on_bid_sell_sl_on_ask(tmp_path):
    store = make_store(tmp_path, BARS)
    s = state()
    sim.place(s, {"side": "buy", "type": "market", "sl": 1996, "tps": [], "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    sim.place(s, {"side": "sell", "type": "market", "sl": 2003.6, "tps": [], "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:03"), 10000)
    reasons = {t["side"]: (t["reason_final"], t["exit_avg"]) for t in s["trades"]}
    assert reasons["buy"] == ("sl", pytest.approx(1996))           # bid touched 1994
    assert reasons["sell"] == ("sl", pytest.approx(2003.6))        # ask = 2003.5 + 0.2 >= 2003.6
    assert s["positions"] == []


def test_fill_tp1_then_sl_same_bar(tmp_path):
    # one bar: open 2000 -> low 1995 (limit buy fills at 1997 ask) -> high 2010 (TP1 2006 half) -> close 1990?? path order:
    bars = [("2015-03-02 10:00", 2000, 2000, 2000, 2000),
            ("2015-03-02 10:01", 2000, 2010, 1990, 1991)]           # 4-point path: open, near (low 1990? tie rule), far, close
    store = make_store(tmp_path, bars)
    s = state()
    sim.place(s, {"side": "buy", "type": "limit", "price": 1997, "sl": 1992, "tps": [{"price": 2006, "pct": 50}],
                  "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    ev = sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:02"), 10000)
    # path [2000, 1990 (near: |2000-1990| == |2010-2000| tie -> low first), 2010, 1991]
    # leg 2000->1990: ask 2000.2->1990.2 crosses 1997 -> fill at 1997; bid continues down to 1990 -> SL 1992 hits first!
    t = s["trades"][0]
    assert [p["reason"] for p in t["partials"]] == ["sl"]
    assert t["r"] == pytest.approx(-1.0, abs=0.02)
    assert [e["type"] for e in ev] == ["fill", "close"]


def test_fill_tp1_then_sl_same_bar_up_first(tmp_path):
    bars = [("2015-03-02 10:00", 2000, 2000, 2000, 2000),
            ("2015-03-02 10:01", 1998, 2010, 1990, 1991)]           # near = high? |1998-2010|=12 vs |1998-1990|=8 -> low first
    store = make_store(tmp_path, bars)
    s = state()
    sim.place(s, {"side": "buy", "type": "limit", "price": 1997, "sl": 1985, "tps": [{"price": 2006, "pct": 50}],
                  "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    # path [1998, 1990, 2010, 1991]: fill 1997 on the way down, TP1 2006 on the way up (50%), then down to 1991 (SL 1985 not hit)
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:02"), 10000)
    pos = s["positions"][0]
    assert [p["reason"] for p in pos["partials"]] == ["tp1"]
    assert pos["lots_open"] == pytest.approx(pos["lots"] - pos["partials"][0]["lots"])


def test_three_tps_round_lots_down_last_takes_rest(tmp_path):
    store = make_store(tmp_path, BARS)
    s = state()
    sim.place(s, {"side": "buy", "type": "market", "sl": 1990.7,
                  "tps": [{"price": 2002, "pct": 33}, {"price": 2010, "pct": 33}, {"price": 2015, "pct": 34}],
                  "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    lots = s["positions"][0]["lots"]
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:04"), 10000)
    t = s["trades"][0]
    got = [p["lots"] for p in t["partials"]]
    assert [p["reason"] for p in t["partials"]] == ["tp1", "tp2", "tp3"]
    assert got[0] == pytest.approx(np.floor(lots * 33 + 1e-9) / 100)
    assert sum(got) == pytest.approx(lots)


def test_manual_partial_then_be_then_be_hit(tmp_path):
    store = make_store(tmp_path, BARS)
    s = state()
    sim.place(s, {"side": "buy", "type": "market", "sl": 1980, "tps": [], "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    pid = s["positions"][0]["id"]
    entry = s["positions"][0]["entry"]                               # 2000.7 (ask)
    with pytest.raises(sim.OrderError, match="breakeven"):           # bid 2000.5 < entry: SL would be through the market
        sim.move_to_be(s, pid, 0.0, store, T("2015-03-02 10:01"))
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:02"), 10000)   # up to 2003
    cur = T("2015-03-02 10:02")
    ev = sim.close_partial(s, pid, 50, store, cur)
    assert ev["type"] == "partial" and ev["reason"] == "manual"
    sim.move_to_be(s, pid, 0.0, store, cur)
    assert s["positions"][0]["sl"] == pytest.approx(entry)
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:02", "2015-03-02 10:03"), 10000)   # drops to 1994: BE hit
    t = s["trades"][0]
    assert [p["reason"] for p in t["partials"]] == ["manual", "sl"]
    assert t["partials"][1]["price"] == pytest.approx(entry)        # stopped at breakeven, no gap


def test_be_on_sell_checks_ask(tmp_path):
    store = make_store(tmp_path, BARS, spread=0.2)
    s = state()
    sim.place(s, {"side": "sell", "type": "market", "sl": 2010, "risk_pct": 1}, store, T("2015-03-02 10:02"), 10000)
    pid = s["positions"][0]["id"]
    entry = s["positions"][0]["entry"]                               # 2003 (bid)
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:02", "2015-03-02 10:03"), 10000)   # down to 1995
    cur = T("2015-03-02 10:03")                                      # ask 1995.2
    with pytest.raises(sim.OrderError, match="breakeven"):
        sim.move_to_be(s, pid, 8.0, store, cur)                     # SL 1995 is below the ask: through the market
    sim.move_to_be(s, pid, 1.0, store, cur)                         # SL 2002: locks $1 in
    assert s["positions"][0]["sl"] == pytest.approx(entry - 1.0)


def test_gap_fills_at_leg_start(tmp_path):
    bars = [("2015-03-02 10:00", 2000, 2000, 2000, 2000),
            ("2015-03-02 10:05", 1980, 1985, 1979, 1984)]           # gaps below the stop
    store = make_store(tmp_path, bars)
    s = state()
    sim.place(s, {"side": "buy", "type": "market", "sl": 1990, "tps": [], "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:06"), 10000)
    assert s["trades"][0]["exit_avg"] == pytest.approx(1980)


def test_reject_bad_orders(tmp_path):
    store = make_store(tmp_path, BARS)
    s = state()
    cur = T("2015-03-02 10:01")
    bad = [{"side": "buy", "type": "market", "sl": None, "tps": [], "risk_pct": 1},
           {"side": "buy", "type": "market", "sl": 2005, "tps": [], "risk_pct": 1},
           {"side": "buy", "type": "market", "sl": 1990, "tps": [{"price": 1995, "pct": 100}], "risk_pct": 1},
           {"side": "buy", "type": "market", "sl": 1990, "tps": [{"price": 2010, "pct": 60}, {"price": 2020, "pct": 60}], "risk_pct": 1},
           {"side": "buy", "type": "market", "sl": 1999.9, "tps": [], "risk_pct": 0.0001},
           {"side": "buy", "type": "limit", "price": None, "sl": 1990, "tps": [], "risk_pct": 1}]
    for o in bad:
        with pytest.raises(sim.OrderError):
            sim.place(s, o, store, cur, 10000)
    assert s == state()


def test_clean_stop_is_minus_one_r(tmp_path):
    store = make_store(tmp_path, BARS, spread=0.0)
    s = state()
    sim.place(s, {"side": "buy", "type": "market", "sl": 1996, "tps": [], "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:03"), 10000)
    t = s["trades"][0]
    assert t["r"] == pytest.approx(-1.0)
    assert t["pnl"] == pytest.approx(-(2000.5 - 1996) * t["lots"] * 100)


def test_tick_path_used_when_cached(tmp_path, monkeypatch):
    calls = []

    def fake(bar_open, o, h, l, c, fetch=False):
        calls.append(fetch)
        return [o, h, l, c]                                       # high first, against the 4-point default

    monkeypatch.setattr(sim, "minute_points", fake)
    bars = [("2015-03-02 10:00", 2000, 2000, 2000, 2000), ("2015-03-02 10:01", 2000, 2010, 1990, 2000)]
    store = make_store(tmp_path, bars, spread=0.0)
    s = state()
    sim.place(s, {"side": "buy", "type": "market", "sl": 1995, "tps": [{"price": 2005, "pct": 100}], "risk_pct": 1},
              store, T("2015-03-02 10:01"), 10000)
    sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:02"), 10000)
    assert calls == [False]
    assert s["trades"][0]["reason_final"] == "tp1"


def test_cancel_and_modify(tmp_path):
    store = make_store(tmp_path, BARS)
    s = state()
    sim.place(s, {"side": "buy", "type": "limit", "price": 1990, "sl": 1985, "tps": [], "risk_pct": 1}, store,
              T("2015-03-02 10:01"), 10000)
    oid = s["orders"][0]["id"]
    sim.modify(s, oid, price=1991)
    assert s["orders"][0]["price"] == 1991
    with pytest.raises(sim.OrderError):
        sim.modify(s, oid, sl=1995)                                # SL above a buy entry
    ev = sim.cancel(s, oid)
    assert ev["type"] == "cancel" and s["orders"] == []


# ------------------------------------------------------------------ final review fixes
def test_gap_fill_near_sl_uses_planned_risk(tmp_path, monkeypatch):
    monkeypatch.setattr(sim, "SLIPPAGE", 0.1)
    bars = [("2015-03-06 23:58", 2010, 2010, 2010, 2010), ("2015-03-06 23:59", 2010, 2010, 2010, 2010),
            ("2015-03-09 01:00", 1994.71, 1994.8, 1990, 1991)]
    store = make_store(tmp_path, bars, spread=0.3)
    s = state()
    sim.place(s, {"side": "buy", "type": "limit", "price": 2000, "sl": 1995, "tps": [{"price": 2010, "pct": 100}],
                  "risk_pct": 1}, store, T("2015-03-07 00:00"), 10000)
    sim.on_bars(s, store, epochs(store, "2015-03-09 01:00", "2015-03-09 01:01"), 10000)
    t = s["trades"][0]
    assert t["risk_usd"] == pytest.approx(t["lots"] * 5 * 100)          # planned: |2000 - 1995|
    assert t["r"] == pytest.approx(t["pnl"] / (t["lots"] * 500))
    assert -0.2 < t["r"] < 0


def test_buy_stop_fill_tp1_then_sl_same_bar(tmp_path):
    bars = [("2015-03-02 10:00", 2000, 2000, 2000, 2000),
            ("2015-03-02 10:01", 2001, 2010, 1990, 1991)]             # near = low? |2001-2010|=9 vs 11 -> high first
    store = make_store(tmp_path, bars, spread=0.0)
    s = state()
    sim.place(s, {"side": "buy", "type": "stop", "price": 2003, "sl": 1998, "tps": [{"price": 2008, "pct": 50}],
                  "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    ev = sim.on_bars(s, store, epochs(store, "2015-03-02 10:01", "2015-03-02 10:02"), 10000)
    assert [(e["type"], e.get("reason")) for e in ev] == [("fill", None), ("partial", "tp1"), ("close", "sl")]


def test_modify_after_be_checks_against_market(tmp_path):
    store = make_store(tmp_path, BARS, spread=0.2)
    s = state()
    sim.place(s, {"side": "buy", "type": "market", "sl": 1990, "tps": [{"price": 2030, "pct": 100}], "risk_pct": 1},
              store, T("2015-03-02 10:01"), 10000)                     # entry 2000.7
    pid = s["positions"][0]["id"]
    cur = T("2015-03-02 10:04")                                         # last close 2018 (bid)
    sim.move_to_be(s, pid, 0.0, store, cur)
    sim.modify(s, pid, tps=[{"price": 2040, "pct": 100}], store=store, cursor=cur)    # TP edit after BE: ok
    sim.modify(s, pid, sl=2010, store=store, cursor=cur)                # SL into profit, below bid: ok
    assert s["positions"][0]["sl"] == 2010
    with pytest.raises(sim.OrderError):
        sim.modify(s, pid, sl=2019, store=store, cursor=cur)            # above the bid: would be through the market
    with pytest.raises(sim.OrderError):
        sim.modify(s, pid, tps=[{"price": 2017, "pct": 100}], store=store, cursor=cur)


def test_market_order_rejected_while_market_closed(tmp_path):
    bars = [("2015-03-06 23:59", 2010, 2010, 2010, 2010), ("2015-03-09 01:00", 1994, 1995, 1990, 1991)]
    store = make_store(tmp_path, bars)
    with pytest.raises(sim.OrderError, match="closed"):
        sim.place(state(), {"side": "buy", "type": "market", "sl": 2000, "tps": [], "risk_pct": 1}, store,
                  T("2015-03-07 00:00"), 10000)
    s = state()                                                         # pending orders are fine over the weekend
    sim.place(s, {"side": "buy", "type": "limit", "price": 2005, "sl": 2000, "tps": [], "risk_pct": 1}, store,
              T("2015-03-07 00:00"), 10000)
    assert len(s["orders"]) == 1


def test_modify_pending_checks_market_when_given(tmp_path):
    store = make_store(tmp_path, BARS)
    s = state()
    cur = T("2015-03-02 10:01")                                     # last bid 2000.5, ask 2000.7
    sim.place(s, {"side": "sell", "type": "stop", "price": 1999, "sl": 2002, "risk_pct": 1}, store, cur, 10000)
    oid = s["orders"][0]["id"]
    with pytest.raises(sim.OrderError, match="wrong side of the market"):
        sim.modify(s, oid, price=2001.5, store=store, cursor=cur)      # sell stop above bid
    sim.modify(s, oid, price=1998, store=store, cursor=cur)
    assert s["orders"][0]["price"] == 1998


def test_move_to_be_rejects_non_finite(tmp_path):
    store = make_store(tmp_path, BARS)
    s = state()
    sim.place(s, {"side": "buy", "type": "market", "sl": 1990, "risk_pct": 1}, store, T("2015-03-02 10:01"), 10000)
    pid = s["positions"][0]["id"]
    for off in (float("nan"), float("inf")):
        with pytest.raises(sim.OrderError):
            sim.move_to_be(s, pid, off)
    assert s["positions"][0]["sl"] == 1990
