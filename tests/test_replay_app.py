"""Replay app API (Flask test client on the tiny fixture history)."""
import pandas as pd
import pytest

from replay.app import create_app
from replay.data import BarStore, to_epoch
from tests.replay_fixtures import write_years


def T(s):
    return to_epoch(pd.Timestamp(s))


@pytest.fixture
def client(tmp_path):
    write_years(tmp_path / "hist" / "XAUUSD")
    store = BarStore(tmp_path / "hist", spread_by_hour=())
    app = create_app(store, tmp_path / "replaydata")
    app.testing = True
    return app.test_client()


@pytest.fixture
def sid(client):
    r = client.post("/api/sessions", json={"name": "t", "start": T("2014-12-30 14:37"), "balance": 10000,
                                           "risk_pct": 1.0})
    assert r.status_code == 200
    return r.get_json()["id"]


def test_meta(client):
    m = client.get("/api/meta").get_json()
    assert m["symbol"] == "XAUUSD" and "W1" in m["timeframes"] and m["first"] < m["last"]


def test_create_session_clamps_start(client, sid):
    s = client.get(f"/api/sessions/{sid}").get_json()
    assert s["cursor"] == T("2014-12-30 14:37") and s["tf"] == "M15"
    assert [x["id"] for x in client.get("/api/sessions").get_json()] == [sid]


def test_bars_never_past_cursor(client, sid):
    far = T("2015-01-06 12:00")
    r = client.get(f"/api/sessions/{sid}/bars?tf=M1&count=50&cursor={far}").get_json()
    assert r["cursor"] == T("2014-12-30 14:37")
    assert len(r["bars"]) == 50 and all(b["time"] < r["cursor"] for b in r["bars"])


def test_step_then_bars(client, sid):
    r = client.post(f"/api/sessions/{sid}/step", json={"tf": "H1", "n": 1}).get_json()
    assert r["cursor"] == T("2014-12-30 15:00") and r["done"] is False and r["events"] == []
    bars = client.get(f"/api/sessions/{sid}/bars?tf=M1&count=1").get_json()["bars"]
    assert bars[-1]["time"] == T("2014-12-30 14:59")


def test_step_returns_view_bars(client, sid):
    r = client.post(f"/api/sessions/{sid}/step", json={"tf": "M5", "n": 1, "view": "M15"}).get_json()
    same = client.get(f"/api/sessions/{sid}/bars?tf=M15&count=3").get_json()["bars"]
    assert r["bars"] == same and len(same) == 3
    assert all(b["time"] < r["cursor"] for b in r["bars"])        # nothing past the cursor
    assert "bars" not in client.post(f"/api/sessions/{sid}/step", json={"tf": "M5", "view": "X"}).get_json()


def test_tf_switch_keeps_cursor(client, sid):
    client.post(f"/api/sessions/{sid}/step", json={"tf": "M5", "n": 3})
    cur = client.get(f"/api/sessions/{sid}").get_json()["cursor"]
    assert client.post(f"/api/sessions/{sid}/tf", json={"tf": "H4"}).status_code == 200
    s = client.get(f"/api/sessions/{sid}").get_json()
    assert s["tf"] == "H4" and s["cursor"] == cur
    last = client.get(f"/api/sessions/{sid}/bars?tf=H4&count=2").get_json()["bars"][-1]
    assert last["time"] == T("2014-12-30 12:00")


def test_unknown_tf_400(client, sid):
    assert client.get(f"/api/sessions/{sid}/bars?tf=M7").status_code == 400
    assert client.post(f"/api/sessions/{sid}/tf", json={"tf": "X"}).status_code == 400
    assert client.post(f"/api/sessions/{sid}/step", json={"tf": "X"}).status_code == 400


def test_unknown_session_404(client):
    assert client.get("/api/sessions/nope/bars?tf=M1").status_code == 404
    assert client.get("/api/sessions/..%2F..%2Fx").status_code == 404


def test_page_served(client):
    r = client.get("/")
    assert r.status_code == 200 and b"lightweight-charts@5.2.1" in r.data


