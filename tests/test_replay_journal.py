"""Task 11: session store safety, R stats, screenshots, journal endpoints."""
import json

import pandas as pd
import pytest

from replay import shots, stats
from replay import store as st
from replay.app import create_app
from replay.data import BarStore, to_epoch
from tests.replay_fixtures import write_years

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def T(s):
    return to_epoch(pd.Timestamp(s))


# ------------------------------------------------------------------ store
def test_atomic_save_survives_failed_write(tmp_path, monkeypatch):
    s = st.Session.new("a", 1, 1, 10000, 1)
    st.save(s, tmp_path)
    good = (tmp_path / f"{s.id}.json").read_text()

    def boom(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(st.os, "replace", boom)
    s.name = "changed"
    with pytest.raises(OSError):
        st.save(s, tmp_path)
    assert json.loads((tmp_path / f"{s.id}.json").read_text()) == json.loads(good)


def test_reload_keeps_partials_and_shots(tmp_path):
    s = st.Session.new("a", 1, 1, 10000, 1)
    s.positions = [{"id": "p1", "partials": [{"lots": 0.1, "pnl": 12.5, "reason": "tp1"}], "shots": ["entry-1.png"]}]
    s.trades = [{"id": "t1", "r": 1.5, "shots": ["entry-1.png", "exit-1.png"], "notes": "clean break", "tags": ["A+"]}]
    st.save(s, tmp_path)
    back = st.load(s.id, tmp_path)
    assert back.positions == s.positions and back.trades == s.trades


def test_trash_moves_file(tmp_path):
    s = st.Session.new("a", 1, 1, 10000, 1)
    st.save(s, tmp_path)
    st.trash(s.id, tmp_path)
    assert not (tmp_path / f"{s.id}.json").exists()
    assert (tmp_path / "trash" / f"{s.id}.json").exists()


# ------------------------------------------------------------------ stats
def tr(r, **kw):
    return {"r": r, "side": kw.get("side", "buy"), "setup": kw.get("setup", ""), "tags": kw.get("tags", []),
            "opened": kw.get("opened", T("2015-01-05 16:00")), "pnl": r * 100}


def test_summary_known_values():
    s = stats.summary([tr(x) for x in [2, -1, -1, 3, -1]])
    assert s["n"] == 5 and s["wins"] == 2 and s["losses"] == 3
    assert s["total_r"] == pytest.approx(2) and s["win_rate"] == pytest.approx(0.4)
    assert s["profit_factor"] == pytest.approx(5 / 3)
    assert s["max_dd_r"] == pytest.approx(2) and s["longest_losing_streak"] == 2
    assert s["best_r"] == 3 and s["worst_r"] == -1 and s["avg_r"] == pytest.approx(0.4)


def test_summary_breakeven_band():
    s = stats.summary([tr(0.03), tr(-0.04), tr(1)])
    assert s["breakeven"] == 2 and s["wins"] == 1 and s["losses"] == 0


def test_summary_empty():
    s = stats.summary([])
    assert s["n"] == 0 and s["total_r"] == 0 and s["profit_factor"] is None


def test_breakdowns():
    trades = [tr(1, side="buy", setup="SNR", tags=["A", "B"], opened=T("2015-01-05 16:00")),     # Mon, NY session
              tr(-1, side="sell", setup="SNR", tags=["A"], opened=T("2015-01-06 03:00"))]        # Tue, Asia
    assert stats.breakdown(trades, "side")["buy"]["total_r"] == 1
    assert stats.breakdown(trades, "setup")["SNR"]["n"] == 2
    assert stats.breakdown(trades, "tag")["A"]["n"] == 2 and stats.breakdown(trades, "tag")["B"]["n"] == 1
    assert set(stats.breakdown(trades, "weekday")) == {"Mon", "Tue"}
    assert stats.breakdown(trades, "session")["New York"]["n"] == 1
    assert stats.breakdown(trades, "session")["Asia"]["n"] == 1
    assert "16" in stats.breakdown(trades, "hour")


# ------------------------------------------------------------------ shots
def test_shot_save_and_list(tmp_path):
    a = shots.save(tmp_path, "sess1", "t1", "entry", PNG)
    b = shots.save(tmp_path, "sess1", "t1", "entry", PNG)
    assert (a, b) == ("entry-1.png", "entry-2.png")
    assert shots.list_files(tmp_path, "sess1", "t1") == ["entry-1.png", "entry-2.png"]


def test_shot_rejects_non_png_and_oversize(tmp_path):
    with pytest.raises(ValueError):
        shots.save(tmp_path, "s", "t", "entry", b"GIF89a....")
    with pytest.raises(ValueError):
        shots.save(tmp_path, "s", "t", "entry", PNG + b"\x00" * (3 * 1024 * 1024))
    with pytest.raises(ValueError):
        shots.save(tmp_path, "s", "t", "selfie", PNG)


def test_shot_path_cannot_escape(tmp_path):
    for sid, tid in [("..", "t"), ("s", "../x"), ("a/b", "t"), ("s", "")]:
        with pytest.raises(ValueError):
            shots.save(tmp_path, sid, tid, "entry", PNG)
    with pytest.raises(ValueError):
        shots.path(tmp_path, "s", "t", "../../secret.png")


# ------------------------------------------------------------------ endpoints
@pytest.fixture
def client(tmp_path):
    write_years(tmp_path / "hist" / "XAUUSD")
    app = create_app(BarStore(tmp_path / "hist", spread_by_hour=()), tmp_path / "rd")
    app.testing = True
    return app.test_client()


@pytest.fixture
def closed_trade(client):
    sid = client.post("/api/sessions", json={"name": "j", "start": T("2014-12-30 14:37")}).get_json()["id"]
    px = client.get(f"/api/sessions/{sid}/bars?tf=M1&count=1").get_json()["bars"][-1]["close"]
    client.post(f"/api/sessions/{sid}/orders", json={"side": "buy", "type": "market", "sl": px - 5, "tps": [], "risk_pct": 1})
    pid = client.get(f"/api/sessions/{sid}").get_json()["positions"][0]["id"]
    client.post(f"/api/sessions/{sid}/trades/{pid}/shots?kind=entry", data=PNG, content_type="image/png")
    client.post(f"/api/sessions/{sid}/positions/{pid}/close", json={"pct": 100})
    return sid, pid


def test_journal_patch_and_shots_follow_trade(client, closed_trade):
    sid, tid = closed_trade
    r = client.patch(f"/api/sessions/{sid}/trades/{tid}", json={"setup": "SNR1", "notes": "late entry", "tags": ["B"]})
    assert r.status_code == 200
    t = client.get(f"/api/sessions/{sid}").get_json()["trades"][0]
    assert t["setup"] == "SNR1" and t["tags"] == ["B"] and t["shots"] == ["entry-1.png"]
    img = client.get(f"/shots/{sid}/{tid}/entry-1.png")
    assert img.status_code == 200 and img.data.startswith(b"\x89PNG")
    assert client.get(f"/shots/{sid}/{tid}/..%2F..%2Fx.png").status_code in (400, 404)


def test_shot_upload_rejects_garbage(client, closed_trade):
    sid, tid = closed_trade
    assert client.post(f"/api/sessions/{sid}/trades/{tid}/shots?kind=exit", data=b"nope").status_code == 400


def test_stats_and_export(client, closed_trade):
    sid, _ = closed_trade
    s = client.get(f"/api/sessions/{sid}/stats").get_json()
    assert s["summary"]["n"] == 1 and "by_side" in s and "by_session" in s and len(s["equity"]) == 1
    csv = client.get(f"/api/sessions/{sid}/export.csv")
    assert csv.status_code == 200
    header = csv.data.decode().splitlines()[0]
    assert header.startswith("id,side,opened,closed,entry,exit_avg,lots,pnl,r")


def test_rename_and_trash_session(client, closed_trade):
    sid, _ = closed_trade
    assert client.patch(f"/api/sessions/{sid}", json={"name": "renamed"}).get_json()["name"] == "renamed"
    assert client.delete(f"/api/sessions/{sid}").status_code == 200
    assert client.get("/api/sessions").get_json() == []
