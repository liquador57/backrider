"""Task 12: read-only MT5 deal import into the live journal (fake MT5 only, never the real terminal)."""
import json
from datetime import datetime
from types import SimpleNamespace as NS

import pytest

from replay import mt5sync
from replay.app import create_app
from replay.data import BarStore
from tests.replay_fixtures import write_years

ALLOWED = {"initialize", "history_deals_get", "history_orders_get", "symbol_info", "last_error"}
MAGIC = 777


class FakeMT5:
    DEAL_ENTRY_IN, DEAL_ENTRY_OUT = 0, 1
    DEAL_TYPE_BUY, DEAL_TYPE_SELL = 0, 1
    DEAL_REASON_SL, DEAL_REASON_TP = 4, 5

    def __init__(self, deals, orders, ok=True):
        self._deals, self._orders, self._ok, self.calls = deals, orders, ok, []

    def __getattr__(self, name):                       # any other function = a forbidden call
        def forbidden(*a, **k):
            self.calls.append(name)
            raise AssertionError(f"forbidden MT5 call {name}")
        return forbidden

    def initialize(self, *a, **k):
        self.calls.append("initialize")
        return self._ok

    def last_error(self):
        self.calls.append("last_error")
        return (1, "fake")

    def history_deals_get(self, start, end, group=None):
        self.calls.append("history_deals_get")
        return self._deals

    def history_orders_get(self, position=None, **k):
        self.calls.append("history_orders_get")
        return [o for o in self._orders if o.position_id == position]

    def symbol_info(self, symbol):
        self.calls.append("symbol_info")
        return NS(trade_contract_size=100.0)


def deal(pos, entry, typ, vol, price, t, profit=0.0, magic=MAGIC, reason=0, symbol="XAUUSD", commission=-0.5, swap=0.0):
    return NS(ticket=pos * 10 + t % 7, position_id=pos, entry=entry, type=typ, volume=vol, price=price, time=t,
              profit=profit, commission=commission, swap=swap, fee=0.0, magic=magic, reason=reason, symbol=symbol)


def order(pos, sl):
    return NS(ticket=pos * 100, position_id=pos, sl=sl, tp=0.0, symbol="XAUUSD")


# buy 0.2 @ 2000, SL 1995; half out at 2010 (+200), rest out at 2005 (+100); commission -0.5 per deal
DEALS = [deal(1, 0, 0, 0.2, 2000.0, 1000), deal(1, 1, 1, 0.1, 2010.0, 2000, profit=100.0, reason=5),
         deal(1, 1, 1, 0.1, 2005.0, 3000, profit=50.0),
         deal(2, 0, 1, 0.1, 2000.0, 4000, magic=0), deal(2, 1, 0, 0.1, 2003.0, 5000, profit=-30.0, magic=0, reason=4),
         deal(3, 0, 0, 0.1, 2000.0, 6000),                                        # still open: skipped
         deal(4, 0, 0, 0.1, 30.0, 7000, symbol="XAGUSD"), deal(4, 1, 1, 0.1, 31.0, 8000, symbol="XAGUSD", profit=50)]
ORDERS = [order(1, 1995.0), order(2, 0.0)]


def fetch():
    m = FakeMT5(DEALS, ORDERS)
    return m, mt5sync.fetch_closed(m, "XAUUSD", datetime(2020, 1, 1), datetime(2030, 1, 1), magic=MAGIC)


def test_groups_partial_out_deals_into_one_trade():
    _, trades = fetch()
    assert [t["id"] for t in trades] == ["live1", "live2"]
    t = trades[0]
    assert t["side"] == "buy" and t["lots"] == pytest.approx(0.2)
    assert t["exit_avg"] == pytest.approx(2007.5)
    assert t["pnl"] == pytest.approx(150 - 1.5)                    # profits + 3 commissions
    assert [p["lots"] for p in t["partials"]] == [0.1, 0.1]
    assert t["partials"][0]["reason"] == "tp" and t["opened"] == 1000 and t["closed"] == 3000


def test_r_from_opening_order_sl():
    _, trades = fetch()
    assert trades[0]["sl"] == 1995.0
    assert trades[0]["r"] == pytest.approx((150 - 1.5) / (5 * 0.2 * 100))


def test_r_none_without_sl():
    _, trades = fetch()
    assert trades[1]["sl"] is None and trades[1]["r"] is None
    assert trades[1]["partials"][0]["reason"] == "sl"


def test_source_bot_vs_manual_by_magic():
    _, trades = fetch()
    assert [t["source"] for t in trades] == ["bot", "manual"]


def test_only_read_functions_called():
    m, _ = fetch()
    assert set(m.calls) <= ALLOWED


def test_sync_idempotent_keeps_notes(tmp_path):
    m = FakeMT5(DEALS, ORDERS)
    r1 = mt5sync.sync(tmp_path, mt5=m, magic=MAGIC)
    assert r1 == {"added": 2, "updated": 0, "total": 2}
    j = json.loads((tmp_path / "live_journal.json").read_text())
    j["trades"][0]["notes"] = "followed plan"
    j["trades"][0]["tags"] = ["A+"]
    (tmp_path / "live_journal.json").write_text(json.dumps(j))
    r2 = mt5sync.sync(tmp_path, mt5=m, magic=MAGIC)
    assert r2 == {"added": 0, "updated": 2, "total": 2}
    t = json.loads((tmp_path / "live_journal.json").read_text())["trades"][0]
    assert t["notes"] == "followed plan" and t["tags"] == ["A+"]
    assert set(m.calls) <= ALLOWED


def test_unreachable_raises(tmp_path):
    with pytest.raises(mt5sync.Unreachable):
        mt5sync.sync(tmp_path, mt5=FakeMT5([], [], ok=False), magic=MAGIC)


@pytest.fixture
def client_factory(tmp_path):
    write_years(tmp_path / "hist" / "XAUUSD")
    store = BarStore(tmp_path / "hist", spread_by_hour=())

    def make(fake):
        app = create_app(store, tmp_path / "rd", mt5_factory=lambda: fake, magic=MAGIC)
        app.testing = True
        return app.test_client()
    return make


def test_unreachable_mt5_409(client_factory):
    c = client_factory(FakeMT5([], [], ok=False))
    r = c.post("/api/live/sync")
    assert r.status_code == 409 and "MT5" in r.get_json()["error"]


def test_live_endpoints(client_factory):
    c = client_factory(FakeMT5(DEALS, ORDERS))
    assert c.post("/api/live/sync").get_json()["added"] == 2
    trades = c.get("/api/live").get_json()["trades"]
    assert len(trades) == 2
    assert c.patch("/api/live/trades/live1", json={"notes": "x", "tags": ["t"]}).status_code == 200
    assert c.get("/api/live").get_json()["trades"][0]["notes"] == "x"
    s = c.get("/api/live/stats").get_json()
    assert s["summary"]["n"] == 1                                   # live2 has no R (no SL) -> not in R stats
    assert s["count"] == 2