def _trend(**kw):
    d = {"id": "d1", "type": "trend", "points": [{"t": 1, "p": 1200.0}, {"t": 61, "p": 1201.5}],
         "style": {"color": "#d4a017"}, "locked": False, "hidden": False, "tfs": None}
    d.update(kw)
    return d


def test_put_drawings_roundtrip(client, sid):
    r = client.put(f"/api/sessions/{sid}/drawings", json=[_trend()])
    assert r.status_code == 200
    assert client.get(f"/api/sessions/{sid}").get_json()["drawings"][0]["points"][1]["p"] == 1201.5


def test_put_drawings_rejects_bad_anchor_count(client, sid):
    assert client.put(f"/api/sessions/{sid}/drawings", json=[_trend(points=[{"t": 1, "p": 1}])]).status_code == 400
    assert client.put(f"/api/sessions/{sid}/drawings", json=[_trend(type="nope")]).status_code == 400


def test_put_drawings_rejects_nan(client, sid):
    bad = '[{"id":"d1","type":"hline","points":[{"t":1,"p":NaN}]}]'
    r = client.put(f"/api/sessions/{sid}/drawings", data=bad, content_type="application/json")
    assert r.status_code == 400


def test_templates_roundtrip(client):
    assert client.get("/api/templates").get_json() == []
    tpl = [{"id": "t1", "name": "Red trend", "type": "trend", "style": {"color": "#ff0000", "width": 2}}]
    assert client.put("/api/templates", json=tpl).status_code == 200
    assert client.get("/api/templates").get_json() == tpl
    assert client.put("/api/templates", json=[{"name": "x"}]).status_code == 400


def test_position_drawing_saves(client, sid):
    d = _trend(type="long", points=[{"t": 1, "p": 2000}, {"t": 601, "p": 1995}, {"t": 601, "p": 2015}])
    assert client.put(f"/api/sessions/{sid}/drawings", json=[d]).status_code == 200


def _last_close(client, sid):
    return client.get(f"/api/sessions/{sid}/bars?tf=M1&count=1").get_json()["bars"][-1]["close"]


def _buy(client, sid, sl_dist=0.5, tps=None, typ="market", price=None):
    px = _last_close(client, sid)
    body = {"side": "buy", "type": typ, "sl": round(px - sl_dist, 2), "tps": tps or [], "risk_pct": 1}
    if price is not None:
        body["price"] = price
    return client.post(f"/api/sessions/{sid}/orders", json=body)


def test_order_then_step_closes_on_sl(client, sid):
    r = _buy(client, sid)
    assert r.status_code == 200
    j = r.get_json()
    assert j["events"][0]["type"] == "fill" and len(j["state"]["positions"]) == 1
    for _ in range(12):
        s = client.post(f"/api/sessions/{sid}/step", json={"tf": "H1", "n": 1}).get_json()
        if any(e["type"] == "close" for e in s["events"]):
            break
    sess = client.get(f"/api/sessions/{sid}").get_json()
    assert sess["positions"] == [] and len(sess["trades"]) == 1
    t = sess["trades"][0]
    assert sess["balance"] == pytest.approx(10000 + t["pnl"])
    assert s["account"]["balance"] == pytest.approx(sess["balance"])


def test_partial_close_endpoint_updates_balance(client, sid):
    _buy(client, sid, sl_dist=5)
    pid = client.get(f"/api/sessions/{sid}").get_json()["positions"][0]["id"]
    client.post(f"/api/sessions/{sid}/step", json={"tf": "M5", "n": 1})
    r = client.post(f"/api/sessions/{sid}/positions/{pid}/close", json={"pct": 50})
    assert r.status_code == 200
    ev = r.get_json()["events"][0]
    sess = client.get(f"/api/sessions/{sid}").get_json()
    assert ev["type"] == "partial"
    assert sess["balance"] == pytest.approx(10000 + ev["pnl"])
    r = client.post(f"/api/sessions/{sid}/positions/{pid}/close", json={"pct": 100})
    sess = client.get(f"/api/sessions/{sid}").get_json()
    assert sess["positions"] == [] and sess["balance"] == pytest.approx(10000 + sess["trades"][0]["pnl"])


def test_patch_sl_wrong_side_400(client, sid):
    _buy(client, sid, sl_dist=5)
    sess = client.get(f"/api/sessions/{sid}").get_json()
    p = sess["positions"][0]
    r = client.patch(f"/api/sessions/{sid}/positions/{p['id']}", json={"sl": p["entry"] + 1})
    assert r.status_code == 400 and "wrong side" in r.get_json()["error"]
    assert client.patch(f"/api/sessions/{sid}/positions/{p['id']}", json={"sl": p["entry"] - 2}).status_code == 200


def test_cancel_pending(client, sid):
    px = _last_close(client, sid)
    r = _buy(client, sid, sl_dist=5, typ="limit", price=round(px - 1, 2))
    assert r.status_code == 200
    oid = client.get(f"/api/sessions/{sid}").get_json()["orders"][0]["id"]
    assert client.delete(f"/api/sessions/{sid}/orders/{oid}").status_code == 200
    assert client.get(f"/api/sessions/{sid}").get_json()["orders"] == []


def test_be_endpoint(client, sid):
    _buy(client, sid, sl_dist=5)
    p = client.get(f"/api/sessions/{sid}").get_json()["positions"][0]
    # right after a market buy the bid is below the entry (spread): BE would put the SL through the market
    r = client.post(f"/api/sessions/{sid}/positions/{p['id']}/be", json={"offset": 0.1})
    assert r.status_code == 400 and "breakeven" in r.get_json()["error"]
    assert client.get(f"/api/sessions/{sid}").get_json()["positions"][0]["sl"] == pytest.approx(p["sl"])


def test_bad_order_400_keeps_state(client, sid):
    r = client.post(f"/api/sessions/{sid}/orders", json={"side": "buy", "type": "market", "sl": None, "tps": [],
                                                         "risk_pct": 1})
    assert r.status_code == 400
    assert client.get(f"/api/sessions/{sid}").get_json()["positions"] == []


def test_levels_endpoint_respects_cursor(client, sid):
    r = client.get(f"/api/sessions/{sid}/levels?from={T('2014-12-29')}&to={T('2015-01-07')}").get_json()
    days = [x["day"] for x in r]
    assert days[-1] == T("2014-12-30")                      # cursor is 2014-12-30 14:37: no later days
    assert r[-1]["pdh"] is not None and r[0]["pdh"] is None


def test_put_indicators_validates(client, sid):
    good = [{"id": "i1", "type": "ema", "params": {"n": 50}, "color": "#d4a017", "visible": True}]
    assert client.put(f"/api/sessions/{sid}/indicators", json=good).status_code == 200
    assert client.get(f"/api/sessions/{sid}").get_json()["indicators"][0]["params"]["n"] == 50
    assert client.put(f"/api/sessions/{sid}/indicators", json=[{**good[0], "type": "nope"}]).status_code == 400
    assert client.put(f"/api/sessions/{sid}/indicators", json=[{**good[0], "params": {"n": -3}}]).status_code == 400


def test_jump_blocked_with_open_position(client, sid):
    _buy(client, sid, sl_dist=5)
    r = client.post(f"/api/sessions/{sid}/jump", json={"time": T("2015-01-05 10:00")})
    assert r.status_code == 400 and "open" in r.get_json()["error"]


def test_jump_back_when_flat(client, sid):
    assert client.post(f"/api/sessions/{sid}/jump", json={"time": T("2015-01-05 10:00")}).get_json()["cursor"] == T("2015-01-05 10:00")
    r = client.post(f"/api/sessions/{sid}/jump", json={"time": T("2014-12-29 09:30")})
    assert r.status_code == 200 and r.get_json()["cursor"] == T("2014-12-29 09:30")
    assert client.post(f"/api/sessions/{sid}/jump", json={"time": "x"}).status_code == 400


def test_random_start_within_history(client):
    meta = client.get("/api/meta").get_json()
    cursors = set()
    for _ in range(6):
        s = client.post("/api/sessions", json={"name": "r", "random": True}).get_json()
        assert meta["first"] <= s["cursor"] <= meta["last"]
        cursors.add(s["cursor"])
    assert len(cursors) > 1                                # actually random, not always the first bar


def test_step_returns_done_at_end(client):
    sid = client.post("/api/sessions", json={"name": "e", "start": T("2015-01-06 22:00")}).get_json()["id"]
    done = False
    for _ in range(10):
        done = client.post(f"/api/sessions/{sid}/step", json={"tf": "H1"}).get_json()["done"]
        if done:
            break
    assert done


def test_binds_localhost_only():
    import run_replay
    assert run_replay.HOST == "127.0.0.1" and run_replay.PORT == 8090


def test_tp_edit_after_be_accepted(client, sid):
    px = _last_close(client, sid)
    client.post(f"/api/sessions/{sid}/orders", json={"side": "buy", "type": "market", "sl": px - 5,
                                                     "tps": [{"price": px + 10, "pct": 50}, {"price": px + 20, "pct": 50}],
                                                     "risk_pct": 1})
    pid = client.get(f"/api/sessions/{sid}").get_json()["positions"][0]["id"]
    r = client.patch(f"/api/sessions/{sid}/positions/{pid}", json={"sl": round(px - 1, 2)})    # trail the stop
    assert r.status_code == 200, r.get_json()
    r = client.patch(f"/api/sessions/{sid}/positions/{pid}", json={"tps": [{"price": px + 12, "pct": 50},
                                                                             {"price": px + 25, "pct": 50}]})
    assert r.status_code == 200, r.get_json()


def test_bad_numbers_are_400_not_500(client, sid):
    assert client.post(f"/api/sessions/{sid}/step", json={"tf": "H1", "n": "abc"}).status_code == 400
    assert client.get(f"/api/sessions/{sid}/bars?tf=M1&count=abc").status_code == 400
    assert client.post(f"/api/sessions/{sid}/orders", json=[1, 2]).status_code == 400
    assert client.post(f"/api/sessions/{sid}/orders", json={"side": "buy", "type": "market", "sl": 1, "tps": [5],
                                                            "risk_pct": 1}).status_code == 400


def test_pending_price_can_not_be_moved_through_market(client, sid):
    px = _last_close(client, sid)
    r = _buy(client, sid, sl_dist=3, typ="limit", price=round(px - 1, 2))
    oid = r.get_json()["events"][0]["id"]
    r = client.patch(f"/api/sessions/{sid}/orders/{oid}", json={"price": round(px + 5, 2)})   # above ask: not a limit
    assert r.status_code == 400 and "wrong side of the market" in r.get_json()["error"]
    assert client.patch(f"/api/sessions/{sid}/orders/{oid}", json={"price": round(px - 1.5, 2)}).status_code == 200


def test_be_offset_must_be_finite(client, sid):
    pid = _buy(client, sid, sl_dist=3).get_json()["events"][0]["id"]
    for off in ("nan", "inf", "-Infinity"):
        r = client.post(f"/api/sessions/{sid}/positions/{pid}/be", json={"offset": off})
        assert r.status_code == 400, off
    s = client.get(f"/api/sessions/{sid}").get_json()
    assert s["positions"][0]["sl"] == s["positions"][0]["sl0"]


def test_session_balance_and_risk_must_be_finite(client):
    for b in ({"balance": "nan"}, {"balance": "inf"}, {"risk_pct": "nan"}):
        assert client.post("/api/sessions", json={"name": "x", **b}).status_code == 400, b


def test_step_is_atomic_when_sim_fails(client, sid, monkeypatch):
    from replay import sim
    _buy(client, sid, sl_dist=5)
    before = client.get(f"/api/sessions/{sid}").get_json()

    def boom(*a, **k):
        raise RuntimeError("sim failure")
    monkeypatch.setattr(sim, "on_bars", boom)
    client.application.config["PROPAGATE_EXCEPTIONS"] = False
    r = client.post(f"/api/sessions/{sid}/step", json={"tf": "M1", "n": 5})
    assert r.status_code == 500
    after = client.get(f"/api/sessions/{sid}").get_json()
    assert after["cursor"] == before["cursor"] and after["positions"] == before["positions"]
    assert after["balance"] == before["balance"]
